using System.Collections.ObjectModel;
using System.Collections.Specialized;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Mwl.Core.Cache;
using Mwl.Core.Media;
using Mwl.Core.Models;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private long _tracksVersion;
    private long _albumsVersion;
    private long _artistsVersion;
    private long _playlistsVersion;
    private long _albumDetailVersion;
    private long _artistDetailVersion;
    private long _playlistDetailVersion;
    private bool _tracksLoadMoreFailed;
    private bool _albumsLoadMoreFailed;
    private bool _artistsLoadMoreFailed;
    private bool _isLoadingMoreTracks;
    private bool _isLoadingMoreAlbums;
    private bool _isLoadingMoreArtists;
    private bool _suppressSortEvents;
    private bool _suppressPlaylistReorder;
    private bool _showingTranslatedArtistBio;
    private bool _artistTracksExpanded;
    private string _artistDiscFilter = "all";
    private string _playlistFilterQuery = string.Empty;
    private string _playlistSortMode = "custom";
    private string? _pendingReorderPlaylistId;
    private List<string>? _pendingReorderTrackIds;

    private readonly List<TrackDto> _loadedTrackDtos = [];
    private readonly List<AlbumDto> _loadedAlbumDtos = [];
    private readonly List<ArtistDto> _loadedArtistDtos = [];
    private readonly List<TrackDto> _openedArtistAllTracks = [];
    private readonly List<AlbumDto> _openedArtistAllAlbums = [];
    private readonly List<TrackDto> _openedPlaylistAllTracks = [];
    private readonly SemaphoreSlim _coverBatchLimiter = new(4, 4);
    private CancellationTokenSource? _coverLoadCts;
    private CancellationTokenSource? _artistCts;
    private CancellationTokenSource? _pinBatchCts;
    private Button? _pinBatchButton;

    private string? _tracksNextCursor;
    private string? _albumsNextCursor;
    private string? _artistsNextCursor;

    private AlbumDetailDto? _openedAlbum;
    private ArtistDetailDto? _openedArtist;
    private ArtistInfoDto? _openedArtistInfo;
    private string? _translatedArtistBio;
    private PlaylistDetailDto? _openedPlaylist;

    // ==================== LIKED / DOWNLOADS ====================

    private async Task LoadLikedTracksViewAsync()
    {
        var version = Interlocked.Increment(ref _tracksVersion);
        LikedHero.Visibility = Visibility.Visible;
        StandardTracksHeader.Visibility = Visibility.Collapsed;
        DownloadsPlayAllBtn.Visibility = Visibility.Collapsed;
        DownloadsUnpinAllBtn.Visibility = Visibility.Collapsed;
        _tracksNextCursor = null;
        _tracksLoadMoreFailed = false;
        TracksLoadMoreBtn.Visibility = Visibility.Collapsed;
        _loadedTrackDtos.Clear();

        SetCenterAmbientColor(global::Windows.UI.Color.FromArgb(255, 109, 40, 217));

        // Cache-first immediate paint so stale tracks from a previous tab never linger.
        var cachedInitial = _cache.GetMirrorTracks(likedOnly: true, sort: "added");
        _loadedTrackDtos.AddRange(cachedInitial);
        PopulateTrackRows(_tracks, cachedInitial);
        UpdateEmptyState(_tracks.Count == 0, TracksEmptyState, TracksEmptyText, Loc.Get("EmptyLiked"));
        if (_isOffline) return;

        try
        {
            var page = await _api.GetTracksAsync(limit: 200, sort: "added", likedOnly: true);
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            _cache.UpsertTracks(page.Items);
            _loadedTrackDtos.Clear();
            _loadedTrackDtos.AddRange(page.Items);
            _tracksNextCursor = string.IsNullOrEmpty(page.NextCursor) ? null : page.NextCursor;
            PopulateTrackRows(_tracks, _loadedTrackDtos);
            TracksLoadMoreBtn.Visibility = _tracksNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
            UpdateEmptyState(_tracks.Count == 0, TracksEmptyState, TracksEmptyText, Loc.Get("EmptyLiked"));
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            SetOfflineState(true);
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadMoreTracksAsync()
    {
        if (_isLoadingMoreTracks || _tracksNextCursor is null) return;
        var version = Interlocked.Read(ref _tracksVersion);
        _isLoadingMoreTracks = true;
        try
        {
            var page = await _api.GetTracksAsync(limit: 200, cursor: _tracksNextCursor, sort: "added", likedOnly: true);
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            _cache.UpsertTracks(page.Items);
            _tracksNextCursor = string.IsNullOrEmpty(page.NextCursor) || page.Items.Count == 0 ? null : page.NextCursor;
            var existingIds = _loadedTrackDtos.Select(t => t.Id).ToHashSet(StringComparer.Ordinal);
            var unique = page.Items.Where(t => existingIds.Add(t.Id)).ToList();
            AppendTrackRows(_tracks, unique);
            _loadedTrackDtos.AddRange(unique);
            _tracksLoadMoreFailed = false;
            TracksLoadMoreBtn.Visibility = _tracksNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            _tracksLoadMoreFailed = true;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            _isLoadingMoreTracks = false;
        }
    }

    private void LoadDownloadsView()
    {
        Interlocked.Increment(ref _tracksVersion);
        LikedHero.Visibility = Visibility.Collapsed;
        StandardTracksHeader.Visibility = Visibility.Visible;
        DownloadsPlayAllBtn.Visibility = Visibility.Visible;
        DownloadsUnpinAllBtn.Visibility = Visibility.Visible;
        TracksLoadMoreBtn.Visibility = Visibility.Collapsed;
        _tracksNextCursor = null;
        _tracksLoadMoreFailed = false;
        _loadedTrackDtos.Clear();

        var pinned = _cache.GetPinnedTracks();
        var totalBytes = pinned.Sum(p => p.CacheEntry.SizeBytes);
        TracksPageTitle.Text = Loc.Get("NavDownloads");
        TracksPageSubtitle.Text = $"{Loc.FormatTracks(pinned.Count)} · {AudioQualityFormatter.FormatBytes(totalBytes)}";

        var dtos = pinned.Select(p => p.Track ?? new TrackDto(
            p.CacheEntry.TrackId, p.CacheEntry.TrackId, string.Empty, "Offline Track", string.Empty, string.Empty,
            null, null, null, null, 0, null, null, OfflineCacheStore.InferMimeTypeFromPath(p.CacheEntry.LocalFilePath), p.CacheEntry.SizeBytes, p.CacheEntry.ContentEtag,
            null, true, false, p.CacheEntry.DownloadedAt.ToString("O"))).ToList();

        _loadedTrackDtos.AddRange(dtos);
        PopulateTrackRows(_tracks, dtos);
        UpdateEmptyState(_tracks.Count == 0, TracksEmptyState, TracksEmptyText, Loc.Get("EmptyDownloads"));
    }

    private async void OnPlayLikedClick(object sender, RoutedEventArgs e)
    {
        try
        {
            if (_loadedTrackDtos.Count > 0)
            {
                await _player.PlayTrackAsync(_loadedTrackDtos[0], _loadedTrackDtos.ToList(), sourceContext: "liked");
                return;
            }
            await PlayLikedSongsAsync();
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnShuffleLikedClick(object sender, RoutedEventArgs e)
    {
        try
        {
            var tracks = _loadedTrackDtos.Count > 0
                ? _loadedTrackDtos.ToList()
                : _cache.GetMirrorTracks(likedOnly: true, sort: "added").ToList();
            if (tracks.Count == 0) return;
            _player.SetShuffle(true);
            var idx = Random.Shared.Next(tracks.Count);
            await _player.PlayTrackAsync(tracks[idx], tracks, sourceContext: "liked");
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async Task PlayLikedSongsAsync()
    {
        var tracks = _isOffline
            ? _cache.GetMirrorTracks(likedOnly: true, sort: "added")
            : (await _api.GetTracksAsync(limit: 200, sort: "added", likedOnly: true)).Items;
        if (tracks.Count > 0) await _player.PlayTrackAsync(tracks[0], tracks, sourceContext: "liked");
    }

    private async Task PlayDownloadsAsync()
    {
        var pinned = _cache.GetPinnedTracks().Where(p => p.Track is not null).Select(p => p.Track!).ToList();
        if (pinned.Count > 0) await _player.PlayTrackAsync(pinned[0], pinned, sourceContext: "downloads");
    }

    private async void OnDownloadsPlayAllClick(object sender, RoutedEventArgs e)
    {
        if (_tracks.Count == 0) return;
        await _player.PlayTrackAsync(_tracks[0].Track, _tracks.Select(t => t.Track).ToList(), sourceContext: "downloads");
    }

    private async void OnDownloadsUnpinAllClick(object sender, RoutedEventArgs e)
    {
        var dialog = new ContentDialog
        {
            Title = Loc.Get("UnpinAllConfirmTitle"),
            Content = Loc.Get("UnpinAllConfirmBody"),
            PrimaryButtonText = Loc.Get("UnpinAll"),
            CloseButtonText = Loc.Get("Cancel"),
            XamlRoot = RootGrid.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        foreach (var id in _cache.GetPinnedTrackIds()) _cache.SetPinned(id, false);
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.IsPinned = false;
        }
        LoadDownloadsView();
        RebuildLibrarySidebar();
        ShowStatus(Loc.Get("AllPinsRemoved"), InfoBarSeverity.Informational);
    }

    // ==================== ALBUMS ====================

    private async Task LoadAlbumsAsync()
    {
        var version = Interlocked.Increment(ref _albumsVersion);
        _albumsNextCursor = null;
        _albumsLoadMoreFailed = false;
        AlbumsLoadMoreBtn.Visibility = Visibility.Collapsed;
        _loadedAlbumDtos.Clear();
        var sort = _settings.Data.AlbumSort;
        _loadedAlbumDtos.AddRange(_cache.GetMirrorAlbums());
        ApplyAlbumSortAndRender();
        UpdateEmptyState(_albums.Count == 0, AlbumsEmptyState, AlbumsEmptyText, Loc.Get("EmptyAlbums"));
        if (_isOffline) return;

        try
        {
            var page = await _api.GetAlbumsAsync(limit: 200, sort: sort);
            if (version != Interlocked.Read(ref _albumsVersion)) return;
            _loadedAlbumDtos.Clear();
            _loadedAlbumDtos.AddRange(page.Items);
            _albumsNextCursor = string.IsNullOrEmpty(page.NextCursor) ? null : page.NextCursor;
            _cache.UpsertAlbums(page.Items, replaceAll: _albumsNextCursor is null && sort == "title");
            PopulateAlbumCards(_albums, _loadedAlbumDtos);
            AlbumsLoadMoreBtn.Visibility = _albumsNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
            UpdateEmptyState(_albums.Count == 0, AlbumsEmptyState, AlbumsEmptyText, Loc.Get("EmptyAlbums"));
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _albumsVersion)) return;
            SetOfflineState(true);
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _albumsVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadMoreAlbumsAsync()
    {
        if (_isLoadingMoreAlbums || _albumsNextCursor is null) return;
        var version = Interlocked.Read(ref _albumsVersion);
        _isLoadingMoreAlbums = true;
        try
        {
            var page = await _api.GetAlbumsAsync(limit: 200, cursor: _albumsNextCursor, sort: _settings.Data.AlbumSort);
            if (version != Interlocked.Read(ref _albumsVersion)) return;
            _cache.UpsertAlbums(page.Items);
            var existingIds = _loadedAlbumDtos.Select(a => a.Id).ToHashSet(StringComparer.Ordinal);
            var unique = page.Items.Where(a => existingIds.Add(a.Id)).ToList();
            _loadedAlbumDtos.AddRange(unique);
            _albumsNextCursor = string.IsNullOrEmpty(page.NextCursor) || page.Items.Count == 0 ? null : page.NextCursor;
            foreach (var album in unique)
            {
                var card = new AlbumCardViewModel(album, a => _ = PlayAlbumByIdAsync(a.Id));
                _albums.Add(card);
                _ = LoadAlbumCardCoverAsync(card);
            }
            _albumsLoadMoreFailed = false;
            AlbumsLoadMoreBtn.Visibility = _albumsNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _albumsVersion)) return;
            _albumsLoadMoreFailed = true;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            _isLoadingMoreAlbums = false;
        }
    }

    private void ApplyAlbumSortAndRender()
    {
        IEnumerable<AlbumDto> ordered = _settings.Data.AlbumSort switch
        {
            "year_desc" => _loadedAlbumDtos.OrderByDescending(a => a.Year ?? 0).ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase),
            "year_asc" => _loadedAlbumDtos.OrderBy(a => a.Year ?? int.MaxValue).ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase),
            "artist" => _loadedAlbumDtos.OrderBy(a => a.AlbumArtist, StringComparer.OrdinalIgnoreCase).ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase),
            _ => _loadedAlbumDtos.OrderBy(a => a.Title, StringComparer.OrdinalIgnoreCase),
        };
        PopulateAlbumCards(_albums, ordered.ToList());
    }

    private async Task PlayAlbumByIdAsync(string albumId)
    {
        try
        {
            var detail = _isOffline
                ? _cache.GetMirrorAlbumDetail(albumId)
                : await _api.GetAlbumAsync(albumId);
            if (detail is { Tracks.Count: > 0 })
            {
                RegisterExternalTracksFromUnified(detail.Tracks);
                await _player.PlayTrackAsync(detail.Tracks[0], detail.Tracks, sourceContext: $"album:{albumId}");
            }
        }
        catch { }
    }

    private async void OnAlbumItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is AlbumCardViewModel card) await OpenAlbumDetailAsync(card.Album.Id);
    }

    private async Task OpenAlbumDetailAsync(string albumId, bool pushHistory = true)
    {
        var version = Interlocked.Increment(ref _albumDetailVersion);
        if (pushHistory)
        {
            _navHistory.Push(new NavRoute("album", albumId));
            UpdateNavButtons();
        }
        try
        {
            AlbumDetailDto detail;
            var isExtAlbum = albumId.StartsWith("ext:", StringComparison.OrdinalIgnoreCase);
            if (_isOffline)
            {
                if (isExtAlbum) throw new InvalidOperationException(Loc.Get("OfflineBanner"));
                detail = _cache.GetMirrorAlbumDetail(albumId) ?? throw new InvalidOperationException(Loc.Get("EmptyAlbums"));
            }
            else
            {
                try
                {
                    detail = await _api.GetAlbumAsync(albumId);
                    if (version != Interlocked.Read(ref _albumDetailVersion)) return;
                    RegisterExternalTracksFromUnified(detail.Tracks);
                    if (!isExtAlbum && !detail.IsExternal)
                    {
                        _cache.UpsertAlbumDetail(detail);
                        var localTracks = detail.Tracks.Where(t => !t.IsExternal).ToList();
                        if (localTracks.Count > 0) _cache.UpsertTracks(localTracks);
                    }
                    SetOfflineState(false);
                }
                catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
                {
                    if (version != Interlocked.Read(ref _albumDetailVersion)) return;
                    SetOfflineState(true);
                    if (isExtAlbum) throw new InvalidOperationException(Loc.Get("OfflineBanner"));
                    detail = _cache.GetMirrorAlbumDetail(albumId) ?? throw new InvalidOperationException(Loc.Get("EmptyAlbums"));
                }
            }

            _openedAlbum = detail;
            _activeContextKey = $"album:{detail.Id}";
            HighlightLibraryActiveContext();
            AlbumDetailType.Text = Loc.Get(detail.TrackCount <= 1 ? "SingleEyebrow" : "AlbumEyebrow");
            AlbumDetailTitle.Text = detail.Title;
            AlbumDetailArtistLink.Content = detail.AlbumArtist;
            AlbumDetailArtistLink.IsEnabled = !string.IsNullOrEmpty(ResolveAlbumArtistId(detail));
            var yearText = detail.Year.HasValue ? $"{detail.Year} · " : string.Empty;
            var durText = TrackRowViewModel.FormatTime(TimeSpan.FromSeconds(Math.Max(0, detail.TotalDurationSec)));
            AlbumDetailMeta.Text = $"· {yearText}{Loc.FormatTracks(detail.TrackCount)} · {durText}";
            DownloadAlbumBtn.Visibility = detail.Tracks.Any(t => !t.IsExternal) ? Visibility.Visible : Visibility.Collapsed;

            AlbumDetailCover.Source = null;
            AlbumDetailPlaceholderIcon.Visibility = Visibility.Visible;
            PopulateTrackRows(_albumDetailTracks, detail.Tracks);
            SetActiveView("album", AlbumDetailView);

            string? coverPath = !string.IsNullOrWhiteSpace(detail.CoverHash)
                ? await _covers.GetCachedOrFetchAlbumCoverPathAsync(detail.Id, detail.CoverHash, "full")
                : !string.IsNullOrWhiteSpace(detail.CoverUrl)
                    ? await _covers.GetCachedOrFetchExternalCoverPathAsync($"album:{detail.Id}", detail.CoverUrl)
                    : null;
            if (coverPath is not null && version == Interlocked.Read(ref _albumDetailVersion) && _openedAlbum?.Id == detail.Id)
            {
                var bmp = CoverLoaderService.CreateBitmapFromFile(coverPath, decodePixelWidth: 222);
                if (bmp is not null)
                {
                    AlbumDetailCover.Source = bmp;
                    AlbumDetailPlaceholderIcon.Visibility = Visibility.Collapsed;
                }
                var pal = await CoverColorExtractor.ExtractAsync(coverPath);
                if (version == Interlocked.Read(ref _albumDetailVersion)) SetCenterAmbientColor(pal.Accent);
            }
        }
        catch (Exception ex)
        {
            if (version == Interlocked.Read(ref _albumDetailVersion)) ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private string? ResolveAlbumArtistId(AlbumDetailDto album)
    {
        if (!string.IsNullOrEmpty(album.AlbumArtistId)) return album.AlbumArtistId;
        var match = _loadedArtistDtos.FirstOrDefault(a => string.Equals(a.Name, album.AlbumArtist, StringComparison.OrdinalIgnoreCase));
        if (match is not null) return match.Id;
        return _cache.GetMirrorArtists().FirstOrDefault(a => string.Equals(a.Name, album.AlbumArtist, StringComparison.OrdinalIgnoreCase))?.Id;
    }

    private async void OnDownloadAlbumClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is { Tracks.Count: > 0 } album)
            await PinTrackBatchAsync(album.Tracks, DownloadAlbumBtn, album.Title, album.Id, isAlbum: true);
    }

    private async void OnAlbumArtistLinkClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is null) return;
        var artistId = ResolveAlbumArtistId(_openedAlbum);
        if (!string.IsNullOrEmpty(artistId)) await OpenArtistDetailAsync(artistId);
    }

    private async void OnBackToAlbumsClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("albums"));

    private async void OnPlayAlbumClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is { Tracks.Count: > 0 })
            await _player.PlayTrackAsync(_openedAlbum.Tracks[0], _openedAlbum.Tracks, sourceContext: $"album:{_openedAlbum.Id}");
    }

    private async void OnShuffleAlbumClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is not { Tracks.Count: > 0 }) return;
        _player.SetShuffle(true);
        var idx = Random.Shared.Next(_openedAlbum.Tracks.Count);
        await _player.PlayTrackAsync(_openedAlbum.Tracks[idx], _openedAlbum.Tracks, sourceContext: $"album:{_openedAlbum.Id}");
    }

    // ==================== ARTISTS ====================

    private async Task LoadArtistsAsync()
    {
        var version = Interlocked.Increment(ref _artistsVersion);
        _artistsNextCursor = null;
        _artistsLoadMoreFailed = false;
        ArtistsLoadMoreBtn.Visibility = Visibility.Collapsed;
        _loadedArtistDtos.Clear();
        var cachedArtists = _cache.GetMirrorArtists();
        _loadedArtistDtos.AddRange(cachedArtists);
        PopulateArtistCards(_artists, cachedArtists);
        UpdateEmptyState(_artists.Count == 0, ArtistsEmptyState, ArtistsEmptyText, Loc.Get("EmptyArtists"));
        if (_isOffline) return;

        try
        {
            var page = await _api.GetArtistsAsync(limit: 200);
            if (version != Interlocked.Read(ref _artistsVersion)) return;
            _loadedArtistDtos.Clear();
            _loadedArtistDtos.AddRange(page.Items);
            _artistsNextCursor = string.IsNullOrEmpty(page.NextCursor) ? null : page.NextCursor;
            _cache.UpsertArtists(page.Items, replaceAll: _artistsNextCursor is null);
            PopulateArtistCards(_artists, _loadedArtistDtos);
            ArtistsLoadMoreBtn.Visibility = _artistsNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
            UpdateEmptyState(_artists.Count == 0, ArtistsEmptyState, ArtistsEmptyText, Loc.Get("EmptyArtists"));
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _artistsVersion)) return;
            SetOfflineState(true);
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _artistsVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadMoreArtistsAsync()
    {
        if (_isLoadingMoreArtists || _artistsNextCursor is null) return;
        var version = Interlocked.Read(ref _artistsVersion);
        _isLoadingMoreArtists = true;
        try
        {
            var page = await _api.GetArtistsAsync(limit: 200, cursor: _artistsNextCursor);
            if (version != Interlocked.Read(ref _artistsVersion)) return;
            _cache.UpsertArtists(page.Items);
            var existingIds = _loadedArtistDtos.Select(a => a.Id).ToHashSet(StringComparer.Ordinal);
            var unique = page.Items.Where(a => existingIds.Add(a.Id)).ToList();
            _loadedArtistDtos.AddRange(unique);
            _artistsNextCursor = string.IsNullOrEmpty(page.NextCursor) || page.Items.Count == 0 ? null : page.NextCursor;
            foreach (var artist in unique)
            {
                var card = new ArtistCardViewModel(artist, onPlay: a => _ = StartArtistRadioAsync(a.Id, a.Name));
                _artists.Add(card);
                _ = LoadArtistCardImageAsync(card);
            }
            _artistsLoadMoreFailed = false;
            ArtistsLoadMoreBtn.Visibility = _artistsNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _artistsVersion)) return;
            _artistsLoadMoreFailed = true;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            _isLoadingMoreArtists = false;
        }
    }

    private async void OnArtistItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not ArtistCardViewModel card) return;
        try
        {
            await OpenArtistDetailAsync(card.Artist.Id);
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async Task OpenArtistDetailAsync(string artistId, bool pushHistory = true)
    {
        var version = Interlocked.Increment(ref _artistDetailVersion);
        var cts = ReplaceCts(ref _artistCts);
        var ct = cts.Token;
        if (pushHistory)
        {
            _navHistory.Push(new NavRoute("artist", artistId));
            UpdateNavButtons();
        }

        try
        {
            ArtistDetailDto detail;
            var isExtArtist = artistId.StartsWith("ext:", StringComparison.OrdinalIgnoreCase);
            bool offlineDetail = _isOffline;
            if (_isOffline)
            {
                if (isExtArtist) throw new InvalidOperationException(Loc.Get("OfflineBanner"));
                detail = _cache.GetMirrorArtistDetail(artistId) ?? throw new InvalidOperationException(Loc.Get("EmptyArtists"));
            }
            else
            {
                try
                {
                    detail = await _api.GetArtistAsync(artistId, ct);
                    if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion)) return;
                    RegisterExternalTracksFromUnified(detail.Tracks);
                    if (!isExtArtist && !detail.IsExternal)
                    {
                        _cache.UpsertArtistDetail(detail);
                    }
                    SetOfflineState(false);
                }
                catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
                {
                    if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion)) return;
                    SetOfflineState(true);
                    offlineDetail = true;
                    if (isExtArtist) throw new InvalidOperationException(Loc.Get("OfflineBanner"));
                    detail = _cache.GetMirrorArtistDetail(artistId) ?? throw new InvalidOperationException(Loc.Get("EmptyArtists"));
                }
            }

            _openedArtist = detail;
            _openedArtistInfo = null;
            _translatedArtistBio = null;
            _showingTranslatedArtistBio = false;
            _artistTracksExpanded = false;
            _artistDiscFilter = "all";
            _openedArtistAllTracks.Clear();
            _openedArtistAllTracks.AddRange(detail.Tracks);
            _openedArtistAllAlbums.Clear();
            _openedArtistAllAlbums.AddRange(detail.Albums);
            _activeContextKey = $"artist:{detail.Id}";
            HighlightLibraryActiveContext();

            var artistEyebrow = Loc.Get("ArtistEyebrow");
            ArtistDetailTitle.Text = detail.Name;
            ArtistDetailMeta.Text = string.IsNullOrWhiteSpace(detail.Genre) ? artistEyebrow : $"{artistEyebrow} · {detail.Genre.ToUpperInvariant()}";
            ArtistDetailCount.Text = Loc.FormatTracks(detail.Tracks.Count);
            ArtistBannerImage.Source = null;
            ArtistBioCard.Visibility = Visibility.Collapsed;
            ArtistSimilarSection.Visibility = Visibility.Collapsed;
            _artistSimilar.Clear();

            RenderArtistPopularTracks();
            ApplyArtistDiscographyFilter();
            SetActiveView("artist", ArtistDetailView);

            string? bannerUrl = detail.BannerUrl;
            string? fallbackThumb = detail.ThumbUrl;
            string? bioEn = detail.BioEn;
            string? bioRu = detail.BioRu;

            if (!offlineDetail && !isExtArtist && !detail.IsExternal)
            {
                try
                {
                    var info = await _api.GetArtistInfoAsync(artistId, ct);
                    if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion) || _openedArtist?.Id != artistId) return;
                    _cache.UpsertArtistInfo(info);
                    _openedArtistInfo = info;
                    if (!string.IsNullOrWhiteSpace(info.Genre))
                        ArtistDetailMeta.Text = $"{artistEyebrow} · {info.Genre.ToUpperInvariant()}";
                    bannerUrl = info.BannerUrl ?? bannerUrl;
                    fallbackThumb = info.ThumbUrl ?? fallbackThumb;
                    bioEn = info.BioEn ?? bioEn;
                    bioRu = info.BioRu ?? bioRu;
                }
                catch (OperationCanceledException) { return; }
                catch { }
            }

            // Load banner or fallback photo/album cover so hero isn't blank
            string? heroPath = null;
            if (!string.IsNullOrWhiteSpace(bannerUrl))
                heroPath = await _covers.GetCachedOrFetchArtistImagePathAsync(artistId, "banner", bannerUrl, ct);
            if (heroPath is null && !string.IsNullOrWhiteSpace(fallbackThumb))
                heroPath = await _covers.GetCachedOrFetchArtistImagePathAsync(artistId, "thumb", fallbackThumb, ct);
            if (heroPath is null && !string.IsNullOrWhiteSpace(detail.CoverHash))
                heroPath = await _covers.GetCachedOrFetchArtistCoverPathAsync(artistId, detail.CoverHash, "full", ct);

            if (heroPath is not null && !ct.IsCancellationRequested && version == Interlocked.Read(ref _artistDetailVersion))
            {
                ArtistBannerImage.Source = CoverLoaderService.CreateBitmapFromFile(heroPath);
                var pal = await CoverColorExtractor.ExtractAsync(heroPath);
                if (version == Interlocked.Read(ref _artistDetailVersion)) SetCenterAmbientColor(pal.Accent);
            }

            // Use Loc.CurrentLanguage (not TranslateTargetLang) for initial bio language.
            var preferRu = Loc.CurrentLanguage == "ru";
            var hasRu = preferRu && !string.IsNullOrWhiteSpace(bioRu);
            var initialBio = hasRu ? bioRu : bioEn;
            if (!string.IsNullOrWhiteSpace(initialBio))
            {
                _translatedArtistBio = hasRu ? bioRu : null;
                _showingTranslatedArtistBio = hasRu;
                ArtistBioText.Text = initialBio;
                ArtistBioTranslateBtn.Content = hasRu ? Loc.Get("ShowOriginal") : Loc.Get("Translate");
                ArtistBioTranslateBtn.Visibility = !string.IsNullOrWhiteSpace(bioEn) ? Visibility.Visible : Visibility.Collapsed;
                ArtistBioCard.Visibility = Visibility.Visible;
            }

            // Similar artists ("Fans also like")
            if (!offlineDetail && !isExtArtist && !detail.IsExternal)
            {
                _ = LoadSimilarArtistsAsync(artistId, version, ct);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            if (!ct.IsCancellationRequested && version == Interlocked.Read(ref _artistDetailVersion))
                ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadSimilarArtistsAsync(string artistId, long version, CancellationToken ct)
    {
        try
        {
            var sim = await _api.GetSimilarArtistsAsync(artistId, ct);
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion)) return;
            _artistSimilar.Clear();
            foreach (var a in sim.Local)
            {
                var vm = new ArtistCardViewModel(a, onPlay: x => _ = StartArtistRadioAsync(x.Id, x.Name));
                _artistSimilar.Add(vm);
                _ = LoadArtistCardImageAsync(vm);
            }
            foreach (var ext in sim.External.Where(e => !e.InLibrary).Take(8))
            {
                var dto = new ArtistDto($"ext:{ext.Provider}:{ext.ExternalId}", ext.Name, ext.ImageUrl, null, ext.Genre, 0, 0, string.Empty);
                var vm = new ArtistCardViewModel(dto, isExternal: true, externalImageUrl: ext.ImageUrl);
                _artistSimilar.Add(vm);
                if (!string.IsNullOrWhiteSpace(ext.ImageUrl))
                {
                    _ = LoadExternalArtistThumbAsync(vm, ext.ImageUrl);
                }
            }
            ArtistSimilarSection.Visibility = _artistSimilar.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        }
        catch { }
    }

    private async Task LoadExternalArtistThumbAsync(ArtistCardViewModel card, string imageUrl)
    {
        try
        {
            var path = await _covers.GetCachedOrFetchExternalCoverPathAsync($"artist:{card.Id}", imageUrl);
            if (path is not null) DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 148));
        }
        catch { }
    }

    private void RenderArtistPopularTracks()
    {
        var list = _artistTracksExpanded ? _openedArtistAllTracks : _openedArtistAllTracks.Take(5).ToList();
        PopulateTrackRows(_artistDetailTracks, list);
        ArtistShowMoreTracksBtn.Visibility = _openedArtistAllTracks.Count > 5 ? Visibility.Visible : Visibility.Collapsed;
        ArtistShowMoreTracksBtn.Content = Loc.Get(_artistTracksExpanded ? "ShowLess" : "ShowMore");
    }

    private void OnArtistToggleMoreTracksClick(object sender, RoutedEventArgs e)
    {
        _artistTracksExpanded = !_artistTracksExpanded;
        RenderArtistPopularTracks();
    }

    private void OnArtistDiscFilterClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string f) return;
        _artistDiscFilter = f;
        var active = (Style)Application.Current.Resources["FluentPillActiveButtonStyle"];
        var inactive = (Style)Application.Current.Resources["FluentPillButtonStyle"];
        ArtistDiscAllBtn.Style = f == "all" ? active : inactive;
        ArtistDiscAlbumsBtn.Style = f == "albums" ? active : inactive;
        ArtistDiscSinglesBtn.Style = f == "singles" ? active : inactive;
        ApplyArtistDiscographyFilter();
    }

    private void ApplyArtistDiscographyFilter()
    {
        var filtered = _artistDiscFilter switch
        {
            "albums" => _openedArtistAllAlbums.Where(a => a.TrackCount > 1).ToList(),
            "singles" => _openedArtistAllAlbums.Where(a => a.TrackCount <= 1).ToList(),
            _ => _openedArtistAllAlbums.ToList(),
        };
        PopulateAlbumCards(_artistDetailAlbums, filtered);
        ArtistAlbumsSection.Visibility = _openedArtistAllAlbums.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void OnTranslateArtistBioClick(object sender, RoutedEventArgs e)
    {
        var artistId = _openedArtist?.Id;
        var bioEn = _openedArtistInfo?.BioEn ?? _openedArtist?.BioEn;
        if (string.IsNullOrEmpty(artistId) || string.IsNullOrWhiteSpace(bioEn)) return;

        if (_showingTranslatedArtistBio)
        {
            _showingTranslatedArtistBio = false;
            ArtistBioText.Text = bioEn;
            ArtistBioTranslateBtn.Content = Loc.Get("Translate");
            return;
        }
        if (!string.IsNullOrWhiteSpace(_translatedArtistBio))
        {
            _showingTranslatedArtistBio = true;
            ArtistBioText.Text = _translatedArtistBio;
            ArtistBioTranslateBtn.Content = Loc.Get("ShowOriginal");
            return;
        }

        ArtistBioTranslateBtn.IsEnabled = false;
        try
        {
            var ct = _artistCts?.Token ?? CancellationToken.None;
            var lang = _settings.Data.TranslateTargetLang;
            var cached = _cache.GetTranslation(bioEn, lang);
            var translated = cached ?? await _api.TranslateAsync(bioEn, lang, ct);
            if (ct.IsCancellationRequested || _openedArtist?.Id != artistId) return;
            if (cached is null) _cache.PutTranslation(bioEn, lang, translated);
            _translatedArtistBio = translated;
            _showingTranslatedArtistBio = true;
            ArtistBioText.Text = translated;
            ArtistBioTranslateBtn.Content = Loc.Get("ShowOriginal");
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { if (_openedArtist?.Id == artistId) ShowStatus(ex.Message, InfoBarSeverity.Error); }
        finally { ArtistBioTranslateBtn.IsEnabled = true; }
    }

    private async void OnBackToArtistsClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("artists"));

    private async void OnPlayArtistClick(object sender, RoutedEventArgs e)
    {
        if (_openedArtistAllTracks.Count > 0)
            await _player.PlayTrackAsync(_openedArtistAllTracks[0], _openedArtistAllTracks, sourceContext: $"artist:{_openedArtist?.Id}");
    }

    private async void OnShuffleArtistClick(object sender, RoutedEventArgs e)
    {
        if (_openedArtistAllTracks.Count == 0) return;
        _player.SetShuffle(true);
        var idx = Random.Shared.Next(_openedArtistAllTracks.Count);
        await _player.PlayTrackAsync(_openedArtistAllTracks[idx], _openedArtistAllTracks, sourceContext: $"artist:{_openedArtist?.Id}");
    }

    private async void OnArtistRadioClick(object sender, RoutedEventArgs e)
    {
        if (_openedArtist is not null) await StartArtistRadioAsync(_openedArtist.Id, _openedArtist.Name);
    }

    // ==================== PLAYLISTS ====================

    private async Task LoadPlaylistsAsync()
    {
        var version = Interlocked.Increment(ref _playlistsVersion);
        var cachedPlaylists = _cache.GetMirrorPlaylists();
        _sidebarPlaylists = cachedPlaylists.ToList();
        RenderPlaylists(cachedPlaylists);
        RebuildLibrarySidebar();
        if (_isOffline) return;

        try
        {
            var list = await _api.GetPlaylistsAsync();
            if (version != Interlocked.Read(ref _playlistsVersion)) return;
            _cache.UpsertPlaylists(list);
            _sidebarPlaylists = list.ToList();
            RenderPlaylists(list);
            RebuildLibrarySidebar();
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _playlistsVersion)) return;
            SetOfflineState(true);
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _playlistsVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void RenderPlaylists(IReadOnlyList<PlaylistDto> list)
    {
        _playlists.Clear();
        foreach (var p in list)
        {
            _playlists.Add(new PlaylistRowItem(p, pl => _ = ConfirmAndDeletePlaylistAsync(pl.Id, returnToList: false)));
        }
        UpdateEmptyState(_playlists.Count == 0, PlaylistsEmptyState, PlaylistsEmptyText, Loc.Get("EmptyPlaylists"));
    }

    private async void OnCreatePlaylistClick(object sender, RoutedEventArgs e)
    {
        var nameInput = new TextBox { PlaceholderText = Loc.Get("PlaylistName") };
        var descInput = new TextBox { PlaceholderText = Loc.Get("PlaylistDescription"), Margin = new Thickness(0, 8, 0, 0) };
        var panel = new StackPanel();
        panel.Children.Add(nameInput);
        panel.Children.Add(descInput);

        var dialog = new ContentDialog
        {
            Title = Loc.Get("NewPlaylistFull"),
            Content = panel,
            PrimaryButtonText = Loc.Get("Create"),
            CloseButtonText = Loc.Get("Cancel"),
            XamlRoot = RootGrid.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        var name = nameInput.Text.Trim();
        if (string.IsNullOrWhiteSpace(name)) return;
        try
        {
            var created = await _api.CreatePlaylistAsync(name, descInput.Text.Trim());
            _cache.UpsertPlaylist(created);
            await LoadPlaylistsAsync();
            await OpenPlaylistDetailAsync(created.Id);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnPlaylistItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is PlaylistRowItem item) await OpenPlaylistDetailAsync(item.Id);
    }

    private async Task PlayPlaylistByIdAsync(string playlistId)
    {
        try
        {
            var detail = _isOffline
                ? _cache.GetMirrorPlaylistDetail(playlistId)
                : await _api.GetPlaylistAsync(playlistId);
            if (detail is { Tracks.Count: > 0 })
                await _player.PlayTrackAsync(detail.Tracks[0], detail.Tracks, sourceContext: $"playlist:{playlistId}");
        }
        catch { }
    }

    private async Task OpenPlaylistDetailAsync(string playlistId, bool pushHistory = true)
    {
        var version = Interlocked.Increment(ref _playlistDetailVersion);
        _playlistReorderTimer.Stop();
        if (!string.IsNullOrEmpty(_pendingReorderPlaylistId)) await PersistPlaylistOrderAsync();
        if (pushHistory)
        {
            _navHistory.Push(new NavRoute("playlist", playlistId));
            UpdateNavButtons();
        }

        try
        {
            PlaylistDetailDto detail;
            if (_isOffline)
            {
                detail = _cache.GetMirrorPlaylistDetail(playlistId) ?? throw new InvalidOperationException("Playlist is not cached offline.");
            }
            else
            {
                try
                {
                    detail = await _api.GetPlaylistAsync(playlistId);
                    if (version != Interlocked.Read(ref _playlistDetailVersion)) return;
                    _cache.UpsertPlaylistDetail(detail);
                    SetOfflineState(false);
                }
                catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
                {
                    if (version != Interlocked.Read(ref _playlistDetailVersion)) return;
                    SetOfflineState(true);
                    detail = _cache.GetMirrorPlaylistDetail(playlistId) ?? throw new InvalidOperationException("Playlist is not cached offline.");
                }
            }

            _openedPlaylist = detail;
            _openedPlaylistAllTracks.Clear();
            _openedPlaylistAllTracks.AddRange(detail.Tracks);
            _playlistFilterQuery = string.Empty;
            PlaylistFilterBox.Text = string.Empty;
            _activeContextKey = $"playlist:{detail.Id}";
            HighlightLibraryActiveContext();

            PlaylistDetailTitle.Text = detail.Name;
            PlaylistDetailDescription.Text = detail.Description;
            PlaylistDetailDescription.Visibility = string.IsNullOrWhiteSpace(detail.Description) ? Visibility.Collapsed : Visibility.Visible;
            UpdatePlaylistDetailMeta();

            RenderPlaylistDetailTracks();
            SetActiveView("playlist", PlaylistDetailView);
            _ = LoadPlaylistCollageAsync(detail, version);
        }
        catch (Exception ex)
        {
            if (version == Interlocked.Read(ref _playlistDetailVersion)) ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void UpdatePlaylistDetailMeta()
    {
        var totalSec = _openedPlaylistAllTracks.Sum(t => Math.Max(0, t.DurationSec));
        var dur = TrackRowViewModel.FormatTime(TimeSpan.FromSeconds(totalSec));
        PlaylistDetailMeta.Text = $"{Loc.FormatTracks(_openedPlaylistAllTracks.Count)} · {dur}";
    }

    private void RenderPlaylistDetailTracks()
    {
        var q = _playlistFilterQuery;
        IEnumerable<TrackDto> src = _openedPlaylistAllTracks;
        if (!string.IsNullOrEmpty(q))
        {
            src = src.Where(t =>
                t.Title.Contains(q, StringComparison.OrdinalIgnoreCase)
                || t.ArtistName.Contains(q, StringComparison.OrdinalIgnoreCase)
                || t.AlbumTitle.Contains(q, StringComparison.OrdinalIgnoreCase));
        }
        src = _playlistSortMode switch
        {
            "title" => src.OrderBy(t => t.Title, StringComparer.OrdinalIgnoreCase),
            "artist" => src.OrderBy(t => t.ArtistName, StringComparer.OrdinalIgnoreCase).ThenBy(t => t.Title, StringComparer.OrdinalIgnoreCase),
            _ => src,
        };
        var filtered = src.ToList();
        PlaylistDetailTracksList.CanReorderItems = string.IsNullOrEmpty(q) && _playlistSortMode == "custom";

        _suppressPlaylistReorder = true;
        try
        {
            PopulateTrackRows(_playlistDetailTracks, filtered, canRemoveFromPlaylist: true);
        }
        finally
        {
            _suppressPlaylistReorder = false;
        }
        PlaylistDetailEmptyText.Text = Loc.Get("EmptyPlaylistTracks");
        PlaylistDetailEmptyText.Visibility = filtered.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private async Task LoadPlaylistCollageAsync(PlaylistDetailDto detail, long version)
    {
        var imgs = new[] { PlaylistCollage0, PlaylistCollage1, PlaylistCollage2, PlaylistCollage3 };
        foreach (var img in imgs) img.Source = null;

        var uniqueCovers = detail.Tracks
            .Where(t => !string.IsNullOrWhiteSpace(t.CoverHash))
            .GroupBy(t => t.CoverHash!)
            .Select(g => g.First())
            .Take(4)
            .ToList();

        if (uniqueCovers.Count == 0)
        {
            PlaylistCollageGrid.Visibility = Visibility.Collapsed;
            PlaylistDetailPlaceholderIcon.Visibility = Visibility.Visible;
            return;
        }

        PlaylistCollageGrid.Visibility = Visibility.Visible;
        PlaylistDetailPlaceholderIcon.Visibility = Visibility.Collapsed;
        for (var i = 0; i < uniqueCovers.Count; i++)
        {
            var idx = uniqueCovers.Count == 1 ? 0 : i;
            var path = await _covers.GetCachedOrFetchTrackCoverPathAsync(uniqueCovers[i].Id, uniqueCovers[i].CoverHash, "thumb");
            if (path is null || version != Interlocked.Read(ref _playlistDetailVersion)) continue;
            var bmp = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 112);
            if (uniqueCovers.Count == 1)
            {
                Grid.SetRowSpan(PlaylistCollage0, 2);
                Grid.SetColumnSpan(PlaylistCollage0, 2);
                PlaylistCollage0.Source = bmp;
                var pal = await CoverColorExtractor.ExtractAsync(path);
                if (version == Interlocked.Read(ref _playlistDetailVersion)) SetCenterAmbientColor(pal.Accent);
                break;
            }
            Grid.SetRowSpan(PlaylistCollage0, 1);
            Grid.SetColumnSpan(PlaylistCollage0, 1);
            imgs[idx].Source = bmp;
            if (idx == 0)
            {
                var pal = await CoverColorExtractor.ExtractAsync(path);
                if (version == Interlocked.Read(ref _playlistDetailVersion)) SetCenterAmbientColor(pal.Accent);
            }
        }
    }

    private void OnPlaylistFilterTextChanged(object sender, TextChangedEventArgs e)
    {
        _playlistFilterQuery = PlaylistFilterBox.Text.Trim();
        RenderPlaylistDetailTracks();
    }

    private void OnPlaylistSortChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressSortEvents || PlaylistSortBox.SelectedItem is not ComboBoxItem item || item.Tag is not string mode) return;
        _playlistSortMode = mode;
        RenderPlaylistDetailTracks();
    }

    private void OnPlaylistDetailTracksChanged(object? sender, NotifyCollectionChangedEventArgs e)
    {
        if (_suppressPlaylistReorder || _openedPlaylist is null) return;
        if (!string.IsNullOrEmpty(_playlistFilterQuery) || _playlistSortMode != "custom") return;

        for (var i = 0; i < _playlistDetailTracks.Count; i++) _playlistDetailTracks[i].IndexNumber = i + 1;
        if (e.Action is NotifyCollectionChangedAction.Add or NotifyCollectionChangedAction.Remove or NotifyCollectionChangedAction.Move)
        {
            _openedPlaylistAllTracks.Clear();
            _openedPlaylistAllTracks.AddRange(_playlistDetailTracks.Select(r => r.Track));
            _openedPlaylist = _openedPlaylist with { Tracks = _openedPlaylistAllTracks.ToList(), TrackCount = _openedPlaylistAllTracks.Count };
            _pendingReorderPlaylistId = _openedPlaylist.Id;
            _pendingReorderTrackIds = _openedPlaylistAllTracks.Select(t => t.Id).ToList();
            UpdatePlaylistDetailMeta();
            _playlistReorderTimer.Stop();
            _playlistReorderTimer.Start();
        }
    }

    private async void OnPlaylistReorderTick(object? sender, object e)
    {
        _playlistReorderTimer.Stop();
        await PersistPlaylistOrderAsync();
    }

    private async Task PersistPlaylistOrderAsync()
    {
        var playlistId = _pendingReorderPlaylistId;
        var ids = _pendingReorderTrackIds;
        _pendingReorderPlaylistId = null;
        _pendingReorderTrackIds = null;
        if (string.IsNullOrEmpty(playlistId) || ids is null) return;

        try
        {
            await _api.ReplacePlaylistTracksAsync(playlistId, ids);
            // Coalesce stale offline playlist_replace_tracks ops so next sync does not revert this online edit.
            _cache.RemovePendingOpsForPlaylist(playlistId, [OfflineSyncService.OpPlaylistReplaceTracks]);
            _cache.ReplaceLocalPlaylistTracks(playlistId, ids);
            SyncPlaylistCountInLists(playlistId, ids.Count);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueuePlaylistReplaceTracks(playlistId, ids);
            SyncPlaylistCountInLists(playlistId, ids.Count);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task RemoveTrackFromOpenedPlaylistAsync(string expectedPlaylistId, TrackRowViewModel row)
    {
        if (_openedPlaylist?.Id != expectedPlaylistId) return;
        _playlistReorderTimer.Stop();
        _pendingReorderPlaylistId = null;
        _pendingReorderTrackIds = null;

        _openedPlaylistAllTracks.RemoveAll(t => t.Id == row.Id);
        _openedPlaylist = _openedPlaylist with { Tracks = _openedPlaylistAllTracks.ToList(), TrackCount = _openedPlaylistAllTracks.Count };
        _pendingReorderPlaylistId = expectedPlaylistId;
        _pendingReorderTrackIds = _openedPlaylistAllTracks.Select(t => t.Id).ToList();
        RenderPlaylistDetailTracks();
        UpdatePlaylistDetailMeta();
        await PersistPlaylistOrderAsync();
    }

    private void SyncPlaylistCountInLists(string playlistId, int newCount)
    {
        for (var i = 0; i < _sidebarPlaylists.Count; i++)
        {
            if (_sidebarPlaylists[i].Id == playlistId)
            {
                _sidebarPlaylists[i] = _sidebarPlaylists[i] with { TrackCount = newCount };
                break;
            }
        }
        var rowItem = _playlists.FirstOrDefault(p => p.Id == playlistId);
        if (rowItem is not null)
        {
            rowItem.Playlist = rowItem.Playlist with { TrackCount = newCount };
            rowItem.RefreshLocalization();
        }
        RebuildLibrarySidebar();
    }

    private async void OnEditPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylist is null) return;
        var nameInput = new TextBox { Text = _openedPlaylist.Name, PlaceholderText = Loc.Get("PlaylistName") };
        var descInput = new TextBox { Text = _openedPlaylist.Description, PlaceholderText = Loc.Get("PlaylistDescription"), Margin = new Thickness(0, 8, 0, 0) };
        var panel = new StackPanel();
        panel.Children.Add(nameInput);
        panel.Children.Add(descInput);

        var dialog = new ContentDialog
        {
            Title = Loc.Get("EditPlaylistTitle"),
            Content = panel,
            PrimaryButtonText = Loc.Get("Save"),
            CloseButtonText = Loc.Get("Cancel"),
            XamlRoot = RootGrid.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        var nextName = nameInput.Text.Trim();
        var nextDesc = descInput.Text.Trim();
        if (string.IsNullOrWhiteSpace(nextName)) return;

        try
        {
            var updated = await _api.UpdatePlaylistAsync(_openedPlaylist.Id, nextName, nextDesc);
            _cache.RemovePendingOpsForPlaylist(_openedPlaylist.Id, [OfflineSyncService.OpPlaylistUpdate]);
            _cache.UpsertPlaylist(updated);
            ApplyPlaylistMetaUpdate(updated.Id, updated.Name, updated.Description);
            ShowStatus(Loc.Get("PlaylistUpdated"), InfoBarSeverity.Success);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueuePlaylistUpdate(_openedPlaylist.Id, nextName, nextDesc);
            ApplyPlaylistMetaUpdate(_openedPlaylist.Id, nextName, nextDesc);
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private void ApplyPlaylistMetaUpdate(string id, string name, string desc)
    {
        if (_openedPlaylist?.Id == id)
        {
            _openedPlaylist = _openedPlaylist with { Name = name, Description = desc };
            PlaylistDetailTitle.Text = name;
            PlaylistDetailDescription.Text = desc;
            PlaylistDetailDescription.Visibility = string.IsNullOrWhiteSpace(desc) ? Visibility.Collapsed : Visibility.Visible;
        }
        for (var i = 0; i < _sidebarPlaylists.Count; i++)
        {
            if (_sidebarPlaylists[i].Id == id) _sidebarPlaylists[i] = _sidebarPlaylists[i] with { Name = name, Description = desc };
        }
        RebuildLibrarySidebar();
    }

    private async void OnDeleteOpenedPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylist is not null) await ConfirmAndDeletePlaylistAsync(_openedPlaylist.Id, returnToList: true);
    }

    private async Task ConfirmAndDeletePlaylistAsync(string playlistId, bool returnToList)
    {
        var dialog = new ContentDialog
        {
            Title = Loc.Get("ConfirmDeletePlaylistTitle"),
            Content = Loc.Get("ConfirmDeletePlaylistBody"),
            PrimaryButtonText = Loc.Get("Delete"),
            CloseButtonText = Loc.Get("Cancel"),
            XamlRoot = RootGrid.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        try
        {
            await _api.DeletePlaylistAsync(playlistId);
            _cache.RemovePendingOpsForPlaylist(playlistId);
            _cache.RemoveLocalPlaylist(playlistId);
            CleanupAfterPlaylistDelete(playlistId);
            if (returnToList) await NavigateAsync(new NavRoute("playlists"));
            else await LoadPlaylistsAsync();
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueuePlaylistDelete(playlistId);
            CleanupAfterPlaylistDelete(playlistId);
            if (returnToList) await NavigateAsync(new NavRoute("playlists"));
            else RenderPlaylists(_cache.GetMirrorPlaylists());
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private void CleanupAfterPlaylistDelete(string playlistId)
    {
        _sidebarPlaylists.RemoveAll(p => p.Id == playlistId);
        RebuildLibrarySidebar();
        if (_openedPlaylist?.Id == playlistId)
        {
            _playlistReorderTimer.Stop();
            _pendingReorderPlaylistId = null;
            _pendingReorderTrackIds = null;
            _openedPlaylist = null;
        }
    }

    private async Task AddTrackToPlaylistAsync(PlaylistDto p, TrackDto track)
    {
        var trackId = track.Id;
        if (track.IsExternal)
        {
            var resolved = await ResolveExternalTrackForActionAsync(track, playlistId: p.Id);
            if (resolved is null) return;
            trackId = resolved.Id;
            try
            {
                var updatedDetail = await _api.GetPlaylistAsync(p.Id);
                _cache.UpsertPlaylistDetail(updatedDetail);
                SyncPlaylistCountInLists(p.Id, updatedDetail.TrackCount);
                if (_openedPlaylist?.Id == p.Id) await OpenPlaylistDetailAsync(p.Id, pushHistory: false);
                ShowStatus(string.Format(Loc.Get("AddedToPlaylist"), p.Name), InfoBarSeverity.Success);
                return;
            }
            catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); return; }
        }
        try
        {
            var detail = await _api.GetPlaylistAsync(p.Id);
            var ids = detail.Tracks.Select(t => t.Id).ToList();
            if (ids.Contains(trackId))
            {
                ShowStatus(string.Format(Loc.Get("AlreadyInPlaylist"), p.Name), InfoBarSeverity.Informational);
                return;
            }
            ids.Add(trackId);
            await _api.ReplacePlaylistTracksAsync(p.Id, ids);
            _cache.RemovePendingOpsForPlaylist(p.Id, [OfflineSyncService.OpPlaylistReplaceTracks]);
            _cache.ReplaceLocalPlaylistTracks(p.Id, ids);
            SyncPlaylistCountInLists(p.Id, ids.Count);
            if (_openedPlaylist?.Id == p.Id) await OpenPlaylistDetailAsync(p.Id, pushHistory: false);
            ShowStatus(string.Format(Loc.Get("AddedToPlaylist"), p.Name), InfoBarSeverity.Success);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            var detail = _cache.GetMirrorPlaylistDetail(p.Id);
            if (detail is null || !_cache.IsPlaylistCompleteLocally(p.Id, p.TrackCount))
            {
                ShowStatus("Open this playlist while online before editing it offline.", InfoBarSeverity.Warning);
                return;
            }
            var ids = detail.Tracks.Select(t => t.Id).ToList();
            if (ids.Contains(trackId))
            {
                ShowStatus(string.Format(Loc.Get("AlreadyInPlaylist"), p.Name), InfoBarSeverity.Informational);
                return;
            }
            ids.Add(trackId);
            _sync.QueuePlaylistReplaceTracks(p.Id, ids);
            SyncPlaylistCountInLists(p.Id, ids.Count);
            ShowStatus(string.Format(Loc.Get("AddedToPlaylist"), p.Name), InfoBarSeverity.Success);
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnDownloadPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylist is { Tracks.Count: > 0 } pl)
            await PinTrackBatchAsync(_openedPlaylistAllTracks.ToList(), DownloadPlaylistBtn, pl.Name, pl.Id, isAlbum: false);
    }

    private async void OnBackToPlaylistsClick(object sender, RoutedEventArgs e) => await NavigateAsync(new NavRoute("playlists"));

    private async void OnPlayPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylistAllTracks.Count > 0)
            await _player.PlayTrackAsync(_openedPlaylistAllTracks[0], _openedPlaylistAllTracks, sourceContext: $"playlist:{_openedPlaylist?.Id}");
    }

    private async void OnShufflePlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylistAllTracks.Count == 0) return;
        _player.SetShuffle(true);
        var idx = Random.Shared.Next(_openedPlaylistAllTracks.Count);
        await _player.PlayTrackAsync(_openedPlaylistAllTracks[idx], _openedPlaylistAllTracks, sourceContext: $"playlist:{_openedPlaylist?.Id}");
    }

    private async void OnAlbumSortChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressSortEvents || AlbumSortBox.SelectedItem is not ComboBoxItem item || item.Tag is not string sort) return;
        _settings.Data.AlbumSort = sort;
        _settings.Save();
        if (_activeNav == "albums")
        {
            if (_isOffline) ApplyAlbumSortAndRender();
            else await LoadAlbumsAsync();
        }
    }

    private async void OnLoadMoreTracksClick(object sender, RoutedEventArgs e)
    {
        try { _tracksLoadMoreFailed = false; await LoadMoreTracksAsync(); }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnLoadMoreAlbumsClick(object sender, RoutedEventArgs e)
    {
        try { _albumsLoadMoreFailed = false; await LoadMoreAlbumsAsync(); }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnLoadMoreArtistsClick(object sender, RoutedEventArgs e)
    {
        try { _artistsLoadMoreFailed = false; await LoadMoreArtistsAsync(); }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async void OnTrackItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not TrackRowViewModel row) return;
        try
        {
            var queue = sender is ListView lv && lv.ItemsSource is ObservableCollection<TrackRowViewModel> col
                ? col.Select(r => r.Track).ToList()
                : [row.Track];
            var ctx = _activeNav switch
            {
                "playlist" when _openedPlaylist is not null => $"playlist:{_openedPlaylist.Id}",
                "album" when _openedAlbum is not null => $"album:{_openedAlbum.Id}",
                "artist" when _openedArtist is not null => $"artist:{_openedArtist.Id}",
                _ => _activeNav,
            };
            await _player.PlayTrackAsync(row.Track, queue, sourceContext: ctx);
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async Task PinTrackBatchAsync(IReadOnlyList<TrackDto> tracks, Button triggerBtn, string title, string expectedId, bool isAlbum)
    {
        var cts = ReplaceCts(ref _pinBatchCts);
        var oldBtn = _pinBatchButton;
        _pinBatchButton = triggerBtn;
        if (oldBtn is not null && !ReferenceEquals(oldBtn, triggerBtn))
        {
            oldBtn.Content = Loc.Get("SaveOffline");
            oldBtn.IsEnabled = true;
        }
        var ct = cts.Token;

        triggerBtn.IsEnabled = false;
        var originalLabel = Loc.Get("SaveOffline");
        var saved = 0;
        bool IsSameEntityOpen() => isAlbum ? _openedAlbum?.Id == expectedId : _openedPlaylist?.Id == expectedId;
        try
        {
            for (var i = 0; i < tracks.Count; i++)
            {
                if (tracks[i].IsExternal) continue;
                ct.ThrowIfCancellationRequested();
                if (IsSameEntityOpen()) triggerBtn.Content = $"{i + 1} / {tracks.Count}";
                await _cache.DownloadTrackAsync(_api.HttpClient, _api.GetStreamUri(tracks[i].Id), tracks[i], isPinned: true, _player.MaxAutoCacheBytes, ct);
                if (ct.IsCancellationRequested) break;
                foreach (var col in AllTrackCollections())
                {
                    foreach (var row in col.Where(r => r.Id == tracks[i].Id)) row.IsPinned = true;
                }
                saved++;
            }
            if (!ct.IsCancellationRequested)
            {
                RebuildLibrarySidebar();
                ShowStatus($"Saved {saved} tracks from \"{title}\" offline.", InfoBarSeverity.Success);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { if (!ct.IsCancellationRequested) ShowStatus($"Saved {saved}/{tracks.Count} tracks: {ex.Message}", InfoBarSeverity.Warning); }
        finally
        {
            if (ReferenceEquals(_pinBatchCts, cts))
            {
                triggerBtn.Content = originalLabel;
                triggerBtn.IsEnabled = true;
                _pinBatchCts = null;
                _pinBatchButton = null;
            }
            else if (!ReferenceEquals(_pinBatchButton, triggerBtn))
            {
                triggerBtn.Content = originalLabel;
                triggerBtn.IsEnabled = true;
            }
        }
    }

    // ==================== CANCELLABLE ROW / CARD BUILDERS ====================

    private TrackRowViewModel BuildTrackRow(TrackDto t, int indexNumber, bool canRemoveFromPlaylist = false)
    {
        var pinnedIds = _cache.GetPinnedTrackIds();
        var current = _player.CurrentTrack;
        var isCurrent = current is not null && current.Id == t.Id;
        var isExt = t.IsExternal || _externalTracksById.ContainsKey(t.Id);
        var extMeta = _externalTracksById.GetValueOrDefault(t.Id);
        var row = new TrackRowViewModel(
            t,
            indexNumber,
            pinnedIds.Contains(t.Id),
            isCurrent,
            isPlaying: isCurrent && _player.IsPlaying,
            canRemoveFromPlaylist: canRemoveFromPlaylist,
            isExternal: isExt,
            externalProvider: t.Provider ?? extMeta?.Provider,
            externalId: t.ExternalId ?? extMeta?.ExternalId,
            externalCoverUrl: t.CoverUrl ?? extMeta?.CoverUrl,
            playCount: t.PlayCount ?? 0);
        row.ToggleLikeCommand = new RelayCommand(() => _ = ToggleLikeAsync(row.Track, !row.IsLiked));
        row.TogglePinCommand = new RelayCommand(() => _ = TogglePinTrackAsync(row.Id));
        row.MoreCommand = new RelayCommand(param => ShowTrackMoreMenu(row, param as FrameworkElement));
        return row;
    }

    private void PopulateTrackRows(ObservableCollection<TrackRowViewModel> target, IReadOnlyList<TrackDto> tracks, bool canRemoveFromPlaylist = false)
    {
        target.Clear();
        AppendTrackRows(target, tracks, canRemoveFromPlaylist);
        DispatcherQueue.TryEnqueue(RefreshAllTrackTables);
    }

    private void AppendTrackRows(ObservableCollection<TrackRowViewModel> target, IReadOnlyList<TrackDto> tracks, bool canRemoveFromPlaylist = false)
    {
        _coverLoadCts ??= new CancellationTokenSource();
        var ct = _coverLoadCts.Token;
        var baseIdx = target.Count;
        var rows = new List<(TrackRowViewModel Vm, TrackDto Track)>(tracks.Count);
        for (var i = 0; i < tracks.Count; i++)
        {
            var t = tracks[i];
            var row = BuildTrackRow(t, baseIdx + i + 1, canRemoveFromPlaylist);
            target.Add(row);
            rows.Add((row, t));
        }

        // Batched cancellable cover loading (throttled via SemaphoreSlim(4,4)).
        _ = Task.Run(async () =>
        {
            foreach (var (row, track) in rows)
            {
                if (ct.IsCancellationRequested) break;
                await _coverBatchLimiter.WaitAsync(ct).ConfigureAwait(false);
                _ = LoadSingleRowCoverAsync(row, track, ct).ContinueWith(_ => _coverBatchLimiter.Release(), TaskScheduler.Default);
            }
        }, ct);
    }

    private async Task LoadSingleRowCoverAsync(TrackRowViewModel row, TrackDto track, CancellationToken ct)
    {
        if (ct.IsCancellationRequested) return;
        try
        {
            string? path = null;
            if (row.IsExternal && !string.IsNullOrWhiteSpace(row.ExternalCoverUrl))
            {
                path = await _covers.GetCachedOrFetchExternalCoverPathAsync(track.Id, row.ExternalCoverUrl, ct).ConfigureAwait(false);
            }
            else if (!string.IsNullOrWhiteSpace(track.CoverHash))
            {
                path = await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "thumb", ct).ConfigureAwait(false);
            }
            if (path is not null && !ct.IsCancellationRequested)
            {
                DispatcherQueue.TryEnqueue(() =>
                {
                    if (!ct.IsCancellationRequested) row.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 40);
                });
            }
        }
        catch { }
    }

    private void PopulateAlbumCards(ObservableCollection<AlbumCardViewModel> target, IReadOnlyList<AlbumDto> albums)
    {
        target.Clear();
        foreach (var album in albums)
        {
            var card = new AlbumCardViewModel(album, a => _ = PlayAlbumByIdAsync(a.Id));
            target.Add(card);
            _ = LoadAlbumCardCoverAsync(card);
        }
    }

    private void PopulateArtistCards(ObservableCollection<ArtistCardViewModel> target, IReadOnlyList<ArtistDto> artists)
    {
        target.Clear();
        foreach (var artist in artists)
        {
            var isExt = artist.IsExternal || artist.Id.StartsWith("ext:", StringComparison.OrdinalIgnoreCase);
            var card = new ArtistCardViewModel(artist, isExternal: isExt, onPlay: a =>
            {
                if (isExt) _ = PlayExternalArtistAsync(a.Id);
                else _ = StartArtistRadioAsync(a.Id, a.Name);
            });
            target.Add(card);
            _ = LoadArtistCardImageAsync(card);
        }
    }

    private async Task PlayExternalArtistAsync(string artistId)
    {
        try
        {
            var detail = await _api.GetArtistAsync(artistId);
            RegisterExternalTracksFromUnified(detail.Tracks);
            if (detail.Tracks.Count > 0)
            {
                await _player.PlayTrackAsync(detail.Tracks[0], detail.Tracks, sourceContext: $"artist:{artistId}");
            }
        }
        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
    }

    private async Task LoadAlbumCardCoverAsync(AlbumCardViewModel card)
    {
        try
        {
            string? path = null;
            if (!string.IsNullOrWhiteSpace(card.Album.CoverHash))
                path = await _covers.GetCachedOrFetchAlbumCoverPathAsync(card.Id, card.Album.CoverHash, "thumb");
            else if (!string.IsNullOrWhiteSpace(card.Album.CoverUrl))
                path = await _covers.GetCachedOrFetchExternalCoverPathAsync($"album:{card.Id}", card.Album.CoverUrl);
            if (path is not null) DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 160));
        }
        catch { }
    }

    private async Task LoadArtistCardImageAsync(ArtistCardViewModel card)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(card.Artist.ThumbUrl))
            {
                var path = await _covers.GetCachedOrFetchArtistImagePathAsync(card.Id, "thumb", card.Artist.ThumbUrl);
                if (path is not null)
                {
                    DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 148));
                    return;
                }
            }
            if (!string.IsNullOrWhiteSpace(card.Artist.CoverHash))
            {
                var coverPath = await _covers.GetCachedOrFetchArtistCoverPathAsync(card.Id, card.Artist.CoverHash, "thumb");
                if (coverPath is not null)
                {
                    DispatcherQueue.TryEnqueue(() =>
                    {
                        if (card.CoverImage is null) card.CoverImage = CoverLoaderService.CreateBitmapFromFile(coverPath, decodePixelWidth: 148);
                    });
                }
            }
            if (_isOffline || _tokens.CurrentSession is null || card.Artist.IsExternal || card.Id.StartsWith("ext:", StringComparison.OrdinalIgnoreCase)) return;
            lock (_attemptedArtistInfoIds)
            {
                if (_attemptedArtistInfoIds.Contains(card.Id)) return;
                _attemptedArtistInfoIds.Add(card.Id);
            }
            await _artistInfoFetchLimiter.WaitAsync();
            try
            {
                if (_isOffline || _tokens.CurrentSession is null) return;
                var info = await _api.GetArtistInfoAsync(card.Id);
                _cache.UpsertArtistInfo(info);
                if (!string.IsNullOrWhiteSpace(info.ThumbUrl))
                {
                    var photoPath = await _covers.GetCachedOrFetchArtistImagePathAsync(card.Id, "thumb", info.ThumbUrl);
                    if (photoPath is not null)
                    {
                        DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(photoPath, decodePixelWidth: 148));
                    }
                }
            }
            catch
            {
                // Allow retry later when optional artist info lookup fails.
                lock (_attemptedArtistInfoIds) _attemptedArtistInfoIds.Remove(card.Id);
            }
            finally
            {
                _artistInfoFetchLimiter.Release();
            }
        }
        catch { }
    }
}
