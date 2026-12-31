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
        HomeFilterMixesBtn.Style = f == "mixes" ? active : inactive;
    }

    private void ApplyHomeSectionVisibility()
    {
        var f = _settings.Data.HomeFilter;
        var showMusic = f is "all" or "music";
        var showMixes = f is "all" or "mixes";

        HomeQuickPicksGrid.Visibility = showMusic && _homeQuickPicks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeMadeForYouSection.Visibility = showMixes && _homeMadeForYou.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeAlbumsSection.Visibility = showMusic && _homeAlbums.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeBecauseSection.Visibility = showMusic && _homeBecauseTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeRecommendedSection.Visibility = showMusic && _homeTracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        HomeTopArtistsSection.Visibility = showMusic && _homeTopArtists.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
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
            RegisterExternalTracksFromUnified(mix.Tracks);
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
            RegisterExternalTracksFromUnified(because.Tracks);
            var seedName = because.SeedArtist?.Name ?? because.SeedTrack?.Title ?? string.Empty;
            HomeBecauseTitle.Text = $"{Loc.Get("BecauseYouListenedTo")} {seedName}";
            PopulateTrackRows(_homeBecauseTracks, because.Tracks);
        }
        else
        {
            _homeBecauseTracks.Clear();
        }

        // Merge recommendations and trending tracks seamlessly into a single deduplicated list.
        var baseTracks = recs.RecommendedTracks.Count > 0 ? recs.RecommendedTracks : recs.RecentlyPlayed;
        var merged = new List<TrackDto>(baseTracks.Count + recs.DiscoverOnline.Count);
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var seenKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void TryAdd(TrackDto track)
        {
            if (seenIds.Contains(track.Id)) return;
            var normKey = BuildNormalizedTrackKey(track.Title, track.ArtistName);
            if (normKey.Length > 1 && seenKeys.Contains(normKey)) return;
            if (!string.IsNullOrWhiteSpace(track.LocalTrackId) && seenIds.Contains(track.LocalTrackId)) return;
            seenIds.Add(track.Id);
            if (normKey.Length > 1) seenKeys.Add(normKey);
            merged.Add(track);
        }

        foreach (var t in baseTracks)
        {
            RegisterExternalTrackIfNeeded(t);
            TryAdd(t);
        }

        if (_settings.Data.EnableOnlineDiscovery && recs.DiscoverOnline.Count > 0)
        {
            var extDtos = RegisterAndConvertExternalTracks(recs.DiscoverOnline);
            foreach (var t in extDtos)
            {
                TryAdd(t);
            }
        }

        PopulateTrackRows(_homeTracks, merged.Take(25).ToList());
        PopulateArtistCards(_homeTopArtists, recs.TopArtists);
    }

    private static string BuildNormalizedTrackKey(string title, string artist) =>
        $"{(title ?? string.Empty).Trim().ToLowerInvariant()}|{(artist ?? string.Empty).Trim().ToLowerInvariant()}";

    private async Task LoadQuickPickCoverAsync(QuickPickViewModel qp)
    {
        if (qp.Track is null) return;
        try
        {
            string? path = null;
            if (!string.IsNullOrEmpty(qp.Track.CoverHash))
                path = await _covers.GetCachedOrFetchTrackCoverPathAsync(qp.Track.Id, qp.Track.CoverHash, "thumb");
            else if (!string.IsNullOrWhiteSpace(qp.Track.CoverUrl))
                path = await _covers.GetCachedOrFetchExternalCoverPathAsync($"qp:{qp.Track.Id}", qp.Track.CoverUrl);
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
        try
        {
            switch (qp.Kind)
            {
                case "liked": await NavigateAsync(new NavRoute("liked")); break;
                case "downloads": await NavigateAsync(new NavRoute("downloads")); break;
                case "track" when qp.Track is not null:
                    await _player.PlayTrackAsync(qp.Track, _homeQuickPicks.Where(x => x.Track is not null).Select(x => x.Track!).ToList(), sourceContext: "home");
                    break;
            }
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnMixCardClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not MixCardViewModel mix || mix.Tracks.Count == 0) return;
        try
        {
            await _player.PlayTrackAsync(mix.Tracks[0], mix.Tracks, sourceContext: $"mix:{mix.Id}");
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    // ==================== EXTERNAL TRACK METADATA HELPERS ====================

    private void RegisterExternalTracksFromUnified(IReadOnlyList<TrackDto> tracks)
    {
        foreach (var t in tracks)
        {
            RegisterExternalTrackIfNeeded(t);
        }
    }

    private void RegisterExternalTrackIfNeeded(TrackDto t)
    {
        if (!t.IsExternal && string.IsNullOrWhiteSpace(t.ExternalId)) return;
        _externalTracksById[t.Id] = new ExternalTrackMeta(
            t.Provider ?? "deezer",
            t.ExternalId ?? t.Id,
            t.IsPreview,
            t.CoverUrl,
            t.InLibrary,
            t.LocalTrackId);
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
            var res = await _api.GetRadioAsync(
                trackId: seed.IsExternal ? null : seed.Id,
                artistId: seed.IsExternal ? null : seed.ArtistId,
                limit: 25,
                includeExternal: _settings.Data.IncludeExternalInRadio);
            if (res.Tracks.Count == 0)
            {
                ShowStatus(Loc.Get("NoRadioFound"), InfoBarSeverity.Informational);
                return;
            }
            RegisterExternalTracksFromUnified(res.Tracks);
            await _player.PlayTrackAsync(res.Tracks[0], res.Tracks, sourceContext: "radio");
            ShowStatus(string.Format(Loc.Get("PlayingTrackRadioFormat"), seed.Title), InfoBarSeverity.Success);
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
            var res = await _api.GetRadioAsync(artistId: artistId, limit: 25, includeExternal: _settings.Data.IncludeExternalInRadio);
            if (res.Tracks.Count == 0)
            {
                ShowStatus(Loc.Get("NoRadioArtist"), InfoBarSeverity.Informational);
                return;
            }
            RegisterExternalTracksFromUnified(res.Tracks);
            await _player.PlayTrackAsync(res.Tracks[0], res.Tracks, sourceContext: $"radio:artist:{artistId}");
            ShowStatus(string.Format(Loc.Get("PlayingArtistRadioFormat"), artistName), InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    // ==================== UNIFIED SEARCH ====================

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
            _ = NavigateSafeAsync(new NavRoute("search", Query: GlobalSearchBox.Text.Trim()));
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
        try
        {
            if (!string.IsNullOrEmpty(_pendingSearchQuery))
            {
                await NavigateAsync(new NavRoute("search", Query: _pendingSearchQuery));
            }
            else if (_activeNav == "search")
            {
                await ExecuteSearchAsync(string.Empty);
            }
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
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
        ApplySearchChipVisibility();
    }

    private void OnSearchFlacToggleClick(object sender, RoutedEventArgs e)
    {
        _settings.Data.FlacOnlySearch = !_settings.Data.FlacOnlySearch;
        _settings.Save();
        ApplySearchFlacChipVisual();
        if (_activeNav == "search")
        {
            _ = ExecuteSearchAsync(_pendingSearchQuery);
        }
    }

    private void ApplySearchFlacChipVisual()
    {
        var active = (Style)Application.Current.Resources["FluentPillActiveButtonStyle"];
        var inactive = (Style)Application.Current.Resources["FluentPillButtonStyle"];
        SearchFlacToggleBtn.Style = _settings.Data.FlacOnlySearch ? active : inactive;
    }

    private async Task ExecuteSearchAsync(string query)
    {
        var version = Interlocked.Increment(ref _searchVersion);
        var cts = ReplaceCts(ref _searchCts);
        var ct = cts.Token;
        var flacOnly = _settings.Data.FlacOnlySearch;
        ApplySearchFlacChipVisual();

        if (string.IsNullOrEmpty(query))
        {
            SearchSubtitle.Text = Loc.Get("SearchSubtitlePrompt");
            SearchTopResultCard.Visibility = Visibility.Collapsed;
            SearchLosslessNoteText.Visibility = Visibility.Collapsed;
            SearchLoadingRing.IsActive = false;
            SearchLoadingRing.Visibility = Visibility.Collapsed;
            _searchArtists.Clear();
            _searchAlbums.Clear();
            _searchMixed.Clear();
            _searchTracks.Clear();
            SearchEmptyText.Text = Loc.Get("SearchPrompt");
            SearchEmptyText.Visibility = Visibility.Visible;
            ApplySearchChipVisibility();
            return;
        }

        SearchSubtitle.Text = $"\"{query}\"";
        SearchEmptyText.Visibility = Visibility.Collapsed;
        SearchLosslessNoteText.Visibility = Visibility.Collapsed;

        // Render cached local search immediately so Search feels instant and stays resilient offline.
        ApplyUnifiedSearchResult(query, _cache.SearchMirror(query, 30, flacOnly));
        if (_isOffline)
        {
            if (flacOnly)
            {
                SearchLosslessNoteText.Text = Loc.Get("FlacExternalUnavailableNote");
                SearchLosslessNoteText.Visibility = Visibility.Visible;
            }
            return;
        }

        SearchLoadingRing.IsActive = true;
        SearchLoadingRing.Visibility = Visibility.Visible;
        try
        {
            var res = await _api.SearchAsync(
                query,
                limit: 30,
                ct,
                includeExternal: _settings.Data.EnableOnlineDiscovery,
                quality: flacOnly ? "flac" : "any");
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;

            RegisterExternalTracksFromUnified(res.Tracks);
            ApplyUnifiedSearchResult(query, res);
            if (flacOnly && res.Meta?.LosslessExternalAvailable == false)
            {
                SearchLosslessNoteText.Text = Loc.Get("FlacExternalUnavailableNote");
                SearchLosslessNoteText.Visibility = Visibility.Visible;
            }
            SetOfflineState(false);
        }
        catch (OperationCanceledException) { return; }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;
            SetOfflineState(true);
            ApplyUnifiedSearchResult(query, _cache.SearchMirror(query, 30, flacOnly));
            if (flacOnly)
            {
                SearchLosslessNoteText.Text = Loc.Get("FlacExternalUnavailableNote");
                SearchLosslessNoteText.Visibility = Visibility.Visible;
            }
        }
        catch (Exception ex)
        {
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _searchVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            if (version == Interlocked.Read(ref _searchVersion))
            {
                SearchLoadingRing.IsActive = false;
                SearchLoadingRing.Visibility = Visibility.Collapsed;
            }
        }
    }

    private void ApplyUnifiedSearchResult(string query, SearchResponseDto res)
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
        SearchTopResultImg.Source = null;
        SearchTopResultIcon.Visibility = Visibility.Visible;
        if (res.Artists.Count > 0)
        {
            var a = res.Artists[0];
            _searchTopResult = a;
            SearchTopResultArtBorder.CornerRadius = new CornerRadius(36);
            SearchTopResultIcon.Glyph = "\uE77B";
            SearchTopResultTitle.Text = a.Name;
            SearchTopResultSubtitle.Text = a.TrackCount > 0
                ? $"{Loc.Get("ArtistEyebrow")} · {Loc.FormatTracks(a.TrackCount)}"
                : Loc.Get("ArtistEyebrow");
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
            SearchTopResultSubtitle.Text = string.IsNullOrWhiteSpace(t.AlbumTitle) ? t.ArtistName : $"{t.ArtistName} · {t.AlbumTitle}";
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
        try
        {
            string? path = null;
            if (!string.IsNullOrWhiteSpace(track.CoverHash))
                path = await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "thumb");
            else if (!string.IsNullOrWhiteSpace(track.CoverUrl))
                path = await _covers.GetCachedOrFetchExternalCoverPathAsync($"top:{track.Id}", track.CoverUrl);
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

        var anyVisible = SearchTopResultCard.Visibility == Visibility.Visible
            || SearchArtistsSection.Visibility == Visibility.Visible
            || SearchAlbumsSection.Visibility == Visibility.Visible
            || SearchPlaylistsSection.Visibility == Visibility.Visible
            || SearchTracksSection.Visibility == Visibility.Visible;
        if (!string.IsNullOrEmpty(_pendingSearchQuery))
        {
            SearchEmptyText.Text = string.Format(Loc.Get("SearchEmptyFormat"), _pendingSearchQuery);
            SearchEmptyText.Visibility = !anyVisible ? Visibility.Visible : Visibility.Collapsed;
        }
    }

    private async void OnTopResultCardTapped(object sender, TappedRoutedEventArgs e)
    {
        try
        {
            switch (_searchTopResult)
            {
                case ArtistDto a: await OpenArtistDetailAsync(a.Id); break;
                case TrackDto t: await _player.PlayTrackAsync(t, _searchTracks.Select(x => x.Track).ToList(), sourceContext: "search"); break;
            }
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnTopResultPlayClick(object sender, RoutedEventArgs e)
    {
        try
        {
            switch (_searchTopResult)
            {
                case ArtistDto a:
                    var detail = await _api.GetArtistAsync(a.Id);
                    RegisterExternalTracksFromUnified(detail.Tracks);
                    if (detail.Tracks.Count > 0) await _player.PlayTrackAsync(detail.Tracks[0], detail.Tracks, sourceContext: $"artist:{a.Id}");
                    break;
                case TrackDto t:
                    await _player.PlayTrackAsync(t, _searchTracks.Select(x => x.Track).ToList(), sourceContext: "search");
                    break;
            }
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnSearchMixedItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not SearchMixedRowViewModel row || row.Kind != "playlist") return;
        try { await OpenPlaylistDetailAsync(row.EntityId); }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    // ==================== ADMIN IMPORT JOBS POPOVER ====================

    private async void OnImportJobsButtonClick(object sender, RoutedEventArgs e)
    {
        try { await RefreshImportJobsAsync(); }
        catch { }
    }

    private async void OnRefreshImportJobsClick(object sender, RoutedEventArgs e)
    {
        try { await RefreshImportJobsAsync(); }
        catch { }
    }

    private async void OnImportPollTick(object? sender, object e)
    {
        try { await RefreshImportJobsAsync(); }
        catch { }
    }

    private async Task RefreshImportJobsAsync()
    {
        var isAdmin = string.Equals(_tokens.CurrentSession?.Role, "admin", StringComparison.OrdinalIgnoreCase);
        if (!isAdmin || _isOffline || _tokens.CurrentSession is null) return;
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
