using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Mwl.Core.Models;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private long _homeVersion;
    private long _discoverVersion;
    private long _searchVersion;
    private CancellationTokenSource? _searchCts;
    private bool _suppressSearchBox;
    private string _pendingSearchQuery = string.Empty;
    private string _searchActiveChip = "all";
    private object? _searchTopResult;

    // ==================== HOME ====================

    private void OnHomeFilterClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string filter) return;
        _settings.Data.HomeFilter = filter;
        _settings.Save();
        ApplyHomeFilterPills();
        ApplyHomeSectionVisibility();
    }

    private void ApplyHomeFilterPills()
    {
        var f = _settings.Data.HomeFilter;
        var active = (Style)Application.Current.Resources["FluentPillActiveButtonStyle"];
        var inactive = (Style)Application.Current.Resources["FluentPillButtonStyle"];
        HomeFilterAllBtn.Style = f == "all" ? active : inactive;
        HomeFilterMusicBtn.Style = f == "music" ? active : inactive;
        HomeFilterDiscoverBtn.Style = f == "discover" ? active : inactive;
    }

    private void ApplyHomeSectionVisibility()
    {
        var f = _settings.Data.HomeFilter;
        var showMusic = f is "all" or "music";
        var showDiscover = _settings.Data.EnableOnlineDiscovery && f is "all" or "discover";

        HomeQuickPicksGrid.Visibility = showMusic && _homeQuickPicks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeMadeForYouSection.Visibility = showMusic && _homeMadeForYou.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeAlbumsSection.Visibility = showMusic && _homeAlbums.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeBecauseSection.Visibility = showMusic && _homeBecauseTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeRecommendedSection.Visibility = showMusic && _homeTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeTopArtistsSection.Visibility = showMusic && _homeTopArtists.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeDiscoverSection.Visibility = showDiscover && _homeDiscoverTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void PopulateHomeFromCache()
    {
        var cachedAlbums = _cache.GetMirrorAlbums().Take(12).ToList();
        var cachedTracks = _cache.GetMirrorTracks(sort: "added", limit: 25);
        var cachedArtists = _cache.GetMirrorArtists().Take(12).ToList();
        PopulateAlbumCards(_homeAlbums, cachedAlbums);
        PopulateTrackRows(_homeTracks, cachedTracks);
        PopulateArtistCards(_homeTopArtists, cachedArtists);
        PopulateQuickPicksFromTracks(cachedTracks);
        ApplyHomeSectionVisibility();
    }

    private async Task LoadHomeAsync()
    {
        var version = Interlocked.Increment(ref _homeVersion);
        ApplyHomeFilterPills();
        // Cache-first render so Home never sits blank during slow/offline network calls.
        PopulateHomeFromCache();

        if (_isOffline) return;

        try
        {
            var recTask = _api.GetHomeRecommendationsAsync(includeExternal: _settings.Data.EnableOnlineDiscovery);
            var albumsTask = _api.GetAlbumsAsync(limit: 12);
            try
            {
                var recs = await recTask;
                if (version != Interlocked.Read(ref _homeVersion)) return;

                PopulateHomeFromRecommendations(recs);
                SetOfflineState(false);

                try
                {
                    var albumsPage = await albumsTask;
                    if (version != Interlocked.Read(ref _homeVersion)) return;
                    _cache.UpsertAlbums(albumsPage.Items);
                    PopulateAlbumCards(_homeAlbums, albumsPage.Items);
                }
                catch { }

                ApplyHomeSectionVisibility();
                return;
            }
            catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
            {
                throw;
            }
            catch
            {
                // Fallback for older servers without /api/v1/recommendations/home.
            }

            var albumsFallback = await _api.GetAlbumsAsync(limit: 12);
            if (version != Interlocked.Read(ref _homeVersion)) return;
            _cache.UpsertAlbums(albumsFallback.Items);
            PopulateAlbumCards(_homeAlbums, albumsFallback.Items);

            var tracksFallback = await _api.GetTracksAsync(limit: 25, sort: "added");
            if (version != Interlocked.Read(ref _homeVersion)) return;
            _cache.UpsertTracks(tracksFallback.Items);
            PopulateTrackRows(_homeTracks, tracksFallback.Items);
            PopulateQuickPicksFromTracks(tracksFallback.Items);

            var artistsFallback = await _api.GetArtistsAsync(limit: 12);
            if (version == Interlocked.Read(ref _homeVersion))
            {
                PopulateArtistCards(_homeTopArtists, artistsFallback.Items);
            }
            SetOfflineState(false);
            ApplyHomeSectionVisibility();
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _homeVersion)) return;
            SetOfflineState(true);
            PopulateHomeFromCache();
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _homeVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void BuildQuickPicksBase()
    {
        _homeQuickPicks.Clear();
        _homeQuickPicks.Add(new QuickPickViewModel("liked", Loc.Get("NavLiked"), "liked", onPlay: () => _ = PlayLikedSongsAsync()));
        _homeQuickPicks.Add(new QuickPickViewModel("downloads", Loc.Get("NavDownloads"), "downloads", onPlay: () => _ = PlayDownloadsAsync()));
    }

    private void PopulateQuickPicksFromTracks(IReadOnlyList<TrackDto> tracks)
    {
        BuildQuickPicksBase();
        foreach (var t in tracks.Take(6))
        {
            var captured = t;
            var qp = new QuickPickViewModel($"track:{t.Id}", t.Title, "track", t.Id, t, onPlay: () => _ = _player.PlayTrackAsync(captured, tracks, sourceContext: "home"));
            _homeQuickPicks.Add(qp);
            _ = LoadQuickPickCoverAsync(qp);
        }
        DispatcherQueue.TryEnqueue(UpdateQuickPicksLayout);
    }

    private void PopulateHomeFromRecommendations(HomeRecommendationsDto recs)
    {
        var qpSource = recs.QuickPicks.Count > 0 ? recs.QuickPicks : recs.RecentlyPlayed;
        PopulateQuickPicksFromTracks(qpSource);

        _homeMadeForYou.Clear();
        foreach (var mix in recs.MadeForYou)
        {
            var capturedTracks = mix.Tracks;
            var vm = new MixCardViewModel(
                mix.Id,
                mix.Title,
                mix.Subtitle,
                mix.AccentColor,
                mix.CoverHash,
                mix.CoverUrl,
                capturedTracks,
                onPlay: () =>
                {
                    if (capturedTracks.Count > 0) _ = _player.PlayTrackAsync(capturedTracks[0], capturedTracks, sourceContext: $"mix:{mix.Id}");
                });
            _homeMadeForYou.Add(vm);
            _ = LoadMixCardCoverAsync(vm);
        }

        if (recs.BecauseYouListenedTo is { Tracks.Count: > 0 } because)
        {
            var seedName = because.SeedArtist?.Name ?? because.SeedTrack?.Title ?? string.Empty;
            HomeBecauseTitle.Text = $"{Loc.Get("BecauseYouListenedTo")} {seedName}";
            PopulateTrackRows(_homeBecauseTracks, because.Tracks);
        }
        else
        {
            _homeBecauseTracks.Clear();
        }

        var recTracks = recs.RecommendedTracks.Count > 0 ? recs.RecommendedTracks : recs.RecentlyPlayed;
        PopulateTrackRows(_homeTracks, recTracks);

        var discoverDtos = RegisterAndConvertExternalTracks(recs.DiscoverOnline);
        PopulateTrackRows(_homeDiscoverTracks, discoverDtos);

        PopulateArtistCards(_homeTopArtists, recs.TopArtists);
    }

    private async Task LoadQuickPickCoverAsync(QuickPickViewModel qp)
    {
        if (qp.Track is null || string.IsNullOrEmpty(qp.Track.CoverHash)) return;
        try
        {
            var path = await _covers.GetCachedOrFetchTrackCoverPathAsync(qp.Track.Id, qp.Track.CoverHash, "thumb");
            if (path is not null) DispatcherQueue.TryEnqueue(() => qp.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 64));
        }
        catch { }
    }

    private async Task LoadMixCardCoverAsync(MixCardViewModel mix)
    {
        try
        {
            string? path = null;
            if (!string.IsNullOrWhiteSpace(mix.CoverHash) && mix.Tracks.Count > 0)
            {
                path = await _covers.GetCachedOrFetchTrackCoverPathAsync(mix.Tracks[0].Id, mix.CoverHash, "thumb");
            }
            else if (!string.IsNullOrWhiteSpace(mix.CoverUrl))
            {
                path = await _covers.GetCachedOrFetchExternalCoverPathAsync($"mix:{mix.Id}", mix.CoverUrl);
            }
            if (path is not null) DispatcherQueue.TryEnqueue(() => mix.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 160));
        }
        catch { }
    }

    private async void OnQuickPickClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not QuickPickViewModel qp) return;
        switch (qp.Kind)
        {
            case "liked": await NavigateAsync(new NavRoute("liked")); break;
            case "downloads": await NavigateAsync(new NavRoute("downloads")); break;
            case "track" when qp.Track is not null:
                await _player.PlayTrackAsync(qp.Track, _homeQuickPicks.Where(x => x.Track is not null).Select(x => x.Track!).ToList(), sourceContext: "home");
                break;
        }
    }

    private async void OnMixCardClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is MixCardViewModel mix && mix.Tracks.Count > 0)
        {
            await _player.PlayTrackAsync(mix.Tracks[0], mix.Tracks, sourceContext: $"mix:{mix.Id}");
        }
    }

    // ==================== DISCOVER / RADIO HUB ====================

    private async Task LoadDiscoverHubAsync()
    {
        var version = Interlocked.Increment(ref _discoverVersion);
        DiscoverLoadingRing.IsActive = true;
        DiscoverLoadingRing.Visibility = Visibility.Visible;
        DiscoverEmptyText.Visibility = Visibility.Collapsed;
        DiscoverCapBanner.Visibility = Visibility.Collapsed;

        if (!_settings.Data.EnableOnlineDiscovery || _isOffline)
        {
            _discoverTracks.Clear();
            DiscoverEmptyText.Visibility = Visibility.Visible;
            DiscoverLoadingRing.IsActive = false;
            DiscoverLoadingRing.Visibility = Visibility.Collapsed;
            return;
        }

        try
        {
            var caps = await _api.GetDiscoverCapabilitiesAsync();
            if (version != Interlocked.Read(ref _discoverVersion)) return;
            if (!caps.Enabled)
            {
                DiscoverCapBanner.Visibility = Visibility.Visible;
                DiscoverCapText.Text = "Online discovery is disabled on this server.";
                _discoverTracks.Clear();
                DiscoverEmptyText.Visibility = Visibility.Visible;
                return;
            }
            if (!caps.CanFullStream && caps.CanPreviewStream)
            {
                DiscoverCapBanner.Visibility = Visibility.Visible;
                DiscoverCapText.Text = caps.ImporterAvailable
                    ? "Streaming 30-second previews from external providers. Imports use the server's configured importer."
                    : "Streaming 30-second previews from Deezer / iTunes. Upload full tracks in Web Admin or configure YT_DLP_PATH for full imports.";
            }

            var trending = await _api.GetDiscoverTrendingAsync(limit: 30);
            if (version != Interlocked.Read(ref _discoverVersion)) return;
            var dtos = RegisterAndConvertExternalTracks(trending.Tracks);
            PopulateTrackRows(_discoverTracks, dtos);
            DiscoverEmptyText.Visibility = dtos.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _discoverVersion)) return;
            SetOfflineState(true);
            _discoverTracks.Clear();
            DiscoverEmptyText.Visibility = Visibility.Visible;
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _discoverVersion)) return;
            DiscoverEmptyText.Text = ex.Message;
            DiscoverEmptyText.Visibility = Visibility.Visible;
        }
        finally
        {
            if (version == Interlocked.Read(ref _discoverVersion))
            {
                DiscoverLoadingRing.IsActive = false;
                DiscoverLoadingRing.Visibility = Visibility.Collapsed;
            }
        }
    }

    private List<TrackDto> RegisterAndConvertExternalTracks(IReadOnlyList<ExternalTrackDto> items)
    {
        var list = new List<TrackDto>(items.Count);
        foreach (var ext in items)
        {
            var dto = ext.ToTrackDto();
            _externalTracksById[dto.Id] = new ExternalTrackMeta(
                ext.Provider,
                ext.ExternalId,
                ext.IsPreview,
                ext.CoverUrl,
                ext.InLibrary,
                ext.LocalTrackId);
            list.Add(dto);
        }
        return list;
    }

    private async Task StartTrackRadioAsync(TrackDto seed)
    {
        try
        {
            var res = await _api.GetRadioAsync(trackId: seed.IsExternal ? null : seed.Id, artistId: seed.IsExternal ? null : seed.ArtistId, limit: 25, includeExternal: true);
            if (res.Tracks.Count == 0)
            {
                ShowStatus("No radio recommendations found for this track.", InfoBarSeverity.Informational);
                return;
            }
            foreach (var t in res.Tracks.Where(x => x.IsExternal))
            {
                _externalTracksById[t.Id] = new ExternalTrackMeta(
                    t.Provider ?? "deezer",
                    t.ExternalId ?? t.Id,
                    t.IsPreview,
                    t.CoverUrl,
                    t.InLibrary,
                    t.LocalTrackId);
            }
            await _player.PlayTrackAsync(res.Tracks[0], res.Tracks, sourceContext: "radio");
            ShowStatus($"Playing radio based on \"{seed.Title}\".", InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task StartArtistRadioAsync(string artistId, string artistName)
    {
        try
        {
            var res = await _api.GetRadioAsync(artistId: artistId, limit: 25, includeExternal: true);
            if (res.Tracks.Count == 0)
            {
                ShowStatus("No radio tracks available for this artist.", InfoBarSeverity.Informational);
                return;
            }
            foreach (var t in res.Tracks.Where(x => x.IsExternal))
            {
                _externalTracksById[t.Id] = new ExternalTrackMeta(
                    t.Provider ?? "deezer",
                    t.ExternalId ?? t.Id,
                    t.IsPreview,
                    t.CoverUrl,
                    t.InLibrary,
                    t.LocalTrackId);
            }
            await _player.PlayTrackAsync(res.Tracks[0], res.Tracks, sourceContext: $"radio:artist:{artistId}");
            ShowStatus($"Playing {artistName} Radio.", InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    // ==================== UNIFIED SEARCH & DISCOVER ====================

    private void OnSearchBoxTextChanged(object sender, TextChangedEventArgs e)
    {
        if (_suppressSearchBox) return;
        var q = GlobalSearchBox.Text.Trim();
        _pendingSearchQuery = q;
        SearchClearBtn.Visibility = string.IsNullOrEmpty(q) ? Visibility.Collapsed : Visibility.Visible;
        _searchDebounceTimer.Stop();
        _searchDebounceTimer.Start();
    }

    private void OnSearchBoxKeyDown(object sender, KeyRoutedEventArgs e)
    {
        if (e.Key == global::Windows.System.VirtualKey.Enter)
        {
            e.Handled = true;
            _searchDebounceTimer.Stop();
            _ = NavigateAsync(new NavRoute("search", Query: GlobalSearchBox.Text.Trim()));
        }
    }

    private void OnSearchClearClick(object sender, RoutedEventArgs e)
    {
        _suppressSearchBox = true;
        GlobalSearchBox.Text = string.Empty;
        _suppressSearchBox = false;
        SearchClearBtn.Visibility = Visibility.Collapsed;
        _pendingSearchQuery = string.Empty;
        _ = ExecuteSearchAsync(string.Empty);
    }

    private async void OnSearchDebounceTick(object? sender, object e)
    {
        _searchDebounceTimer.Stop();
        if (!string.IsNullOrEmpty(_pendingSearchQuery))
        {
            await NavigateAsync(new NavRoute("search", Query: _pendingSearchQuery));
        }
        else if (_activeNav == "search")
        {
            await ExecuteSearchAsync(string.Empty);
        }
    }

    private void OnSearchChipClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string chip) return;
        _searchActiveChip = chip;
        var active = (Style)Application.Current.Resources["FluentPillActiveButtonStyle"];
        var inactive = (Style)Application.Current.Resources["FluentPillButtonStyle"];
        SearchChipAll.Style = chip == "all" ? active : inactive;
        SearchChipSongs.Style = chip == "songs" ? active : inactive;
        SearchChipArtists.Style = chip == "artists" ? active : inactive;
        SearchChipAlbums.Style = chip == "albums" ? active : inactive;
        SearchChipPlaylists.Style = chip == "playlists" ? active : inactive;
        SearchChipOnline.Style = chip == "online" ? active : inactive;
        ApplySearchChipVisibility();
    }

    private async Task ExecuteSearchAsync(string query)
    {
        var version = Interlocked.Increment(ref _searchVersion);
        var cts = ReplaceCts(ref _searchCts);
        var ct = cts.Token;

        if (string.IsNullOrEmpty(query))
        {
            SearchSubtitle.Text = Loc.Get("SearchSubtitlePrompt");
            SearchTopResultCard.Visibility = Visibility.Collapsed;
            _searchArtists.Clear();
            _searchAlbums.Clear();
            _searchMixed.Clear();
            _searchTracks.Clear();
            _searchOnlineTracks.Clear();
            SearchEmptyText.Text = Loc.Get("SearchPrompt");
            SearchEmptyText.Visibility = Visibility.Visible;
            ApplySearchChipVisibility();
            return;
        }

        SearchSubtitle.Text = $"\"{query}\"";
        SearchEmptyText.Visibility = Visibility.Collapsed;

        // Render local cached search immediately so Search feels instant and never stalls when offline.
        ApplyLocalSearchResult(query, _cache.SearchMirror(query, 30));
        if (_isOffline) return;

        // 1. Refresh local search from server
        try
        {
            var res = await _api.SearchAsync(query, limit: 30, ct);
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;
            ApplyLocalSearchResult(query, res);
            SetOfflineState(false);
        }
        catch (OperationCanceledException) { return; }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;
            SetOfflineState(true);
            ApplyLocalSearchResult(query, _cache.SearchMirror(query, 30));
            return;
        }
        catch (Exception ex)
        {
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }

        // 2. Online Discover search in parallel/follow-up (filtered to non-library results)
        if (!_settings.Data.EnableOnlineDiscovery)
        {
            _searchOnlineTracks.Clear();
            ApplySearchChipVisibility();
            return;
        }
        SearchOnlineSpinner.IsActive = true;
        SearchOnlineSpinner.Visibility = Visibility.Visible;
        try
        {
            var disc = await _api.SearchDiscoverAsync(query, type: "track", limit: 20, ct);
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;
            var notInLibrary = disc.Tracks.Where(t => !t.InLibrary).ToList();
            var extDtos = RegisterAndConvertExternalTracks(notInLibrary);
            PopulateTrackRows(_searchOnlineTracks, extDtos);
            ApplySearchChipVisibility();
        }
        catch { }
        finally
        {
            if (version == Interlocked.Read(ref _searchVersion))
            {
                SearchOnlineSpinner.IsActive = false;
                SearchOnlineSpinner.Visibility = Visibility.Collapsed;
            }
        }
    }

    private void ApplyLocalSearchResult(string query, SearchResponseDto res)
    {
        PopulateArtistCards(_searchArtists, res.Artists);
        PopulateAlbumCards(_searchAlbums, res.Albums);
        PopulateTrackRows(_searchTracks, res.Tracks);

        _searchMixed.Clear();
        var matchingPlaylists = _cache.GetMirrorPlaylists()
            .Where(p => p.Name.Contains(query, StringComparison.OrdinalIgnoreCase))
            .ToList();
        foreach (var p in matchingPlaylists)
        {
            _searchMixed.Add(new SearchMixedRowViewModel("playlist", p.Id, p.Name, Loc.FormatTracks(p.TrackCount), Loc.Get("PlaylistEyebrow")));
        }

        // Top Result banner card
        _searchTopResult = null;
        if (res.Artists.Count > 0)
        {
            var a = res.Artists[0];
            _searchTopResult = a;
            SearchTopResultArtBorder.CornerRadius = new CornerRadius(36);
            SearchTopResultIcon.Glyph = "\uE77B";
            SearchTopResultTitle.Text = a.Name;
            SearchTopResultSubtitle.Text = $"{Loc.Get("ArtistEyebrow")} · {Loc.FormatTracks(a.TrackCount)}";
            SearchTopResultImg.Source = null;
            SearchTopResultCard.Visibility = Visibility.Visible;
            _ = LoadTopResultImageAsync(a);
        }
        else if (res.Tracks.Count > 0)
        {
            var t = res.Tracks[0];
            _searchTopResult = t;
            SearchTopResultArtBorder.CornerRadius = new CornerRadius(4);
            SearchTopResultIcon.Glyph = "\uE8D6";
            SearchTopResultTitle.Text = t.Title;
            SearchTopResultSubtitle.Text = $"{t.ArtistName} · {t.AlbumTitle}";
            SearchTopResultImg.Source = null;
            SearchTopResultCard.Visibility = Visibility.Visible;
            _ = LoadTopResultTrackCoverAsync(t);
        }
        else
        {
            SearchTopResultCard.Visibility = Visibility.Collapsed;
        }

        ApplySearchChipVisibility();
    }

    private async Task LoadTopResultImageAsync(ArtistDto artist)
    {
        try
        {
            string? path = null;
            if (!string.IsNullOrWhiteSpace(artist.ThumbUrl))
                path = await _covers.GetCachedOrFetchArtistImagePathAsync(artist.Id, "thumb", artist.ThumbUrl);
            if (path is null && !string.IsNullOrWhiteSpace(artist.CoverHash))
                path = await _covers.GetCachedOrFetchArtistCoverPathAsync(artist.Id, artist.CoverHash, "thumb");
            if (path is not null && SearchTopResultTitle.Text == artist.Name)
            {
                DispatcherQueue.TryEnqueue(() =>
                {
                    SearchTopResultImg.Source = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 72);
                    SearchTopResultIcon.Visibility = Visibility.Collapsed;
                });
            }
        }
        catch { }
    }

    private async Task LoadTopResultTrackCoverAsync(TrackDto track)
    {
        if (string.IsNullOrEmpty(track.CoverHash)) return;
        try
        {
            var path = await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "thumb");
            if (path is not null && SearchTopResultTitle.Text == track.Title)
            {
                DispatcherQueue.TryEnqueue(() =>
                {
                    SearchTopResultImg.Source = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 72);
                    SearchTopResultIcon.Visibility = Visibility.Collapsed;
                });
            }
        }
        catch { }
    }

    private void ApplySearchChipVisibility()
    {
        var c = _searchActiveChip;
        SearchTopResultCard.Visibility = c == "all" && _searchTopResult is not null ? Visibility.Visible : Visibility.Collapsed;
        SearchArtistsSection.Visibility = c is "all" or "artists" && _searchArtists.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchAlbumsSection.Visibility = c is "all" or "albums" && _searchAlbums.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchPlaylistsSection.Visibility = c is "all" or "playlists" && _searchMixed.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchTracksSection.Visibility = c is "all" or "songs" && _searchTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchOnlineSection.Visibility = _settings.Data.EnableOnlineDiscovery && c is "all" or "online" && _searchOnlineTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;

        var anyVisible = SearchTopResultCard.Visibility == Visibility.Visible
            || SearchArtistsSection.Visibility == Visibility.Visible
            || SearchAlbumsSection.Visibility == Visibility.Visible
            || SearchPlaylistsSection.Visibility == Visibility.Visible
            || SearchTracksSection.Visibility == Visibility.Visible
            || SearchOnlineSection.Visibility == Visibility.Visible;
        if (!string.IsNullOrEmpty(_pendingSearchQuery))
        {
            SearchEmptyText.Text = $"Nothing found for \"{_pendingSearchQuery}\".";
            SearchEmptyText.Visibility = !anyVisible ? Visibility.Visible : Visibility.Collapsed;
        }
    }

    private async void OnTopResultCardTapped(object sender, TappedRoutedEventArgs e)
    {
        switch (_searchTopResult)
        {
            case ArtistDto a: await OpenArtistDetailAsync(a.Id); break;
            case TrackDto t: await _player.PlayTrackAsync(t, _searchTracks.Select(x => x.Track).ToList(), sourceContext: "search"); break;
        }
    }

    private async void OnTopResultPlayClick(object sender, RoutedEventArgs e)
    {
        switch (_searchTopResult)
        {
            case ArtistDto a:
                try
                {
                    var detail = await _api.GetArtistAsync(a.Id);
                    if (detail.Tracks.Count > 0) await _player.PlayTrackAsync(detail.Tracks[0], detail.Tracks, sourceContext: $"artist:{a.Id}");
                }
                catch { }
                break;
            case TrackDto t:
                await _player.PlayTrackAsync(t, _searchTracks.Select(x => x.Track).ToList(), sourceContext: "search");
                break;
        }
    }

    private async void OnSearchMixedItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is SearchMixedRowViewModel row && row.Kind == "playlist")
        {
            await OpenPlaylistDetailAsync(row.EntityId);
        }
    }

    // ==================== IMPORT JOBS ====================

    private async Task ImportExternalTrackAsync(TrackRowViewModel row)
    {
        if (!row.IsExternal || string.IsNullOrWhiteSpace(row.ExternalProvider) || string.IsNullOrWhiteSpace(row.ExternalId)) return;
        try
        {
            await _api.ImportExternalTrackAsync(
                row.ExternalProvider,
                row.ExternalId,
                row.Title,
                row.ArtistName,
                row.AlbumTitle,
                row.ExternalCoverUrl,
                allowPreviewFallback: true);
            ShowStatus(string.Format(Loc.Get("ImportQueued"), row.Title), InfoBarSeverity.Success);
            await RefreshImportJobsAsync();
            _importPollTimer.Start();
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnImportJobsButtonClick(object sender, RoutedEventArgs e) => await RefreshImportJobsAsync();
    private async void OnRefreshImportJobsClick(object sender, RoutedEventArgs e) => await RefreshImportJobsAsync();

    private async void OnImportPollTick(object? sender, object e) => await RefreshImportJobsAsync();

    private async Task RefreshImportJobsAsync()
    {
        if (_isOffline || _tokens.CurrentSession is null) return;
        try
        {
            var jobs = await _api.GetImportJobsAsync();
            _importJobs.Clear();
            var hasActive = false;
            foreach (var j in jobs.Take(20))
            {
                if (j.Status is "queued" or "running") hasActive = true;
                var pct = j.Progress <= 1.0 ? j.Progress * 100.0 : j.Progress;
                _importJobs.Add(new ImportJobViewModel(j.Id, j.Title, $"{j.Artist} · {j.Mode}", j.Status, Math.Clamp(pct, 0, 100), j.Error));
            }
            ImportJobsEmptyText.Visibility = _importJobs.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            ImportJobsBadge.Visibility = hasActive ? Visibility.Visible : Visibility.Collapsed;
            if (!hasActive) _importPollTimer.Stop();
        }
        catch
        {
            _importPollTimer.Stop();
        }
    }
}
