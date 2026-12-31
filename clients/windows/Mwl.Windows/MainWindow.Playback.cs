using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Mwl.Core.Api;
using Mwl.Core.Lyrics;
using Mwl.Core.Media;
using Mwl.Core.Models;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private Slider? _seekingSlider;
    private bool _isUserSeeking => _seekingSlider is not null;
    private bool _isUpdatingSeek;
    private bool _isUpdatingVolume;
    private bool _fsPointerInside;
    private bool _fsComboOpen;
    private double _lastNonZeroVolume = 0.5;
    private string? _lastAnimatedTrackId;
    private long _trackChangeVersion;
    private long _lyricsVersion;
    private bool _isFetchingAutoplay;

    private readonly Dictionary<FrameworkElement, Storyboard> _activeStoryboards = [];

    private ParsedLyrics _parsedLyrics = new(false, []);
    private int _activeLyricIdx = -1;
    private bool _showLyricsTranslation;
    private bool _isTranslatingLyrics;
    private long _translateOpVersion;
    private bool _showLyricsRomanization;
    private bool _isRomanizingLyrics;
    private long _romanizeOpVersion;
    private string? _lyricsTrackId;
    private string? _lyricsRawText;
    private CancellationTokenSource? _lyricsCts;
    private DateTimeOffset _manualScrollUntil = DateTimeOffset.MinValue;
    private bool _pendingFsLyricScroll;
    private EventHandler<object>? _fsLayoutUpdatedHandler;

    private TimeSpan? _sleepRemaining;
    private bool _sleepEndOfTrack;

    // ==================== TRACK CHANGE & ANIMATIONS ====================

    private async void OnPlayerTrackChanged(TrackDto? track)
    {
        var version = Interlocked.Increment(ref _trackChangeVersion);

        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col)
            {
                var current = track is not null && row.Id == track.Id;
                row.IsCurrent = current;
                row.IsPlaying = current && _player.IsPlaying;
            }
        }

        if (track is null)
        {
            StopStoryboard(BarTrackInfoPanel);
            StopStoryboard(FsTrackInfoPanel);
            StopStoryboard(BarCoverImage);
            StopStoryboard(FsCoverImage);
            ResetTranslateAndOpacity(BarTrackInfoPanel);
            ResetTranslateAndOpacity(FsTrackInfoPanel);
            BarCoverImage.Opacity = 1.0;
            FsCoverImage.Opacity = 1.0;

            NowPlayingTitle.Text = Loc.Get("NothingPlaying");
            NowPlayingArtist.Text = Loc.Get("SelectTrack");
            MiniTitleText.Text = Loc.Get("NothingPlaying");
            MiniArtistText.Text = Loc.Get("SelectTrack");
            BarQualityBadge.Visibility = Visibility.Collapsed;
            FsQualityBadge.Visibility = Visibility.Collapsed;
            FsTitleText.Text = string.Empty;
            FsArtistText.Text = string.Empty;
            FsAlbumText.Text = string.Empty;
            BarCoverImage.Source = null;
            FsCoverImage.Source = null;
            MiniCoverImage.Source = null;
            BarNoCoverIcon.Visibility = Visibility.Visible;
            FsNoCoverIcon.Visibility = Visibility.Visible;
            MiniNoCoverIcon.Visibility = Visibility.Visible;
            ApplyFullscreenPalette(CoverColorExtractor.Default);
            CancelAndDispose(ref _lyricsCts);
            _lyricLines.Clear();
            _parsedLyrics = new ParsedLyrics(false, []);
            _lyricsTrackId = null;
            _lyricsRawText = null;
            _activeLyricIdx = -1;
            _showLyricsTranslation = false;
            _showLyricsRomanization = false;
            FsTranslateButton.IsEnabled = false;
            FsRomanizeButton.IsEnabled = false;
            FsTranslateButton.Content = Loc.Get("Translate");
            FsRomanizeButton.Content = Loc.Get("Romanize");
            FsLyricsEmptyText.Text = Loc.Get("SelectTrack");
            SideLyricsEmptyText.Text = Loc.Get("SelectTrack");
            FsLyricsEmptyText.Visibility = Visibility.Visible;
            SideLyricsEmptyText.Visibility = Visibility.Visible;
            _lastAnimatedTrackId = null;
            _tray.UpdateTooltip("MWL Music");
            _ = UpdateRightNowPlayingAsync(null);
            return;
        }

        var trackSwitched = !string.Equals(_lastAnimatedTrackId, track.Id, StringComparison.Ordinal);
        _lastAnimatedTrackId = track.Id;

        RecordRecentlyPlayedLocal(track);

        NowPlayingTitle.Text = track.Title;
        NowPlayingArtist.Text = track.ArtistName;
        MiniTitleText.Text = track.Title;
        MiniArtistText.Text = track.ArtistName;

        var quality = AudioQualityFormatter.FormatFullBadge(track);
        BarQualityText.Text = AudioQualityFormatter.FormatCompactBadge(track);
        ToolTipService.SetToolTip(BarQualityBadge, quality);
        FsQualityText.Text = quality;
        RefreshCurrentQualityBadges();

        UpdateCurrentLikeIcons(track.IsLiked);

        FsTitleText.Text = track.Title;
        FsArtistText.Text = track.ArtistName;
        FsAlbumText.Text = track.AlbumTitle;

        if (trackSwitched
            && _settings.Data.OpenNowPlayingOnPlay
            && _player.LastTrackChangeWasUserInitiated
            && _settings.Data.RightPanelMode == "none")
        {
            SetRightPanelMode("nowplaying");
        }

        if (trackSwitched)
        {
            // Preserved uncommitted intent: slide/fade track info on switch (fixed: cancel prior storyboard first!).
            AnimateTrackChange(BarTrackInfoPanel, slideY: 7, durationMs: 220);
            AnimateTrackChange(FsTrackInfoPanel, slideY: 10, durationMs: 260);
        }

        _tray.UpdateTooltip($"{track.Title} — {track.ArtistName}");

        _ = LoadLyricsForTrackAsync(track);
        _ = UpdateRightNowPlayingAsync(track);

        // Fetch thumbnail cover and fade in ONLY AFTER the new image source is actually assigned (no flash/snap!).
        try
        {
            string? thumbPath = _externalTracksById.TryGetValue(track.Id, out var eMeta) && !string.IsNullOrWhiteSpace(eMeta.CoverUrl)
                ? await _covers.GetCachedOrFetchExternalCoverPathAsync(track.Id, eMeta.CoverUrl)
                : await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "thumb");

            if (version != Interlocked.Read(ref _trackChangeVersion)) return;
            if (thumbPath is not null)
            {
                var bmp = CoverLoaderService.CreateBitmapFromFile(thumbPath, decodePixelWidth: 56);
                BarCoverImage.Source = bmp;
                MiniCoverImage.Source = bmp;
                BarNoCoverIcon.Visibility = Visibility.Collapsed;
                MiniNoCoverIcon.Visibility = Visibility.Collapsed;
                if (trackSwitched) AnimateElementFade(BarCoverImage, fromOpacity: 0.35, durationMs: 220);
                if (!track.IsExternal) _player.UpdateSmtcThumbnail(thumbPath);
            }
            else
            {
                BarCoverImage.Source = null;
                MiniCoverImage.Source = null;
                BarNoCoverIcon.Visibility = Visibility.Visible;
                MiniNoCoverIcon.Visibility = Visibility.Visible;
            }
        }
        catch
        {
            if (version != Interlocked.Read(ref _trackChangeVersion)) return;
            BarCoverImage.Source = null;
            MiniCoverImage.Source = null;
            BarNoCoverIcon.Visibility = Visibility.Visible;
            MiniNoCoverIcon.Visibility = Visibility.Visible;
        }

        // Fetch full-size cover for Fullscreen overlay & ambient palette
        try
        {
            string? fullPath = _externalTracksById.TryGetValue(track.Id, out var eFull) && !string.IsNullOrWhiteSpace(eFull.CoverUrl)
                ? await _covers.GetCachedOrFetchExternalCoverPathAsync(track.Id, eFull.CoverUrl)
                : await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "full");

            if (version != Interlocked.Read(ref _trackChangeVersion)) return;
            if (fullPath is not null)
            {
                FsCoverImage.Source = CoverLoaderService.CreateBitmapFromFile(fullPath, decodePixelWidth: 336);
                FsNoCoverIcon.Visibility = Visibility.Collapsed;
                if (trackSwitched) AnimateElementFade(FsCoverImage, fromOpacity: 0.35, durationMs: 280);
                var palette = await CoverColorExtractor.ExtractAsync(fullPath);
                if (version == Interlocked.Read(ref _trackChangeVersion)) ApplyFullscreenPalette(palette);
            }
            else
            {
                FsCoverImage.Source = null;
                FsNoCoverIcon.Visibility = Visibility.Visible;
                ApplyFullscreenPalette(CoverColorExtractor.Default);
            }
        }
        catch
        {
            if (version != Interlocked.Read(ref _trackChangeVersion)) return;
            FsCoverImage.Source = null;
            FsNoCoverIcon.Visibility = Visibility.Visible;
            ApplyFullscreenPalette(CoverColorExtractor.Default);
        }
    }

    private void StopStoryboard(FrameworkElement element)
    {
        if (_activeStoryboards.TryGetValue(element, out var existing))
        {
            try { existing.Stop(); } catch { }
            _activeStoryboards.Remove(element);
        }
    }

    private static void ResetTranslateAndOpacity(FrameworkElement element)
    {
        element.Opacity = 1.0;
        if (element.RenderTransform is TranslateTransform t) t.Y = 0.0;
    }

    private void RefreshCurrentQualityBadges()
    {
        var track = _player.CurrentTrack;
        if (track is null)
        {
            BarQualityBadge.Visibility = Visibility.Collapsed;
            FsQualityBadge.Visibility = Visibility.Collapsed;
            return;
        }
        var show = _settings.Data.ShowAudioQualityBadges;
        BarQualityBadge.Visibility = show && !string.IsNullOrEmpty(BarQualityText.Text) ? Visibility.Visible : Visibility.Collapsed;
        FsQualityBadge.Visibility = show && !string.IsNullOrEmpty(FsQualityText.Text) ? Visibility.Visible : Visibility.Collapsed;
    }

    private void AnimateTrackChange(FrameworkElement element, double slideY, int durationMs)
    {
        if (!_settings.Data.EnableAnimations)
        {
            StopStoryboard(element);
            ResetTranslateAndOpacity(element);
            return;
        }

        StopStoryboard(element);
        if (element.RenderTransform is not TranslateTransform translate)
        {
            translate = new TranslateTransform();
            element.RenderTransform = translate;
        }
        translate.Y = slideY;
        element.Opacity = 0.0;

        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        var duration = TimeSpan.FromMilliseconds(durationMs);

        var fade = new DoubleAnimation { From = 0.0, To = 1.0, Duration = duration, EasingFunction = ease };
        Storyboard.SetTarget(fade, element);
        Storyboard.SetTargetProperty(fade, "Opacity");

        var slide = new DoubleAnimation { From = slideY, To = 0.0, Duration = duration, EasingFunction = ease };
        Storyboard.SetTarget(slide, translate);
        Storyboard.SetTargetProperty(slide, "Y");

        var sb = new Storyboard();
        sb.Children.Add(fade);
        sb.Children.Add(slide);
        _activeStoryboards[element] = sb;
        sb.Completed += (_, _) =>
        {
            if (_activeStoryboards.TryGetValue(element, out var cur) && ReferenceEquals(cur, sb))
                _activeStoryboards.Remove(element);
        };
        sb.Begin();
    }

    private void AnimateElementFade(FrameworkElement element, double fromOpacity, int durationMs)
    {
        if (!_settings.Data.EnableAnimations)
        {
            StopStoryboard(element);
            element.Opacity = 1.0;
            return;
        }

        StopStoryboard(element);
        element.Opacity = fromOpacity;

        var fade = new DoubleAnimation
        {
            From = fromOpacity,
            To = 1.0,
            Duration = TimeSpan.FromMilliseconds(durationMs),
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
        };
        Storyboard.SetTarget(fade, element);
        Storyboard.SetTargetProperty(fade, "Opacity");

        var sb = new Storyboard();
        sb.Children.Add(fade);
        _activeStoryboards[element] = sb;
        sb.Completed += (_, _) =>
        {
            if (_activeStoryboards.TryGetValue(element, out var cur) && ReferenceEquals(cur, sb))
                _activeStoryboards.Remove(element);
        };
        sb.Begin();
    }

    // ==================== TRANSPORT / SHUFFLE / REPEAT / AUTOPLAY ====================

    private void OnIsPlayingChanged(bool playing)
    {
        var glyph = playing ? "\uE769" : "\uE768";
        PlayPauseIcon.Glyph = glyph;
        FsPlayPauseIcon.Glyph = glyph;
        MiniPlayPauseIcon.Glyph = glyph;
        var currentId = _player.CurrentTrack?.Id;
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col)
            {
                row.IsPlaying = playing && currentId is not null && row.Id == currentId;
            }
        }
    }

    private void OnPlayPauseClick(object sender, RoutedEventArgs e) => _player.TogglePlayPause();
    private async void OnNextClick(object sender, RoutedEventArgs e)
    {
        try { await _player.NextAsync(); }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnPrevClick(object sender, RoutedEventArgs e)
    {
        try { await _player.PreviousAsync(); }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private void OnToggleShuffleClick(object sender, RoutedEventArgs e)
    {
        _player.SetShuffle(!_player.IsShuffleEnabled);
        UpdateShuffleAndRepeatUI();
    }

    private void OnCycleRepeatClick(object sender, RoutedEventArgs e)
    {
        _player.CycleRepeatMode();
        UpdateShuffleAndRepeatUI();
    }

    private void UpdateShuffleAndRepeatUI()
    {
        var accent = ThemeBrushes.Accent;
        var muted = ThemeBrushes.TextSecondary;
        var fsMuted = new SolidColorBrush(global::Windows.UI.Color.FromArgb(180, 255, 255, 255));
        var fsActiveBg = new SolidColorBrush(global::Windows.UI.Color.FromArgb(46, 255, 255, 255));
        var fsInactiveBg = new SolidColorBrush(Microsoft.UI.Colors.Transparent);

        BarShuffleIcon.Foreground = _player.IsShuffleEnabled ? accent : muted;
        BarShuffleDot.Visibility = _player.IsShuffleEnabled ? Visibility.Visible : Visibility.Collapsed;
        FsShuffleIcon.Foreground = _player.IsShuffleEnabled ? accent : fsMuted;
        FsShuffleIcon.Opacity = _player.IsShuffleEnabled ? 1.0 : 0.8;
        FsShuffleDot.Visibility = _player.IsShuffleEnabled ? Visibility.Visible : Visibility.Collapsed;
        FsShuffleBtn.Background = _player.IsShuffleEnabled ? fsActiveBg : fsInactiveBg;
        ToolTipService.SetToolTip(FsShuffleBtn, Loc.Get(_player.IsShuffleEnabled ? "ShuffleOn" : "ShuffleOff"));

        var mode = _player.RepeatMode;
        var repeatGlyph = mode == QueueRepeatMode.One ? "\uE8ED" : "\uE8EE";
        BarRepeatIcon.Glyph = repeatGlyph;
        BarRepeatIcon.Foreground = mode == QueueRepeatMode.Off ? muted : accent;
        BarRepeatDot.Visibility = mode == QueueRepeatMode.Off ? Visibility.Collapsed : Visibility.Visible;
        FsRepeatIcon.Glyph = repeatGlyph;
        FsRepeatIcon.Foreground = mode == QueueRepeatMode.Off ? fsMuted : accent;
        FsRepeatIcon.Opacity = mode == QueueRepeatMode.Off ? 0.8 : 1.0;
        FsRepeatDot.Visibility = mode == QueueRepeatMode.Off ? Visibility.Collapsed : Visibility.Visible;
        FsRepeatBtn.Background = mode == QueueRepeatMode.Off ? fsInactiveBg : fsActiveBg;
        var repeatTipKey = mode switch
        {
            QueueRepeatMode.One => "RepeatOne",
            QueueRepeatMode.All => "RepeatAll",
            _ => "RepeatOff",
        };
        ToolTipService.SetToolTip(FsRepeatBtn, Loc.Get(repeatTipKey));
    }

    private void OnToggleAutoplayClick(object sender, RoutedEventArgs e)
    {
        var next = !_settings.Data.AutoplayEnabled;
        _settings.Data.AutoplayEnabled = next;
        _settings.Save();
        _player.AutoplayEnabled = next;
        UpdateAutoplayUI();
    }

    private void UpdateAutoplayUI()
    {
        var on = _settings.Data.AutoplayEnabled;
        AutoplayToggleIcon.Foreground = on ? ThemeBrushes.Accent : ThemeBrushes.TextSecondary;
        AutoplayToggleDot.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
    }

    private async Task FetchAndAppendAutoplayAsync()
    {
        if (_isFetchingAutoplay || !_settings.Data.AutoplayEnabled || _isOffline || _tokens.CurrentSession is null) return;
        var seed = _player.CurrentTrack;
        if (seed is null) return;

        _isFetchingAutoplay = true;
        try
        {
            var radio = await _api.GetRadioAsync(
                trackId: seed.IsExternal ? null : seed.Id,
                artistId: seed.IsExternal ? null : seed.ArtistId,
                limit: 12,
                includeExternal: _settings.Data.IncludeExternalInRadio);
            if (!_settings.Data.AutoplayEnabled || radio.Tracks.Count == 0) return;
            foreach (var t in radio.Tracks.Where(x => x.IsExternal))
            {
                _externalTracksById[t.Id] = new ExternalTrackMeta(
                    t.Provider ?? "deezer",
                    t.ExternalId ?? t.Id,
                    t.IsPreview,
                    t.CoverUrl,
                    t.InLibrary,
                    t.LocalTrackId);
            }
            _player.AppendAutoplayTracks(radio.Tracks);
        }
        catch { }
        finally
        {
            _isFetchingAutoplay = false;
        }
    }

    // ==================== SLEEP TIMER ====================

    private void BuildSleepTimerMenu()
    {
        SleepTimerFlyout.Items.Clear();
        PopulateSleepTimerItems(SleepTimerFlyout.Items);
    }

    private void PopulateSleepTimerItems(IList<MenuFlyoutItemBase> items)
    {
        void AddOption(string labelKey, Action action)
        {
            var item = new MenuFlyoutItem { Text = Loc.Get(labelKey) };
            item.Click += (_, _) => action();
            items.Add(item);
        }

        AddOption("SleepOff", () => SetSleepTimer(null, endOfTrack: false));
        AddOption("Sleep15", () => SetSleepTimer(TimeSpan.FromMinutes(15), endOfTrack: false));
        AddOption("Sleep30", () => SetSleepTimer(TimeSpan.FromMinutes(30), endOfTrack: false));
        AddOption("Sleep45", () => SetSleepTimer(TimeSpan.FromMinutes(45), endOfTrack: false));
        AddOption("Sleep60", () => SetSleepTimer(TimeSpan.FromMinutes(60), endOfTrack: false));
        AddOption("SleepEndOfTrack", () => SetSleepTimer(null, endOfTrack: true));
    }

    private void SetSleepTimer(TimeSpan? duration, bool endOfTrack)
    {
        _sleepRemaining = duration;
        _sleepEndOfTrack = endOfTrack;
        _player.PauseAtEndOfTrack = endOfTrack;
        if (duration.HasValue) _sleepTimer.Start();
        else _sleepTimer.Stop();
        UpdateSleepBadge();
    }

    private void OnSleepTimerTick(object? sender, object e)
    {
        if (_sleepRemaining is not { } rem)
        {
            _sleepTimer.Stop();
            return;
        }
        rem -= TimeSpan.FromSeconds(1);
        if (rem <= TimeSpan.Zero)
        {
            _sleepRemaining = null;
            _sleepTimer.Stop();
            _player.Pause();
            ShowStatus(Loc.Get("SleepTimerPaused"), InfoBarSeverity.Informational);
        }
        else
        {
            _sleepRemaining = rem;
        }
        UpdateSleepBadge();
    }

    private void UpdateSleepBadge()
    {
        if (_sleepEndOfTrack)
        {
            SleepTimerIcon.Foreground = ThemeBrushes.Accent;
            SleepCountdownBadge.Text = "1×";
            SleepCountdownBadge.Visibility = Visibility.Visible;
        }
        else if (_sleepRemaining is { } rem)
        {
            SleepTimerIcon.Foreground = ThemeBrushes.Accent;
            SleepCountdownBadge.Text = $"{(int)Math.Ceiling(rem.TotalMinutes)}m";
            SleepCountdownBadge.Visibility = Visibility.Visible;
        }
        else
        {
            SleepTimerIcon.Foreground = ThemeBrushes.TextSecondary;
            SleepCountdownBadge.Visibility = Visibility.Collapsed;
        }
    }

    // ==================== OUTPUT DEVICE PICKER ====================

    private async void OnDevicePickerClick(object sender, RoutedEventArgs e)
    {
        DevicePickerFlyout.Items.Clear();
        var devices = await _player.GetAudioOutputDevicesAsync();
        var selected = _settings.Data.AudioDeviceId ?? string.Empty;
        foreach (var d in devices)
        {
            var isCur = (d.Id ?? string.Empty) == selected;
            var item = new RadioMenuFlyoutItem { Text = d.Name, IsChecked = isCur, GroupName = "AudioDevices" };
            var captured = d.Id;
            item.Click += async (_, _) =>
            {
                _settings.Data.AudioDeviceId = captured;
                _settings.Save();
                await _player.SetAudioDeviceAsync(captured);
            };
            DevicePickerFlyout.Items.Add(item);
        }
    }

    // ==================== LIKE / PIN ====================

    private async void OnToggleCurrentLikeClick(object sender, RoutedEventArgs e)
    {
        var current = _player.CurrentTrack;
        if (current is null) return;
        await ToggleLikeAsync(current, !current.IsLiked);
    }

    private async Task<TrackDto?> ResolveExternalTrackForActionAsync(TrackDto track, bool? like = null, string? playlistId = null)
    {
        if (!track.IsExternal) return track;
        if (!string.IsNullOrWhiteSpace(track.LocalTrackId))
        {
            return track with { Id = track.LocalTrackId, IsExternal = false };
        }
        if (string.IsNullOrWhiteSpace(track.Provider) || string.IsNullOrWhiteSpace(track.ExternalId))
        {
            ShowStatus(Loc.Get("ResolveFailedNotice"), InfoBarSeverity.Warning);
            return null;
        }
        if (_isOffline)
        {
            ShowStatus(Loc.Get("OfflineBanner"), InfoBarSeverity.Warning);
            return null;
        }

        try
        {
            var res = await _api.ResolveExternalTrackAsync(new ResolveExternalRequestDto(
                Provider: track.Provider,
                ExternalId: track.ExternalId,
                Title: track.Title,
                Artist: track.ArtistName,
                Album: string.IsNullOrWhiteSpace(track.AlbumTitle) ? null : track.AlbumTitle,
                CoverUrl: track.CoverUrl,
                Like: like,
                PlaylistId: playlistId));

            var resolved = res.Track;
            if (!resolved.IsExternal && !string.IsNullOrWhiteSpace(resolved.Id))
            {
                _cache.UpsertTracks([resolved]);
                ReplaceExternalTrackInUi(track.Id, resolved);
                _externalTracksById[track.Id] = new ExternalTrackMeta(
                    track.Provider,
                    track.ExternalId,
                    track.IsPreview,
                    track.CoverUrl,
                    InLibrary: true,
                    LocalTrackId: resolved.Id);
            }
            return resolved;
        }
        catch (MwlApiException ex) when (ex.ErrorCode is "LOSSLESS_SOURCE_UNAVAILABLE" or "IMPORTER_UNAVAILABLE" or "IMPORT_ROOT_UNCONFIGURED")
        {
            ShowStatus(Loc.Get("ResolveUnavailableNotice"), InfoBarSeverity.Warning);
            return null;
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
            return null;
        }
    }

    private void ReplaceExternalTrackInUi(string externalTrackId, TrackDto resolved)
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col.Where(r => r.Id == externalTrackId || r.Track.LocalTrackId == resolved.Id))
            {
                row.UpdateTrack(resolved);
            }
        }
        if (_player.CurrentTrack?.Id == externalTrackId)
        {
            _player.SyncTrackMetadata(resolved with { Id = externalTrackId });
        }
    }

    private async Task ToggleLikeAsync(TrackDto track, bool nextLiked)
    {
        var trackId = track.Id;
        try
        {
            if (track.IsExternal)
            {
                if (!nextLiked && string.IsNullOrWhiteSpace(track.LocalTrackId))
                {
                    ApplyLikeVisual(track.Id, false);
                    return;
                }
                var resolved = await ResolveExternalTrackForActionAsync(track, like: nextLiked);
                if (resolved is null) return;
                trackId = resolved.Id;
                _cache.RemovePendingOpsForLike(trackId);
                _cache.SetLocalLike(trackId, nextLiked);
                ApplyLikeVisual(track.Id, nextLiked);
                if (trackId != track.Id) ApplyLikeVisual(trackId, nextLiked);
                return;
            }

            await _api.SetLikeAsync(trackId, nextLiked);
            // Coalesce stale offline set_like ops so sync never reverts this online change.
            _cache.RemovePendingOpsForLike(trackId);
            _cache.SetLocalLike(trackId, nextLiked);
            ApplyLikeVisual(track.Id, nextLiked);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueueLike(trackId, nextLiked);
            ApplyLikeVisual(track.Id, nextLiked);
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private void ApplyLikeVisual(string trackId, bool nextLiked)
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col.Where(r => r.Id == trackId)) row.IsLiked = nextLiked;
        }
        var queueTrack = _player.Queue.FirstOrDefault(t => t.Id == trackId);
        if (queueTrack is not null) _player.SyncTrackMetadata(queueTrack with { IsLiked = nextLiked });
        if (_player.CurrentTrack?.Id == trackId) UpdateCurrentLikeIcons(nextLiked);
    }

    private void UpdateCurrentLikeIcons(bool liked)
    {
        var glyph = liked ? "\uE73E" : "\uEB51";
        var brush = liked ? ThemeBrushes.Accent : ThemeBrushes.TextSecondary;
        BarLikeIcon.Glyph = glyph;
        BarLikeIcon.Foreground = brush;
        RightNpLikeIcon.Glyph = glyph;
        RightNpLikeIcon.Foreground = brush;
        MiniLikeIcon.Glyph = glyph;
        MiniLikeIcon.Foreground = brush;
    }

    private async Task TogglePinTrackAsync(string trackId)
    {
        var row = FindTrackRow(trackId);
        if (row is null || row.IsExternal || !_pinningTrackIds.Add(trackId)) return;
        try
        {
            var cached = _cache.GetValidTrack(row.Id, row.Track.ContentEtag, allowStalePinned: true);
            bool pinned;
            if (cached?.IsPinned == true)
            {
                _cache.SetPinned(row.Id, false);
                pinned = false;
                ShowStatus(string.Format(Loc.Get("UnpinnedOfflineMsg"), row.Title), InfoBarSeverity.Informational);
            }
            else
            {
                await _cache.DownloadTrackAsync(_api.HttpClient, _api.GetStreamUri(row.Id), row.Track, isPinned: true, _player.MaxAutoCacheBytes);
                pinned = true;
                ShowStatus(string.Format(Loc.Get("SavedOfflineMsg"), row.Title), InfoBarSeverity.Success);
            }
            foreach (var col in AllTrackCollections())
            {
                foreach (var item in col.Where(r => r.Id == trackId)) item.IsPinned = pinned;
            }
            // In Downloads view, remove just the unpinned row without reloading and losing scroll offset!
            if (_activeNav == "downloads" && !pinned)
            {
                var toRemove = _tracks.FirstOrDefault(r => r.Id == trackId);
                if (toRemove is not null) _tracks.Remove(toRemove);
                _loadedTrackDtos.RemoveAll(t => t.Id == trackId);
                var count = _tracks.Count;
                var totalBytes = _cache.GetPinnedTracks().Sum(p => p.CacheEntry.SizeBytes);
                TracksPageSubtitle.Text = $"{Loc.FormatTracks(count)} · {AudioQualityFormatter.FormatBytes(totalBytes)}";
                UpdateEmptyState(count == 0, TracksEmptyState, TracksEmptyText, Loc.Get("EmptyDownloads"));
            }
            RebuildLibrarySidebar();
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
        finally { _pinningTrackIds.Remove(trackId); }
    }

    // ==================== SEEK & VOLUME (FIXED DOUBLE-STEP + DEBOUNCED SAVE) ====================

    private void CommitSeekFromSlider(Slider slider, bool isFs)
    {
        if (!ReferenceEquals(_seekingSlider, slider)) return;
        _seekingSlider = null;
        if (double.IsFinite(slider.Value)) _player.Seek(TimeSpan.FromSeconds(slider.Value));
        ResetFsIdleAfterSeek(isFs);
    }

    private void CancelSeekFromSlider(Slider slider, bool isFs)
    {
        if (!ReferenceEquals(_seekingSlider, slider)) return;
        _seekingSlider = null;
        ResetFsIdleAfterSeek(isFs);
    }

    private void ResetFsIdleAfterSeek(bool isFs)
    {
        if (!isFs) return;
        if (_fsPointerInside) { _fsIdleTimer.Stop(); _fsIdleTimer.Start(); }
        else SetFsControlsVisible(false);
    }

    private void OnSeekSliderValueChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_isUpdatingSeek || _isUserSeeking || !double.IsFinite(e.NewValue)) return;
        if (Math.Abs(e.NewValue - _player.Position.TotalSeconds) > 0.75) _player.Seek(TimeSpan.FromSeconds(e.NewValue));
    }

    private void OnFsSeekSliderValueChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_isUpdatingSeek || _isUserSeeking || !double.IsFinite(e.NewValue)) return;
        if (Math.Abs(e.NewValue - _player.Position.TotalSeconds) > 0.75) _player.Seek(TimeSpan.FromSeconds(e.NewValue));
    }

    private void OnVolumeChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_isUpdatingVolume || !double.IsFinite(e.NewValue)) return;
        _isUpdatingVolume = true;
        try
        {
            var vol = Math.Clamp(e.NewValue / 100.0, 0.0, 1.0);
            _player.Volume = vol;
            _settings.Data.Volume = vol;
            if (vol > 0.01) { _lastNonZeroVolume = vol; _settings.Data.LastNonZeroVolume = vol; }
            VolumeSlider.Value = vol * 100.0;
            FsVolumeSlider.Value = vol * 100.0;
            UpdateVolumeIcons(vol);
            ScheduleVolumeSave();
        }
        finally { _isUpdatingVolume = false; }
    }

    private void ScheduleVolumeSave()
    {
        _volumeSaveTimer.Stop();
        _volumeSaveTimer.Start();
    }

    private void OnVolumeSaveTick(object? sender, object e)
    {
        _volumeSaveTimer.Stop();
        _settings.Save();
    }

    private void UpdateVolumeIcons(double vol)
    {
        var glyph = vol <= 0.001 ? "\uE74F" : vol < 0.5 ? "\uE993" : "\uE767";
        VolumeIcon.Glyph = glyph;
        FsVolumeIcon.Glyph = glyph;
    }

    private void OnToggleMuteClick(object sender, RoutedEventArgs e)
    {
        var next = _player.Volume > 0.001 ? 0.0 : _lastNonZeroVolume;
        VolumeSlider.Value = next * 100.0;
    }

    private void OnVolumePointerWheelChanged(object sender, PointerRoutedEventArgs e, bool isFs)
    {
        if (sender is not UIElement el || e.Handled) return;
        var delta = e.GetCurrentPoint(el).Properties.MouseWheelDelta;
        if (delta == 0) return;

        var step = (delta / 120.0) * 5.0;
        VolumeSlider.Value = Math.Clamp(VolumeSlider.Value + step, 0.0, 100.0);
        ScheduleVolumeSave();
        e.Handled = true;

        if (isFs)
        {
            SetFsControlsVisible(true);
            _fsIdleTimer.Stop();
            _fsIdleTimer.Start();
        }
    }

    // ==================== MINI-PLAYER (CompactOverlay) ====================

    private void OnToggleMiniPlayerClick(object sender, RoutedEventArgs e) => SetMiniPlayerMode(!_isMiniPlayer);

    private void SetMiniPlayerMode(bool enable)
    {
        if (enable && !_interop.IsCompactOverlay)
        {
            _interop.SaveBounds(_settings.Data);
            _isMiniPlayer = _interop.SetCompactOverlay(true);
        }
        else if (!enable && _interop.IsCompactOverlay)
        {
            _isMiniPlayer = _interop.SetCompactOverlay(false);
        }
        else
        {
            _isMiniPlayer = enable;
        }

        MiniPlayerOverlay.Visibility = _isMiniPlayer ? Visibility.Visible : Visibility.Collapsed;
        AppTitleBar.Visibility = _isMiniPlayer ? Visibility.Collapsed : Visibility.Visible;
        MainShellGrid.Visibility = _isMiniPlayer ? Visibility.Collapsed : Visibility.Visible;
        PlayerBar.Visibility = _isMiniPlayer ? Visibility.Collapsed : Visibility.Visible;
        TopBarRow.Height = _isMiniPlayer ? new GridLength(0) : new GridLength(64);
        PlayerBarRow.Height = _isMiniPlayer ? new GridLength(0) : new GridLength(88);
        UpdateTitleBarDragRegion();
    }

    // ==================== FULLSCREEN OVERLAY & LYRICS ====================

    private void ToggleFullscreenLyricsOverlay()
    {
        if (FullscreenOverlay.Visibility == Visibility.Visible)
        {
            _fsIdleTimer.Stop();
            DetachFsLayoutUpdated();
            _pendingFsLyricScroll = false;
            FullscreenOverlay.Visibility = Visibility.Collapsed;
            if (_interop.IsFullScreen) SetWindowFullScreen(false);
        }
        else
        {
            OnOpenFullscreenClick(this, new RoutedEventArgs());
        }
    }

    private void SetWindowFullScreen(bool enable)
    {
        var isFull = _interop.SetFullScreen(enable);
        AppTitleBar.Visibility = isFull ? Visibility.Collapsed : Visibility.Visible;
    }

    private void OnToggleWindowFullscreenClick(object sender, RoutedEventArgs e) => SetWindowFullScreen(!_interop.IsFullScreen);
    private void OnFsIdleTick(object? sender, object e) { _fsIdleTimer.Stop(); if (!_fsComboOpen && !_isUserSeeking) SetFsControlsVisible(false); }
    private void OnFsLeftPointerEntered(object sender, PointerRoutedEventArgs e) { _fsPointerInside = true; SetFsControlsVisible(true); _fsIdleTimer.Stop(); _fsIdleTimer.Start(); }
    private void OnFsLeftPointerMoved(object sender, PointerRoutedEventArgs e) { _fsPointerInside = true; SetFsControlsVisible(true); _fsIdleTimer.Stop(); _fsIdleTimer.Start(); }
    private void OnFsLeftPointerExited(object sender, PointerRoutedEventArgs e) { _fsPointerInside = false; _fsIdleTimer.Stop(); if (!_fsComboOpen && !_isUserSeeking) SetFsControlsVisible(false); }
    private void OnFsComboDropDownOpened(object? sender, object e) { _fsComboOpen = true; _fsIdleTimer.Stop(); SetFsControlsVisible(true); }
    private void OnFsComboDropDownClosed(object? sender, object e) { _fsComboOpen = false; if (_fsPointerInside) { _fsIdleTimer.Stop(); _fsIdleTimer.Start(); } else SetFsControlsVisible(false); }
    private void OnFsLeftTapped(object sender, TappedRoutedEventArgs e) { SetFsControlsVisible(true); _fsIdleTimer.Stop(); _fsIdleTimer.Start(); }
    private void OnFsLeftGotFocus(object sender, RoutedEventArgs e) { SetFsControlsVisible(true); _fsIdleTimer.Stop(); _fsIdleTimer.Start(); }
    private void OnFsLyricsListViewSizeChanged(object sender, SizeChangedEventArgs e)
    {
        var pad = Math.Clamp(e.NewSize.Height / 2.0, 48.0, 320.0);
        FsLyricsListView.Padding = new Thickness(0, pad, 0, pad);
        if (FullscreenOverlay.Visibility == Visibility.Visible && (_pendingFsLyricScroll || _activeLyricIdx >= 0))
        {
            DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () =>
            {
                if (FullscreenOverlay.Visibility == Visibility.Visible)
                {
                    ScrollToActiveLyric(force: true);
                }
            });
        }
    }

    private void UpdateFsCoverSize()
    {
        var h = FullscreenOverlay.ActualHeight;
        if (h <= 0) return;
        // Reserve room for vertical margins, title/artist, and controls so bottom buttons stay visible at 600 DIPs height.
        var availableForCover = h - 410;
        var size = Math.Clamp(availableForCover, 136, 336);
        FsCoverBorder.Width = size;
        FsCoverBorder.Height = size;
        if (FsControlsArea.Opacity > 0) SetFsControlsVisible(true);
    }

    private void SetFsControlsVisible(bool visible)
    {
        float shiftY = 0;
        if (visible && FsLeftBlock.RowDefinitions.Count == 3)
        {
            var topSpace = FsLeftBlock.RowDefinitions[0].ActualHeight;
            var bottomSpace = FsLeftBlock.RowDefinitions[2].ActualHeight;
            var needed = FsControlsArea.ActualHeight + 20;
            if (bottomSpace > 0 && needed > bottomSpace)
                shiftY = -(float)Math.Ceiling(Math.Min(needed - bottomSpace, Math.Max(0, topSpace)));
        }
        FsHeroArea.Translation = new System.Numerics.Vector3(0, shiftY, 0);
        FsControlsArea.Translation = new System.Numerics.Vector3(0, shiftY, 0);
        FsControlsArea.Opacity = visible ? 1.0 : 0.0;
        FsControlsArea.IsHitTestVisible = visible;
    }

    private void OnOpenFullscreenClick(object sender, RoutedEventArgs e)
    {
        if (_player.CurrentTrack is null) return;
        FullscreenOverlay.Visibility = Visibility.Visible;
        UpdateFsCoverSize();
        SetFsControlsVisible(false);
        ScheduleFullscreenLyricScroll();
    }

    private void OnCloseFullscreenClick(object sender, RoutedEventArgs e)
    {
        _fsIdleTimer.Stop();
        DetachFsLayoutUpdated();
        _pendingFsLyricScroll = false;
        FullscreenOverlay.Visibility = Visibility.Collapsed;
        if (_interop.IsFullScreen) SetWindowFullScreen(false);
    }

    private void ScheduleFullscreenLyricScroll()
    {
        _pendingFsLyricScroll = true;
        if (FsLyricsListView.ActualHeight > 0)
        {
            var pad = Math.Clamp(FsLyricsListView.ActualHeight / 2.0, 48.0, 320.0);
            FsLyricsListView.Padding = new Thickness(0, pad, 0, pad);
        }

        DetachFsLayoutUpdated();
        var attempts = 0;
        _fsLayoutUpdatedHandler = (_, _) =>
        {
            if (!_pendingFsLyricScroll || FullscreenOverlay.Visibility != Visibility.Visible)
            {
                DetachFsLayoutUpdated();
                return;
            }
            attempts++;
            if (FsLyricsListView.ActualHeight > 0 || attempts >= 8)
            {
                _pendingFsLyricScroll = false;
                DetachFsLayoutUpdated();
                DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () =>
                {
                    if (FullscreenOverlay.Visibility == Visibility.Visible)
                    {
                        ScrollToActiveLyric(force: true);
                    }
                });
            }
        };
        FsLyricsListView.LayoutUpdated += _fsLayoutUpdatedHandler;
        DispatcherQueue.TryEnqueue(() =>
        {
            if (FullscreenOverlay.Visibility == Visibility.Visible)
            {
                ScrollToActiveLyric(force: true);
            }
        });
    }

    private void DetachFsLayoutUpdated()
    {
        if (_fsLayoutUpdatedHandler is null) return;
        FsLyricsListView.LayoutUpdated -= _fsLayoutUpdatedHandler;
        _fsLayoutUpdatedHandler = null;
    }

    private async void OnOpenCurrentArtistClick(object sender, RoutedEventArgs e)
    {
        var artistId = _player.CurrentTrack?.ArtistId;
        if (!string.IsNullOrEmpty(artistId)) await OpenArtistDetailAsync(artistId);
    }

    private async void OnFsArtistClick(object sender, RoutedEventArgs e)
    {
        var artistId = _player.CurrentTrack?.ArtistId;
        if (string.IsNullOrEmpty(artistId)) return;
        _fsIdleTimer.Stop();
        FullscreenOverlay.Visibility = Visibility.Collapsed;
        if (_interop.IsFullScreen) SetWindowFullScreen(false);
        await OpenArtistDetailAsync(artistId);
    }

    private void ApplyFullscreenPalette(BackdropPalette palette) { FsBgStopTop.Color = palette.Top; FsBgStopBottom.Color = palette.Bottom; }

    private async Task LoadLyricsForTrackAsync(TrackDto track)
    {
        var effectiveId = !string.IsNullOrWhiteSpace(track.LocalTrackId) ? track.LocalTrackId : track.Id;
        if (_lyricsTrackId == effectiveId) return;
        _lyricsTrackId = effectiveId;

        var version = Interlocked.Increment(ref _lyricsVersion);
        var cts = ReplaceCts(ref _lyricsCts);
        var ct = cts.Token;

        _lyricLines.Clear();
        _parsedLyrics = new ParsedLyrics(false, []);
        _lyricsRawText = null;
        _activeLyricIdx = -1;
        _showLyricsTranslation = false;
        _showLyricsRomanization = false;
        FsTranslateButton.IsEnabled = false;
        FsRomanizeButton.IsEnabled = false;
        FsTranslateButton.Content = Loc.Get("Translate");
        FsRomanizeButton.Content = Loc.Get("Romanize");
        FsLyricsEmptyText.Visibility = Visibility.Collapsed;
        SideLyricsEmptyText.Visibility = Visibility.Collapsed;

        string? content = null;
        try
        {
            var res = await _api.GetLyricsAsync(effectiveId, ct);
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _lyricsVersion)) return;
            if (!track.IsExternal || !string.IsNullOrWhiteSpace(track.LocalTrackId))
            {
                _cache.PutLyrics(effectiveId, res.Content, res.IsSynced);
            }
            content = res.Content;
        }
        catch (OperationCanceledException)
        {
            if (_lyricsTrackId == effectiveId) _lyricsTrackId = null;
            return;
        }
        catch
        {
            var cached = _cache.GetLyrics(effectiveId);
            if (cached is not null && !ct.IsCancellationRequested && version == Interlocked.Read(ref _lyricsVersion))
                content = cached.Value.Content;
            else if (!ct.IsCancellationRequested && _lyricsTrackId == effectiveId)
                _lyricsTrackId = null;
        }

        if (ct.IsCancellationRequested || version != Interlocked.Read(ref _lyricsVersion)) return;
        _lyricsRawText = content;
        _parsedLyrics = LrcParser.Parse(content);

        FsLyricsListView.IsItemClickEnabled = _parsedLyrics.IsSynced;
        FsLyricsListView.ItemContainerStyle = _parsedLyrics.IsSynced ? _defaultLyricContainerStyle : _staticLyricContainerStyle;
        SideLyricsListView.IsItemClickEnabled = _parsedLyrics.IsSynced;

        for (var i = 0; i < _parsedLyrics.Lines.Count; i++)
        {
            var line = _parsedLyrics.Lines[i];
            var vm = new LyricLineViewModel(i, line.Time, line.Text, _parsedLyrics.IsSynced);
            if (_parsedLyrics.IsSynced) vm.SetDistance(i + 1);
            _lyricLines.Add(vm);
        }

        var emptyVis = _lyricLines.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        FsLyricsEmptyText.Text = Loc.Get("NoLyrics");
        SideLyricsEmptyText.Text = Loc.Get("NoLyrics");
        FsLyricsEmptyText.Visibility = emptyVis;
        SideLyricsEmptyText.Visibility = emptyVis;
        FsTranslateButton.IsEnabled = _lyricLines.Count > 0;
        FsRomanizeButton.IsEnabled = _lyricLines.Count > 0;

        if (_lyricLines.Count > 0 && version == Interlocked.Read(ref _lyricsVersion) && !ct.IsCancellationRequested && _player.CurrentTrack?.Id == track.Id)
        {
            if (_settings.Data.AutoTranslateLyrics)
            {
                _ = RunLyricsTranslationAsync(track.Id, ct, autoTriggered: true);
            }
            if (_settings.Data.AutoRomanizeLyrics)
            {
                _ = RunLyricsRomanizationAsync(track.Id, ct, autoTriggered: true);
            }
        }
    }

    private void ResetLyricsCacheState()
    {
        _lyricsTrackId = null;
        _lyricsRawText = null;
        foreach (var line in _lyricLines)
        {
            line.TranslatedText = null;
            line.ShowTranslation = false;
            line.RomanizedText = null;
            line.ShowRomanization = false;
        }
        _showLyricsTranslation = false;
        _showLyricsRomanization = false;
        FsTranslateButton.Content = Loc.Get("Translate");
        FsRomanizeButton.Content = Loc.Get("Romanize");
    }

    private void ApplyAutoTranslatePreference(bool enabled)
    {
        if (_lyricLines.Count == 0) return;
        if (!enabled)
        {
            _showLyricsTranslation = false;
            foreach (var l in _lyricLines) l.ShowTranslation = false;
            FsTranslateButton.Content = Loc.Get("Translate");
            return;
        }
        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.TranslatedText)))
        {
            _showLyricsTranslation = true;
            foreach (var l in _lyricLines) l.ShowTranslation = true;
            FsTranslateButton.Content = Loc.Get("HideTranslation");
            return;
        }
        if (_player.CurrentTrack is { } cur)
        {
            _ = RunLyricsTranslationAsync(cur.Id, _lyricsCts?.Token ?? CancellationToken.None, autoTriggered: true);
        }
    }

    private void ApplyAutoRomanizePreference(bool enabled)
    {
        if (_lyricLines.Count == 0) return;
        if (!enabled)
        {
            _showLyricsRomanization = false;
            foreach (var l in _lyricLines) l.ShowRomanization = false;
            FsRomanizeButton.Content = Loc.Get("Romanize");
            return;
        }
        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.RomanizedText)))
        {
            _showLyricsRomanization = true;
            foreach (var l in _lyricLines) l.ShowRomanization = true;
            FsRomanizeButton.Content = Loc.Get("HideRomanization");
            return;
        }
        if (_player.CurrentTrack is { } cur)
        {
            _ = RunLyricsRomanizationAsync(cur.Id, _lyricsCts?.Token ?? CancellationToken.None, autoTriggered: true);
        }
    }

    private void OnTranslateLangChanged(object sender, SelectionChangedEventArgs e)
    {
        if (FsTranslateLangBox.SelectedItem is not ComboBoxItem item || item.Tag is not string lang) return;
        if (_settings.Data.TranslateTargetLang == lang) return;
        _settings.Data.TranslateTargetLang = lang;
        _settings.Save();
        foreach (var line in _lyricLines) { line.TranslatedText = null; line.ShowTranslation = false; }
        _showLyricsTranslation = false;
        FsTranslateButton.Content = Loc.Get("Translate");
        _translatedArtistBio = null;
        _showingTranslatedArtistBio = false;
        var bioEn = _openedArtistInfo?.BioEn ?? _openedArtist?.BioEn;
        if (!string.IsNullOrWhiteSpace(bioEn)) { ArtistBioText.Text = bioEn; ArtistBioTranslateBtn.Content = Loc.Get("Translate"); }
        if (_settings.Data.AutoTranslateLyrics && _lyricLines.Count > 0 && _player.CurrentTrack is { } cur)
        {
            _ = RunLyricsTranslationAsync(cur.Id, _lyricsCts?.Token ?? CancellationToken.None, autoTriggered: true);
        }
    }

    private async void OnToggleLyricsTranslationClick(object sender, RoutedEventArgs e)
    {
        if (_lyricLines.Count == 0 || _isTranslatingLyrics) return;
        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.TranslatedText)))
        {
            _showLyricsTranslation = !_showLyricsTranslation;
            foreach (var l in _lyricLines) l.ShowTranslation = _showLyricsTranslation;
            FsTranslateButton.Content = Loc.Get(_showLyricsTranslation ? "HideTranslation" : "Translate");
            return;
        }
        var trackId = _player.CurrentTrack?.Id;
        if (trackId is null) return;
        await RunLyricsTranslationAsync(trackId, _lyricsCts?.Token ?? CancellationToken.None, autoTriggered: false);
    }

    private async Task RunLyricsTranslationAsync(string trackId, CancellationToken ct, bool autoTriggered)
    {
        if (_lyricLines.Count == 0 || _isTranslatingLyrics || ct.IsCancellationRequested) return;
        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.TranslatedText))) return;

        var opVer = Interlocked.Increment(ref _translateOpVersion);
        _isTranslatingLyrics = true;
        FsTranslateButton.IsEnabled = false;
        try
        {
            var targetLang = _settings.Data.TranslateTargetLang;
            var batch = TranslationAligner.Prepare(_lyricLines.Select(l => l.Text).ToList());
            if (batch.OriginalIndices.Count == 0) return;
            var cached = _cache.GetTranslation(batch.PayloadText, targetLang);
            if (cached is null && (_isOffline || _settings.Data.ForceOfflineMode)) return;
            var translated = cached ?? await _api.TranslateAsync(batch.PayloadText, targetLang, ct);
            if (ct.IsCancellationRequested || opVer != Interlocked.Read(ref _translateOpVersion) || _player.CurrentTrack?.Id != trackId) return;
            if (cached is null) _cache.PutTranslation(batch.PayloadText, targetLang, translated);
            var aligned = TranslationAligner.Align(_lyricLines.Count, batch, translated);
            for (var i = 0; i < _lyricLines.Count; i++) { _lyricLines[i].TranslatedText = aligned[i]; _lyricLines[i].ShowTranslation = true; }
            _showLyricsTranslation = true;
            FsTranslateButton.Content = Loc.Get("HideTranslation");
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            if (!autoTriggered && opVer == Interlocked.Read(ref _translateOpVersion))
            {
                ShowStatus(string.Format(Loc.Get("TranslationFailedFormat"), ex.Message), InfoBarSeverity.Error);
            }
        }
        finally
        {
            // Scoped finally: never clobber state of a newer translation op on the next track!
            if (opVer == Interlocked.Read(ref _translateOpVersion))
            {
                _isTranslatingLyrics = false;
                FsTranslateButton.IsEnabled = _lyricLines.Count > 0;
            }
        }
    }

    private async void OnToggleLyricsRomanizationClick(object sender, RoutedEventArgs e)
    {
        if (_lyricLines.Count == 0 || _isRomanizingLyrics) return;
        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.RomanizedText)))
        {
            _showLyricsRomanization = !_showLyricsRomanization;
            foreach (var l in _lyricLines) l.ShowRomanization = _showLyricsRomanization;
            FsRomanizeButton.Content = Loc.Get(_showLyricsRomanization ? "HideRomanization" : "Romanize");
            return;
        }
        var trackId = _player.CurrentTrack?.Id;
        if (trackId is null) return;
        await RunLyricsRomanizationAsync(trackId, _lyricsCts?.Token ?? CancellationToken.None, autoTriggered: false);
    }

    private async Task RunLyricsRomanizationAsync(string trackId, CancellationToken ct, bool autoTriggered)
    {
        if (_lyricLines.Count == 0 || _isRomanizingLyrics || ct.IsCancellationRequested) return;
        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.RomanizedText))) return;

        var opVer = Interlocked.Increment(ref _romanizeOpVersion);
        _isRomanizingLyrics = true;
        FsRomanizeButton.IsEnabled = false;
        try
        {
            var batch = TranslationAligner.Prepare(_lyricLines.Select(l => l.Text).ToList());
            if (batch.OriginalIndices.Count == 0) return;
            var cached = _cache.GetTranslation(batch.PayloadText, Romanizer.CacheLangKey);
            string? romanized = cached;
            var shouldCache = false;
            if (romanized is null)
            {
                if (_isOffline || _settings.Data.ForceOfflineMode)
                {
                    romanized = Romanizer.RomanizeOffline(batch.PayloadText);
                }
                else
                {
                    try { romanized = await _api.RomanizeAsync(batch.PayloadText, ct); shouldCache = !string.IsNullOrWhiteSpace(romanized); }
                    catch (MwlApiException ex) when (ex.StatusCode == 404) { romanized = await Romanizer.RomanizeViaTranslateEndpointAsync(batch.PayloadText, ct); shouldCache = !string.IsNullOrWhiteSpace(romanized); }
                    catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex)) { romanized = Romanizer.RomanizeOffline(batch.PayloadText); }
                }
            }
            if (ct.IsCancellationRequested || opVer != Interlocked.Read(ref _romanizeOpVersion) || _player.CurrentTrack?.Id != trackId) return;
            if (shouldCache && !string.IsNullOrWhiteSpace(romanized)) _cache.PutTranslation(batch.PayloadText, Romanizer.CacheLangKey, romanized);
            var aligned = TranslationAligner.Align(_lyricLines.Count, batch, romanized ?? string.Empty);
            for (var i = 0; i < _lyricLines.Count; i++)
            {
                var candidate = aligned[i]?.Trim();
                var original = _lyricLines[i].Text.Trim();
                var isDup = !string.IsNullOrEmpty(candidate) && string.Equals(candidate, original, StringComparison.OrdinalIgnoreCase);
                _lyricLines[i].RomanizedText = isDup ? null : candidate;
                _lyricLines[i].ShowRomanization = true;
            }
            _showLyricsRomanization = true;
            FsRomanizeButton.Content = Loc.Get("HideRomanization");
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            if (!autoTriggered && opVer == Interlocked.Read(ref _romanizeOpVersion))
            {
                ShowStatus(string.Format(Loc.Get("RomanizationFailedFormat"), ex.Message), InfoBarSeverity.Error);
            }
        }
        finally
        {
            if (opVer == Interlocked.Read(ref _romanizeOpVersion))
            {
                _isRomanizingLyrics = false;
                FsRomanizeButton.IsEnabled = _lyricLines.Count > 0;
            }
        }
    }

    private void OnLyricLineClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is LyricLineViewModel line && line.IsSynced) _player.Seek(line.Time);
    }

    private void OnProgressTick(object? sender, object e)
    {
        var track = _player.CurrentTrack;
        if (track is null) return;
        var pos = _player.Position;
        var dur = _player.Duration;
        if (!_isUserSeeking)
        {
            _isUpdatingSeek = true;
            try
            {
                if (dur > TimeSpan.Zero && double.IsFinite(dur.TotalSeconds))
                {
                    SeekSlider.Maximum = dur.TotalSeconds;
                    SeekSlider.Value = Math.Clamp(pos.TotalSeconds, 0, dur.TotalSeconds);
                    FsSeekSlider.Maximum = dur.TotalSeconds;
                    FsSeekSlider.Value = Math.Clamp(pos.TotalSeconds, 0, dur.TotalSeconds);
                    MiniProgressBar.Maximum = dur.TotalSeconds;
                    MiniProgressBar.Value = Math.Clamp(pos.TotalSeconds, 0, dur.TotalSeconds);
                    var durText = TrackRowViewModel.FormatTime(dur);
                    TotalTimeText.Text = durText;
                    FsTotalTimeText.Text = durText;
                    _player.UpdateSmtcTimeline(pos, dur);
                }
                var posText = TrackRowViewModel.FormatTime(pos);
                CurrentTimeText.Text = posText;
                FsCurrentTimeText.Text = posText;
            }
            finally { _isUpdatingSeek = false; }
        }

        if (_parsedLyrics.IsSynced && _lyricLines.Count > 0)
        {
            var nextIdx = LrcParser.FindActiveIndex(_parsedLyrics, pos);
            if (nextIdx != _activeLyricIdx)
            {
                _activeLyricIdx = nextIdx;
                for (var i = 0; i < _lyricLines.Count; i++)
                    _lyricLines[i].SetDistance(_activeLyricIdx < 0 ? 1 + i : Math.Abs(i - _activeLyricIdx));
                if (_activeLyricIdx >= 0 && _activeLyricIdx < _lyricLines.Count) ScrollToActiveLyric(force: false);
            }
        }
    }

    private void ScrollToActiveLyric(bool force)
    {
        if (!force && DateTimeOffset.UtcNow < _manualScrollUntil) return;
        if (_activeLyricIdx < 0 || _activeLyricIdx >= _lyricLines.Count) return;
        var item = _lyricLines[_activeLyricIdx];

        void ScrollList(ListView lv)
        {
            if (lv.ContainerFromIndex(_activeLyricIdx) is FrameworkElement container && FindDescendant<ScrollViewer>(lv) is { } sv)
            {
                try
                {
                    var pt = container.TransformToVisual(sv).TransformPoint(new global::Windows.Foundation.Point(0, 0));
                    var target = Math.Max(0, sv.VerticalOffset + pt.Y - (sv.ViewportHeight / 2) + (container.ActualHeight / 2));
                    sv.ChangeView(null, target, null, disableAnimation: force || !_settings.Data.EnableAnimations);
                    return;
                }
                catch { }
            }
            lv.ScrollIntoView(item, ScrollIntoViewAlignment.Default);
        }

        if (FullscreenOverlay.Visibility == Visibility.Visible) ScrollList(FsLyricsListView);
        if (_settings.Data.RightPanelMode == "lyrics") ScrollList(SideLyricsListView);
    }
}
