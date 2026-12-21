using System.Collections.Concurrent;
using Mwl.Core.Api;
using Mwl.Core.Cache;
using Mwl.Core.Models;
using Mwl.Core.Playback;
using Mwl.Core.Streaming;
using Mwl.Core.Sync;
using Windows.Devices.Enumeration;
using Windows.Media;
using Windows.Media.Core;
using Windows.Media.Playback;
using Windows.Storage;
using Windows.Storage.Streams;

namespace Mwl.Windows.Services;

public sealed record AudioDeviceOption(string? Id, string Name);

public sealed class AudioPlayerService : IDisposable
{
    public const long DefaultMaxAutoCacheBytes = 2L * 1024 * 1024 * 1024; // 2 GB

    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly OfflineSyncService _sync;
    private readonly LoopbackStreamProxy _proxy;
    private readonly PlaybackQueueManager _queue = new();
    private readonly MediaPlayer _player;
    private readonly SystemMediaTransportControls _smtc;
    private readonly Lock _listGate = new();
    private readonly Lock _statsLock = new();
    private readonly ConcurrentDictionary<MediaPlaybackItem, string> _itemTrackIds = new();

    private MediaPlaybackList? _playbackList;
    private MediaPlaybackItem? _activeItem;
    private MediaPlaybackItem? _nextPreloadedItem;
    private bool _suppressListChange;

    private DateTimeOffset? _currentTrackStartedAt;
    private double _accumulatedListenedSec;
    private string? _lastFlushedTrackId;
    private DateTimeOffset _lastTimelineUpdate = DateTimeOffset.MinValue;
    private TimeSpan? _pendingInitialSeek;
    private bool _disposed;

    public event EventHandler<TrackDto?>? TrackChanged;
    public event EventHandler<bool>? IsPlayingChanged;
    public event EventHandler? QueueChanged;
    public event EventHandler<string>? PlaybackError;

    public AudioPlayerService(MwlApiClient api, OfflineCacheStore cache, OfflineSyncService sync, long maxAutoCacheBytes = DefaultMaxAutoCacheBytes)
    {
        _api = api;
        _cache = cache;
        _sync = sync;
        _proxy = new LoopbackStreamProxy(api, cache, maxAutoCacheBytes);

        _player = new MediaPlayer
        {
            AutoPlay = false,
            Volume = 0.5,
        };
        _player.CommandManager.IsEnabled = false;

        _smtc = _player.SystemMediaTransportControls;
        _smtc.IsEnabled = true;
        _smtc.IsPlayEnabled = true;
        _smtc.IsPauseEnabled = true;
        _smtc.IsNextEnabled = true;
        _smtc.IsPreviousEnabled = true;
        _smtc.ButtonPressed += OnSmtcButtonPressed;
        _smtc.PlaybackPositionChangeRequested += OnSmtcPositionChangeRequested;

        _player.MediaFailed += OnMediaFailed;
        _player.MediaOpened += OnMediaOpened;
        _player.PlaybackSession.PlaybackStateChanged += OnPlaybackStateChanged;
    }

    public TrackDto? CurrentTrack => _queue.CurrentTrack;
    public IReadOnlyList<TrackDto> Queue => _queue.Items;
    public int CurrentIndex => _queue.CurrentIndex;
    public bool IsShuffleEnabled => _queue.IsShuffleEnabled;
    public QueueRepeatMode RepeatMode => _queue.RepeatMode;
    public TimeSpan Position => _player.PlaybackSession.Position;
    public TimeSpan Duration => _player.PlaybackSession.NaturalDuration;
    public bool IsPlaying => _player.PlaybackSession.PlaybackState == MediaPlaybackState.Playing;
    public string? SelectedAudioDeviceId { get; private set; }

    public double Volume
    {
        get => _player.Volume;
        set => _player.Volume = double.IsFinite(value) ? Math.Clamp(value, 0.0, 1.0) : _player.Volume;
    }

