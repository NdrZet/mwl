using System.Collections.Specialized;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Mwl.Core.Models;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private bool _suppressQueueReorder;
    private int _pendingDragFromIdx = -1;
    private string _queueSubTab = "queue"; // queue | recent
    private long _rightNpVersion;
    private bool _rightPanelDrawerOpen;

    private bool IsRightPanelNarrow => MainShellGrid.ActualWidth > 0 && MainShellGrid.ActualWidth < 1344;

    private void OnBarCoverClick(object sender, RoutedEventArgs e)
    {
        if (IsRightPanelNarrow)
        {
            if (_rightPanelDrawerOpen && _settings.Data.RightPanelMode == "nowplaying") SetRightPanelMode("none");
            else SetRightPanelMode("nowplaying", openDrawerIfNarrow: true);
            return;
        }
        if (_settings.Data.RightPanelMode == "nowplaying") SetRightPanelMode("none");
        else SetRightPanelMode("nowplaying");
    }

    private void OnToggleNowPlayingPanelClick(object sender, RoutedEventArgs e)
    {
        if (IsRightPanelNarrow)
        {
            if (_rightPanelDrawerOpen && _settings.Data.RightPanelMode == "nowplaying") SetRightPanelMode("none");
            else SetRightPanelMode("nowplaying", openDrawerIfNarrow: true);
            return;
        }
        SetRightPanelMode(_settings.Data.RightPanelMode == "nowplaying" ? "none" : "nowplaying");
    }

    private void OnToggleLyricsPanelClick(object sender, RoutedEventArgs e)
    {
        if (IsRightPanelNarrow)
        {
            if (_rightPanelDrawerOpen && _settings.Data.RightPanelMode == "lyrics") SetRightPanelMode("none");
            else SetRightPanelMode("lyrics", openDrawerIfNarrow: true);
            return;
        }
        SetRightPanelMode(_settings.Data.RightPanelMode == "lyrics" ? "none" : "lyrics");
    }

    private void OnToggleQueueClick(object sender, RoutedEventArgs e)
    {
        if (IsRightPanelNarrow)
        {
            if (_rightPanelDrawerOpen && _settings.Data.RightPanelMode == "queue") SetRightPanelMode("none");
            else SetRightPanelMode("queue", openDrawerIfNarrow: true);
            return;
        }
        SetRightPanelMode(_settings.Data.RightPanelMode == "queue" ? "none" : "queue");
    }

    private void OnShowRightNowPlayingClick(object sender, RoutedEventArgs e) => SetRightPanelMode("nowplaying", openDrawerIfNarrow: true);
    private void OnCloseRightPanelClick(object sender, RoutedEventArgs e)
    {
        _rightPanelDrawerOpen = false;
        if (IsRightPanelNarrow) ApplyRightPanelLayout();
        else SetRightPanelMode("none");
    }
    private void OnRightDrawerBackdropTapped(object sender, TappedRoutedEventArgs e)
    {
        _rightPanelDrawerOpen = false;
        ApplyRightPanelLayout();
    }
    private void OnSwitchRightToQueueClick(object sender, RoutedEventArgs e) => SetRightPanelMode("queue", openDrawerIfNarrow: true);

    private void SetRightPanelMode(string mode, bool openDrawerIfNarrow = false)
    {
        _settings.Data.RightPanelMode = mode;
        _settings.Save();
        if (mode == "none") _rightPanelDrawerOpen = false;
        else if (IsRightPanelNarrow && openDrawerIfNarrow) _rightPanelDrawerOpen = true;
        ApplyRightPanelLayout();
        if (mode == "queue") RefreshQueueUI();
        else if (mode == "nowplaying") _ = UpdateRightNowPlayingAsync(_player.CurrentTrack);
        else if (mode == "lyrics") ScrollToActiveLyric(force: true);
    }

    private void ApplyRightPanelLayout()
    {
        var mode = _settings.Data.RightPanelMode;
        var w = MainShellGrid.ActualWidth;
        var narrow = w > 0 && w < 1344;
        if (!narrow) _rightPanelDrawerOpen = false;

        var drawerOpen = narrow && mode != "none" && _rightPanelDrawerOpen;
        var dockedOpen = !narrow && mode != "none";
        var contentVisible = dockedOpen || drawerOpen;

        if (drawerOpen)
        {
            RightPanelColumn.Width = new GridLength(36);
            Grid.SetColumn(RightPanelBorder, 1);
            Grid.SetColumnSpan(RightPanelBorder, 2);
            RightPanelBorder.HorizontalAlignment = HorizontalAlignment.Right;
            RightPanelBorder.Width = Math.Min(340, Math.Max(280, w - 96));
            RightPanelBorder.Background = ThemeBrushes.Get("SolidBackgroundFillColorBaseBrush");
            RightDrawerBackdrop.Visibility = Visibility.Visible;
        }
        else
        {
            Grid.SetColumn(RightPanelBorder, 2);
            Grid.SetColumnSpan(RightPanelBorder, 1);
            RightPanelBorder.HorizontalAlignment = HorizontalAlignment.Stretch;
            RightPanelBorder.Width = double.NaN;
            RightPanelBorder.Background = ThemeBrushes.Get("LayerFillColorDefaultBrush");
            RightDrawerBackdrop.Visibility = Visibility.Collapsed;
            var dockedWidth = w >= 1584 ? 344 : 320;
            RightPanelColumn.Width = new GridLength(dockedOpen ? dockedWidth : 36);
        }

        RightPanelContent.Visibility = contentVisible ? Visibility.Visible : Visibility.Collapsed;
        RightPeekOpenBtn.Visibility = contentVisible ? Visibility.Collapsed : Visibility.Visible;

        RightNowPlayingHeader.Visibility = mode == "nowplaying" ? Visibility.Visible : Visibility.Collapsed;
        RightNowPlayingView.Visibility = mode == "nowplaying" ? Visibility.Visible : Visibility.Collapsed;
        RightQueueHeader.Visibility = mode == "queue" ? Visibility.Visible : Visibility.Collapsed;
        RightQueueView.Visibility = mode == "queue" ? Visibility.Visible : Visibility.Collapsed;
        RightLyricsHeader.Visibility = mode == "lyrics" ? Visibility.Visible : Visibility.Collapsed;
        RightLyricsView.Visibility = mode == "lyrics" ? Visibility.Visible : Visibility.Collapsed;

        UpdateRightPanelToggleButtons();
    }

    private void UpdateRightPanelToggleButtons()
    {
        var mode = _settings.Data.RightPanelMode;
        var visuallyOpen = !IsRightPanelNarrow || _rightPanelDrawerOpen;
        var accent = ThemeBrushes.Accent;
        var muted = ThemeBrushes.TextSecondary;

        NpToggleIcon.Foreground = visuallyOpen && mode == "nowplaying" ? accent : muted;
        NpToggleDot.Visibility = visuallyOpen && mode == "nowplaying" ? Visibility.Visible : Visibility.Collapsed;
        LyricsToggleIcon.Foreground = visuallyOpen && mode == "lyrics" ? accent : muted;
        LyricsToggleDot.Visibility = visuallyOpen && mode == "lyrics" ? Visibility.Visible : Visibility.Collapsed;
        QueueToggleIcon.Foreground = visuallyOpen && mode == "queue" ? accent : muted;
        QueueToggleDot.Visibility = visuallyOpen && mode == "queue" ? Visibility.Visible : Visibility.Collapsed;
    }

    private void UpdateRightNpBadgeVisibility()
    {
        var track = _player.CurrentTrack;
        if (track is null)
        {
            RightNpBadge.Visibility = Visibility.Collapsed;
            return;
        }
        if (_externalTracksById.TryGetValue(track.Id, out var ext))
        {
            RightNpBadgeText.Text = ext.IsPreview ? Loc.Get("Preview30s") : Loc.Get("OnlineBadge");
            RightNpBadge.Visibility = Visibility.Visible;
        }
        else
        {
            var badge = Mwl.Core.Media.AudioQualityFormatter.FormatFullBadge(track);
            RightNpBadgeText.Text = badge;
            RightNpBadge.Visibility = _settings.Data.ShowAudioQualityBadges && !string.IsNullOrEmpty(badge)
                ? Visibility.Visible
                : Visibility.Collapsed;
        }
    }

    private void OnRightNpMoreClick(object sender, RoutedEventArgs e)
    {
        var current = _player.CurrentTrack;
        if (current is null || sender is not FrameworkElement anchor) return;
        var row = FindTrackRow(current.Id) ?? BuildTrackRow(current, 1);
        BuildTrackContextMenu(row).ShowAt(anchor);
    }

    private async Task UpdateRightNowPlayingAsync(TrackDto? track)
    {
        var version = Interlocked.Increment(ref _rightNpVersion);
        if (track is null)
        {
            RightNpTitle.Text = Loc.Get("NothingPlaying");
            RightNpArtist.Text = Loc.Get("SelectTrack");
            RightNpContextText.Text = Loc.Get("NowPlaying");
            RightNpCoverImage.Source = null;
            RightNpNoCoverIcon.Visibility = Visibility.Visible;
            RightNpBadge.Visibility = Visibility.Collapsed;
            RightAboutArtistCard.Visibility = Visibility.Collapsed;
            RightNextQueueCard.Visibility = Visibility.Collapsed;
            return;
        }

        RightNpContextText.Text = string.IsNullOrEmpty(track.AlbumTitle) ? Loc.Get("NowPlaying") : track.AlbumTitle;
        RightNpTitle.Text = track.Title;
        RightNpArtist.Text = track.ArtistName;
        RightNpLikeIcon.Glyph = track.IsLiked ? "\uE73E" : "\uEB51";
        RightNpLikeIcon.Foreground = track.IsLiked ? ThemeBrushes.Accent : ThemeBrushes.TextSecondary;

        UpdateRightNpBadgeVisibility();

        // Next in queue card
        UpdateRightNextQueueCard();

        // Cover art
        try
        {
            string? coverPath = _externalTracksById.TryGetValue(track.Id, out var eMeta) && !string.IsNullOrWhiteSpace(eMeta.CoverUrl)
                ? await _covers.GetCachedOrFetchExternalCoverPathAsync(track.Id, eMeta.CoverUrl)
                : await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "full");
            if (version != Interlocked.Read(ref _rightNpVersion)) return;
            if (coverPath is not null)
            {
                RightNpCoverImage.Source = CoverLoaderService.CreateBitmapFromFile(coverPath, decodePixelWidth: 320);
                RightNpNoCoverIcon.Visibility = Visibility.Collapsed;
            }
            else
            {
                RightNpCoverImage.Source = null;
                RightNpNoCoverIcon.Visibility = Visibility.Visible;
            }
        }
        catch
        {
            if (version != Interlocked.Read(ref _rightNpVersion)) return;
            RightNpCoverImage.Source = null;
            RightNpNoCoverIcon.Visibility = Visibility.Visible;
        }

        // About the artist card (render cached immediately; keep cached card visible on transient API error)
        if (string.IsNullOrEmpty(track.ArtistId) || _externalTracksById.ContainsKey(track.Id))
        {
            RightAboutArtistCard.Visibility = Visibility.Collapsed;
            return;
        }

        var hasCachedCard = false;
        try
        {
            var artistInfo = _cache.GetMirrorArtistDetail(track.ArtistId);
            string? bio = Loc.CurrentLanguage == "ru" && !string.IsNullOrWhiteSpace(artistInfo?.BioRu)
                ? artistInfo.BioRu
                : artistInfo?.BioEn;
            string? imgUrl = artistInfo?.BannerUrl ?? artistInfo?.ThumbUrl;

            async Task RenderAboutCardAsync(string? cardBio, string? cardImgUrl)
            {
                RightAboutArtistName.Text = track.ArtistName;
                RightAboutArtistBio.Text = cardBio ?? string.Empty;
                RightAboutArtistBio.Visibility = string.IsNullOrWhiteSpace(cardBio) ? Visibility.Collapsed : Visibility.Visible;
                RightAboutArtistCard.Visibility = Visibility.Visible;
                if (!string.IsNullOrWhiteSpace(cardImgUrl))
                {
                    var path = await _covers.GetCachedOrFetchArtistImagePathAsync(track.ArtistId, "thumb", cardImgUrl);
                    if (path is not null && version == Interlocked.Read(ref _rightNpVersion))
                    {
                        RightAboutArtistImg.Source = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 360);
                    }
                }
            }

            if (!string.IsNullOrWhiteSpace(bio) || !string.IsNullOrWhiteSpace(imgUrl))
            {
                hasCachedCard = true;
                RightAboutArtistImg.Source = null;
                await RenderAboutCardAsync(bio, imgUrl);
                if (version != Interlocked.Read(ref _rightNpVersion)) return;
            }

            if (string.IsNullOrWhiteSpace(bio) && !_isOffline)
            {
                var info = await _api.GetArtistInfoAsync(track.ArtistId);
                if (version != Interlocked.Read(ref _rightNpVersion)) return;
                _cache.UpsertArtistInfo(info);
                bio = Loc.CurrentLanguage == "ru" && !string.IsNullOrWhiteSpace(info.BioRu) ? info.BioRu : info.BioEn;
                imgUrl = info.BannerUrl ?? info.ThumbUrl ?? imgUrl;
                if (!string.IsNullOrWhiteSpace(bio) || !string.IsNullOrWhiteSpace(imgUrl))
                {
                    hasCachedCard = true;
                    await RenderAboutCardAsync(bio, imgUrl);
                }
            }

            if (version == Interlocked.Read(ref _rightNpVersion) && !hasCachedCard)
            {
                RightAboutArtistCard.Visibility = Visibility.Collapsed;
            }
        }
        catch
        {
            if (version == Interlocked.Read(ref _rightNpVersion) && !hasCachedCard)
            {
                RightAboutArtistCard.Visibility = Visibility.Collapsed;
            }
        }
    }

    private async void UpdateRightNextQueueCard()
    {
        var q = _player.Queue;
        var nextIdx = _player.CurrentIndex + 1;
        if (nextIdx < 0 || nextIdx >= q.Count)
        {
            RightNextQueueCard.Visibility = Visibility.Collapsed;
            return;
        }
        var next = q[nextIdx];
        RightNextTitle.Text = next.Title;
        RightNextArtist.Text = next.ArtistName;
        RightNextCover.Source = null;
        RightNextNoCover.Visibility = Visibility.Visible;
        RightNextQueueCard.Visibility = Visibility.Visible;

        try
        {
            string? path = _externalTracksById.TryGetValue(next.Id, out var ext) && !string.IsNullOrWhiteSpace(ext.CoverUrl)
                ? await _covers.GetCachedOrFetchExternalCoverPathAsync(next.Id, ext.CoverUrl)
                : await _covers.GetCachedOrFetchTrackCoverPathAsync(next.Id, next.CoverHash, "thumb");
            if (path is not null && RightNextTitle.Text == next.Title)
            {
                RightNextCover.Source = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 44);
                RightNextNoCover.Visibility = Visibility.Collapsed;
            }
        }
        catch { }
    }

    private async void OnPlayNextQueueCardClick(object sender, RoutedEventArgs e)
    {
        var nextIdx = _player.CurrentIndex + 1;
        if (nextIdx >= 0 && nextIdx < _player.Queue.Count)
        {
            await _player.PlayQueueIndexAsync(nextIdx);
        }
    }

    private void RefreshQueueTabColors()
    {
        QueueTabBtn.Foreground = _queueSubTab == "queue" ? ThemeBrushes.TextPrimary : ThemeBrushes.TextSecondary;
        RecentTabBtn.Foreground = _queueSubTab == "recent" ? ThemeBrushes.TextPrimary : ThemeBrushes.TextSecondary;
    }

    private void OnQueueTabClick(object sender, RoutedEventArgs e)
    {
        _queueSubTab = "queue";
        RefreshQueueTabColors();
        QueueTabUnderline.Visibility = Visibility.Visible;
        RecentTabUnderline.Visibility = Visibility.Collapsed;
        QueueToolbarRow.Visibility = Visibility.Visible;
        QueueListView.Visibility = Visibility.Visible;
        RecentPlayedListView.Visibility = Visibility.Collapsed;
        QueueEmptyText.Text = Loc.Get("EmptyQueue");
        QueueEmptyText.Visibility = _queueItems.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void OnRecentTabClick(object sender, RoutedEventArgs e)
    {
        _queueSubTab = "recent";
        RefreshQueueTabColors();
        QueueTabUnderline.Visibility = Visibility.Collapsed;
        RecentTabUnderline.Visibility = Visibility.Visible;
        QueueToolbarRow.Visibility = Visibility.Collapsed;
        QueueListView.Visibility = Visibility.Collapsed;
        RecentPlayedListView.Visibility = Visibility.Visible;
        RefreshRecentPlayedUI();
    }

    private void RecordRecentlyPlayedLocal(TrackDto track)
    {
        _recentPlayedTracks.RemoveAll(t => t.Id == track.Id);
        _recentPlayedTracks.Insert(0, track);
        if (_recentPlayedTracks.Count > 50) _recentPlayedTracks.RemoveAt(_recentPlayedTracks.Count - 1);
        if (_queueSubTab == "recent") RefreshRecentPlayedUI();
    }

    private void RefreshRecentPlayedUI()
    {
        _recentQueueItems.Clear();
        var currentId = _player.CurrentTrack?.Id;
        for (var i = 0; i < _recentPlayedTracks.Count; i++)
        {
            var t = _recentPlayedTracks[i];
            var isPreview = _externalTracksById.TryGetValue(t.Id, out var ext) && ext.IsPreview;
            var vm = new QueueItemViewModel(t, i, t.Id == currentId, isPreview);
            _recentQueueItems.Add(vm);
            _ = LoadQueueItemCoverAsync(vm);
        }
        if (_queueSubTab == "recent")
        {
            QueueEmptyText.Text = Loc.Get("EmptyRecentlyPlayed");
            QueueEmptyText.Visibility = _recentQueueItems.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        }
    }

    private void OnClearQueueClick(object sender, RoutedEventArgs e) => _player.ClearQueue();

    private async void OnQueueItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is QueueItemViewModel item) await _player.PlayQueueIndexAsync(item.QueueIndex);
    }

    private async void OnQueueRecentItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is QueueItemViewModel item) await _player.PlayTrackAsync(item.Track, _recentPlayedTracks.ToList());
    }

    private void OnQueueItemRightTapped(object sender, RightTappedRoutedEventArgs e)
    {
        if (e.OriginalSource is not FrameworkElement fe || fe.DataContext is not QueueItemViewModel item) return;
        BuildQueueItemContextMenu(item).ShowAt(fe, e.GetPosition(fe));
        e.Handled = true;
    }

    private void OnQueueItemsCollectionChanged(object? sender, NotifyCollectionChangedEventArgs e)
    {
        if (_suppressQueueReorder) return;
        if (e.Action == NotifyCollectionChangedAction.Remove && e.OldItems?.Count == 1)
        {
            _pendingDragFromIdx = e.OldStartingIndex;
        }
        else if (e.Action == NotifyCollectionChangedAction.Add && _pendingDragFromIdx >= 0)
        {
            var from = _pendingDragFromIdx;
            _pendingDragFromIdx = -1;
            var to = e.NewStartingIndex;
            if (from != to)
            {
                DispatcherQueue.TryEnqueue(() => _player.MoveQueueItem(from, to));
            }
        }
        else
        {
            // Reset stale drag index on unexpected collection mutations or cancelled drags.
            _pendingDragFromIdx = -1;
        }
    }

    private void RefreshQueueUI()
    {
        _suppressQueueReorder = true;
        _pendingDragFromIdx = -1;
        try
        {
            _queueItems.Clear();
            var list = _player.Queue;
            var currentIdx = _player.CurrentIndex;
            for (var i = 0; i < list.Count; i++)
            {
                var t = list[i];
                var isPreview = _externalTracksById.TryGetValue(t.Id, out var ext) && ext.IsPreview;
                var capturedIdx = i;
                var vm = new QueueItemViewModel(t, i, i == currentIdx, isPreview, idx => _player.RemoveFromQueue(idx));
                _queueItems.Add(vm);
                _ = LoadQueueItemCoverAsync(vm);
            }
            if (_queueSubTab == "queue")
            {
                QueueEmptyText.Text = Loc.Get("EmptyQueue");
                QueueEmptyText.Visibility = _queueItems.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            }
            UpdateShuffleAndRepeatUI();
            UpdateRightNextQueueCard();
        }
        finally
        {
            _suppressQueueReorder = false;
        }
    }

    private async Task LoadQueueItemCoverAsync(QueueItemViewModel item)
    {
        try
        {
            string? path = _externalTracksById.TryGetValue(item.Track.Id, out var ext) && !string.IsNullOrWhiteSpace(ext.CoverUrl)
                ? await _covers.GetCachedOrFetchExternalCoverPathAsync(item.Track.Id, ext.CoverUrl)
                : await _covers.GetCachedOrFetchTrackCoverPathAsync(item.Track.Id, item.Track.CoverHash, "thumb");
            if (path is not null)
            {
                DispatcherQueue.TryEnqueue(() => item.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 44));
            }
        }
        catch { }
    }
}
