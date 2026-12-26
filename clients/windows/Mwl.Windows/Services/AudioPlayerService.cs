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
    private const int MaxConsecutiveFailures = 3;

    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly OfflineSyncService _sync;
    private readonly LoopbackStreamProxy _proxy;
    private readonly PlaybackQueueManager _queue = new();
    private readonly MediaPlayer _player;
    private readonly SystemMediaTransportControls _smtc;

    // Single lock guards _queue, _playbackList, _activeItem, and _nextPreloadedItem together to eliminate TOCTOU races.
    private readonly Lock _stateGate = new();
    private readonly Lock _statsLock = new();
    private readonly Lock _smtcLock = new();
    private readonly Lock _deviceGate = new();
    private readonly ConcurrentDictionary<MediaPlaybackItem, string> _itemTrackIds = new();

    private MediaPlaybackList? _playbackList;
    private MediaPlaybackItem? _activeItem;
    private MediaPlaybackItem? _nextPreloadedItem;
    private bool _suppressListChange;
    private volatile bool _queueExhausted;
    private bool _pauseAtEndOfTrack;
    private bool _gaplessPlayback = true;
    private volatile bool _enableSmtc = true;
    private volatile bool _lastTrackChangeWasUserInitiated;
    private long _deviceSelectionVersion;
    private long _sessionVersion;

    private DateTimeOffset? _currentTrackStartedAt;
    private DateTimeOffset? _currentTrackPlayedAt;
    private double _accumulatedListenedSec;
    private string? _activeStatsTrackId;
    private double _activeStatsDurationSec;
    private bool _activeStatsIsExternal;
    private string? _activeSourceContext;
    private string? _currentSourceContext;

    private int _consecutiveFailures;
    private string? _retriedTrackId;
    private DateTimeOffset _lastTimelineUpdate = DateTimeOffset.MinValue;
    private TimeSpan? _pendingInitialSeek;
    private volatile bool _disposed;

    public event EventHandler<TrackDto?>? TrackChanged;
    public event EventHandler<bool>? IsPlayingChanged;
    public event EventHandler? QueueChanged;
    public event EventHandler<string>? PlaybackError;
    public event EventHandler? AutoplayNeeded;
    public event EventHandler? SleepEndOfTrackTriggered;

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
        _smtc.IsStopEnabled = true;
        _smtc.IsNextEnabled = true;
        _smtc.IsPreviousEnabled = true;
        _smtc.ShuffleEnabled = false;
        _smtc.AutoRepeatMode = MediaPlaybackAutoRepeatMode.None;
        _smtc.ButtonPressed += OnSmtcButtonPressed;
        _smtc.PlaybackPositionChangeRequested += OnSmtcPositionChangeRequested;
        _smtc.ShuffleEnabledChangeRequested += OnSmtcShuffleChangeRequested;
        _smtc.AutoRepeatModeChangeRequested += OnSmtcRepeatChangeRequested;

        _player.MediaFailed += OnMediaFailed;
        _player.MediaOpened += OnMediaOpened;
        _player.PlaybackSession.PlaybackStateChanged += OnPlaybackStateChanged;
    }

    public TrackDto? CurrentTrack { get { lock (_stateGate) return _queue.CurrentTrack; } }
    public IReadOnlyList<TrackDto> Queue { get { lock (_stateGate) return _queue.Items.ToList(); } }
    public int CurrentIndex { get { lock (_stateGate) return _queue.CurrentIndex; } }
    public bool IsShuffleEnabled { get { lock (_stateGate) return _queue.IsShuffleEnabled; } }
    public QueueRepeatMode RepeatMode { get { lock (_stateGate) return _queue.RepeatMode; } }

    public bool AutoplayEnabled
    {
        get { lock (_stateGate) return _queue.AutoplayEnabled; }
        set { lock (_stateGate) _queue.AutoplayEnabled = value; }
    }

    public bool GaplessPlayback
    {
        get { lock (_stateGate) return _gaplessPlayback; }
        set
        {
            lock (_stateGate)
            {
                if (_gaplessPlayback == value) return;
                _gaplessPlayback = value;
                RefreshNextGaplessItemLocked();
            }
        }
    }

    public bool EnableSmtc
    {
        get => _enableSmtc;
        set
        {
            if (_disposed) return;
            TrackDto? track;
            bool shuffle;
            QueueRepeatMode repeat;
            lock (_stateGate)
            {
                track = _queue.CurrentTrack;
                shuffle = _queue.IsShuffleEnabled;
                repeat = _queue.RepeatMode;
            }
            lock (_smtcLock)
            {
                _enableSmtc = value;
                _smtc.IsEnabled = value;
                if (value)
                {
                    _smtc.PlaybackStatus = _player.PlaybackSession.PlaybackState switch
                    {
                        MediaPlaybackState.Playing => MediaPlaybackStatus.Playing,
                        MediaPlaybackState.Paused => MediaPlaybackStatus.Paused,
                        _ => MediaPlaybackStatus.Stopped,
                    };
                }
            }
            if (value)
            {
                SyncSmtcModes(shuffle, repeat);
                if (track is not null)
                {
                    UpdateSmtcMetadata(track);
                    UpdateSmtcTimeline(Position, Duration, force: true);
                }
            }
        }
    }

    public bool LastTrackChangeWasUserInitiated => _lastTrackChangeWasUserInitiated;

    public bool PauseAtEndOfTrack
    {
        get { lock (_stateGate) return _pauseAtEndOfTrack; }
        set
        {
            lock (_stateGate)
            {
                _pauseAtEndOfTrack = value;
                RefreshNextGaplessItemLocked();
            }
        }
    }

    public TimeSpan Position => _disposed ? TimeSpan.Zero : _player.PlaybackSession.Position;
    public TimeSpan Duration => _disposed ? TimeSpan.Zero : _player.PlaybackSession.NaturalDuration;
    public bool IsPlaying => !_disposed && _player.PlaybackSession.PlaybackState == MediaPlaybackState.Playing;
    public string? SelectedAudioDeviceId { get; private set; }

    public double Volume
    {
        get => _disposed ? 0.0 : _player.Volume;
        set
        {
            if (_disposed) return;
            _player.Volume = double.IsFinite(value) ? Math.Clamp(value, 0.0, 1.0) : _player.Volume;
        }
    }

    public long MaxAutoCacheBytes
    {
        get => _proxy.MaxAutoCacheBytes;
        set => _proxy.MaxAutoCacheBytes = value;
    }

    public void RestoreState(AppSettingsData settings)
    {
        Volume = settings.Volume;
        EnableSmtc = settings.EnableSmtc;
        TrackDto? restoredTrack;
        bool shuffle;
        QueueRepeatMode repeat;
        lock (_stateGate)
        {
            _queue.AutoplayEnabled = settings.AutoplayEnabled;
            _gaplessPlayback = settings.GaplessPlayback;
            if (settings.RestoreQueueOnLaunch)
            {
                _queue.RestoreSnapshot(new PlaybackQueueSnapshot(
                    settings.LastQueue,
                    settings.LastOriginalQueue.Count > 0 ? settings.LastOriginalQueue : settings.LastQueue,
                    settings.LastQueueIndex,
                    settings.IsShuffleEnabled,
                    settings.RepeatMode));
            }
            else
            {
                _queue.RestoreSnapshot(new PlaybackQueueSnapshot([], [], -1, settings.IsShuffleEnabled, settings.RepeatMode));
            }
            restoredTrack = _queue.CurrentTrack;
            shuffle = _queue.IsShuffleEnabled;
            repeat = _queue.RepeatMode;
            _lastTrackChangeWasUserInitiated = false;
        }
        SyncSmtcModes(shuffle, repeat);

        if (restoredTrack is not null)
        {
            _pendingInitialSeek = settings.LastPositionSec > 1 ? TimeSpan.FromSeconds(settings.LastPositionSec) : null;
            StartCurrentTrack(autoPlay: false, initialSeek: _pendingInitialSeek);
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void SaveState(AppSettingsData settings)
    {
        const int maxSaved = 200;
        PlaybackQueueSnapshot snapshot;
        lock (_stateGate)
        {
            snapshot = _queue.GetSnapshot();
        }
        settings.Volume = Volume;
        settings.IsShuffleEnabled = snapshot.IsShuffleEnabled;
        settings.RepeatMode = snapshot.RepeatMode;
        settings.AutoplayEnabled = AutoplayEnabled;
        settings.GaplessPlayback = GaplessPlayback;
        settings.EnableSmtc = EnableSmtc;

        if (snapshot.Queue.Count <= maxSaved)
        {
            settings.LastQueue = snapshot.Queue.ToList();
            settings.LastQueueIndex = snapshot.CurrentIndex >= 0 && snapshot.CurrentIndex < snapshot.Queue.Count
                ? snapshot.CurrentIndex
                : -1;
        }
        else if (snapshot.CurrentIndex >= 0 && snapshot.CurrentIndex < snapshot.Queue.Count)
        {
            var start = Math.Clamp(snapshot.CurrentIndex - (maxSaved / 2), 0, snapshot.Queue.Count - maxSaved);
            settings.LastQueue = snapshot.Queue.Skip(start).Take(maxSaved).ToList();
            settings.LastQueueIndex = snapshot.CurrentIndex - start;
        }
        else
        {
            settings.LastQueue = snapshot.Queue.Take(maxSaved).ToList();
            settings.LastQueueIndex = -1;
        }

        if (!snapshot.IsShuffleEnabled)
        {
            settings.LastOriginalQueue = settings.LastQueue.ToList();
        }
        else if (snapshot.OriginalOrder.Count <= maxSaved)
        {
            settings.LastOriginalQueue = snapshot.OriginalOrder.ToList();
        }
        else
        {
            var currentId = snapshot.CurrentIndex >= 0 && snapshot.CurrentIndex < snapshot.Queue.Count
                ? snapshot.Queue[snapshot.CurrentIndex].Id
                : null;
            var origIdx = currentId is null
                ? -1
                : snapshot.OriginalOrder.ToList().FindIndex(t => t.Id == currentId);
            var origStart = origIdx >= 0
                ? Math.Clamp(origIdx - (maxSaved / 2), 0, snapshot.OriginalOrder.Count - maxSaved)
                : 0;
            settings.LastOriginalQueue = snapshot.OriginalOrder.Skip(origStart).Take(maxSaved).ToList();
        }

        if (settings.LastQueueIndex >= 0)
        {
            var pos = Position;
            settings.LastPositionSec = pos > TimeSpan.Zero && double.IsFinite(pos.TotalSeconds) ? pos.TotalSeconds : 0;
        }
        else
        {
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
        catch { }
        return result;
    }

    public async Task SetAudioDeviceAsync(string? deviceId)
    {
        if (_disposed) return;
        var version = Interlocked.Increment(ref _deviceSelectionVersion);
        var normalized = string.IsNullOrWhiteSpace(deviceId) ? null : deviceId;
        SelectedAudioDeviceId = normalized;
        try
        {
            var device = normalized is null
                ? null
                : await DeviceInformation.CreateFromIdAsync(normalized).AsTask().ConfigureAwait(false);
            lock (_deviceGate)
            {
                if (_disposed || version != Interlocked.Read(ref _deviceSelectionVersion)) return;
                _player.AudioDevice = device;
            }
        }
        catch
        {
            lock (_deviceGate)
            {
                if (_disposed || version != Interlocked.Read(ref _deviceSelectionVersion)) return;
                SelectedAudioDeviceId = null;
                _player.AudioDevice = null;
            }
        }
    }

    public Task PlayTrackAsync(TrackDto track, IReadOnlyList<TrackDto>? queue = null, string? sourceContext = null)
    {
        FlushListenedTime(completed: false, skipped: true);
        _consecutiveFailures = 0;
        _retriedTrackId = null;
        _currentSourceContext = sourceContext;
        _lastTrackChangeWasUserInitiated = true;
        lock (_stateGate)
        {
            _queue.SelectTrack(track, queue);
        }
        StartCurrentTrack(autoPlay: true);
        QueueChanged?.Invoke(this, EventArgs.Empty);
        CheckAutoplayNeeded();
        return Task.CompletedTask;
    }

    public Task PlayQueueIndexAsync(int index)
    {
        FlushListenedTime(completed: false, skipped: true);
        _consecutiveFailures = 0;
        _retriedTrackId = null;
        _lastTrackChangeWasUserInitiated = true;
        TrackDto? selected;
        lock (_stateGate)
        {
            selected = _queue.SelectIndex(index);
        }
        if (selected is null) return Task.CompletedTask;
        StartCurrentTrack(autoPlay: true);
        QueueChanged?.Invoke(this, EventArgs.Empty);
        CheckAutoplayNeeded();
        return Task.CompletedTask;
    }

    public void PlayNextInQueue(TrackDto track)
    {
        bool wasEmpty;
        lock (_stateGate)
        {
            wasEmpty = _queue.Count == 0;
            _queue.PlayNext(track);
            if (!wasEmpty) RefreshNextGaplessItemLocked();
        }
        if (wasEmpty)
        {
            _lastTrackChangeWasUserInitiated = true;
            StartCurrentTrack(autoPlay: true);
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void AddToQueue(TrackDto track)
    {
        bool wasEmpty;
        lock (_stateGate)
        {
            wasEmpty = _queue.Count == 0;
            _queue.Enqueue(track);
            if (!wasEmpty) RefreshNextGaplessItemLocked();
        }
        if (wasEmpty)
        {
            _lastTrackChangeWasUserInitiated = true;
            StartCurrentTrack(autoPlay: true);
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void AppendAutoplayTracks(IEnumerable<TrackDto> tracks)
    {
        int added;
        lock (_stateGate)
        {
            added = _queue.AppendAutoplayTracks(tracks);
            if (added > 0) RefreshNextGaplessItemLocked();
        }
        if (added > 0) QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void RemoveFromQueue(int index)
    {
        bool removedCurrent;
        TrackDto? nextCurrent;
        lock (_stateGate)
        {
            removedCurrent = _queue.RemoveAt(index);
            nextCurrent = _queue.CurrentTrack;
            if (!removedCurrent) RefreshNextGaplessItemLocked();
        }

        if (removedCurrent)
        {
            FlushListenedTime(completed: false, skipped: true);
            if (nextCurrent is not null)
            {
                _lastTrackChangeWasUserInitiated = false;
                StartCurrentTrack(autoPlay: IsPlaying);
            }
            else
            {
                StopAndClear(suppressFlush: true);
                return;
            }
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void MoveQueueItem(int fromIndex, int toIndex)
    {
        lock (_stateGate)
        {
            _queue.Move(fromIndex, toIndex);
            RefreshNextGaplessItemLocked();
        }
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void ClearQueue() => StopAndClear(suppressFlush: false);

    public void SetShuffle(bool enabled)
    {
        QueueRepeatMode repeat;
        lock (_stateGate)
        {
            _queue.SetShuffle(enabled);
            repeat = _queue.RepeatMode;
            RefreshNextGaplessItemLocked();
        }
        SyncSmtcModes(enabled, repeat);
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public QueueRepeatMode CycleRepeatMode()
    {
        QueueRepeatMode mode;
        bool shuffle;
        lock (_stateGate)
        {
            mode = _queue.CycleRepeat();
            shuffle = _queue.IsShuffleEnabled;
            RefreshNextGaplessItemLocked();
        }
        SyncSmtcModes(shuffle, mode);
        QueueChanged?.Invoke(this, EventArgs.Empty);
        return mode;
    }

    public void SetRepeatMode(QueueRepeatMode mode)
    {
        bool shuffle;
        lock (_stateGate)
        {
            _queue.RepeatMode = mode;
            shuffle = _queue.IsShuffleEnabled;
            RefreshNextGaplessItemLocked();
        }
        SyncSmtcModes(shuffle, mode);
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void SyncTrackMetadata(TrackDto updated)
    {
        bool isCurrent;
        lock (_stateGate)
        {
            _queue.SyncTrackMetadata(updated);
            isCurrent = _queue.CurrentTrack?.Id == updated.Id;
        }
        if (isCurrent) UpdateSmtcMetadata(updated);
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
            bool needsRestart;
            lock (_stateGate) needsRestart = _playbackList is null || _queueExhausted;
            if (needsRestart)
            {
                _lastTrackChangeWasUserInitiated = true;
                StartCurrentTrack(autoPlay: true);
            }
            else _player.Play();
        }
    }

    public void Pause()
    {
        if (!_disposed && IsPlaying) _player.Pause();
    }

    public void StopAndClear(bool suppressFlush = false)
    {
        if (!suppressFlush)
        {
            // Capture the OLD sessionVersion inside FlushListenedTime BEFORE incrementing on sign-out/reset.
            FlushListenedTime(completed: false, skipped: false);
        }
        else
        {
            // Sign-out / session expiration: increment session version FIRST and drop pending play stats cleanly.
            Interlocked.Increment(ref _sessionVersion);
            lock (_statsLock)
            {
                _currentTrackStartedAt = null;
                _currentTrackPlayedAt = null;
                _accumulatedListenedSec = 0;
                _activeStatsTrackId = null;
            }
        }

        if (!suppressFlush) Interlocked.Increment(ref _sessionVersion);

        lock (_stateGate)
        {
            DetachPlaybackListLocked();
            _queue.Clear();
            _proxy.ClearTrackRegistry();
            _pauseAtEndOfTrack = false;
        }
        _pendingInitialSeek = null;
        _queueExhausted = false;
        _lastTrackChangeWasUserInitiated = false;
        _consecutiveFailures = 0;
        _retriedTrackId = null;
        if (!_disposed)
        {
            _player.Pause();
            _player.Source = null;
            lock (_smtcLock) _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
        }
        TrackChanged?.Invoke(this, null);
        IsPlayingChanged?.Invoke(this, false);
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    public void Seek(TimeSpan position)
    {
        if (_disposed) return;
        var dur = Duration;
        if (dur <= TimeSpan.Zero || double.IsNaN(dur.TotalSeconds) || double.IsInfinity(dur.TotalSeconds)) return;
        var clamped = TimeSpan.FromMilliseconds(Math.Clamp(position.TotalMilliseconds, 0, dur.TotalMilliseconds));
        _player.PlaybackSession.Position = clamped;
        UpdateSmtcTimeline(clamped, dur, force: true);
    }

    public Task NextAsync()
    {
        TrackDto? next;
        lock (_stateGate)
        {
            if (_queue.Count == 0) return Task.CompletedTask;
            next = _queue.MoveNext(forAutoAdvance: false);
        }
        FlushListenedTime(completed: false, skipped: true);
        _consecutiveFailures = 0;
        _retriedTrackId = null;
        if (next is not null)
        {
            _lastTrackChangeWasUserInitiated = true;
            StartCurrentTrack(autoPlay: true);
            QueueChanged?.Invoke(this, EventArgs.Empty);
            CheckAutoplayNeeded();
        }
        else
        {
            _queueExhausted = true;
            _player.Pause();
            lock (_smtcLock) _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
            IsPlayingChanged?.Invoke(this, false);
            CheckAutoplayNeeded();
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
        TrackDto? prev;
        bool restarted;
        lock (_stateGate)
        {
            prev = _queue.MovePrevious(out restarted);
        }
        if (restarted)
        {
            Seek(TimeSpan.Zero);
            return Task.CompletedTask;
        }
        if (prev is not null)
        {
            FlushListenedTime(completed: false, skipped: true);
            _consecutiveFailures = 0;
            _retriedTrackId = null;
            _lastTrackChangeWasUserInitiated = true;
            StartCurrentTrack(autoPlay: true);
            QueueChanged?.Invoke(this, EventArgs.Empty);
        }
        return Task.CompletedTask;
    }

    private void CheckAutoplayNeeded()
    {
        bool needed;
        lock (_stateGate) needed = _queue.ShouldFetchAutoplay(remainingThreshold: 2);
        if (needed) AutoplayNeeded?.Invoke(this, EventArgs.Empty);
    }

    public void UpdateSmtcThumbnail(string? localPath)
    {
        var trackId = CurrentTrack?.Id;
        if (_disposed || !_enableSmtc || trackId is null) return;
        _ = UpdateSmtcThumbnailAsync(trackId, localPath);
    }

    private async Task UpdateSmtcThumbnailAsync(string trackId, string? localPath)
    {
        if (_disposed || !_enableSmtc) return;
        try
        {
            RandomAccessStreamReference? thumb = null;
            if (!string.IsNullOrEmpty(localPath) && File.Exists(localPath))
            {
                var file = await StorageFile.GetFileFromPathAsync(localPath).AsTask().ConfigureAwait(false);
                if (_disposed || !_enableSmtc || CurrentTrack?.Id != trackId) return;
                thumb = RandomAccessStreamReference.CreateFromFile(file);
            }
            if (_disposed || !_enableSmtc || CurrentTrack?.Id != trackId) return;
            lock (_smtcLock)
            {
                if (_disposed || !_enableSmtc || CurrentTrack?.Id != trackId) return;
                var updater = _smtc.DisplayUpdater;
                updater.Thumbnail = thumb;
                updater.Update();
            }
        }
        catch { }
    }

    public void UpdateSmtcTimeline(TimeSpan position, TimeSpan duration, bool force = false)
    {
        if (_disposed || !_enableSmtc || duration <= TimeSpan.Zero || !double.IsFinite(duration.TotalSeconds)) return;
        lock (_smtcLock)
        {
            if (_disposed || !_enableSmtc) return;
            var now = DateTimeOffset.UtcNow;
            if (!force && now - _lastTimelineUpdate < TimeSpan.FromMilliseconds(950)) return;
            _lastTimelineUpdate = now;
            try
            {
                _smtc.UpdateTimelineProperties(new SystemMediaTransportControlsTimelineProperties
                {
                    StartTime = TimeSpan.Zero,
                    MinSeekTime = TimeSpan.Zero,
                    EndTime = duration,
                    MaxSeekTime = duration,
                    Position = TimeSpan.FromMilliseconds(Math.Clamp(position.TotalMilliseconds, 0, duration.TotalMilliseconds)),
                });
            }
            catch { }
        }
    }

    private void SyncSmtcModes(bool shuffle, QueueRepeatMode repeat)
    {
        if (_disposed || !_enableSmtc) return;
        lock (_smtcLock)
        {
            if (_disposed || !_enableSmtc) return;
            _smtc.ShuffleEnabled = shuffle;
            _smtc.AutoRepeatMode = repeat switch
            {
                QueueRepeatMode.One => MediaPlaybackAutoRepeatMode.Track,
                QueueRepeatMode.All => MediaPlaybackAutoRepeatMode.List,
                _ => MediaPlaybackAutoRepeatMode.None,
            };
        }
    }

    private void StartCurrentTrack(bool autoPlay, TimeSpan? initialSeek = null)
    {
        TrackDto? track;
        lock (_stateGate) track = _queue.CurrentTrack;
        if (track is null || _disposed) return;

        _pendingInitialSeek = initialSeek;
        _queueExhausted = false;

        lock (_statsLock)
        {
            // Do NOT start _currentTrackStartedAt until PlaybackState actually transitions to Playing.
            _currentTrackStartedAt = null;
            _currentTrackPlayedAt = null;
            _accumulatedListenedSec = 0;
            _activeStatsTrackId = track.Id;
            _activeStatsDurationSec = track.DurationSec;
            _activeStatsIsExternal = track.IsExternal;
            _activeSourceContext = _currentSourceContext;
        }

        TrackChanged?.Invoke(this, track);
        UpdateSmtcMetadata(track);

        try
        {
            var list = new MediaPlaybackList
            {
                AutoRepeatEnabled = false,
                MaxPlayedItemsToKeepOpen = 1,
            };

            MediaPlaybackItem currentItem;
            lock (_stateGate)
            {
                currentItem = CreatePlaybackItem(track);
                list.Items.Add(currentItem);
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

            lock (_stateGate)
            {
                _suppressListChange = false;
                RefreshNextGaplessItemLocked();
            }

            if (autoPlay) _player.Play();
        }
        catch (Exception ex)
        {
            HandlePlaybackFailure(track, ex.Message);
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

    private void OnPlaybackListCurrentItemChanged(MediaPlaybackList sender, CurrentMediaPlaybackItemChangedEventArgs args)
    {
        if (_disposed) return;
        bool queueExhausted = false;
        bool endOfTrackPause = false;
        bool shouldFlushBeforeAdvance = false;
        bool restartWithoutGapless = false;
        TrackDto? newTrack = null;
        MediaPlaybackItem? itemToDispose = null;

        lock (_stateGate)
        {
            if (_disposed || _suppressListChange || sender != _playbackList) return;
            var next = args.NewItem;
            if (next is null)
            {
                if (args.Reason == MediaPlaybackItemChangedReason.EndOfStream)
                {
                    if (_pauseAtEndOfTrack)
                    {
                        _pauseAtEndOfTrack = false;
                        endOfTrackPause = true;
                        queueExhausted = true;
                    }
                    else if (!_gaplessPlayback)
                    {
                        var upcoming = _queue.MoveNext(forAutoAdvance: true);
                        if (upcoming is not null)
                        {
                            shouldFlushBeforeAdvance = true;
                            newTrack = upcoming;
                            restartWithoutGapless = true;
                        }
                        else
                        {
                            queueExhausted = true;
                        }
                    }
                    else
                    {
                        queueExhausted = true;
                    }
                }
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

                if (previous is not null && sender.Items.Contains(previous))
                {
                    sender.Items.Remove(previous);
                    _itemTrackIds.TryRemove(previous, out _);
                    itemToDispose = previous;
                }

                shouldFlushBeforeAdvance = true;
                newTrack = _queue.MoveNext(forAutoAdvance: true);
                if (newTrack is not null)
                {
                    RefreshNextGaplessItemLocked();
                }
            }
            else
            {
                return;
            }
        }

        // Flush previous track stats as completed BEFORE switching active stats tracking to newTrack.
        if (shouldFlushBeforeAdvance)
        {
            FlushListenedTime(completed: true, skipped: false);
            _consecutiveFailures = 0;
            _retriedTrackId = null;
            _lastTrackChangeWasUserInitiated = false;
            if (newTrack is not null && !restartWithoutGapless)
            {
                lock (_statsLock)
                {
                    _currentTrackStartedAt = DateTimeOffset.UtcNow;
                    _currentTrackPlayedAt = DateTimeOffset.UtcNow;
                    _accumulatedListenedSec = 0;
                    _activeStatsTrackId = newTrack.Id;
                    _activeStatsDurationSec = newTrack.DurationSec;
                    _activeStatsIsExternal = newTrack.IsExternal;
                    _activeSourceContext = _currentSourceContext;
                }
            }
        }

        // Defer native WinRT source disposal briefly to avoid disposing a source still tearing down inside WinRT.
        if (itemToDispose is not null)
        {
            var captured = itemToDispose;
            _ = Task.Delay(1000).ContinueWith(_ =>
            {
                try { captured.Source?.Dispose(); } catch { }
            }, TaskScheduler.Default);
        }

        if (_disposed) return;
        if (restartWithoutGapless && newTrack is not null)
        {
            StartCurrentTrack(autoPlay: true);
            QueueChanged?.Invoke(this, EventArgs.Empty);
            CheckAutoplayNeeded();
        }
        else if (newTrack is not null)
        {
            TrackChanged?.Invoke(this, newTrack);
            UpdateSmtcMetadata(newTrack);
            QueueChanged?.Invoke(this, EventArgs.Empty);
            CheckAutoplayNeeded();
        }
        else if (queueExhausted)
        {
            _queueExhausted = true;
            FlushListenedTime(completed: true, skipped: false);
            lock (_smtcLock) _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
            IsPlayingChanged?.Invoke(this, false);
            if (endOfTrackPause)
            {
                SleepEndOfTrackTriggered?.Invoke(this, EventArgs.Empty);
            }
            else
            {
                CheckAutoplayNeeded();
            }
        }
    }

    private void RefreshNextGaplessItemLocked()
    {
        if (_playbackList is null || _activeItem is null) return;

        var nextTrack = (_pauseAtEndOfTrack || !_gaplessPlayback) ? null : _queue.PeekNext(forAutoAdvance: true);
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
            _ = Task.Delay(500).ContinueWith(_ =>
            {
                try { old.Source?.Dispose(); } catch { }
            }, TaskScheduler.Default);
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
        if (_disposed) return;
        StopListeningTimer();
        var track = CurrentTrack;
        HandlePlaybackFailure(track, $"Playback failed: {args.Error.ErrorCode}");
    }

    private void OnMediaFailed(MediaPlayer sender, MediaPlayerFailedEventArgs args)
    {
        if (_disposed) return;
        StopListeningTimer();
        HandlePlaybackFailure(CurrentTrack, $"Playback failed: {args.ErrorMessage}");
    }

    private void HandlePlaybackFailure(TrackDto? track, string message)
    {
        if (_disposed) return;

        // One retry on the same track before auto-skipping up to MaxConsecutiveFailures.
        if (track is not null && _retriedTrackId != track.Id)
        {
            _retriedTrackId = track.Id;
            _ = Task.Run(async () =>
            {
                await Task.Delay(450).ConfigureAwait(false);
                if (_disposed || CurrentTrack?.Id != track.Id) return;
                StartCurrentTrack(autoPlay: true);
            });
            return;
        }

        _consecutiveFailures++;
        if (_consecutiveFailures < MaxConsecutiveFailures)
        {
            TrackDto? next;
            lock (_stateGate) next = _queue.MoveNext(forAutoAdvance: true);
            if (next is not null)
            {
                PlaybackError?.Invoke(this, $"{message} — skipping to next track.");
                _retriedTrackId = null;
                _lastTrackChangeWasUserInitiated = false;
                StartCurrentTrack(autoPlay: true);
                QueueChanged?.Invoke(this, EventArgs.Empty);
                return;
            }
        }

        _consecutiveFailures = 0;
        lock (_smtcLock)
        {
            if (!_disposed) _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
        }
        IsPlayingChanged?.Invoke(this, false);
        PlaybackError?.Invoke(this, message);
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
        if (_disposed || !_enableSmtc) return;
        try
        {
            lock (_smtcLock)
            {
                if (_disposed || !_enableSmtc) return;
                var updater = _smtc.DisplayUpdater;
                updater.Type = MediaPlaybackType.Music;
                updater.MusicProperties.Title = track.Title;
                updater.MusicProperties.Artist = track.ArtistName;
                updater.MusicProperties.AlbumTitle = track.AlbumTitle;
                updater.Thumbnail = null;
                updater.Update();
            }

            if (!track.IsExternal)
            {
                var coverPath = _cache.GetCachedCoverPath(track.CoverHash, "thumb");
                if (coverPath is not null) _ = UpdateSmtcThumbnailAsync(track.Id, coverPath);
            }
        }
        catch { }
    }

    private void OnSmtcButtonPressed(SystemMediaTransportControls sender, SystemMediaTransportControlsButtonPressedEventArgs args)
    {
        if (_disposed || !_enableSmtc) return;
        switch (args.Button)
        {
            case SystemMediaTransportControlsButton.Play:
                if (_playbackList is null || _queueExhausted) StartCurrentTrack(autoPlay: true);
                else _player.Play();
                break;
            case SystemMediaTransportControlsButton.Pause:
                _player.Pause();
                break;
            case SystemMediaTransportControlsButton.Stop:
                StopAndClear(suppressFlush: false);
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
        if (!_disposed && _enableSmtc) Seek(args.RequestedPlaybackPosition);
    }

    private void OnSmtcShuffleChangeRequested(SystemMediaTransportControls sender, ShuffleEnabledChangeRequestedEventArgs args)
    {
        if (!_disposed && _enableSmtc) SetShuffle(args.RequestedShuffleEnabled);
    }

    private void OnSmtcRepeatChangeRequested(SystemMediaTransportControls sender, AutoRepeatModeChangeRequestedEventArgs args)
    {
        if (_disposed || !_enableSmtc) return;
        var mode = args.RequestedAutoRepeatMode switch
        {
            MediaPlaybackAutoRepeatMode.Track => QueueRepeatMode.One,
            MediaPlaybackAutoRepeatMode.List => QueueRepeatMode.All,
            _ => QueueRepeatMode.Off,
        };
        SetRepeatMode(mode);
    }

    private void OnMediaOpened(MediaPlayer sender, object args)
    {
        if (_disposed) return;
        var pending = _pendingInitialSeek;
        _pendingInitialSeek = null;
        var dur = Duration;
        if (pending.HasValue && pending.Value > TimeSpan.Zero)
        {
            Seek(pending.Value);
            UpdateSmtcTimeline(pending.Value, dur, force: true);
            return;
        }
        UpdateSmtcTimeline(Position, dur, force: true);
    }

    private void OnPlaybackStateChanged(MediaPlaybackSession sender, object args)
    {
        if (_disposed) return;
        var state = sender.PlaybackState;
        var playing = state == MediaPlaybackState.Playing;
        if (playing)
        {
            _queueExhausted = false;
            lock (_smtcLock)
            {
                if (!_disposed) _smtc.PlaybackStatus = MediaPlaybackStatus.Playing;
            }
            lock (_statsLock)
            {
                var now = DateTimeOffset.UtcNow;
                _currentTrackStartedAt ??= now;
                _currentTrackPlayedAt ??= now;
            }
        }
        else
        {
            StopListeningTimer();
            lock (_smtcLock)
            {
                if (!_disposed)
                {
                    _smtc.PlaybackStatus = state == MediaPlaybackState.Paused
                        ? MediaPlaybackStatus.Paused
                        : MediaPlaybackStatus.Stopped;
                }
            }
        }
        UpdateSmtcTimeline(Position, Duration, force: true);
        IsPlayingChanged?.Invoke(this, playing);
    }

    private void StopListeningTimer()
    {
        lock (_statsLock)
        {
            if (_currentTrackStartedAt is not null)
            {
                _accumulatedListenedSec += (DateTimeOffset.UtcNow - _currentTrackStartedAt.Value).TotalSeconds;
                _currentTrackStartedAt = null;
            }
        }
    }

    private void FlushListenedTime(bool completed, bool skipped, bool persistSynchronously = false)
    {
        string? trackId;
        double total;
        double durationSec;
        bool isExternal;
        string? sourceContext;
        DateTimeOffset? playedAt;
        lock (_statsLock)
        {
            trackId = _activeStatsTrackId;
            if (string.IsNullOrEmpty(trackId)) return;

            total = _accumulatedListenedSec;
            if (_currentTrackStartedAt is not null)
            {
                total += (DateTimeOffset.UtcNow - _currentTrackStartedAt.Value).TotalSeconds;
            }
            durationSec = _activeStatsDurationSec;
            isExternal = _activeStatsIsExternal;
            sourceContext = _activeSourceContext;
            playedAt = _currentTrackPlayedAt;

            _currentTrackStartedAt = null;
            _currentTrackPlayedAt = null;
            _accumulatedListenedSec = 0;
            _activeStatsTrackId = null;
        }

        // Skip external tracks for local DB play events unless server accepts them; never spam zero plays.
        if (isExternal || total < 3) return;

        var isCompleted = completed || (durationSec > 0 && total >= Math.Min(durationSec * 0.8, Math.Max(30, durationSec - 10)));
        var isSkipped = skipped && !isCompleted && total < 30;
        var sessionVersion = Interlocked.Read(ref _sessionVersion);

        if (persistSynchronously)
        {
            _sync.QueuePlay(trackId, total, playedAt: playedAt);
            return;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                if (sessionVersion != Interlocked.Read(ref _sessionVersion)) return;
                await _api.ReportPlayEventAsync(
                    trackId,
                    listenedSec: total,
                    durationPlayedSec: total,
                    completed: isCompleted,
                    skipped: isSkipped,
                    sourceContext: sourceContext,
                    playedAt: playedAt).ConfigureAwait(false);
            }
            catch (MwlApiException ex) when (ex.StatusCode == 404)
            {
                // Backwards compatibility with older servers missing /api/v1/user/play-events.
                try
                {
                    if (sessionVersion != Interlocked.Read(ref _sessionVersion)) return;
                    await _api.RecordPlayAsync(trackId, total, playedAt: playedAt).ConfigureAwait(false);
                }
                catch { }
            }
            catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
            {
                if (sessionVersion != Interlocked.Read(ref _sessionVersion)) return;
                _sync.QueuePlay(trackId, total, playedAt: playedAt);
            }
            catch { }
        });
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        FlushListenedTime(completed: false, skipped: false, persistSynchronously: true);
        lock (_stateGate) DetachPlaybackListLocked();
        _smtc.ButtonPressed -= OnSmtcButtonPressed;
        _smtc.PlaybackPositionChangeRequested -= OnSmtcPositionChangeRequested;
        _smtc.ShuffleEnabledChangeRequested -= OnSmtcShuffleChangeRequested;
        _smtc.AutoRepeatModeChangeRequested -= OnSmtcRepeatChangeRequested;
        _player.MediaFailed -= OnMediaFailed;
        _player.MediaOpened -= OnMediaOpened;
        _player.PlaybackSession.PlaybackStateChanged -= OnPlaybackStateChanged;
        lock (_deviceGate)
        {
            _player.Dispose();
        }
        _proxy.Dispose();
    }
}