    public long MaxAutoCacheBytes
    {
        get => _proxy.MaxAutoCacheBytes;
        set => _proxy.MaxAutoCacheBytes = value;
    }

    public void RestoreState(AppSettingsData settings)
    {
        Volume = settings.Volume;
        _queue.RestoreSnapshot(new PlaybackQueueSnapshot(
            settings.LastQueue,
            settings.LastOriginalQueue.Count > 0 ? settings.LastOriginalQueue : settings.LastQueue,
            settings.LastQueueIndex,
            settings.IsShuffleEnabled,
            settings.RepeatMode));

        if (_queue.CurrentTrack is not null)
        {
            _pendingInitialSeek = settings.LastPositionSec > 1 ? TimeSpan.FromSeconds(settings.LastPositionSec) : null;
            StartCurrentTrack(autoPlay: false, initialSeek: _pendingInitialSeek);
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void SaveState(AppSettingsData settings)
    {
        var snapshot = _queue.GetSnapshot();
        settings.Volume = Volume;
        settings.IsShuffleEnabled = snapshot.IsShuffleEnabled;
        settings.RepeatMode = snapshot.RepeatMode;
        settings.LastQueue = snapshot.Queue.Take(200).ToList();
        settings.LastOriginalQueue = snapshot.OriginalOrder.Take(200).ToList();
        if (snapshot.CurrentIndex >= 0 && snapshot.CurrentIndex < 200)
        {
            settings.LastQueueIndex = snapshot.CurrentIndex;
            var pos = Position;
            settings.LastPositionSec = pos > TimeSpan.Zero && double.IsFinite(pos.TotalSeconds) ? pos.TotalSeconds : 0;
        }
        else
        {
            settings.LastQueueIndex = -1;
            settings.LastPositionSec = 0;
        }
    }

    public async Task<IReadOnlyList<AudioDeviceOption>> GetAudioOutputDevicesAsync()
    {
        var result = new List<AudioDeviceOption> { new(null, Loc.Get("SystemDefaultDevice")) };
        try
        {
            var devices = await DeviceInformation.FindAllAsync(DeviceClass.AudioRender).AsTask().ConfigureAwait(false);
            foreach (var d in devices.Where(d => d.IsEnabled))
            {
                result.Add(new AudioDeviceOption(d.Id, d.Name));
            }
        }
        catch
        {
            // Keep default option when enumeration fails.
        }
        return result;
    }

    public async Task SetAudioDeviceAsync(string? deviceId)
    {
        SelectedAudioDeviceId = string.IsNullOrWhiteSpace(deviceId) ? null : deviceId;
        try
        {
            _player.AudioDevice = SelectedAudioDeviceId is null
                ? null
                : await DeviceInformation.CreateFromIdAsync(SelectedAudioDeviceId).AsTask().ConfigureAwait(false);
        }
        catch
        {
            SelectedAudioDeviceId = null;
            _player.AudioDevice = null;
        }
    }

    public Task PlayTrackAsync(TrackDto track, IReadOnlyList<TrackDto>? queue = null)
    {
        FlushListenedTime();
        _queue.SelectTrack(track, queue);
        StartCurrentTrack(autoPlay: true);
        QueueChanged?.Invoke(this, EventArgs.Empty);
        return Task.CompletedTask;
    }

    public Task PlayQueueIndexAsync(int index)
    {
        FlushListenedTime();
        if (_queue.SelectIndex(index) is null) return Task.CompletedTask;
        StartCurrentTrack(autoPlay: true);
        QueueChanged?.Invoke(this, EventArgs.Empty);
        return Task.CompletedTask;
    }

    public void PlayNextInQueue(TrackDto track)
    {
        var wasEmpty = _queue.Count == 0;
        _queue.PlayNext(track);
        if (wasEmpty)
        {
            StartCurrentTrack(autoPlay: true);
        }
        else
        {
            RefreshNextGaplessItem();
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void AddToQueue(TrackDto track)
    {
        var wasEmpty = _queue.Count == 0;
        _queue.Enqueue(track);
        if (wasEmpty)
        {
            StartCurrentTrack(autoPlay: true);
        }
        else
        {
            RefreshNextGaplessItem();
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void RemoveFromQueue(int index)
    {
        var removedCurrent = _queue.RemoveAt(index);
        if (removedCurrent)
        {
            FlushListenedTime();
            if (_queue.CurrentTrack is not null)
            {
                StartCurrentTrack(autoPlay: IsPlaying);
            }
            else
            {
                StopAndClear();
                return;
            }
        }
        else
        {
            RefreshNextGaplessItem();
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void MoveQueueItem(int fromIndex, int toIndex)
    {
        _queue.Move(fromIndex, toIndex);
        RefreshNextGaplessItem();
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void ClearQueue()
    {
        StopAndClear();
    }

    public void SetShuffle(bool enabled)
    {
        _queue.SetShuffle(enabled);
        RefreshNextGaplessItem();
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public QueueRepeatMode CycleRepeatMode()
    {
        var mode = _queue.CycleRepeat();
        RefreshNextGaplessItem();
        QueueChanged?.Invoke(this, EventArgs.Empty);
        return mode;
    }

    public void SetRepeatMode(QueueRepeatMode mode)
    {
        _queue.RepeatMode = mode;
        RefreshNextGaplessItem();
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void SyncTrackMetadata(TrackDto updated)
    {
        _queue.SyncTrackMetadata(updated);
        if (CurrentTrack?.Id == updated.Id)
        {
            UpdateSmtcMetadata(updated);
        }
    }

    public void TogglePlayPause()
    {
        if (CurrentTrack is null) return;
        if (IsPlaying)
        {
            _player.Pause();
        }
        else
        {
            if (_playbackList is null)
            {
                StartCurrentTrack(autoPlay: true);
            }
            else
            {
                _player.Play();
            }
        }
    }

    public void Pause()
    {
        if (IsPlaying) _player.Pause();
    }

    public void StopAndClear()
    {
        FlushListenedTime();
        DetachPlaybackList();
        _player.Pause();
        _player.Source = null;
        _queue.Clear();
        _pendingInitialSeek = null;
        _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
        TrackChanged?.Invoke(this, null);
        IsPlayingChanged?.Invoke(this, false);
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void Seek(TimeSpan position)
    {
        var dur = Duration;
        if (dur <= TimeSpan.Zero || double.IsNaN(dur.TotalSeconds) || double.IsInfinity(dur.TotalSeconds))
        {
            return;
        }
        var clamped = TimeSpan.FromMilliseconds(Math.Clamp(position.TotalMilliseconds, 0, dur.TotalMilliseconds));
        _player.PlaybackSession.Position = clamped;
        UpdateSmtcTimeline(clamped, dur, force: true);
    }

    public Task NextAsync()
    {
        if (_queue.Count == 0) return Task.CompletedTask;
        FlushListenedTime();
        var next = _queue.MoveNext(forAutoAdvance: false);
        if (next is not null)
        {
            StartCurrentTrack(autoPlay: true);
            QueueChanged?.Invoke(this, EventArgs.Empty);
        }
        return Task.CompletedTask;
    }

    public Task PreviousAsync()
    {
        if (_queue.Count == 0) return Task.CompletedTask;
        if (Position > TimeSpan.FromSeconds(3))
        {
            Seek(TimeSpan.Zero);
            return Task.CompletedTask;
        }
        FlushListenedTime();
        var prev = _queue.MovePrevious();
        if (prev is not null)
        {
            StartCurrentTrack(autoPlay: true);
            QueueChanged?.Invoke(this, EventArgs.Empty);
        }
        return Task.CompletedTask;
    }

    public void UpdateSmtcThumbnail(string? localPath)
    {
        var trackId = CurrentTrack?.Id;
        if (_disposed || trackId is null) return;
        _ = UpdateSmtcThumbnailAsync(trackId, localPath);
    }

    private async Task UpdateSmtcThumbnailAsync(string trackId, string? localPath)
    {
        if (_disposed) return;
        try
        {
            RandomAccessStreamReference? thumb = null;
            if (!string.IsNullOrEmpty(localPath) && File.Exists(localPath))
            {
                var file = await StorageFile.GetFileFromPathAsync(localPath).AsTask().ConfigureAwait(false);
                if (_disposed || CurrentTrack?.Id != trackId) return;
                thumb = RandomAccessStreamReference.CreateFromFile(file);
            }

            if (_disposed || CurrentTrack?.Id != trackId) return;
            var updater = _smtc.DisplayUpdater;
            updater.Thumbnail = thumb;
            updater.Update();
        }
        catch
        {
            // Ignore transient SMTC image update errors.
        }
    }

    public void UpdateSmtcTimeline(TimeSpan position, TimeSpan duration, bool force = false)
    {
        if (_disposed || duration <= TimeSpan.Zero || !double.IsFinite(duration.TotalSeconds)) return;
        var now = DateTimeOffset.UtcNow;
        if (!force && now - _lastTimelineUpdate < TimeSpan.FromMilliseconds(950)) return;
        _lastTimelineUpdate = now;

        try
        {
            var props = new SystemMediaTransportControlsTimelineProperties
            {
                StartTime = TimeSpan.Zero,
                MinSeekTime = TimeSpan.Zero,
                EndTime = duration,
                MaxSeekTime = duration,
                Position = TimeSpan.FromMilliseconds(Math.Clamp(position.TotalMilliseconds, 0, duration.TotalMilliseconds)),
            };
            _smtc.UpdateTimelineProperties(props);
        }
        catch
        {
            // Ignore SMTC timeline update errors.
        }
    }

    private void StartCurrentTrack(bool autoPlay, TimeSpan? initialSeek = null)
    {
        var track = _queue.CurrentTrack;
        if (track is null) return;

        _pendingInitialSeek = initialSeek;
        TrackChanged?.Invoke(this, track);
        UpdateSmtcMetadata(track);

        try
        {
            var list = new MediaPlaybackList
            {
                AutoRepeatEnabled = false,
                MaxPlayedItemsToKeepOpen = 1,
            };

            var currentItem = CreatePlaybackItem(track);
            list.Items.Add(currentItem);

            lock (_listGate)
            {
                DetachPlaybackListLocked();
                _playbackList = list;
                _activeItem = currentItem;
                _nextPreloadedItem = null;
                _suppressListChange = true;
                list.CurrentItemChanged += OnPlaybackListCurrentItemChanged;
                list.ItemFailed += OnPlaybackListItemFailed;
            }

            _player.AutoPlay = autoPlay;
            _player.Source = list;

            lock (_listGate)
            {
                _suppressListChange = false;
            }

            RefreshNextGaplessItem();
            if (autoPlay) _player.Play();

            lock (_statsLock)
            {
                _currentTrackStartedAt = autoPlay ? DateTimeOffset.UtcNow : null;
                _accumulatedListenedSec = 0;
                _lastFlushedTrackId = track.Id;
            }
        }
        catch (Exception ex)
        {
            PlaybackError?.Invoke(this, $"Could not play \"{track.Title}\": {ex.Message}");
        }
    }

    private MediaPlaybackItem CreatePlaybackItem(TrackDto track)
    {
        var uri = _proxy.RegisterAndBuildUri(track);
        var source = MediaSource.CreateFromUri(uri);
        var item = new MediaPlaybackItem(source);
        _itemTrackIds[item] = track.Id;
        return item;
    }

    private void RefreshNextGaplessItem()
    {
        lock (_listGate) RefreshNextGaplessItemLocked();
    }

    private void OnPlaybackListCurrentItemChanged(MediaPlaybackList sender, CurrentMediaPlaybackItemChangedEventArgs args)
    {
        bool queueExhausted = false;
        TrackDto? newTrack = null;

        lock (_listGate)
        {
            if (_suppressListChange || sender != _playbackList) return;
            var next = args.NewItem;
            if (next is null)
            {
                queueExhausted = args.Reason == MediaPlaybackItemChangedReason.EndOfStream;
            }
            else if (ReferenceEquals(next, _activeItem))
            {
                return;
            }
            else if (ReferenceEquals(next, _nextPreloadedItem))
            {
                var previous = _activeItem;
                _activeItem = next;
                _nextPreloadedItem = null;

                // Prune finished items so long sessions and Repeat One never leak native media sources.
                if (previous is not null && sender.Items.Contains(previous))
                {
                    sender.Items.Remove(previous);
                    _itemTrackIds.TryRemove(previous, out _);
                }

                FlushListenedTime();
                newTrack = _queue.MoveNext(forAutoAdvance: true);
                if (newTrack is not null)
                {
                    lock (_statsLock)
                    {
                        _currentTrackStartedAt = DateTimeOffset.UtcNow;
                        _accumulatedListenedSec = 0;
                        _lastFlushedTrackId = newTrack.Id;
                    }
                    RefreshNextGaplessItemLocked();
                }
            }
            else
            {
                return;
            }
        }

        if (newTrack is not null)
        {
            TrackChanged?.Invoke(this, newTrack);
            UpdateSmtcMetadata(newTrack);
            QueueChanged?.Invoke(this, EventArgs.Empty);
        }
        else if (queueExhausted)
        {
            FlushListenedTime();
            _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
            IsPlayingChanged?.Invoke(this, false);
        }
    }

    private void RefreshNextGaplessItemLocked()
    {
        if (_playbackList is null || _activeItem is null) return;

        var nextTrack = _queue.PeekNext(forAutoAdvance: true);
        if (_nextPreloadedItem is not null && _playbackList.Items.Contains(_nextPreloadedItem))
        {
            if (nextTrack is not null
                && _itemTrackIds.TryGetValue(_nextPreloadedItem, out var existingId)
                && existingId == nextTrack.Id)
            {
                return;
            }

            var old = _nextPreloadedItem;
            _playbackList.Items.Remove(old);
            _itemTrackIds.TryRemove(old, out _);
            _nextPreloadedItem = null;
        }

        if (nextTrack is not null)
        {
            var nextItem = CreatePlaybackItem(nextTrack);
            _playbackList.Items.Add(nextItem);
            _nextPreloadedItem = nextItem;
        }
    }

    private void OnPlaybackListItemFailed(MediaPlaybackList sender, MediaPlaybackItemFailedEventArgs args)
    {
        PlaybackError?.Invoke(this, $"Playback failed: {args.Error.ErrorCode}");
    }

    private void DetachPlaybackList()
    {
        lock (_listGate) DetachPlaybackListLocked();
    }

    private void DetachPlaybackListLocked()
    {
        if (_playbackList is not null)
        {
            _playbackList.CurrentItemChanged -= OnPlaybackListCurrentItemChanged;
            _playbackList.ItemFailed -= OnPlaybackListItemFailed;
            _playbackList = null;
        }
        _activeItem = null;
        _nextPreloadedItem = null;
        _itemTrackIds.Clear();
    }

    private void UpdateSmtcMetadata(TrackDto track)
    {
        try
        {
            var updater = _smtc.DisplayUpdater;
            updater.Type = MediaPlaybackType.Music;
            updater.MusicProperties.Title = track.Title;
            updater.MusicProperties.Artist = track.ArtistName;
            updater.MusicProperties.AlbumTitle = track.AlbumTitle;
            updater.Thumbnail = null;
            updater.Update();

            var coverPath = _cache.GetCachedCoverPath(track.CoverHash, "thumb");
            if (coverPath is not null)
            {
                _ = UpdateSmtcThumbnailAsync(track.Id, coverPath);
            }
        }
        catch
        {
            // Ignore transient SMTC errors.
        }
    }

    private void OnSmtcButtonPressed(SystemMediaTransportControls sender, SystemMediaTransportControlsButtonPressedEventArgs args)
    {
        switch (args.Button)
        {
            case SystemMediaTransportControlsButton.Play:
                _player.Play();
                break;
            case SystemMediaTransportControlsButton.Pause:
                _player.Pause();
                break;
            case SystemMediaTransportControlsButton.Next:
                _ = NextAsync();
                break;
            case SystemMediaTransportControlsButton.Previous:
                _ = PreviousAsync();
                break;
        }
    }

    private void OnSmtcPositionChangeRequested(SystemMediaTransportControls sender, PlaybackPositionChangeRequestedEventArgs args)
    {
        Seek(args.RequestedPlaybackPosition);
    }

    private void OnMediaOpened(MediaPlayer sender, object args)
    {
        var pending = _pendingInitialSeek;
        _pendingInitialSeek = null;
        if (pending.HasValue && pending.Value > TimeSpan.Zero)
        {
            Seek(pending.Value);
        }
        UpdateSmtcTimeline(Position, Duration, force: true);
    }

    private void OnPlaybackStateChanged(MediaPlaybackSession sender, object args)
    {
        var playing = sender.PlaybackState == MediaPlaybackState.Playing;
        if (playing)
        {
            _smtc.PlaybackStatus = MediaPlaybackStatus.Playing;
            lock (_statsLock) _currentTrackStartedAt ??= DateTimeOffset.UtcNow;
        }
        else
        {
            lock (_statsLock)
            {
                if (_currentTrackStartedAt is not null)
                {
                    _accumulatedListenedSec += (DateTimeOffset.UtcNow - _currentTrackStartedAt.Value).TotalSeconds;
                    _currentTrackStartedAt = null;
                }
            }
            _smtc.PlaybackStatus = sender.PlaybackState == MediaPlaybackState.Paused
                ? MediaPlaybackStatus.Paused
                : MediaPlaybackStatus.Stopped;
        }
        UpdateSmtcTimeline(Position, Duration, force: true);
        IsPlayingChanged?.Invoke(this, playing);
    }

    private void OnMediaFailed(MediaPlayer sender, MediaPlayerFailedEventArgs args)
    {
        PlaybackError?.Invoke(this, $"Playback failed: {args.ErrorMessage}");
    }

    private void FlushListenedTime(bool persistSynchronously = false)
    {
        string? trackId;
        double total;
        lock (_statsLock)
        {
            trackId = _lastFlushedTrackId ?? CurrentTrack?.Id;
            if (string.IsNullOrEmpty(trackId)) return;

            total = _accumulatedListenedSec;
            if (_currentTrackStartedAt is not null)
            {
                total += (DateTimeOffset.UtcNow - _currentTrackStartedAt.Value).TotalSeconds;
            }
            _currentTrackStartedAt = null;
            _accumulatedListenedSec = 0;
        }

        if (total < 5) return;

        if (persistSynchronously)
        {
            _sync.QueuePlay(trackId, total);
            return;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                await _api.RecordPlayAsync(trackId, total).ConfigureAwait(false);
            }
            catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
            {
                _sync.QueuePlay(trackId, total);
            }
            catch
            {
                // Non-critical analytics error.
            }
        });
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        FlushListenedTime(persistSynchronously: true);
        DetachPlaybackList();
        _smtc.ButtonPressed -= OnSmtcButtonPressed;
        _smtc.PlaybackPositionChangeRequested -= OnSmtcPositionChangeRequested;
        _player.MediaFailed -= OnMediaFailed;
        _player.MediaOpened -= OnMediaOpened;
        _player.PlaybackSession.PlaybackStateChanged -= OnPlaybackStateChanged;
        _player.Dispose();
        _proxy.Dispose();
    }
}
