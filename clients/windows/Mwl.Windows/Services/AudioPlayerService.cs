using Mwl.Core.Api;
using Mwl.Core.Cache;
using Mwl.Core.Models;
using Windows.Media;
using Windows.Media.Core;
using Windows.Media.Playback;
using Windows.Storage;

namespace Mwl.Windows.Services;

public sealed class AudioPlayerService : IDisposable
{
    public const long DefaultMaxAutoCacheBytes = 2L * 1024 * 1024 * 1024; // 2 GB

    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly MediaPlayer _player;
    private readonly SystemMediaTransportControls _smtc;

    private List<TrackDto> _queue = [];
    private int _queueIndex = -1;
    private long _playRequestId;
    private CancellationTokenSource? _loadCts;
    private DateTimeOffset? _currentTrackStartedAt;
    private double _accumulatedListenedSec;
    private long _maxAutoCacheBytes = DefaultMaxAutoCacheBytes;

    public event EventHandler<TrackDto?>? TrackChanged;
    public event EventHandler<bool>? IsPlayingChanged;
    public event EventHandler<string>? PlaybackError;

    public AudioPlayerService(MwlApiClient api, OfflineCacheStore cache)
    {
        _api = api;
        _cache = cache;

        _player = new MediaPlayer
        {
            AutoPlay = true,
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

        _player.MediaEnded += OnMediaEnded;
        _player.MediaFailed += OnMediaFailed;
        _player.PlaybackSession.PlaybackStateChanged += OnPlaybackStateChanged;
    }

    public TrackDto? CurrentTrack => _queueIndex >= 0 && _queueIndex < _queue.Count ? _queue[_queueIndex] : null;
    public TimeSpan Position => _player.PlaybackSession.Position;
    public TimeSpan Duration => _player.PlaybackSession.NaturalDuration;
    public bool IsPlaying => _player.PlaybackSession.PlaybackState == MediaPlaybackState.Playing;
    public double Volume
    {
        get => _player.Volume;
        set => _player.Volume = double.IsFinite(value) ? Math.Clamp(value, 0.0, 1.0) : _player.Volume;
    }

    public long MaxAutoCacheBytes
    {
        get => _maxAutoCacheBytes;
        set => _maxAutoCacheBytes = Math.Max(100L * 1024 * 1024, value);
    }

    public void SetQueue(IReadOnlyList<TrackDto> tracks)
    {
        _queue = tracks.ToList();
        if (_queue.Count == 0) _queueIndex = -1;
    }

    public async Task PlayTrackAsync(TrackDto track, IReadOnlyList<TrackDto>? queue = null)
    {
        if (queue is not null)
        {
            _queue = queue.ToList();
        }
        var idx = _queue.FindIndex(t => t.Id == track.Id);
        if (idx < 0)
        {
            _queue.Add(track);
            idx = _queue.Count - 1;
        }
        _queueIndex = idx;

        FlushListenedTime();
        await LoadAndPlayCurrentAsync().ConfigureAwait(false);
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
            _player.Play();
        }
    }

    public void StopAndClear()
    {
        FlushListenedTime();
        _loadCts?.Cancel();
        _player.Pause();
        _player.Source = null;
        _queue.Clear();
        _queueIndex = -1;
        _smtc.PlaybackStatus = MediaPlaybackStatus.Stopped;
        TrackChanged?.Invoke(this, null);
        IsPlayingChanged?.Invoke(this, false);
    }

    public void Seek(TimeSpan position)
    {
        var dur = Duration;
        if (dur <= TimeSpan.Zero || double.IsNaN(dur.TotalSeconds) || double.IsInfinity(dur.TotalSeconds))
        {
            return;
        }
        var clampedMs = Math.Clamp(position.TotalMilliseconds, 0, dur.TotalMilliseconds);
        _player.PlaybackSession.Position = TimeSpan.FromMilliseconds(clampedMs);
    }

    public async Task NextAsync()
    {
        if (_queue.Count == 0) return;
        FlushListenedTime();
        _queueIndex = (_queueIndex + 1) % _queue.Count;
        await LoadAndPlayCurrentAsync().ConfigureAwait(false);
    }

    public async Task PreviousAsync()
    {
        if (_queue.Count == 0) return;
        if (Position > TimeSpan.FromSeconds(3))
        {
            Seek(TimeSpan.Zero);
            return;
        }
        FlushListenedTime();
        _queueIndex = (_queueIndex - 1 + _queue.Count) % _queue.Count;
        await LoadAndPlayCurrentAsync().ConfigureAwait(false);
    }

