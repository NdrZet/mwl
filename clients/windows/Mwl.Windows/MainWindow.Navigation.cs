using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Mwl.Core.Models;
using Mwl.Core.Navigation;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private readonly NavigationHistory<NavRoute> _navHistory = new();
    private string _activeNav = "home";
    private string _libraryFilter = "all";
    private string _libraryQuery = string.Empty;
    private string? _activeContextKey; // e.g., "liked", "downloads", "playlist:<id>", "album:<id>", "artist:<id>"
    private bool _responsiveCompactLib;

    private List<PlaylistDto> _sidebarPlaylists = [];
    private List<ArtistDto> _sidebarArtists = [];
    private List<AlbumDto> _sidebarAlbums = [];

    private void UpdateNavButtons()
    {
        NavBackBtn.IsEnabled = _navHistory.CanGoBack;
        NavForwardBtn.IsEnabled = _navHistory.CanGoForward;
    }

    private async void OnNavBackClick(object sender, RoutedEventArgs e) => NavigateHistoryBack();
    private async void OnNavForwardClick(object sender, RoutedEventArgs e) => NavigateHistoryForward();

    private void NavigateHistoryBack()
    {
        var prev = _navHistory.GoBack();
        if (prev is null) return;
        UpdateNavButtons();
        _ = NavigateInternalAsync(prev, pushHistory: false);
    }

    private void NavigateHistoryForward()
    {
        var next = _navHistory.GoForward();
        if (next is null) return;
        UpdateNavButtons();
        _ = NavigateInternalAsync(next, pushHistory: false);
    }

    private async void OnTopHomeClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("home"));
    private async void OnTopDiscoverClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("discover"));
    private async void OnTopAdminClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("admin"));
    private async void OnTopStatsClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("stats"));
    private async void OnTopSettingsClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("settings"));

    private async void OnQuickNavClick(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tag)
        {
            await NavigateAsync(new NavRoute(tag));
        }
    }

    private Task NavigateAsync(string tag) => NavigateAsync(new NavRoute(tag));

    private Task NavigateAsync(NavRoute route) => NavigateInternalAsync(route, pushHistory: true);

    private async Task NavigateInternalAsync(NavRoute route, bool pushHistory)
    {
        if (pushHistory)
        {
            _navHistory.Push(route);
            UpdateNavButtons();
        }
        if (!_isOffline) StatusBanner.IsOpen = false;

        switch (route.Key)
        {
            case "home":
                SetActiveView("home", HomeView);
                _activeContextKey = null;
                HighlightLibraryActiveContext();
                await LoadHomeAsync();
                break;
            case "discover":
                SetActiveView("discover", DiscoverView);
                _activeContextKey = null;
                HighlightLibraryActiveContext();
                await LoadDiscoverHubAsync();
                break;
            case "search":
                SetActiveView("search", SearchView);
                _activeContextKey = null;
                HighlightLibraryActiveContext();
                await ExecuteSearchAsync(route.Query ?? GlobalSearchBox.Text.Trim());
                break;
            case "library":
                SetActiveView("library", TracksView);
                _activeContextKey = null;
                HighlightLibraryActiveContext();
                await LoadTracksViewAsync(likedOnly: false);
                break;
            case "liked":
                SetActiveView("liked", TracksView);
                _activeContextKey = "liked";
                HighlightLibraryActiveContext();
                await LoadTracksViewAsync(likedOnly: true);
                break;
            case "downloads":
                SetActiveView("downloads", TracksView);
                _activeContextKey = "downloads";
                HighlightLibraryActiveContext();
                LoadDownloadsView();
                break;
            case "albums":
                SetActiveView("albums", AlbumsView);
                await LoadAlbumsAsync();
                break;
            case "album":
                if (!string.IsNullOrEmpty(route.EntityId)) await OpenAlbumDetailAsync(route.EntityId, pushHistory: false);
                break;
            case "artists":
                SetActiveView("artists", ArtistsView);
                await LoadArtistsAsync();
                break;
            case "artist":
                if (!string.IsNullOrEmpty(route.EntityId)) await OpenArtistDetailAsync(route.EntityId, pushHistory: false);
                break;
            case "playlists":
                SetActiveView("playlists", PlaylistsView);
                await LoadPlaylistsAsync();
                break;
            case "playlist":
                if (!string.IsNullOrEmpty(route.EntityId)) await OpenPlaylistDetailAsync(route.EntityId, pushHistory: false);
                break;
            case "stats":
                SetActiveView("stats", StatsView);
                await LoadStatsAsync();
                break;
            case "admin":
                SetActiveView("admin", AdminView);
                await LoadAdminAsync();
                break;
            case "settings":
                SetActiveView("settings", SettingsView);
                await RenderSettingsAsync();
                break;
        }
    }

    private void SetActiveView(string navKey, FrameworkElement targetView)
    {
        _activeNav = navKey;
        if (navKey != "admin") _scanPollTimer?.Stop();
        if (navKey != "search") _searchDebounceTimer.Stop();
        _playlistReorderTimer.Stop();
        if (!string.IsNullOrEmpty(_pendingReorderPlaylistId)) _ = PersistPlaylistOrderAsync();

        HomeView.Visibility = Visibility.Collapsed;
        DiscoverView.Visibility = Visibility.Collapsed;
        TracksView.Visibility = Visibility.Collapsed;
        SearchView.Visibility = Visibility.Collapsed;
        AlbumsView.Visibility = Visibility.Collapsed;
        AlbumDetailView.Visibility = Visibility.Collapsed;
        ArtistsView.Visibility = Visibility.Collapsed;
        ArtistDetailView.Visibility = Visibility.Collapsed;
        PlaylistsView.Visibility = Visibility.Collapsed;
        PlaylistDetailView.Visibility = Visibility.Collapsed;
        StatsView.Visibility = Visibility.Collapsed;
        AdminView.Visibility = Visibility.Collapsed;
        SettingsView.Visibility = Visibility.Collapsed;

        targetView.Visibility = Visibility.Visible;

        TopHomeIcon.Foreground = navKey == "home" ? ThemeBrushes.TextPrimary : ThemeBrushes.TextSecondary;
        if (navKey is not ("album" or "artist" or "playlist" or "liked"))
        {
            SetCenterAmbientColor(navKey switch
            {
                "discover" => global::Windows.UI.Color.FromArgb(255, 14, 165, 233),
                "home" => ThemeBrushes.AccentColor,
                _ => global::Windows.UI.Color.FromArgb(255, 100, 116, 139),
            });
        }
    }

    private void OnToggleLibraryCollapseClick(object sender, RoutedEventArgs e)
    {
        _settings.Data.LibraryExpanded = !_settings.Data.LibraryExpanded;
        _settings.Save();
        ApplyLibraryLayout();
    }

    private void ApplyResponsiveShell()
    {
        var w = MainShellGrid.ActualWidth;
        if (w <= 0) return;

        var shouldCompact = w < 1080;
        if (shouldCompact != _responsiveCompactLib)
        {
            _responsiveCompactLib = shouldCompact;
        }
        ApplyLibraryLayout();
        ApplyRightPanelLayout();
        RefreshAllTrackTables();
    }

    private void ApplyLibraryLayout()
    {
        var w = MainShellGrid.ActualWidth;
        var expanded = _settings.Data.LibraryExpanded && !_responsiveCompactLib;
        var maxExpanded = w > 0 && w < 1424 ? 320 : 420;
        LibraryColumn.Width = new GridLength(expanded ? Math.Clamp(_settings.Data.LibraryWidth, 260, maxExpanded) : 72);
        LibraryInnerGrid.Padding = expanded ? new Thickness(8, 10, 8, 8) : new Thickness(0, 10, 0, 8);
        LibraryExpandedHeader.Visibility = expanded ? Visibility.Visible : Visibility.Collapsed;
        LibraryCollapsedHeader.Visibility = expanded ? Visibility.Collapsed : Visibility.Visible;
        LibraryFilterContainer.Visibility = expanded ? Visibility.Visible : Visibility.Collapsed;
        LibrarySearchRow.Visibility = expanded ? Visibility.Visible : Visibility.Collapsed;
        foreach (var item in _libraryItems)
        {
            item.IsCompact = !expanded;
            item.IsCompactRow = _settings.Data.LibraryCompactMode;
        }
    }

    private void OnLibraryFilterClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string filter) return;
        _libraryFilter = filter;
        var active = (Style)Application.Current.Resources["FluentPillActiveButtonStyle"];
        var inactive = (Style)Application.Current.Resources["FluentPillButtonStyle"];
        LibFilterAllBtn.Style = filter == "all" ? active : inactive;
        LibFilterPlaylistsBtn.Style = filter == "playlists" ? active : inactive;
        LibFilterArtistsBtn.Style = filter == "artists" ? active : inactive;
        LibFilterAlbumsBtn.Style = filter == "albums" ? active : inactive;
        LibFilterDownloadsBtn.Style = filter == "downloads" ? active : inactive;
        RebuildLibrarySidebar();
    }

    private void OnLibraryFilterTextChanged(object sender, TextChangedEventArgs e)
    {
        _libraryQuery = LibraryFilterBox.Text.Trim();
        RebuildLibrarySidebar();
    }

    private async void OnLibraryOpenFullViewClick(object sender, RoutedEventArgs e)
    {
        var target = _libraryFilter switch
        {
            "artists" => "artists",
            "albums" => "albums",
            "downloads" => "downloads",
            "playlists" => "playlists",
            _ => "library",
        };
        await NavigateAsync(new NavRoute(target));
    }

    private async Task LoadLibrarySidebarAsync()
    {
        try
        {
            _sidebarPlaylists = _cache.GetMirrorPlaylists().ToList();
            _sidebarArtists = _cache.GetMirrorArtists().Take(40).ToList();
            _sidebarAlbums = _cache.GetMirrorAlbums().Take(40).ToList();
            RebuildLibrarySidebar();

            if (_isOffline || _tokens.CurrentSession is null) return;
            var plTask = _api.GetPlaylistsAsync();
            var arTask = _api.GetArtistsAsync(limit: 40);
            var alTask = _api.GetAlbumsAsync(limit: 40);
            await Task.WhenAll(plTask, arTask, alTask);

            if (_tokens.CurrentSession is null) return;
            _sidebarPlaylists = plTask.Result.ToList();
            _sidebarArtists = arTask.Result.Items.ToList();
            _sidebarAlbums = alTask.Result.Items.ToList();
            _cache.UpsertPlaylists(_sidebarPlaylists);
            _cache.UpsertArtists(_sidebarArtists);
            _cache.UpsertAlbums(_sidebarAlbums);
            RebuildLibrarySidebar();
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            RebuildLibrarySidebar();
        }
        catch
        {
            // Keep cached sidebar contents on transient error.
        }
    }

    private void RebuildLibrarySidebar()
    {
        var compact = !(_settings.Data.LibraryExpanded && !_responsiveCompactLib);
        var compactRow = _settings.Data.LibraryCompactMode;
        var q = _libraryQuery;
        bool Matches(string s) => string.IsNullOrEmpty(q) || s.Contains(q, StringComparison.OrdinalIgnoreCase);

        _libraryItems.Clear();

        if (_libraryFilter is "all" or "playlists")
        {
            var likedTitle = Loc.Get("NavLiked");
            if (Matches(likedTitle))
            {
                _libraryItems.Add(new LibraryItemViewModel("liked", "liked", null, likedTitle, Loc.Get("TypePlaylist"), isPinned: true, isCompact: compact, isCompactRow: compactRow));
            }
        }
        if (_libraryFilter is "all" or "downloads")
        {
            var dlTitle = Loc.Get("NavDownloads");
            if (Matches(dlTitle))
            {
                var count = _cache.GetPinnedTrackIds().Count;
                _libraryItems.Add(new LibraryItemViewModel("downloads", "downloads", null, dlTitle, Loc.FormatTracks(count), isPinned: true, isCompact: compact, isCompactRow: compactRow));
            }
        }

        if (_libraryFilter is "all" or "playlists")
        {
            foreach (var p in _sidebarPlaylists)
            {
                if (!Matches(p.Name)) continue;
                _libraryItems.Add(new LibraryItemViewModel($"playlist:{p.Id}", "playlist", p.Id, p.Name, $"{Loc.Get("TypePlaylist")} · {Loc.FormatTracks(p.TrackCount)}", isCompact: compact, isCompactRow: compactRow));
            }
        }
        if (_libraryFilter is "all" or "artists")
        {
            foreach (var a in _sidebarArtists)
            {
                if (!Matches(a.Name)) continue;
                var item = new LibraryItemViewModel($"artist:{a.Id}", "artist", a.Id, a.Name, Loc.Get("TypeArtist"), coverHash: a.CoverHash, thumbUrl: a.ThumbUrl, isCompact: compact, isCompactRow: compactRow);
                _libraryItems.Add(item);
                _ = LoadLibraryItemArtworkAsync(item);
            }
        }
        if (_libraryFilter is "all" or "albums")
        {
            foreach (var al in _sidebarAlbums)
            {
                if (!Matches(al.Title) && !Matches(al.AlbumArtist)) continue;
                var item = new LibraryItemViewModel($"album:{al.Id}", "album", al.Id, al.Title, $"{Loc.Get("TypeAlbum")} · {al.AlbumArtist}", coverHash: al.CoverHash, isCompact: compact, isCompactRow: compactRow);
                _libraryItems.Add(item);
                _ = LoadLibraryItemArtworkAsync(item);
            }
        }

        HighlightLibraryActiveContext();
    }

    private void HighlightLibraryActiveContext()
    {
        foreach (var item in _libraryItems)
        {
            item.IsActiveContext = _activeContextKey is not null && item.Key == _activeContextKey;
        }
    }

    private async Task LoadLibraryItemArtworkAsync(LibraryItemViewModel item)
    {
        try
        {
            string? path = null;
            if (item.Kind == "artist" && item.EntityId is not null)
            {
                if (!string.IsNullOrWhiteSpace(item.ThumbUrl))
                    path = await _covers.GetCachedOrFetchArtistImagePathAsync(item.EntityId, "thumb", item.ThumbUrl);
                if (path is null && !string.IsNullOrWhiteSpace(item.CoverHash))
                    path = await _covers.GetCachedOrFetchArtistCoverPathAsync(item.EntityId, item.CoverHash, "thumb");
            }
            else if (item.Kind == "album" && item.EntityId is not null && !string.IsNullOrWhiteSpace(item.CoverHash))
            {
                path = await _covers.GetCachedOrFetchAlbumCoverPathAsync(item.EntityId, item.CoverHash, "thumb");
            }
            if (path is not null)
            {
                DispatcherQueue.TryEnqueue(() => item.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 48));
            }
        }
        catch { }
    }

    private async void OnLibraryItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not LibraryItemViewModel item) return;
        switch (item.Kind)
        {
            case "liked": await NavigateAsync(new NavRoute("liked")); break;
            case "downloads": await NavigateAsync(new NavRoute("downloads")); break;
            case "playlist": if (item.EntityId is not null) await OpenPlaylistDetailAsync(item.EntityId); break;
            case "artist": if (item.EntityId is not null) await OpenArtistDetailAsync(item.EntityId); break;
            case "album": if (item.EntityId is not null) await OpenAlbumDetailAsync(item.EntityId); break;
        }
    }

    private void OnLibraryItemRightTapped(object sender, RightTappedRoutedEventArgs e)
    {
        if (e.OriginalSource is not FrameworkElement fe || fe.DataContext is not LibraryItemViewModel item) return;
        var flyout = BuildLibraryItemContextMenu(item);
        if (flyout is null) return;
        flyout.ShowAt(fe, e.GetPosition(fe));
        e.Handled = true;
    }
}
