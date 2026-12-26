using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Mwl.Core.Media;
using Mwl.Core.Models;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private void OnTrackRowRightTapped(object sender, RightTappedRoutedEventArgs e)
    {
        if (e.OriginalSource is not FrameworkElement fe || fe.DataContext is not TrackRowViewModel row) return;
        BuildTrackContextMenu(row).ShowAt(fe, e.GetPosition(fe));
        e.Handled = true;
    }

    private void ShowTrackMoreMenu(TrackRowViewModel row, FrameworkElement? anchor)
    {
        if (anchor is null || !anchor.IsLoaded) return;
        try { BuildTrackContextMenu(row).ShowAt(anchor); }
        catch { }
    }

    private MenuFlyout BuildTrackContextMenu(TrackRowViewModel row)
    {
        var flyout = new MenuFlyout();

        var playItem = new MenuFlyoutItem { Text = Loc.Get("Play"), Icon = new FontIcon { Glyph = "\uE768" } };
        playItem.Click += async (_, _) => await _player.PlayTrackAsync(row.Track, [row.Track]);
        flyout.Items.Add(playItem);

        var playNextItem = new MenuFlyoutItem { Text = Loc.Get("PlayNext"), Icon = new FontIcon { Glyph = "\uE893" } };
        playNextItem.Click += (_, _) =>
        {
            _player.PlayNextInQueue(row.Track);
            ShowStatus(string.Format(Loc.Get("QueuedNext"), row.Title), InfoBarSeverity.Informational);
        };
        flyout.Items.Add(playNextItem);

        var addQueueItem = new MenuFlyoutItem { Text = Loc.Get("AddToQueue"), Icon = new FontIcon { Glyph = "\uE710" } };
        addQueueItem.Click += (_, _) =>
        {
            _player.AddToQueue(row.Track);
            ShowStatus(string.Format(Loc.Get("AddedToQueue"), row.Title), InfoBarSeverity.Informational);
        };
        flyout.Items.Add(addQueueItem);

        if (row.IsExternal && !row.InLibrary)
        {
            var importItem = new MenuFlyoutItem { Text = Loc.Get("ImportToLibrary"), Icon = new FontIcon { Glyph = "\uE896" } };
            importItem.Click += async (_, _) => await ImportExternalTrackAsync(row);
            flyout.Items.Add(importItem);
        }

        if (!row.IsExternal)
        {
            var likeItem = new MenuFlyoutItem
            {
                Text = Loc.Get(row.IsLiked ? "Unlike" : "Like"),
                Icon = new FontIcon { Glyph = row.IsLiked ? "\uE73E" : "\uEB51" },
            };
            likeItem.Click += async (_, _) => await ToggleLikeAsync(row.Id, !row.IsLiked);
            flyout.Items.Add(likeItem);

            var pinItem = new MenuFlyoutItem
            {
                Text = Loc.Get(row.IsPinned ? "SavedOfflineTooltip" : "SaveOfflineTooltip"),
                Icon = new FontIcon { Glyph = row.IsPinned ? "\uE73E" : "\uE896" },
            };
            pinItem.Click += async (_, _) => await TogglePinTrackAsync(row.Id);
            flyout.Items.Add(pinItem);

            var playlistSub = new MenuFlyoutSubItem { Text = Loc.Get("AddToPlaylist"), Icon = new FontIcon { Glyph = "\uE90B" } };
            var lists = _cache.GetMirrorPlaylists();
            if (lists.Count == 0)
            {
                playlistSub.Items.Add(new MenuFlyoutItem { Text = Loc.Get("EmptyPlaylists"), IsEnabled = false });
            }
            else
            {
                foreach (var p in lists)
                {
                    var pItem = new MenuFlyoutItem { Text = p.Name };
                    var captured = p;
                    pItem.Click += async (_, _) => await AddTrackToPlaylistAsync(captured, row.Id);
                    playlistSub.Items.Add(pItem);
                }
            }
            flyout.Items.Add(playlistSub);
        }

        // Sleep timer submenu
        var sleepSub = new MenuFlyoutSubItem { Text = Loc.Get("SleepTimer"), Icon = new FontIcon { Glyph = "\uEC92" } };
        PopulateSleepTimerItems(sleepSub.Items);
        flyout.Items.Add(sleepSub);

        flyout.Items.Add(new MenuFlyoutSeparator());

        var radioItem = new MenuFlyoutItem { Text = Loc.Get("StartRadio"), Icon = new FontIcon { Glyph = "\uE774" } };
        radioItem.Click += async (_, _) => await StartTrackRadioAsync(row.Track);
        flyout.Items.Add(radioItem);

        if (!row.IsExternal && !string.IsNullOrEmpty(row.Track.ArtistId))
        {
            var goArtistItem = new MenuFlyoutItem { Text = Loc.Get("GoToArtist"), Icon = new FontIcon { Glyph = "\uE77B" } };
            var artistId = row.Track.ArtistId;
            goArtistItem.Click += async (_, _) => await OpenArtistDetailAsync(artistId);
            flyout.Items.Add(goArtistItem);
        }

        if (!row.IsExternal && !string.IsNullOrEmpty(row.Track.AlbumId))
        {
            var goAlbumItem = new MenuFlyoutItem { Text = Loc.Get("GoToAlbum"), Icon = new FontIcon { Glyph = "\uE93C" } };
            var albumId = row.Track.AlbumId;
            goAlbumItem.Click += async (_, _) => await OpenAlbumDetailAsync(albumId);
            flyout.Items.Add(goAlbumItem);
        }

        var detailsItem = new MenuFlyoutItem { Text = Loc.Get("TrackDetails"), Icon = new FontIcon { Glyph = "\uE946" } };
        detailsItem.Click += async (_, _) => await ShowTrackDetailsDialogAsync(row);
        flyout.Items.Add(detailsItem);

        if (_activeNav == "playlist" && _openedPlaylist is not null && row.RemoveFromPlaylistVisibility == Visibility.Visible)
        {
            flyout.Items.Add(new MenuFlyoutSeparator());
            var expectedPlaylistId = _openedPlaylist.Id;
            var removeItem = new MenuFlyoutItem { Text = Loc.Get("RemoveFromPlaylist"), Icon = new FontIcon { Glyph = "\uE74D" } };
            removeItem.Click += async (_, _) => await RemoveTrackFromOpenedPlaylistAsync(expectedPlaylistId, row);
            flyout.Items.Add(removeItem);
        }

        return flyout;
    }

    private MenuFlyout BuildQueueItemContextMenu(QueueItemViewModel item)
    {
        var flyout = new MenuFlyout();
        var playItem = new MenuFlyoutItem { Text = Loc.Get("Play"), Icon = new FontIcon { Glyph = "\uE768" } };
        playItem.Click += async (_, _) => await _player.PlayQueueIndexAsync(item.QueueIndex);
        flyout.Items.Add(playItem);

        var removeItem = new MenuFlyoutItem { Text = Loc.Get("Remove"), Icon = new FontIcon { Glyph = "\uE74D" } };
        removeItem.Click += (_, _) => _player.RemoveFromQueue(item.QueueIndex);
        flyout.Items.Add(removeItem);

        if (!string.IsNullOrEmpty(item.Track.ArtistId))
        {
            flyout.Items.Add(new MenuFlyoutSeparator());
            var artistItem = new MenuFlyoutItem { Text = Loc.Get("GoToArtist"), Icon = new FontIcon { Glyph = "\uE77B" } };
            artistItem.Click += async (_, _) => await OpenArtistDetailAsync(item.Track.ArtistId);
            flyout.Items.Add(artistItem);
        }
        if (!string.IsNullOrEmpty(item.Track.AlbumId))
        {
            var albumItem = new MenuFlyoutItem { Text = Loc.Get("GoToAlbum"), Icon = new FontIcon { Glyph = "\uE93C" } };
            albumItem.Click += async (_, _) => await OpenAlbumDetailAsync(item.Track.AlbumId);
            flyout.Items.Add(albumItem);
        }
        return flyout;
    }

    private MenuFlyout? BuildLibraryItemContextMenu(LibraryItemViewModel item)
    {
        var flyout = new MenuFlyout();
        switch (item.Kind)
        {
            case "playlist" when item.EntityId is not null:
                var openPl = new MenuFlyoutItem { Text = Loc.Get("Play"), Icon = new FontIcon { Glyph = "\uE768" } };
                openPl.Click += async (_, _) => await PlayPlaylistByIdAsync(item.EntityId);
                flyout.Items.Add(openPl);

                var delPl = new MenuFlyoutItem { Text = Loc.Get("Delete"), Icon = new FontIcon { Glyph = "\uE74D" } };
                delPl.Click += async (_, _) => await ConfirmAndDeletePlaylistAsync(item.EntityId, returnToList: _openedPlaylist?.Id == item.EntityId);
                flyout.Items.Add(delPl);
                return flyout;
            case "artist" when item.EntityId is not null:
                var openAr = new MenuFlyoutItem { Text = Loc.Get("GoToArtist"), Icon = new FontIcon { Glyph = "\uE77B" } };
                openAr.Click += async (_, _) => await OpenArtistDetailAsync(item.EntityId);
                flyout.Items.Add(openAr);

                var radioAr = new MenuFlyoutItem { Text = Loc.Get("StartArtistRadio"), Icon = new FontIcon { Glyph = "\uE774" } };
                radioAr.Click += async (_, _) => await StartArtistRadioAsync(item.EntityId, item.Title);
                flyout.Items.Add(radioAr);
                return flyout;
            case "album" when item.EntityId is not null:
                var openAl = new MenuFlyoutItem { Text = Loc.Get("GoToAlbum"), Icon = new FontIcon { Glyph = "\uE93C" } };
                openAl.Click += async (_, _) => await OpenAlbumDetailAsync(item.EntityId);
                flyout.Items.Add(openAl);
                return flyout;
            default:
                return null;
        }
    }

    private async Task ShowTrackDetailsDialogAsync(TrackRowViewModel row)
    {
        var t = row.Track;
        var lines = new List<string>
        {
            $"Title: {t.Title}",
            $"Artist: {t.ArtistName}",
            $"Album: {t.AlbumTitle}",
            $"Duration: {row.DurationDisplay}",
        };
        if (row.IsExternal)
        {
            lines.Add($"Source: {row.ExternalProvider?.ToUpperInvariant() ?? "ONLINE"} ({(row.IsPreview ? "30s Preview" : "Full stream")})");
            lines.Add($"In Library: {(row.InLibrary ? "Yes" : "No")}");
        }
        else
        {
            if (t.Year.HasValue) lines.Add($"Year: {t.Year}");
            if (!string.IsNullOrWhiteSpace(t.Genre)) lines.Add($"Genre: {t.Genre}");
            lines.Add($"Format: {AudioQualityFormatter.FormatFullBadge(t)}");
            lines.Add($"File Size: {AudioQualityFormatter.FormatBytes(t.FileSize)}");
            lines.Add($"Offline: {(row.IsPinned ? "Pinned" : "Not pinned")}");
        }

        var dialog = new ContentDialog
        {
            Title = Loc.Get("TrackDetails"),
            Content = new TextBlock { Text = string.Join("\n", lines), TextWrapping = TextWrapping.Wrap, LineHeight = 22 },
            CloseButtonText = Loc.Get("ClosePanel"),
            XamlRoot = RootGrid.XamlRoot,
        };
        await ShowDialogAsync(dialog);
    }

    private void OnHoverCardContainerChanging(ListViewBase sender, ContainerContentChangingEventArgs args)
    {
        if (args.ItemContainer is not FrameworkElement container) return;
        container.PointerEntered -= OnCardPointerEntered;
        container.PointerExited -= OnCardPointerExited;
        if (!args.InRecycleQueue)
        {
            container.PointerEntered += OnCardPointerEntered;
            container.PointerExited += OnCardPointerExited;
        }
    }

    private void OnTrackRowContainerChanging(ListViewBase sender, ContainerContentChangingEventArgs args)
    {
        if (args.ItemContainer is not FrameworkElement container) return;
        container.PointerEntered -= OnTrackContainerPointerEntered;
        container.PointerExited -= OnTrackContainerPointerExited;
        if (!args.InRecycleQueue)
        {
            container.PointerEntered += OnTrackContainerPointerEntered;
            container.PointerExited += OnTrackContainerPointerExited;
            ApplyTrackRowLayoutForContainer(sender, args.ItemContainer);
        }
    }

    private static void OnCardPointerEntered(object sender, PointerRoutedEventArgs e)
    {
        if (sender is FrameworkElement fe) SetCardHover(fe.DataContext, true);
    }

    private static void OnCardPointerExited(object sender, PointerRoutedEventArgs e)
    {
        if (sender is FrameworkElement fe) SetCardHover(fe.DataContext, false);
    }

    private static void SetCardHover(object? dataContext, bool hovered)
    {
        switch (dataContext)
        {
            case AlbumCardViewModel al: al.IsHovered = hovered; break;
            case ArtistCardViewModel ar: ar.IsHovered = hovered; break;
            case QuickPickViewModel qp: qp.IsHovered = hovered; break;
            case MixCardViewModel mx: mx.IsHovered = hovered; break;
        }
    }

    private static void OnTrackContainerPointerEntered(object sender, PointerRoutedEventArgs e)
    {
        if (sender is FrameworkElement { DataContext: TrackRowViewModel row }) row.IsHovered = true;
    }

    private static void OnTrackContainerPointerExited(object sender, PointerRoutedEventArgs e)
    {
        if (sender is FrameworkElement { DataContext: TrackRowViewModel row }) row.IsHovered = false;
    }
}