    private async Task LoadAndPlayCurrentAsync()
    {
        var track = CurrentTrack;
        if (track is null) return;

        var requestId = Interlocked.Increment(ref _playRequestId);
        _loadCts?.Cancel();
        _loadCts?.Dispose();
        _loadCts = new CancellationTokenSource();
        var ct = _loadCts.Token;

        TrackChanged?.Invoke(this, track);
        UpdateSmtcMetadata(track);

        try
        {
            // Stream via authenticated offline cache download so Windows MediaPlayer never needs raw Bearer headers.
            var cached = _cache.GetValidTrack(track.Id, track.ContentEtag);
            if (cached is null)
            {
                cached = await _cache.DownloadTrackAsync(
                    _api.HttpClient,
                    _api.GetStreamUri(track.Id),
                    track,
                    isPinned: false,
                    _maxAutoCacheBytes,
                    ct).ConfigureAwait(false);
            }

            if (requestId != Interlocked.Read(ref _playRequestId) || ct.IsCancellationRequested)
            {
                return;
            }

            var storageFile = await StorageFile.GetFileFromPathAsync(cached.LocalFilePath).AsTask(ct).ConfigureAwait(false);
            if (requestId != Interlocked.Read(ref _playRequestId) || ct.IsCancellationRequested)
            {
                return;
            }

            _player.Source = MediaSource.CreateFromStorageFile(storageFile);
            _player.Play();
            _currentTrackStartedAt = DateTimeOffset.UtcNow;
            _accumulatedListenedSec = 0;
        }
        catch (OperationCanceledException)
        {
            // Superseded by a newer track selection.
        }
        catch (Exception ex)
        {
            if (requestId == Interlocked.Read(ref _playRequestId))
            {
                PlaybackError?.Invoke(this, $"Could not play \"{track.Title}\": {ex.Message}");
            }
        }
    }

    private void UpdateSmtcMetadata(TrackDto track)
    {
        var updater = _smtc.DisplayUpdater;
        updater.Type = MediaPlaybackType.Music;
        updater.MusicProperties.Title = track.Title;
        updater.MusicProperties.Artist = track.ArtistName;
        updater.MusicProperties.AlbumTitle = track.AlbumTitle;
        updater.Update();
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

    private void OnPlaybackStateChanged(MediaPlaybackSession sender, object args)
    {
        var playing = sender.PlaybackState == MediaPlaybackState.Playing;
        if (playing)
        {
            _smtc.PlaybackStatus = MediaPlaybackStatus.Playing;
            _currentTrackStartedAt ??= DateTimeOffset.UtcNow;
        }
        else
        {
            if (_currentTrackStartedAt is not null)
            {
                _accumulatedListenedSec += (DateTimeOffset.UtcNow - _currentTrackStartedAt.Value).TotalSeconds;
                _currentTrackStartedAt = null;
            }
            _smtc.PlaybackStatus = sender.PlaybackState == MediaPlaybackState.Paused
                ? MediaPlaybackStatus.Paused
                : MediaPlaybackStatus.Stopped;
        }
        IsPlayingChanged?.Invoke(this, playing);
    }

    private void OnMediaEnded(MediaPlayer sender, object args)
    {
        _ = NextAsync();
    }

    private void OnMediaFailed(MediaPlayer sender, MediaPlayerFailedEventArgs args)
    {
        PlaybackError?.Invoke(this, $"Playback failed: {args.ErrorMessage}");
    }

    private void FlushListenedTime()
    {
        var track = CurrentTrack;
        if (track is null) return;

        var total = _accumulatedListenedSec;
        if (_currentTrackStartedAt is not null)
        {
            total += (DateTimeOffset.UtcNow - _currentTrackStartedAt.Value).TotalSeconds;
        }
        _currentTrackStartedAt = null;
        _accumulatedListenedSec = 0;

        if (total >= 5)
        {
            var trackId = track.Id;
            _ = Task.Run(async () =>
            {
                try
                {
                    await _api.RecordPlayAsync(trackId, total).ConfigureAwait(false);
                }
                catch
                {
                    // Non-critical analytics event; ignore transient network errors.
                }
            });
        }
    }

    public void Dispose()
    {
        FlushListenedTime();
        _loadCts?.Cancel();
        _loadCts?.Dispose();
        _smtc.ButtonPressed -= OnSmtcButtonPressed;
        _player.MediaEnded -= OnMediaEnded;
        _player.MediaFailed -= OnMediaFailed;
        _player.PlaybackSession.PlaybackStateChanged -= OnPlaybackStateChanged;
        _player.Dispose();
    }
}
