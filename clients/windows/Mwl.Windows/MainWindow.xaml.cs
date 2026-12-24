using System.Collections.ObjectModel;
using System.Collections.Specialized;
using Microsoft.UI.Input;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Core.Lyrics;
using Mwl.Core.Media;
using Mwl.Core.Models;
using Mwl.Core.Sync;
using Mwl.Windows.Services;
using Windows.System;
using Windows.UI.Core;

namespace Mwl.Windows;

public sealed partial class MainWindow : Window
{
    private static readonly (string Code, string Label)[] TranslateLanguages =
    [
        ("ru", "Русский"),
        ("en", "English"),
        ("es", "Español"),
        ("de", "Deutsch"),
        ("fr", "Français"),
        ("uk", "Українська"),
        ("it", "Italiano"),
        ("pt", "Português"),
        ("ja", "日本語"),
        ("zh-CN", "中文"),
    ];

    private readonly AppSettingsStore _settings;
    private readonly AuthTokenManager _tokens;
    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly OfflineSyncService _sync;
    private readonly CoverLoaderService _covers;
    private readonly AudioPlayerService _player;
    private readonly WindowInterop _interop;
    private readonly TrayIconService _tray;
    private readonly DispatcherTimer _progressTimer;
    private readonly DispatcherTimer _searchDebounceTimer;
    private readonly DispatcherTimer _playlistReorderTimer;
    private readonly DispatcherTimer _fsIdleTimer;
    private bool _fsPointerInside;
    private bool _fsComboOpen;
    private XamlRoot? _trackedXamlRoot;
    private Grid? _rootGrid;
    private bool _isDialogOpen;
    private bool _isUpdatingSeek;
    private bool _showingTranslatedArtistBio;

    private long _homeVersion;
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
    private readonly HashSet<string> _pinningTrackIds = [];
    private readonly SemaphoreSlim _artistInfoFetchLimiter = new(2, 2);
    private readonly HashSet<string> _attemptedArtistInfoIds = new(StringComparer.Ordinal);
    private CancellationTokenSource? _pinBatchCts;
    private Button? _pinBatchButton;
    private bool _tracksLikedOnly;

    private EventHandler<TrackDto?>? _trackChangedHandler;
    private EventHandler<bool>? _isPlayingChangedHandler;
    private EventHandler? _queueChangedHandler;
    private EventHandler<string>? _playbackErrorHandler;
    private EventHandler? _sessionExpiredHandler;

    private readonly ObservableCollection<TrackRowViewModel> _homeTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _tracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _searchTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _albumDetailTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _artistDetailTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _playlistDetailTracks = [];

    private readonly ObservableCollection<AlbumCardViewModel> _homeAlbums = [];
    private readonly ObservableCollection<AlbumCardViewModel> _albums = [];
    private readonly ObservableCollection<AlbumCardViewModel> _searchAlbums = [];
    private readonly ObservableCollection<AlbumCardViewModel> _artistDetailAlbums = [];

    private readonly ObservableCollection<ArtistCardViewModel> _artists = [];
    private readonly ObservableCollection<ArtistCardViewModel> _searchArtists = [];
    private readonly ObservableCollection<PlaylistRowItem> _playlists = [];
    private readonly ObservableCollection<QueueItemViewModel> _queueItems = [];
    private readonly ObservableCollection<LyricLineViewModel> _lyricLines = [];

    private readonly List<TrackDto> _loadedTrackDtos = [];
    private readonly List<AlbumDto> _loadedAlbumDtos = [];
    private readonly List<ArtistDto> _loadedArtistDtos = [];

    private string? _tracksNextCursor;
    private string? _albumsNextCursor;
    private string? _artistsNextCursor;
    private bool _isLoadingMoreTracks;
    private bool _isLoadingMoreAlbums;
    private bool _isLoadingMoreArtists;
    private readonly HashSet<DependencyObject> _attachedScrollControls = [];

    private string _activeNav = "home";
    private bool _isRegisterMode;
    private Slider? _seekingSlider;
    private bool _isUserSeeking => _seekingSlider is not null;
    private bool _isUpdatingVolume;
    private string? _pendingReorderPlaylistId;
    private List<string>? _pendingReorderTrackIds;
    private bool _suppressNavSelection;
    private bool _suppressSortEvents;
    private bool _suppressPlaylistReorder;
    private bool _suppressQueueReorder;
    private bool _isOffline;
    private bool _isExiting;
    private double _lastNonZeroVolume = 0.5;
    private string _pendingSearchQuery = string.Empty;

    private AlbumDetailDto? _openedAlbum;
    private ArtistDetailDto? _openedArtist;
    private ArtistInfoDto? _openedArtistInfo;
    private string? _translatedArtistBio;
    private PlaylistDetailDto? _openedPlaylist;

    private ParsedLyrics _parsedLyrics = new(false, []);
    private int _activeLyricIdx = -1;
    private bool _showLyricsTranslation;
    private bool _isTranslatingLyrics;
    private bool _showLyricsRomanization;
    private bool _isRomanizingLyrics;
    private string? _lyricsTrackId;
    private string? _lyricsRawText;
    private CancellationTokenSource? _lyricsCts;
    private CancellationTokenSource? _artistCts;
    private CancellationTokenSource? _searchCts;
    private DateTimeOffset _manualScrollUntil = DateTimeOffset.MinValue;
    private readonly Style? _defaultLyricContainerStyle;
    private readonly Style? _staticLyricContainerStyle;

    public MainWindow(
        AppSettingsStore settings,
        AuthTokenManager tokens,
        MwlApiClient api,
        OfflineCacheStore cache,
        OfflineSyncService sync,
        CoverLoaderService covers,
        AudioPlayerService player)
    {
        InitializeComponent();
        _settings = settings;
        _tokens = tokens;
        _api = api;
        _cache = cache;
        _sync = sync;
        _covers = covers;
        _player = player;

        _interop = new WindowInterop(this);
        _interop.RestoreBounds(_settings.Data);
        _interop.AppWindow.Closing += OnAppWindowClosing;

        _tray = new TrayIconService(() => _player.IsPlaying);
        _tray.OpenRequested += () => DispatcherQueue.TryEnqueue(RestoreFromExternalActivation);
        _tray.PlayPauseRequested += () => DispatcherQueue.TryEnqueue(() => _player.TogglePlayPause());
        _tray.NextRequested += () => DispatcherQueue.TryEnqueue(async () => await _player.NextAsync());
        _tray.PreviousRequested += () => DispatcherQueue.TryEnqueue(async () => await _player.PreviousAsync());
        _tray.ExitRequested += () => DispatcherQueue.TryEnqueue(ExitApplication);

        ExtendsContentIntoTitleBar = true;
        _interop.AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        SetTitleBar(TitleBarDragArea);
        AppTitleBar.SizeChanged += (_, _) => UpdateTitleBarMetrics();
        FullscreenOverlay.SizeChanged += (_, _) => UpdateFsCoverSize();

        _defaultLyricContainerStyle = FsLyricsListView.ItemContainerStyle;
        if (Content is Grid rootGrid)
        {
            _rootGrid = rootGrid;
            rootGrid.Loaded += OnRootLoaded;
            rootGrid.ActualThemeChanged += OnRootThemeChanged;
            if (rootGrid.Resources.TryGetValue("StaticLyricItemStyle", out var styleObj) && styleObj is Style s)
            {
                _staticLyricContainerStyle = s;
            }
        }

        BindCollections();
        PopulateSelectors();
        ApplyLocalization();

        _lastNonZeroVolume = _settings.Data.LastNonZeroVolume;
        _isUpdatingVolume = true;
        VolumeSlider.Value = _settings.Data.Volume * 100.0;
        FsVolumeSlider.Value = _settings.Data.Volume * 100.0;
        UpdateVolumeIcons(_settings.Data.Volume);
        _isUpdatingVolume = false;

        _player.RestoreState(_settings.Data);
        _ = _player.SetAudioDeviceAsync(_settings.Data.AudioDeviceId);
        UpdateShuffleAndRepeatUI();

        SeekSlider.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((s, e) =>
        {
            if (e.GetCurrentPoint((UIElement)s).Properties.IsLeftButtonPressed) _seekingSlider = SeekSlider;
        }), handledEventsToo: true);
        SeekSlider.AddHandler(UIElement.PointerReleasedEvent, new PointerEventHandler((_, _) => CommitSeekFromSlider(SeekSlider, isFs: false)), handledEventsToo: true);
        SeekSlider.AddHandler(UIElement.PointerCanceledEvent, new PointerEventHandler((_, _) => CancelSeekFromSlider(SeekSlider, isFs: false)), handledEventsToo: true);
        SeekSlider.ValueChanged += OnSeekSliderValueChanged;

        FsSeekSlider.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((s, e) =>
        {
            if (e.GetCurrentPoint((UIElement)s).Properties.IsLeftButtonPressed) _seekingSlider = FsSeekSlider;
        }), handledEventsToo: true);
        FsSeekSlider.AddHandler(UIElement.PointerReleasedEvent, new PointerEventHandler((_, _) => CommitSeekFromSlider(FsSeekSlider, isFs: true)), handledEventsToo: true);
        FsSeekSlider.AddHandler(UIElement.PointerCanceledEvent, new PointerEventHandler((_, _) => CancelSeekFromSlider(FsSeekSlider, isFs: true)), handledEventsToo: true);
        FsSeekSlider.ValueChanged += OnFsSeekSliderValueChanged;

        FsLyricsListView.AddHandler(UIElement.PointerWheelChangedEvent, new PointerEventHandler((_, _) =>
        {
            _manualScrollUntil = DateTimeOffset.UtcNow.AddSeconds(4);
        }), handledEventsToo: true);
        Content.PreviewKeyDown += OnRootPreviewKeyDown;

        _trackChangedHandler = (_, track) => DispatcherQueue.TryEnqueue(() => OnPlayerTrackChanged(track));
        _isPlayingChangedHandler = (_, playing) => DispatcherQueue.TryEnqueue(() => UpdatePlayPauseIcons(playing));
        _queueChangedHandler = (_, _) => DispatcherQueue.TryEnqueue(RefreshQueueUI);
        _playbackErrorHandler = (_, msg) => DispatcherQueue.TryEnqueue(() => ShowStatus(msg, InfoBarSeverity.Error));
        _sessionExpiredHandler = (_, _) => DispatcherQueue.TryEnqueue(HandleSessionExpired);

        _player.TrackChanged += _trackChangedHandler;
        _player.IsPlayingChanged += _isPlayingChangedHandler;
        _player.QueueChanged += _queueChangedHandler;
        _player.PlaybackError += _playbackErrorHandler;
        _tokens.SessionExpired += _sessionExpiredHandler;

        _progressTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        _progressTimer.Tick += OnProgressTick;

        _searchDebounceTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(220) };
        _searchDebounceTimer.Tick += async (_, _) =>
        {
            _searchDebounceTimer.Stop();
            await ExecuteSearchAsync(_pendingSearchQuery);
        };

        _playlistReorderTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(350) };
        _playlistReorderTimer.Tick += async (_, _) =>
        {
            _playlistReorderTimer.Stop();
            await PersistPlaylistOrderAsync();
        };

        _fsIdleTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2.5) };
        _fsIdleTimer.Tick += (_, _) =>
        {
            _fsIdleTimer.Stop();
            if (!_fsComboOpen && !_isUserSeeking)
            {
                SetFsControlsVisible(false);
            }
        };

        _playlistDetailTracks.CollectionChanged += OnPlaylistDetailTracksChanged;
        _queueItems.CollectionChanged += OnQueueItemsCollectionChanged;

        Closed += (_, _) => CleanupResources();

        if (_tokens.CurrentSession is not null)
        {
            ServerUrlBox.Text = _tokens.CurrentSession.ServerUrl.TrimEnd('/');
            _api.BaseUrl = _tokens.CurrentSession.ServerUrl;
            ShowMainShell();
            RefreshQueueUI();
            OnPlayerTrackChanged(_player.CurrentTrack);
            _ = StartupSyncAndLoadAsync();
        }
        else
        {
            ShowAuthView();
        }
    }

    private void BindCollections()
    {
        HomeTracksList.ItemsSource = _homeTracks;
        TracksListView.ItemsSource = _tracks;
        SearchTracksList.ItemsSource = _searchTracks;
        AlbumDetailTracksList.ItemsSource = _albumDetailTracks;
        ArtistDetailTracksList.ItemsSource = _artistDetailTracks;
        PlaylistDetailTracksList.ItemsSource = _playlistDetailTracks;

        HomeAlbumsGrid.ItemsSource = _homeAlbums;
        AlbumsGridView.ItemsSource = _albums;
        SearchAlbumsGrid.ItemsSource = _searchAlbums;
        ArtistDetailAlbumsGrid.ItemsSource = _artistDetailAlbums;

        ArtistsGridView.ItemsSource = _artists;
        SearchArtistsGrid.ItemsSource = _searchArtists;
        PlaylistsListView.ItemsSource = _playlists;
        QueueListView.ItemsSource = _queueItems;
        FsLyricsListView.ItemsSource = _lyricLines;

        TracksListView.Loaded += (_, _) => TryAttachScrollHook(TracksListView, async () =>
        {
            if (_activeNav == "library" && _tracksNextCursor is not null && !_tracksLoadMoreFailed) await LoadMoreTracksAsync();
        });
        AlbumsGridView.Loaded += (_, _) => TryAttachScrollHook(AlbumsGridView, async () =>
        {
            if (_activeNav == "albums" && _albumsNextCursor is not null && !_albumsLoadMoreFailed) await LoadMoreAlbumsAsync();
        });
        ArtistsGridView.Loaded += (_, _) => TryAttachScrollHook(ArtistsGridView, async () =>
        {
            if (_activeNav == "artists" && _artistsNextCursor is not null && !_artistsLoadMoreFailed) await LoadMoreArtistsAsync();
        });
    }

    private void TryAttachScrollHook(DependencyObject root, Func<Task> onNearBottom)
    {
        if (_attachedScrollControls.Contains(root)) return;
        var sv = FindDescendant<ScrollViewer>(root);
        if (sv is null) return;
        _attachedScrollControls.Add(root);
        sv.ViewChanged += async (_, _) =>
        {
            if (sv.ScrollableHeight > 0 && sv.VerticalOffset >= sv.ScrollableHeight - 280)
            {
                await onNearBottom();
            }
        };
    }

    private void PopulateSelectors()
    {
        FsTranslateLangBox.Items.Clear();
        for (var i = 0; i < TranslateLanguages.Length; i++)
        {
            var (code, label) = TranslateLanguages[i];
            FsTranslateLangBox.Items.Add(new ComboBoxItem { Content = label, Tag = code });
            if (code == _settings.Data.TranslateTargetLang)
            {
                FsTranslateLangBox.SelectedIndex = i;
            }
        }
        if (FsTranslateLangBox.SelectedIndex < 0) FsTranslateLangBox.SelectedIndex = 0;

        RebuildSortBoxes();
    }

    private void RebuildSortBoxes()
    {
        _suppressSortEvents = true;
        try
        {
            TrackSortBox.Items.Clear();
            TrackSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortTitle"), Tag = "title" });
            TrackSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortAdded"), Tag = "added" });
            TrackSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortRecent"), Tag = "recent" });
            TrackSortBox.SelectedIndex = _settings.Data.TrackSort switch
            {
                "added" => 1,
                "recent" => 2,
                _ => 0,
            };

            AlbumSortBox.Items.Clear();
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortTitle"), Tag = "title" });
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortYearDesc"), Tag = "year_desc" });
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortYearAsc"), Tag = "year_asc" });
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortArtist"), Tag = "artist" });
            AlbumSortBox.SelectedIndex = _settings.Data.AlbumSort switch
            {
                "year_desc" => 1,
                "year_asc" => 2,
                "artist" => 3,
                _ => 0,
            };
        }
        finally
        {
            _suppressSortEvents = false;
        }
    }

    private void ApplyLocalization()
    {
        NavHomeItem.Content = Loc.Get("NavHome");
        NavSearchItem.Content = Loc.Get("NavSearch");
        NavLibraryItem.Content = Loc.Get("NavLibrary");
        NavLikedItem.Content = Loc.Get("NavLiked");
        NavPlaylistsItem.Content = Loc.Get("NavPlaylists");
        NavAlbumsItem.Content = Loc.Get("NavAlbums");
        NavArtistsItem.Content = Loc.Get("NavArtists");
        NavDownloadsItem.Content = Loc.Get("NavDownloads");
        NavStatsItem.Content = Loc.Get("NavStats");
        NavAdminItem.Content = Loc.Get("NavAdmin");

        GlobalSearchBox.PlaceholderText = Loc.Get("SearchPlaceholder");
        OfflinePillText.Text = Loc.Get("Offline");
        AuthTitleText.Text = Loc.Get("AuthTitle");
        AuthSubtitleText.Text = Loc.Get("AuthSubtitle");
        ServerUrlBox.Header = Loc.Get("ServerUrl");
        UsernameBox.Header = Loc.Get("Username");
        PasswordBox.Header = Loc.Get("Password");
        InviteCodeBox.Header = Loc.Get("InviteCode");
        InviteCodeBox.PlaceholderText = Loc.Get("InviteCodePlaceholder");
        AuthSubmitButton.Content = Loc.Get(_isRegisterMode ? "CreateAccount" : "SignIn");
        AuthModeToggleButton.Content = Loc.Get(_isRegisterMode ? "AuthSwitchToLogin" : "AuthSwitchToRegister");

        HomeQuickAccessTitle.Text = Loc.Get("QuickAccess");
        HomeQuickLikedText.Text = Loc.Get("NavLiked");
        HomeQuickPlaylistsText.Text = Loc.Get("NavPlaylists");
        HomeQuickDownloadsText.Text = Loc.Get("NavDownloads");
        HomeAlbumsTitle.Text = Loc.Get("NavAlbums");
        HomeSeeAllAlbumsBtn.Content = Loc.Get("SeeAll");
        HomeTracksTitle.Text = Loc.Get("LibraryTracks");

        LikedHeroEyebrow.Text = Loc.Get("CollectionEyebrow");
        LikedHeroTitle.Text = Loc.Get("NavLiked");
        LikedHeroSubtitle.Text = Loc.Get("LikedSubtitle");
        DownloadsPlayAllBtn.Content = Loc.Get("PlayAll");
        DownloadsUnpinAllBtn.Content = Loc.Get("UnpinAll");
        TracksLoadMoreBtn.Content = Loc.Get("LoadMore");
        AlbumsLoadMoreBtn.Content = Loc.Get("LoadMore");
        ArtistsLoadMoreBtn.Content = Loc.Get("LoadMore");

        SearchPageTitle.Text = Loc.Get("NavSearch");
        if (string.IsNullOrEmpty(_pendingSearchQuery))
        {
            SearchSubtitle.Text = Loc.Get("SearchSubtitlePrompt");
            SearchEmptyText.Text = Loc.Get("SearchPrompt");
        }
        SearchArtistsHeader.Text = Loc.Get("NavArtists");
        SearchAlbumsHeader.Text = Loc.Get("NavAlbums");
        SearchTracksHeader.Text = Loc.Get("TracksHeader");

        AlbumsPageTitle.Text = Loc.Get("NavAlbums");
        AlbumsPageSubtitle.Text = Loc.Get("AlbumsSubtitle");
        ArtistsPageTitle.Text = Loc.Get("NavArtists");
        ArtistsPageSubtitle.Text = Loc.Get("ArtistsSubtitle");
        ArtistAlbumsHeader.Text = Loc.Get("NavAlbums");
        ArtistTracksHeader.Text = Loc.Get("TracksHeader");
        ArtistBioHeader.Text = Loc.Get("About");
        PlaylistsPageTitle.Text = Loc.Get("NavPlaylists");
        PlaylistsPageSubtitle.Text = Loc.Get("PlaylistsSubtitle");
        PlaylistDetailType.Text = Loc.Get("PlaylistEyebrow");
        NewPlaylistBtn.Content = Loc.Get("NewPlaylist");

        BackToAlbumsBtn.Content = Loc.Get("BackToAlbums");
        BackToArtistsBtn.Content = Loc.Get("BackToArtists");
        BackToPlaylistsBtn.Content = Loc.Get("BackToPlaylists");
        PlayAlbumBtn.Content = Loc.Get("PlayAlbum");
        DownloadAlbumBtn.Content = Loc.Get("SaveOffline");
        PlayArtistBtn.Content = Loc.Get("PlayArtist");
        PlayPlaylistBtn.Content = Loc.Get("PlayPlaylist");
        DownloadPlaylistBtn.Content = Loc.Get("SaveOffline");
        EditPlaylistBtn.Content = Loc.Get("Edit");
        DeletePlaylistDetailBtn.Content = Loc.Get("Delete");

        QueueDrawerTitle.Text = Loc.Get("Queue");
        ClearQueueBtn.Content = Loc.Get("ClearQueue");
        QueueEmptyText.Text = Loc.Get("EmptyQueue");
        FsLyricsEmptyText.Text = Loc.Get("NoLyrics");
        FsTranslateButton.Content = _showLyricsTranslation ? Loc.Get("HideTranslation") : Loc.Get("Translate");
        FsRomanizeButton.Content = _showLyricsRomanization ? Loc.Get("HideRomanization") : Loc.Get("Romanize");
        ArtistBioTranslateBtn.Content = _showingTranslatedArtistBio ? Loc.Get("ShowOriginal") : Loc.Get("Translate");

        ToolTipService.SetToolTip(BarCoverBtn, Loc.Get("FullscreenPlayer"));
        ToolTipService.SetToolTip(BarLikeButton, Loc.Get("Like"));
        ToolTipService.SetToolTip(BarShuffleBtn, Loc.Get("Shuffle"));
        ToolTipService.SetToolTip(BarPrevBtn, $"{Loc.Get("Previous")} (Ctrl+←)");
        ToolTipService.SetToolTip(PlayPauseButton, $"{Loc.Get("PlayPause")} (Space)");
        ToolTipService.SetToolTip(BarNextBtn, $"{Loc.Get("Next")} (Ctrl+→)");
        ToolTipService.SetToolTip(BarRepeatBtn, Loc.Get("Repeat"));
        ToolTipService.SetToolTip(QueueToggleBtn, Loc.Get("Queue"));
        ToolTipService.SetToolTip(BarMuteBtn, $"{Loc.Get("Mute")} (M)");
        ToolTipService.SetToolTip(QueueCloseBtn, Loc.Get("CloseEsc"));
        ToolTipService.SetToolTip(FsShuffleBtn, Loc.Get("Shuffle"));
        ToolTipService.SetToolTip(FsPrevBtn, Loc.Get("Previous"));
        ToolTipService.SetToolTip(FsPlayPauseBtn, Loc.Get("PlayPause"));
        ToolTipService.SetToolTip(FsNextBtn, Loc.Get("Next"));
        ToolTipService.SetToolTip(FsRepeatBtn, Loc.Get("Repeat"));
        ToolTipService.SetToolTip(FsMuteBtn, Loc.Get("Mute"));
        ToolTipService.SetToolTip(FsCloseBtn, Loc.Get("CloseEsc"));

        if (_player.CurrentTrack is null)
        {
            NowPlayingTitle.Text = Loc.Get("NothingPlaying");
            NowPlayingArtist.Text = Loc.Get("SelectTrack");
        }

        if (_playlists.Count > 0)
        {
            var raw = _playlists.Select(p => p.Playlist).ToList();
            RenderPlaylists(raw);
        }

        RefreshRowThemeBrushes();
        RebuildSortBoxes();
    }

    public void RestoreFromExternalActivation()
    {
        _interop.ShowAndFocus();
        if (_tokens.CurrentSession is not null)
        {
            _progressTimer.Start();
        }
    }

    private void OnAppWindowClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        _interop.SaveBounds(_settings.Data);
        _player.SaveState(_settings.Data);
        _settings.Save();

        if (!_isExiting && _settings.Data.MinimizeToTrayOnClose)
        {
            args.Cancel = true;
            _progressTimer.Stop();
            _interop.HideToTray();
            return;
        }

        if (!string.IsNullOrEmpty(_pendingReorderPlaylistId) && _pendingReorderTrackIds is { } pendingIds)
        {
            _playlistReorderTimer.Stop();
            try
            {
                _sync.QueuePlaylistReplaceTracks(_pendingReorderPlaylistId, pendingIds);
            }
            catch
            {
                // Ignore if cache is unavailable during shutdown.
            }
            _pendingReorderPlaylistId = null;
            _pendingReorderTrackIds = null;
        }
    }

    private void ExitApplication()
    {
        _isExiting = true;
        _interop.SaveBounds(_settings.Data);
        _player.SaveState(_settings.Data);
        _settings.Save();
        Close();
    }

    private void OnRootLoaded(object sender, RoutedEventArgs e)
    {
        if (Content.XamlRoot is not null && !ReferenceEquals(_trackedXamlRoot, Content.XamlRoot))
        {
            if (_trackedXamlRoot is not null) _trackedXamlRoot.Changed -= OnXamlRootChanged;
            _trackedXamlRoot = Content.XamlRoot;
            _trackedXamlRoot.Changed += OnXamlRootChanged;
        }
        UpdateTitleBarMetrics();
        UpdateFsCoverSize();
    }

    private void OnXamlRootChanged(XamlRoot sender, XamlRootChangedEventArgs args)
    {
        UpdateTitleBarMetrics();
    }

    private void OnRootThemeChanged(FrameworkElement sender, object args)
    {
        RefreshRowThemeBrushes();
        UpdateShuffleAndRepeatUI();
        UpdateQueueToggleHighlight();
        BarLikeIcon.Foreground = GetThemeBrush(_player.CurrentTrack?.IsLiked == true ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");
        if (_tokens.CurrentSession is null) return;
        switch (_activeNav)
        {
            case "settings": _ = RenderSettingsAsync(); break;
            case "stats": _ = LoadStatsAsync(); break;
            case "admin": _ = LoadAdminAsync(); break;
        }
    }

    private void RefreshRowThemeBrushes()
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.RefreshThemeBrushes();
        }
        foreach (var item in _queueItems) item.RefreshThemeBrushes();
    }

    private void UpdateTitleBarMetrics()
    {
        var scale = Content.XamlRoot?.RasterizationScale ?? 1.0;
        if (scale <= 0) scale = 1.0;
        var titleBar = _interop.AppWindow.TitleBar;
        var left = Math.Max(16, titleBar.LeftInset / scale + 12);
        var right = Math.Max(16, titleBar.RightInset / scale + 12);
        AppTitleBar.Padding = new Thickness(left, 0, right, 0);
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
        if (FsControlsArea.Opacity > 0)
        {
            SetFsControlsVisible(true);
        }
    }

    private void CleanupResources()
    {
        _progressTimer.Stop();
        _searchDebounceTimer.Stop();
        _playlistReorderTimer.Stop();
        if (!string.IsNullOrEmpty(_pendingReorderPlaylistId))
        {
            _ = PersistPlaylistOrderAsync();
        }
        _fsIdleTimer.Stop();
        _scanPollTimer?.Stop();
        var oldPinCts = _pinBatchCts;
        _pinBatchCts = null;
        oldPinCts?.Cancel();
        _lyricsCts?.Cancel();
        _lyricsCts?.Dispose();
        _artistCts?.Cancel();
        _artistCts?.Dispose();
        _searchCts?.Cancel();
        _searchCts?.Dispose();

        if (_trackChangedHandler is not null) _player.TrackChanged -= _trackChangedHandler;
        if (_isPlayingChangedHandler is not null) _player.IsPlayingChanged -= _isPlayingChangedHandler;
        if (_queueChangedHandler is not null) _player.QueueChanged -= _queueChangedHandler;
        if (_playbackErrorHandler is not null) _player.PlaybackError -= _playbackErrorHandler;
        if (_sessionExpiredHandler is not null) _tokens.SessionExpired -= _sessionExpiredHandler;

        if (_trackedXamlRoot is not null)
        {
            _trackedXamlRoot.Changed -= OnXamlRootChanged;
            _trackedXamlRoot = null;
        }
        if (_rootGrid is not null)
        {
            _rootGrid.Loaded -= OnRootLoaded;
            _rootGrid.ActualThemeChanged -= OnRootThemeChanged;
        }

        _playlistDetailTracks.CollectionChanged -= OnPlaylistDetailTracksChanged;
        _queueItems.CollectionChanged -= OnQueueItemsCollectionChanged;
        Content.PreviewKeyDown -= OnRootPreviewKeyDown;
        _interop.AppWindow.Closing -= OnAppWindowClosing;
        _tray.Dispose();
        _interop.Dispose();
    }

    private async Task StartupSyncAndLoadAsync()
    {
        var syncTask = _sync.SyncNowAsync(includeCatalog: true);
        await NavigateAsync("home");
        var res = await syncTask;
        if (_tokens.CurrentSession is null) return;
        SetOfflineState(res.IsOffline);
        if (!res.IsOffline && res.Succeeded && _activeNav == "home")
        {
            await LoadHomeAsync();
        }
    }

    private void SetOfflineState(bool offline)
    {
        _isOffline = offline;
        OfflinePill.Visibility = offline ? Visibility.Visible : Visibility.Collapsed;
        if (offline)
        {
            ShowStatus(Loc.Get("OfflineBanner"), InfoBarSeverity.Warning);
        }
    }

    private void OnRootPreviewKeyDown(object sender, KeyRoutedEventArgs e)
    {
        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(CoreVirtualKeyStates.Down);
        var focused = FocusManager.GetFocusedElement(Content.XamlRoot);
        var inTextInput = focused is TextBox or Microsoft.UI.Xaml.Controls.PasswordBox or RichEditBox or AutoSuggestBox or ComboBox;

        if (e.Key == VirtualKey.Escape)
        {
            if (_interop.IsFullScreen)
            {
                _fsIdleTimer.Stop();
                SetWindowFullScreen(false);
                e.Handled = true;
            }
            else if (FullscreenOverlay.Visibility == Visibility.Visible)
            {
                _fsIdleTimer.Stop();
                FullscreenOverlay.Visibility = Visibility.Collapsed;
                e.Handled = true;
            }
            else if (QueueDrawer.Visibility == Visibility.Visible)
            {
                QueueDrawer.Visibility = Visibility.Collapsed;
                UpdateQueueToggleHighlight();
                e.Handled = true;
            }
            return;
        }

        if (e.Key == VirtualKey.F11)
        {
            SetWindowFullScreen(!_interop.IsFullScreen);
            if (FullscreenOverlay.Visibility == Visibility.Visible)
            {
                DispatcherQueue.TryEnqueue(() => ScrollToActiveLyric(force: true));
            }
            e.Handled = true;
            return;
        }

        if (ctrl && e.Key == VirtualKey.F && _tokens.CurrentSession is not null)
        {
            GlobalSearchBox.Focus(FocusState.Keyboard);
            e.Handled = true;
            return;
        }

        if (inTextInput) return;

        if (ctrl && e.Key == VirtualKey.Right && _tokens.CurrentSession is not null)
        {
            _ = _player.NextAsync();
            e.Handled = true;
            return;
        }

        if (ctrl && e.Key == VirtualKey.Left && _tokens.CurrentSession is not null)
        {
            _ = _player.PreviousAsync();
            e.Handled = true;
            return;
        }

        var inInteractiveControl = focused is Microsoft.UI.Xaml.Controls.Primitives.ButtonBase
            or Microsoft.UI.Xaml.Controls.Primitives.SelectorItem
            or Slider
            or ToggleSwitch;
        if (e.Key == VirtualKey.Space && _tokens.CurrentSession is not null && !inInteractiveControl)
        {
            _player.TogglePlayPause();
            e.Handled = true;
        }
        else if (e.Key == VirtualKey.M && _tokens.CurrentSession is not null)
        {
            OnToggleMuteClick(this, new RoutedEventArgs());
            e.Handled = true;
        }
    }

    private void HandleSessionExpired()
    {
        // Stop playback before clearing mirror so final play flush cannot leak into the next session.
        _player.StopAndClear();
        _cache.ClearMirror();
        ShowAuthView();
    }

    private void ShowAuthView()
    {
        Interlocked.Increment(ref _homeVersion);
        Interlocked.Increment(ref _tracksVersion);
        Interlocked.Increment(ref _albumsVersion);
        Interlocked.Increment(ref _artistsVersion);
        Interlocked.Increment(ref _playlistsVersion);
        Interlocked.Increment(ref _albumDetailVersion);
        Interlocked.Increment(ref _artistDetailVersion);
        Interlocked.Increment(ref _playlistDetailVersion);
        Interlocked.Increment(ref _statsRenderVersion);
        Interlocked.Increment(ref _settingsRenderVersion);
        Interlocked.Increment(ref _adminRenderVersion);

        _progressTimer.Stop();
        _searchDebounceTimer.Stop();
        _playlistReorderTimer.Stop();
        _fsIdleTimer.Stop();
        _scanPollTimer?.Stop();

        var oldPinCts = _pinBatchCts;
        _pinBatchCts = null;
        oldPinCts?.Cancel();
        DownloadAlbumBtn.Content = Loc.Get("SaveOffline");
        DownloadAlbumBtn.IsEnabled = true;
        DownloadPlaylistBtn.Content = Loc.Get("SaveOffline");
        DownloadPlaylistBtn.IsEnabled = true;
        _lyricsCts?.Cancel();
        _lyricsCts?.Dispose();
        _lyricsCts = null;
        _artistCts?.Cancel();
        _artistCts?.Dispose();
        _artistCts = null;
        _searchCts?.Cancel();
        _searchCts?.Dispose();
        _searchCts = null;

        _pendingReorderPlaylistId = null;
        _pendingReorderTrackIds = null;
        _openedAlbum = null;
        _openedArtist = null;
        _openedArtistInfo = null;
        _translatedArtistBio = null;
        _showingTranslatedArtistBio = false;
        _openedPlaylist = null;
        _lyricsTrackId = null;
        _lyricsRawText = null;
        _parsedLyrics = new ParsedLyrics(false, []);
        _activeLyricIdx = -1;
        _tracksNextCursor = null;
        _albumsNextCursor = null;
        _artistsNextCursor = null;
        _tracksLoadMoreFailed = false;
        _albumsLoadMoreFailed = false;
        _artistsLoadMoreFailed = false;
        _pinningTrackIds.Clear();
        _pendingSearchQuery = string.Empty;
        GlobalSearchBox.Text = string.Empty;

        _homeTracks.Clear();
        _tracks.Clear();
        _searchTracks.Clear();
        _albumDetailTracks.Clear();
        _artistDetailTracks.Clear();
        _playlistDetailTracks.Clear();
        _homeAlbums.Clear();
        _albums.Clear();
        _searchAlbums.Clear();
        _artistDetailAlbums.Clear();
        _artists.Clear();
        _searchArtists.Clear();
        _playlists.Clear();
        _queueItems.Clear();
        _lyricLines.Clear();
        _loadedTrackDtos.Clear();
        _loadedAlbumDtos.Clear();
        _loadedArtistDtos.Clear();
        lock (_attemptedArtistInfoIds) _attemptedArtistInfoIds.Clear();

        _player.StopAndClear();
        FullscreenOverlay.Visibility = Visibility.Collapsed;
        if (_interop.IsFullScreen) SetWindowFullScreen(false);
        SetOfflineState(false);
        QueueDrawer.Visibility = Visibility.Collapsed;
        UpdateQueueToggleHighlight();
        AuthOverlay.Visibility = Visibility.Visible;
        NavView.Visibility = Visibility.Collapsed;
        PlayerBar.Visibility = Visibility.Collapsed;
        NavAdminItem.Visibility = Visibility.Collapsed;
        HeaderUserText.Text = string.Empty;
        StatusBanner.IsOpen = false;
    }

    private void ShowMainShell()
    {
        var session = _tokens.CurrentSession;
        AuthOverlay.Visibility = Visibility.Collapsed;
        NavView.Visibility = Visibility.Visible;
        PlayerBar.Visibility = Visibility.Visible;
        HeaderUserText.Text = session?.Username ?? string.Empty;
        NavAdminItem.Visibility = string.Equals(session?.Role, "admin", StringComparison.OrdinalIgnoreCase)
            ? Visibility.Visible
            : Visibility.Collapsed;
        _progressTimer.Start();
    }

    private void OnAuthModeToggleClick(object sender, RoutedEventArgs e)
    {
        _isRegisterMode = !_isRegisterMode;
        InviteCodeBox.Visibility = _isRegisterMode ? Visibility.Visible : Visibility.Collapsed;
        AuthSubmitButton.Content = Loc.Get(_isRegisterMode ? "CreateAccount" : "SignIn");
        AuthModeToggleButton.Content = Loc.Get(_isRegisterMode ? "AuthSwitchToLogin" : "AuthSwitchToRegister");
        AuthErrorBar.IsOpen = false;
    }

    private async void OnAuthSubmitClick(object sender, RoutedEventArgs e)
    {
        AuthErrorBar.IsOpen = false;
        var serverUrl = ServerUrlBox.Text.Trim();
        var username = UsernameBox.Text.Trim();
        var password = PasswordBox.Password;

        if (string.IsNullOrWhiteSpace(serverUrl) || string.IsNullOrWhiteSpace(username) || string.IsNullOrWhiteSpace(password))
        {
            ShowAuthError("Enter server URL, username, and password.");
            return;
        }

        AuthSubmitButton.IsEnabled = false;
        try
        {
            _api.BaseUrl = serverUrl;
            if (_isRegisterMode)
            {
                var inviteCode = InviteCodeBox.Text.Trim();
                if (string.IsNullOrWhiteSpace(inviteCode))
                {
                    ShowAuthError("Invite code is required.");
                    return;
                }
                await _api.RegisterWithInviteAsync(inviteCode, username, password, Environment.MachineName);
            }
            else
            {
                await _api.LoginAsync(username, password, Environment.MachineName);
            }

            PasswordBox.Password = string.Empty;
            ShowMainShell();
            await StartupSyncAndLoadAsync();
        }
        catch (Exception ex)
        {
            ShowAuthError(ex.Message);
        }
        finally
        {
            AuthSubmitButton.IsEnabled = true;
        }
    }

    private async void OnNavSelectionChanged(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        if (_suppressNavSelection) return;
        if (args.IsSettingsSelected)
        {
            await NavigateAsync("settings");
            return;
        }

        var tag = (args.SelectedItemContainer as NavigationViewItem)?.Tag?.ToString() ?? "home";
        await NavigateAsync(tag);
    }

    private async void OnQuickNavClick(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tag)
        {
            await NavigateAsync(tag);
        }
    }

    private void SetActiveView(string navKey, FrameworkElement targetView)
    {
        _activeNav = navKey;
        _scanPollTimer?.Stop();
        if (navKey != "search")
        {
            _searchDebounceTimer.Stop();
        }
        _playlistReorderTimer.Stop();
        if (!string.IsNullOrEmpty(_pendingReorderPlaylistId))
        {
            _ = PersistPlaylistOrderAsync();
        }

        HomeTracksList.Visibility = Visibility.Collapsed;
        TracksView.Visibility = Visibility.Collapsed;
        SearchTracksList.Visibility = Visibility.Collapsed;
        AlbumsView.Visibility = Visibility.Collapsed;
        AlbumDetailTracksList.Visibility = Visibility.Collapsed;
        ArtistsView.Visibility = Visibility.Collapsed;
        ArtistDetailTracksList.Visibility = Visibility.Collapsed;
        PlaylistsView.Visibility = Visibility.Collapsed;
        PlaylistDetailView.Visibility = Visibility.Collapsed;
        StatsView.Visibility = Visibility.Collapsed;
        AdminView.Visibility = Visibility.Collapsed;
        SettingsView.Visibility = Visibility.Collapsed;

        targetView.Visibility = Visibility.Visible;

        _suppressNavSelection = true;
        try
        {
            if (navKey == "settings")
            {
                NavView.SelectedItem = NavView.SettingsItem;
            }
            else if (navKey == "search")
            {
                NavView.SelectedItem = NavSearchItem;
            }
            else
            {
                var match = NavView.MenuItems
                    .OfType<NavigationViewItem>()
                    .FirstOrDefault(item => item.Tag?.ToString() == navKey);
                if (match is not null) NavView.SelectedItem = match;
            }
        }
        finally
        {
            _suppressNavSelection = false;
        }
    }

    private async Task NavigateAsync(string tag)
    {
        if (!_isOffline) StatusBanner.IsOpen = false;
        switch (tag)
        {
            case "home":
                SetActiveView("home", HomeTracksList);
                await LoadHomeAsync();
                break;
            case "search":
                SetActiveView("search", SearchTracksList);
                await ExecuteSearchAsync(GlobalSearchBox.Text.Trim());
                break;
            case "library":
                SetActiveView("library", TracksView);
                await LoadTracksViewAsync(likedOnly: false);
                break;
            case "liked":
                SetActiveView("liked", TracksView);
                await LoadTracksViewAsync(likedOnly: true);
                break;
            case "downloads":
                SetActiveView("downloads", TracksView);
                LoadDownloadsView();
                break;
            case "albums":
                SetActiveView("albums", AlbumsView);
                await LoadAlbumsAsync();
                break;
            case "artists":
                SetActiveView("artists", ArtistsView);
                await LoadArtistsAsync();
                break;
            case "playlists":
                SetActiveView("playlists", PlaylistsView);
                await LoadPlaylistsAsync();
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

    private async Task LoadHomeAsync()
    {
        var version = Interlocked.Increment(ref _homeVersion);
        try
        {
            var albumsPage = await _api.GetAlbumsAsync(limit: 10);
            if (version != Interlocked.Read(ref _homeVersion)) return;
            _cache.UpsertAlbums(albumsPage.Items);
            PopulateAlbumCards(_homeAlbums, albumsPage.Items);

            var tracksPage = await _api.GetTracksAsync(limit: 40, sort: "added");
            if (version != Interlocked.Read(ref _homeVersion)) return;
            _cache.UpsertTracks(tracksPage.Items);
            PopulateTrackRows(_homeTracks, tracksPage.Items);
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _homeVersion)) return;
            SetOfflineState(true);
            PopulateAlbumCards(_homeAlbums, _cache.GetMirrorAlbums().Take(10).ToList());
            PopulateTrackRows(_homeTracks, _cache.GetMirrorTracks(sort: "added", limit: 40));
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _homeVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadTracksViewAsync(bool likedOnly)
    {
        var version = Interlocked.Increment(ref _tracksVersion);
        _tracksLikedOnly = likedOnly;
        LikedHero.Visibility = likedOnly ? Visibility.Visible : Visibility.Collapsed;
        StandardTracksHeader.Visibility = likedOnly ? Visibility.Collapsed : Visibility.Visible;
        DownloadsPlayAllBtn.Visibility = Visibility.Collapsed;
        DownloadsUnpinAllBtn.Visibility = Visibility.Collapsed;
        TrackSortBox.Visibility = likedOnly ? Visibility.Collapsed : Visibility.Visible;
        TracksPageTitle.Text = Loc.Get("NavLibrary");
        TracksPageSubtitle.Text = Loc.Get("LibrarySubtitle");
        _tracksNextCursor = null;
        _tracksLoadMoreFailed = false;
        TracksLoadMoreBtn.Visibility = Visibility.Collapsed;
        _loadedTrackDtos.Clear();

        var sort = likedOnly ? "added" : _settings.Data.TrackSort;
        try
        {
            var page = await _api.GetTracksAsync(limit: 200, sort: sort, likedOnly: likedOnly);
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            _cache.UpsertTracks(page.Items);
            _loadedTrackDtos.AddRange(page.Items);
            _tracksNextCursor = string.IsNullOrEmpty(page.NextCursor) ? null : page.NextCursor;
            PopulateTrackRows(_tracks, _loadedTrackDtos);
            TracksLoadMoreBtn.Visibility = _tracksNextCursor is not null ? Visibility.Visible : Visibility.Collapsed;
            UpdateEmptyState(_tracks.Count == 0, TracksEmptyState, TracksEmptyText, likedOnly ? Loc.Get("EmptyLiked") : Loc.Get("EmptyLibrary"));
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _tracksVersion)) return;
            SetOfflineState(true);
            var cached = _cache.GetMirrorTracks(likedOnly: likedOnly, sort: sort);
            _loadedTrackDtos.AddRange(cached);
            PopulateTrackRows(_tracks, cached);
            UpdateEmptyState(_tracks.Count == 0, TracksEmptyState, TracksEmptyText, likedOnly ? Loc.Get("EmptyLiked") : Loc.Get("EmptyLibrary"));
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
            var sort = _tracksLikedOnly ? "added" : _settings.Data.TrackSort;
            var page = await _api.GetTracksAsync(limit: 200, cursor: _tracksNextCursor, sort: sort, likedOnly: _tracksLikedOnly);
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
        TrackSortBox.Visibility = Visibility.Collapsed;
        DownloadsPlayAllBtn.Visibility = Visibility.Visible;
        DownloadsUnpinAllBtn.Visibility = Visibility.Visible;
        TracksLoadMoreBtn.Visibility = Visibility.Collapsed;
        _tracksNextCursor = null;
        _tracksLoadMoreFailed = false;

        var pinned = _cache.GetPinnedTracks();
        var totalBytes = pinned.Sum(p => p.CacheEntry.SizeBytes);
        TracksPageTitle.Text = Loc.Get("NavDownloads");
        TracksPageSubtitle.Text = $"{pinned.Count} {(pinned.Count == 1 ? "track" : "tracks")} · {AudioQualityFormatter.FormatBytes(totalBytes)}";

        var dtos = pinned.Select(p => p.Track ?? new TrackDto(
            p.CacheEntry.TrackId, p.CacheEntry.TrackId, string.Empty, "Offline Track", string.Empty, string.Empty,
            null, null, null, null, 0, null, null, InferMimeTypeFromPath(p.CacheEntry.LocalFilePath), p.CacheEntry.SizeBytes, p.CacheEntry.ContentEtag,
            null, true, false, p.CacheEntry.DownloadedAt.ToString("O"))).ToList();

        PopulateTrackRows(_tracks, dtos);
        UpdateEmptyState(_tracks.Count == 0, TracksEmptyState, TracksEmptyText, Loc.Get("EmptyDownloads"));
    }

    private static string InferMimeTypeFromPath(string? path)
    {
        var ext = Path.GetExtension(path ?? string.Empty).ToLowerInvariant();
        return ext switch
        {
            ".flac" => "audio/flac",
            ".m4a" or ".mp4" => "audio/mp4",
            ".aac" => "audio/aac",
            ".ogg" or ".oga" => "audio/ogg",
            ".opus" => "audio/opus",
            ".wav" => "audio/wav",
            ".aif" or ".aiff" => "audio/aiff",
            ".wma" => "audio/x-ms-wma",
            ".mp3" => "audio/mpeg",
            _ => "application/octet-stream",
        };
    }

    private async void OnDownloadsPlayAllClick(object sender, RoutedEventArgs e)
    {
        if (_tracks.Count == 0) return;
        var list = _tracks.Select(t => t.Track).ToList();
        await _player.PlayTrackAsync(list[0], list);
    }

    private void OnDownloadsUnpinAllClick(object sender, RoutedEventArgs e)
    {
        foreach (var id in _cache.GetPinnedTrackIds())
        {
            _cache.SetPinned(id, false);
        }
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.IsPinned = false;
        }
        LoadDownloadsView();
        ShowStatus("All offline pins removed.", InfoBarSeverity.Informational);
    }

    private async Task LoadAlbumsAsync()
    {
        var version = Interlocked.Increment(ref _albumsVersion);
        _albumsNextCursor = null;
        _albumsLoadMoreFailed = false;
        AlbumsLoadMoreBtn.Visibility = Visibility.Collapsed;
        _loadedAlbumDtos.Clear();
        var sort = _settings.Data.AlbumSort;
        try
        {
            var page = await _api.GetAlbumsAsync(limit: 200, sort: sort);
            if (version != Interlocked.Read(ref _albumsVersion)) return;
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
            _loadedAlbumDtos.AddRange(_cache.GetMirrorAlbums());
            ApplyAlbumSortAndRender();
            UpdateEmptyState(_albums.Count == 0, AlbumsEmptyState, AlbumsEmptyText, Loc.Get("EmptyAlbums"));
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
                var card = new AlbumCardViewModel(album);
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

    private async Task LoadArtistsAsync()
    {
        var version = Interlocked.Increment(ref _artistsVersion);
        _artistsNextCursor = null;
        _artistsLoadMoreFailed = false;
        ArtistsLoadMoreBtn.Visibility = Visibility.Collapsed;
        _loadedArtistDtos.Clear();
        try
        {
            var page = await _api.GetArtistsAsync(limit: 200);
            if (version != Interlocked.Read(ref _artistsVersion)) return;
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
            var cached = _cache.GetMirrorArtists();
            _loadedArtistDtos.AddRange(cached);
            PopulateArtistCards(_artists, cached);
            UpdateEmptyState(_artists.Count == 0, ArtistsEmptyState, ArtistsEmptyText, Loc.Get("EmptyArtists"));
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
                var card = new ArtistCardViewModel(artist);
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

    private async Task LoadPlaylistsAsync()
    {
        var version = Interlocked.Increment(ref _playlistsVersion);
        try
        {
            var list = await _api.GetPlaylistsAsync();
            if (version != Interlocked.Read(ref _playlistsVersion)) return;
            _cache.UpsertPlaylists(list);
            RenderPlaylists(list);
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _playlistsVersion)) return;
            SetOfflineState(true);
            RenderPlaylists(_cache.GetMirrorPlaylists());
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
            _playlists.Add(new PlaylistRowItem(p.Id, p.Name, $"{p.TrackCount} {(p.TrackCount == 1 ? "track" : "tracks")}", p));
        }
        UpdateEmptyState(_playlists.Count == 0, PlaylistsEmptyState, PlaylistsEmptyText, Loc.Get("EmptyPlaylists"));
    }

    private async void OnTrackSortChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressSortEvents || TrackSortBox.SelectedItem is not ComboBoxItem item || item.Tag is not string sort) return;
        _settings.Data.TrackSort = sort;
        _settings.Save();
        if (_activeNav == "library") await LoadTracksViewAsync(likedOnly: false);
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
        _tracksLoadMoreFailed = false;
        await LoadMoreTracksAsync();
    }

    private async void OnLoadMoreAlbumsClick(object sender, RoutedEventArgs e)
    {
        _albumsLoadMoreFailed = false;
        await LoadMoreAlbumsAsync();
    }

    private async void OnLoadMoreArtistsClick(object sender, RoutedEventArgs e)
    {
        _artistsLoadMoreFailed = false;
        await LoadMoreArtistsAsync();
    }

    private void OnSearchTextChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs args)
    {
        if (args.Reason != AutoSuggestionBoxTextChangeReason.UserInput) return;
        _pendingSearchQuery = sender.Text.Trim();
        _searchDebounceTimer.Stop();
        _searchDebounceTimer.Start();
    }

    private async void OnSearchSubmitted(AutoSuggestBox sender, AutoSuggestBoxQuerySubmittedEventArgs args)
    {
        _searchDebounceTimer.Stop();
        await ExecuteSearchAsync(args.QueryText.Trim());
    }

    private async Task ExecuteSearchAsync(string query)
    {
        if (_activeNav != "search" && !string.IsNullOrEmpty(query))
        {
            SetActiveView("search", SearchTracksList);
        }

        _searchCts?.Cancel();
        _searchCts?.Dispose();
        _searchCts = new CancellationTokenSource();
        var ct = _searchCts.Token;

        if (string.IsNullOrEmpty(query))
        {
            SearchSubtitle.Text = Loc.Get("SearchPlaceholder");
            SearchArtistsSection.Visibility = Visibility.Collapsed;
            SearchAlbumsSection.Visibility = Visibility.Collapsed;
            SearchTracksHeader.Visibility = Visibility.Collapsed;
            _searchArtists.Clear();
            _searchAlbums.Clear();
            _searchTracks.Clear();
            SearchEmptyText.Text = Loc.Get("SearchPrompt");
            SearchEmptyText.Visibility = Visibility.Visible;
            return;
        }

        SearchSubtitle.Text = $"\"{query}\"";
        try
        {
            var res = await _api.SearchAsync(query, limit: 30, ct);
            if (ct.IsCancellationRequested) return;
            ApplySearchResult(query, res);
            SetOfflineState(false);
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (ct.IsCancellationRequested) return;
            SetOfflineState(true);
            ApplySearchResult(query, _cache.SearchMirror(query, 30));
        }
        catch (Exception ex)
        {
            if (ct.IsCancellationRequested) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void ApplySearchResult(string query, SearchResponseDto res)
    {
        PopulateArtistCards(_searchArtists, res.Artists);
        PopulateAlbumCards(_searchAlbums, res.Albums);
        PopulateTrackRows(_searchTracks, res.Tracks);

        SearchArtistsSection.Visibility = res.Artists.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchAlbumsSection.Visibility = res.Albums.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchTracksHeader.Visibility = res.Tracks.Count > 0 ? Visibility.Visible : Visibility.Collapsed;

        var empty = res.Artists.Count == 0 && res.Albums.Count == 0 && res.Tracks.Count == 0;
        SearchEmptyText.Text = $"Nothing found for \"{query}\".";
        SearchEmptyText.Visibility = empty ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void OnAlbumItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is AlbumCardViewModel card) await OpenAlbumDetailAsync(card.Album.Id);
    }

    private async Task OpenAlbumDetailAsync(string albumId)
    {
        var version = Interlocked.Increment(ref _albumDetailVersion);
        try
        {
            AlbumDetailDto detail;
            try
            {
                detail = await _api.GetAlbumAsync(albumId);
                if (version != Interlocked.Read(ref _albumDetailVersion)) return;
                _cache.UpsertAlbumDetail(detail);
                _cache.UpsertTracks(detail.Tracks);
                SetOfflineState(false);
            }
            catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
            {
                if (version != Interlocked.Read(ref _albumDetailVersion)) return;
                SetOfflineState(true);
                detail = _cache.GetMirrorAlbumDetail(albumId)
                    ?? throw new InvalidOperationException("Album is not cached offline.");
            }

            _openedAlbum = detail;
            AlbumDetailType.Text = Loc.Get(detail.TrackCount <= 1 ? "SingleEyebrow" : "AlbumEyebrow");
            AlbumDetailTitle.Text = detail.Title;
            AlbumDetailArtistLink.Content = detail.AlbumArtist;
            AlbumDetailArtistLink.IsEnabled = !string.IsNullOrEmpty(ResolveAlbumArtistId(detail));
            var yearText = detail.Year.HasValue ? $"{detail.Year} · " : string.Empty;
            var durText = TrackRowViewModel.FormatTime(TimeSpan.FromSeconds(Math.Max(0, detail.TotalDurationSec)));
            AlbumDetailMeta.Text = $"{yearText}{detail.TrackCount} {(detail.TrackCount == 1 ? "track" : "tracks")} · {durText}";

            AlbumDetailCover.Source = null;
            AlbumDetailPlaceholderIcon.Visibility = Visibility.Visible;
            PopulateTrackRows(_albumDetailTracks, detail.Tracks);
            SetActiveView("albums", AlbumDetailTracksList);

            var coverPath = await _covers.GetCachedOrFetchAlbumCoverPathAsync(detail.Id, detail.CoverHash, "full");
            if (coverPath is not null && version == Interlocked.Read(ref _albumDetailVersion) && _openedAlbum?.Id == detail.Id)
            {
                var bmp = CoverLoaderService.CreateBitmapFromFile(coverPath, decodePixelWidth: 192);
                if (bmp is not null)
                {
                    AlbumDetailCover.Source = bmp;
                    AlbumDetailPlaceholderIcon.Visibility = Visibility.Collapsed;
                }
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _albumDetailVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private string? ResolveAlbumArtistId(AlbumDetailDto album)
    {
        if (!string.IsNullOrEmpty(album.AlbumArtistId)) return album.AlbumArtistId;
        var match = _loadedArtistDtos.FirstOrDefault(a =>
            string.Equals(a.Name, album.AlbumArtist, StringComparison.OrdinalIgnoreCase));
        if (match is not null) return match.Id;
        var cachedMatch = _cache.GetMirrorArtists().FirstOrDefault(a =>
            string.Equals(a.Name, album.AlbumArtist, StringComparison.OrdinalIgnoreCase));
        return cachedMatch?.Id;
    }

    private async void OnDownloadAlbumClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is not { Tracks.Count: > 0 } album) return;
        await PinTrackBatchAsync(album.Tracks, DownloadAlbumBtn, album.Title, expectedId: album.Id, isAlbum: true);
    }

    private async void OnAlbumArtistLinkClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is null) return;
        var artistId = ResolveAlbumArtistId(_openedAlbum);
        if (!string.IsNullOrEmpty(artistId)) await OpenArtistDetailAsync(artistId);
    }

    private async void OnBackToAlbumsClick(object sender, RoutedEventArgs e) => await NavigateAsync("albums");

    private async void OnPlayAlbumClick(object sender, RoutedEventArgs e)
    {
        if (_openedAlbum is { Tracks.Count: > 0 })
        {
            await _player.PlayTrackAsync(_openedAlbum.Tracks[0], _openedAlbum.Tracks);
        }
    }

    private async void OnArtistItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is ArtistCardViewModel card) await OpenArtistDetailAsync(card.Artist.Id);
    }

    private async Task OpenArtistDetailAsync(string artistId)
    {
        var version = Interlocked.Increment(ref _artistDetailVersion);
        _artistCts?.Cancel();
        _artistCts?.Dispose();
        _artistCts = new CancellationTokenSource();
        var ct = _artistCts.Token;

        try
        {
            ArtistDetailDto detail;
            bool offlineDetail = false;
            try
            {
                detail = await _api.GetArtistAsync(artistId, ct);
                if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion)) return;
                _cache.UpsertArtistDetail(detail);
                SetOfflineState(false);
            }
            catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
            {
                if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion)) return;
                SetOfflineState(true);
                offlineDetail = true;
                detail = _cache.GetMirrorArtistDetail(artistId)
                    ?? throw new InvalidOperationException("Artist is not cached offline.");
            }

            _openedArtist = detail;
            _openedArtistInfo = null;
            _translatedArtistBio = null;
            _showingTranslatedArtistBio = false;

            var artistEyebrow = Loc.Get("ArtistEyebrow");
            ArtistDetailTitle.Text = detail.Name;
            ArtistDetailMeta.Text = string.IsNullOrWhiteSpace(detail.Genre) ? artistEyebrow : $"{artistEyebrow} · {detail.Genre.ToUpperInvariant()}";
            ArtistDetailCount.Text = $"{detail.Tracks.Count} {(detail.Tracks.Count == 1 ? "track" : "tracks")}";
            ArtistBannerImage.Source = null;
            ArtistBioCard.Visibility = Visibility.Collapsed;

            PopulateAlbumCards(_artistDetailAlbums, detail.Albums);
            ArtistAlbumsSection.Visibility = detail.Albums.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            PopulateTrackRows(_artistDetailTracks, detail.Tracks);
            SetActiveView("artists", ArtistDetailTracksList);

            string? bannerUrl = detail.BannerUrl;
            string? bioEn = detail.BioEn;
            string? bioRu = detail.BioRu;

            if (!offlineDetail)
            {
                try
                {
                    var info = await _api.GetArtistInfoAsync(artistId, ct);
                    if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion) || _openedArtist?.Id != artistId) return;
                    _cache.UpsertArtistInfo(info);
                    _openedArtistInfo = info;
                    if (!string.IsNullOrWhiteSpace(info.Genre))
                    {
                        ArtistDetailMeta.Text = $"{artistEyebrow} · {info.Genre.ToUpperInvariant()}";
                    }
                    bannerUrl = info.BannerUrl;
                    bioEn = info.BioEn;
                    bioRu = info.BioRu;
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch
                {
                    // Keep cached artist detail metadata when optional artist info fails.
                }
            }

            if (!string.IsNullOrWhiteSpace(bannerUrl))
            {
                var localBanner = await _covers.GetCachedOrFetchArtistImagePathAsync(artistId, "banner", bannerUrl, ct);
                if (localBanner is not null && !ct.IsCancellationRequested && version == Interlocked.Read(ref _artistDetailVersion) && _openedArtist?.Id == artistId)
                {
                    ArtistBannerImage.Source = CoverLoaderService.CreateBitmapFromFile(localBanner);
                }
            }

            var preferRu = string.Equals(_settings.Data.TranslateTargetLang, "ru", StringComparison.OrdinalIgnoreCase);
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
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            if (ct.IsCancellationRequested || version != Interlocked.Read(ref _artistDetailVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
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
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            if (_openedArtist?.Id == artistId) ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            ArtistBioTranslateBtn.IsEnabled = true;
        }
    }

    private async void OnBackToArtistsClick(object sender, RoutedEventArgs e) => await NavigateAsync("artists");

    private async void OnPlayArtistClick(object sender, RoutedEventArgs e)
    {
        if (_openedArtist is { Tracks.Count: > 0 })
        {
            await _player.PlayTrackAsync(_openedArtist.Tracks[0], _openedArtist.Tracks);
        }
    }

    private async Task<ContentDialogResult?> ShowDialogAsync(ContentDialog dialog)
    {
        if (_isDialogOpen) return null;
        _isDialogOpen = true;
        try
        {
            return await dialog.ShowAsync();
        }
        catch
        {
            return null;
        }
        finally
        {
            _isDialogOpen = false;
        }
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
            Title = Loc.Get("NewPlaylist").TrimStart('+', ' '),
            Content = panel,
            PrimaryButtonText = Loc.Get("Create"),
            CloseButtonText = Loc.Get("Cancel"),
            XamlRoot = Content.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        var name = nameInput.Text.Trim();
        if (string.IsNullOrWhiteSpace(name)) return;
        try
        {
            await _api.CreatePlaylistAsync(name, descInput.Text.Trim());
            await LoadPlaylistsAsync();
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnPlaylistItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not PlaylistRowItem item) return;
        await OpenPlaylistDetailAsync(item.Id);
    }

    private async Task OpenPlaylistDetailAsync(string playlistId)
    {
        var version = Interlocked.Increment(ref _playlistDetailVersion);
        _playlistReorderTimer.Stop();
        if (!string.IsNullOrEmpty(_pendingReorderPlaylistId))
        {
            await PersistPlaylistOrderAsync();
        }
        try
        {
            PlaylistDetailDto detail;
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
                detail = _cache.GetMirrorPlaylistDetail(playlistId)
                    ?? throw new InvalidOperationException("Playlist is not cached offline.");
            }

            _openedPlaylist = detail;
            PlaylistDetailTitle.Text = detail.Name;
            PlaylistDetailDescription.Text = detail.Description;
            PlaylistDetailDescription.Visibility = string.IsNullOrWhiteSpace(detail.Description) ? Visibility.Collapsed : Visibility.Visible;
            PlaylistDetailMeta.Text = $"{detail.TrackCount} {(detail.TrackCount == 1 ? "track" : "tracks")}";

            _suppressPlaylistReorder = true;
            try
            {
                PopulateTrackRows(_playlistDetailTracks, detail.Tracks, canRemoveFromPlaylist: true);
            }
            finally
            {
                _suppressPlaylistReorder = false;
            }
            PlaylistDetailEmptyText.Text = Loc.Get("EmptyPlaylistTracks");
            PlaylistDetailEmptyText.Visibility = detail.Tracks.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            SetActiveView("playlists", PlaylistDetailView);
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _playlistDetailVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void OnPlaylistDetailTracksChanged(object? sender, NotifyCollectionChangedEventArgs e)
    {
        if (_suppressPlaylistReorder || _openedPlaylist is null) return;
        for (var i = 0; i < _playlistDetailTracks.Count; i++)
        {
            _playlistDetailTracks[i].IndexNumber = i + 1;
        }
        if (e.Action is NotifyCollectionChangedAction.Add or NotifyCollectionChangedAction.Remove or NotifyCollectionChangedAction.Move)
        {
            _pendingReorderPlaylistId = _openedPlaylist.Id;
            _pendingReorderTrackIds = _playlistDetailTracks.Select(r => r.Id).ToList();
            _playlistReorderTimer.Stop();
            _playlistReorderTimer.Start();
        }
    }

    private async Task PersistPlaylistOrderAsync()
    {
        var playlistId = _pendingReorderPlaylistId ?? _openedPlaylist?.Id;
        var ids = _pendingReorderTrackIds ?? _playlistDetailTracks.Select(r => r.Id).ToList();
        _pendingReorderPlaylistId = null;
        _pendingReorderTrackIds = null;
        if (string.IsNullOrEmpty(playlistId)) return;

        try
        {
            await _api.ReplacePlaylistTracksAsync(playlistId, ids);
            _cache.ReplaceLocalPlaylistTracks(playlistId, ids);
            if (_openedPlaylist?.Id == playlistId)
            {
                PlaylistDetailMeta.Text = $"{ids.Count} {(ids.Count == 1 ? "track" : "tracks")}";
            }
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueuePlaylistReplaceTracks(playlistId, ids);
            if (_openedPlaylist?.Id == playlistId)
            {
                PlaylistDetailMeta.Text = $"{ids.Count} {(ids.Count == 1 ? "track" : "tracks")}";
            }
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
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
            XamlRoot = Content.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        var nextName = nameInput.Text.Trim();
        var nextDesc = descInput.Text.Trim();
        if (string.IsNullOrWhiteSpace(nextName)) return;

        try
        {
            var updated = await _api.UpdatePlaylistAsync(_openedPlaylist.Id, nextName, nextDesc);
            _cache.UpsertPlaylist(updated);
            _openedPlaylist = _openedPlaylist with { Name = updated.Name, Description = updated.Description, UpdatedAt = updated.UpdatedAt };
            PlaylistDetailTitle.Text = updated.Name;
            PlaylistDetailDescription.Text = updated.Description;
            PlaylistDetailDescription.Visibility = string.IsNullOrWhiteSpace(updated.Description) ? Visibility.Collapsed : Visibility.Visible;
            ShowStatus("Playlist updated.", InfoBarSeverity.Success);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueuePlaylistUpdate(_openedPlaylist.Id, nextName, nextDesc);
            _openedPlaylist = _openedPlaylist with { Name = nextName, Description = nextDesc };
            PlaylistDetailTitle.Text = nextName;
            PlaylistDetailDescription.Text = nextDesc;
            PlaylistDetailDescription.Visibility = string.IsNullOrWhiteSpace(nextDesc) ? Visibility.Collapsed : Visibility.Visible;
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnDeletePlaylistClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string id) return;
        await ConfirmAndDeletePlaylistAsync(id, returnToList: false);
    }

    private async void OnDeleteOpenedPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylist is null) return;
        await ConfirmAndDeletePlaylistAsync(_openedPlaylist.Id, returnToList: true);
    }

    private async Task ConfirmAndDeletePlaylistAsync(string playlistId, bool returnToList)
    {
        var dialog = new ContentDialog
        {
            Title = Loc.Get("ConfirmDeletePlaylistTitle"),
            Content = Loc.Get("ConfirmDeletePlaylistBody"),
            PrimaryButtonText = Loc.Get("Delete"),
            CloseButtonText = Loc.Get("Cancel"),
            XamlRoot = Content.XamlRoot,
        };
        if (await ShowDialogAsync(dialog) != ContentDialogResult.Primary) return;

        try
        {
            await _api.DeletePlaylistAsync(playlistId);
            _cache.RemoveLocalPlaylist(playlistId);
            if (_openedPlaylist?.Id == playlistId)
            {
                _playlistReorderTimer.Stop();
                _pendingReorderPlaylistId = null;
                _pendingReorderTrackIds = null;
                _openedPlaylist = null;
            }
            if (returnToList) await NavigateAsync("playlists");
            else await LoadPlaylistsAsync();
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueuePlaylistDelete(playlistId);
            if (_openedPlaylist?.Id == playlistId)
            {
                _playlistReorderTimer.Stop();
                _pendingReorderPlaylistId = null;
                _pendingReorderTrackIds = null;
                _openedPlaylist = null;
            }
            if (returnToList) await NavigateAsync("playlists");
            else RenderPlaylists(_cache.GetMirrorPlaylists());
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnDownloadPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylist is not { Tracks.Count: > 0 } pl) return;
        await PinTrackBatchAsync(pl.Tracks, DownloadPlaylistBtn, pl.Name, expectedId: pl.Id, isAlbum: false);
    }

    private async void OnBackToPlaylistsClick(object sender, RoutedEventArgs e) => await NavigateAsync("playlists");

    private async void OnPlayPlaylistClick(object sender, RoutedEventArgs e)
    {
        if (_openedPlaylist is { Tracks.Count: > 0 })
        {
            await _player.PlayTrackAsync(_openedPlaylist.Tracks[0], _openedPlaylist.Tracks);
        }
    }

    private async Task PinTrackBatchAsync(IReadOnlyList<TrackDto> tracks, Button triggerBtn, string title, string expectedId, bool isAlbum)
    {
        var cts = new CancellationTokenSource();
        var oldCts = _pinBatchCts;
        var oldBtn = _pinBatchButton;
        _pinBatchCts = cts;
        _pinBatchButton = triggerBtn;
        oldCts?.Cancel();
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
                ct.ThrowIfCancellationRequested();
                if (IsSameEntityOpen())
                {
                    triggerBtn.Content = $"{i + 1} / {tracks.Count}";
                }
                await _cache.DownloadTrackAsync(
                    _api.HttpClient,
                    _api.GetStreamUri(tracks[i].Id),
                    tracks[i],
                    isPinned: true,
                    _player.MaxAutoCacheBytes,
                    ct);
                if (ct.IsCancellationRequested) break;
                foreach (var col in AllTrackCollections())
                {
                    foreach (var row in col.Where(r => r.Id == tracks[i].Id)) row.IsPinned = true;
                }
                saved++;
            }
            if (!ct.IsCancellationRequested)
            {
                ShowStatus($"Saved {saved} tracks from \"{title}\" offline.", InfoBarSeverity.Success);
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            if (!ct.IsCancellationRequested)
            {
                ShowStatus($"Saved {saved}/{tracks.Count} tracks: {ex.Message}", InfoBarSeverity.Warning);
            }
        }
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
            cts.Dispose();
        }
    }

    private void OnTrackMoreClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string trackId || !btn.IsLoaded) return;
        var row = btn.DataContext as TrackRowViewModel ?? FindTrackRow(trackId);
        if (row is null) return;

        var flyout = new MenuFlyout();

        var playNextItem = new MenuFlyoutItem { Text = Loc.Get("PlayNext"), Icon = new FontIcon { Glyph = "\uE893" } };
        playNextItem.Click += (_, _) =>
        {
            _player.PlayNextInQueue(row.Track);
            ShowStatus($"Queued next: \"{row.Title}\".", InfoBarSeverity.Informational);
        };
        flyout.Items.Add(playNextItem);

        var addQueueItem = new MenuFlyoutItem { Text = Loc.Get("AddToQueue"), Icon = new FontIcon { Glyph = "\uE710" } };
        addQueueItem.Click += (_, _) =>
        {
            _player.AddToQueue(row.Track);
            ShowStatus($"Added \"{row.Title}\" to queue.", InfoBarSeverity.Informational);
        };
        flyout.Items.Add(addQueueItem);

        if (!string.IsNullOrEmpty(row.Track.ArtistId) || !string.IsNullOrEmpty(row.Track.AlbumId))
        {
            flyout.Items.Add(new MenuFlyoutSeparator());
            if (!string.IsNullOrEmpty(row.Track.ArtistId))
            {
                var goArtistItem = new MenuFlyoutItem { Text = Loc.Get("GoToArtist"), Icon = new FontIcon { Glyph = "\uE77B" } };
                var artistId = row.Track.ArtistId;
                goArtistItem.Click += async (_, _) => await OpenArtistDetailAsync(artistId);
                flyout.Items.Add(goArtistItem);
            }
            if (!string.IsNullOrEmpty(row.Track.AlbumId))
            {
                var goAlbumItem = new MenuFlyoutItem { Text = Loc.Get("GoToAlbum"), Icon = new FontIcon { Glyph = "\uE93C" } };
                var albumId = row.Track.AlbumId;
                goAlbumItem.Click += async (_, _) => await OpenAlbumDetailAsync(albumId);
                flyout.Items.Add(goAlbumItem);
            }
        }

        flyout.Items.Add(new MenuFlyoutSeparator());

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
                pItem.Click += async (_, _) => await AddTrackToPlaylistAsync(p, trackId);
                playlistSub.Items.Add(pItem);
            }
        }
        flyout.Items.Add(playlistSub);

        if (_activeNav == "playlists" && _openedPlaylist is not null && row.RemoveFromPlaylistVisibility == Visibility.Visible)
        {
            flyout.Items.Add(new MenuFlyoutSeparator());
            var expectedPlaylistId = _openedPlaylist.Id;
            var removeItem = new MenuFlyoutItem { Text = Loc.Get("RemoveFromPlaylist"), Icon = new FontIcon { Glyph = "\uE74D" } };
            removeItem.Click += async (_, _) =>
            {
                if (_openedPlaylist?.Id != expectedPlaylistId) return;
                _playlistReorderTimer.Stop();
                _pendingReorderPlaylistId = null;
                _pendingReorderTrackIds = null;
                if (_playlistDetailTracks.Contains(row))
                {
                    _suppressPlaylistReorder = true;
                    _playlistDetailTracks.Remove(row);
                    for (var i = 0; i < _playlistDetailTracks.Count; i++)
                    {
                        _playlistDetailTracks[i].IndexNumber = i + 1;
                    }
                    _suppressPlaylistReorder = false;
                    await PersistPlaylistOrderAsync();
                    PlaylistDetailEmptyText.Visibility = _playlistDetailTracks.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
                }
            };
            flyout.Items.Add(removeItem);
        }

        try
        {
            if (btn.IsLoaded) flyout.ShowAt(btn);
        }
        catch
        {
            // Ignore flyout race when container is recycled during scroll.
        }
    }

    private async Task AddTrackToPlaylistAsync(PlaylistDto p, string trackId)
    {
        try
        {
            var detail = await _api.GetPlaylistAsync(p.Id);
            var ids = detail.Tracks.Select(t => t.Id).ToList();
            if (!ids.Contains(trackId)) ids.Add(trackId);
            await _api.ReplacePlaylistTracksAsync(p.Id, ids);
            _cache.ReplaceLocalPlaylistTracks(p.Id, ids);
            ShowStatus($"Added to \"{p.Name}\".", InfoBarSeverity.Success);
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
            if (!ids.Contains(trackId)) ids.Add(trackId);
            _sync.QueuePlaylistReplaceTracks(p.Id, ids);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnTrackItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not TrackRowViewModel row) return;
        var queue = sender is ListView lv && lv.ItemsSource is ObservableCollection<TrackRowViewModel> col
            ? col.Select(r => r.Track).ToList()
            : [row.Track];
        await _player.PlayTrackAsync(row.Track, queue);
    }

    private void OnToggleQueueClick(object sender, RoutedEventArgs e)
    {
        QueueDrawer.Visibility = QueueDrawer.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
        UpdateQueueToggleHighlight();
        if (QueueDrawer.Visibility == Visibility.Visible) RefreshQueueUI();
    }

    private void OnCloseQueueClick(object sender, RoutedEventArgs e)
    {
        QueueDrawer.Visibility = Visibility.Collapsed;
        UpdateQueueToggleHighlight();
    }

    private void UpdateQueueToggleHighlight()
    {
        var open = QueueDrawer.Visibility == Visibility.Visible;
        QueueToggleBtn.Background = open ? GetThemeBrush("SubtleFillColorSecondaryBrush") : new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        QueueToggleIcon.Foreground = GetThemeBrush(open ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");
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

    private void OnClearQueueClick(object sender, RoutedEventArgs e) => _player.ClearQueue();

    private async void OnQueueItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is QueueItemViewModel item) await _player.PlayQueueIndexAsync(item.QueueIndex);
    }

    private void OnRemoveQueueItemClick(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is int idx) _player.RemoveFromQueue(idx);
    }

    private void OnQueueItemsCollectionChanged(object? sender, NotifyCollectionChangedEventArgs e)
    {
        if (_suppressQueueReorder) return;
        if (e.Action == NotifyCollectionChangedAction.Remove && e.OldItems?.Count == 1)
        {
            // Store pending drag source index when WinUI splits drag-reorder into Remove + Add.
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
    }

    private int _pendingDragFromIdx = -1;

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
                _queueItems.Add(new QueueItemViewModel(list[i], i, i == currentIdx));
            }
            QueueEmptyText.Visibility = _queueItems.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            UpdateShuffleAndRepeatUI();
        }
        finally
        {
            _suppressQueueReorder = false;
        }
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
        var activeBg = GetThemeBrush("SubtleFillColorSecondaryBrush");
        var transparentBg = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        var fsWhite = new SolidColorBrush(Microsoft.UI.Colors.White);
        var fsMuted = new SolidColorBrush(global::Windows.UI.Color.FromArgb(180, 255, 255, 255));
        var fsActiveBg = new SolidColorBrush(global::Windows.UI.Color.FromArgb(46, 255, 255, 255));

        var shuffleBrush = GetThemeBrush(_player.IsShuffleEnabled ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");
        BarShuffleIcon.Foreground = shuffleBrush;
        BarShuffleBtn.Background = _player.IsShuffleEnabled ? activeBg : transparentBg;
        FsShuffleIcon.Foreground = _player.IsShuffleEnabled ? fsWhite : fsMuted;
        FsShuffleBtn.Background = _player.IsShuffleEnabled ? fsActiveBg : transparentBg;

        var mode = _player.RepeatMode;
        var repeatGlyph = mode == QueueRepeatMode.One ? "\uE8ED" : "\uE8EE";
        var repeatBrush = GetThemeBrush(mode == QueueRepeatMode.Off ? "TextFillColorSecondaryBrush" : "AccentTextFillColorPrimaryBrush");
        BarRepeatIcon.Glyph = repeatGlyph;
        BarRepeatIcon.Foreground = repeatBrush;
        BarRepeatBtn.Background = mode == QueueRepeatMode.Off ? transparentBg : activeBg;
        FsRepeatIcon.Glyph = repeatGlyph;
        FsRepeatIcon.Foreground = mode == QueueRepeatMode.Off ? fsMuted : fsWhite;
        FsRepeatBtn.Background = mode == QueueRepeatMode.Off ? transparentBg : fsActiveBg;
    }

    private async void OnToggleLikeClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string trackId) return;
        var existing = FindTrackRow(trackId);
        if (existing is null) return;
        await ToggleLikeAsync(trackId, !existing.IsLiked);
    }

    private async void OnToggleCurrentLikeClick(object sender, RoutedEventArgs e)
    {
        var current = _player.CurrentTrack;
        if (current is null) return;
        await ToggleLikeAsync(current.Id, !current.IsLiked);
    }

    private async Task ToggleLikeAsync(string trackId, bool nextLiked)
    {
        try
        {
            await _api.SetLikeAsync(trackId, nextLiked);
            _cache.SetLocalLike(trackId, nextLiked);
            ApplyLikeVisual(trackId, nextLiked);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            SetOfflineState(true);
            _sync.QueueLike(trackId, nextLiked);
            ApplyLikeVisual(trackId, nextLiked);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void ApplyLikeVisual(string trackId, bool nextLiked)
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col.Where(r => r.Id == trackId)) row.IsLiked = nextLiked;
        }
        var queueTrack = _player.Queue.FirstOrDefault(t => t.Id == trackId);
        if (queueTrack is not null)
        {
            _player.SyncTrackMetadata(queueTrack with { IsLiked = nextLiked });
        }
        if (_player.CurrentTrack?.Id == trackId)
        {
            BarLikeIcon.Glyph = nextLiked ? "\uEB52" : "\uEB51";
            BarLikeIcon.Foreground = GetThemeBrush(nextLiked ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");
        }
    }

    private async void OnTogglePinClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string trackId) return;
        var row = FindTrackRow(trackId);
        if (row is null || !_pinningTrackIds.Add(trackId)) return;

        try
        {
            var cached = _cache.GetValidTrack(row.Id, row.Track.ContentEtag, allowStalePinned: true);
            bool pinned;
            if (cached?.IsPinned == true)
            {
                _cache.SetPinned(row.Id, false);
                pinned = false;
                ShowStatus($"Unpinned \"{row.Title}\" from offline cache.", InfoBarSeverity.Informational);
            }
            else
            {
                await _cache.DownloadTrackAsync(
                    _api.HttpClient,
                    _api.GetStreamUri(row.Id),
                    row.Track,
                    isPinned: true,
                    _player.MaxAutoCacheBytes);
                pinned = true;
                ShowStatus($"Saved \"{row.Title}\" offline.", InfoBarSeverity.Success);
            }

            foreach (var col in AllTrackCollections())
            {
                foreach (var item in col.Where(r => r.Id == trackId)) item.IsPinned = pinned;
            }
            if (_activeNav == "downloads") LoadDownloadsView();
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            _pinningTrackIds.Remove(trackId);
        }
    }

    private void SetWindowFullScreen(bool enable)
    {
        var isFull = _interop.SetFullScreen(enable);
        FsCloseBtn.Margin = isFull ? new Thickness(0, 20, 28, 0) : new Thickness(0, 48, 28, 0);
        AppTitleBar.Visibility = isFull ? Visibility.Collapsed : Visibility.Visible;
    }

    private void OnFsLeftPointerEntered(object sender, PointerRoutedEventArgs e)
    {
        _fsPointerInside = true;
        SetFsControlsVisible(true);
        _fsIdleTimer.Stop();
        _fsIdleTimer.Start();
    }

    private void OnFsLeftPointerMoved(object sender, PointerRoutedEventArgs e)
    {
        if (!_fsPointerInside) _fsPointerInside = true;
        SetFsControlsVisible(true);
        _fsIdleTimer.Stop();
        _fsIdleTimer.Start();
    }

    private void OnFsLeftPointerExited(object sender, PointerRoutedEventArgs e)
    {
        _fsPointerInside = false;
        _fsIdleTimer.Stop();
        if (!_fsComboOpen && !_isUserSeeking)
        {
            SetFsControlsVisible(false);
        }
    }

    private void OnFsComboDropDownOpened(object? sender, object e)
    {
        _fsComboOpen = true;
        _fsIdleTimer.Stop();
        SetFsControlsVisible(true);
    }

    private void OnFsComboDropDownClosed(object? sender, object e)
    {
        _fsComboOpen = false;
        if (_fsPointerInside)
        {
            _fsIdleTimer.Stop();
            _fsIdleTimer.Start();
        }
        else
        {
            SetFsControlsVisible(false);
        }
    }

    private void OnFsLeftTapped(object sender, TappedRoutedEventArgs e)
    {
        SetFsControlsVisible(true);
        _fsIdleTimer.Stop();
        _fsIdleTimer.Start();
    }

    private void OnFsLeftGotFocus(object sender, RoutedEventArgs e)
    {
        SetFsControlsVisible(true);
        _fsIdleTimer.Stop();
        _fsIdleTimer.Start();
    }

    private void OnFsLyricsListViewSizeChanged(object sender, SizeChangedEventArgs e)
    {
        var pad = Math.Clamp(e.NewSize.Height / 2.0, 48.0, 320.0);
        FsLyricsListView.Padding = new Thickness(0, pad, 0, pad);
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
            {
                // Clamp upward shift so the cover is never pushed above y = 0 at short window heights.
                var maxShift = Math.Max(0, topSpace);
                shiftY = -(float)Math.Ceiling(Math.Min(needed - bottomSpace, maxShift));
            }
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
        ScrollToActiveLyric(force: true);
    }

    private void OnCloseFullscreenClick(object sender, RoutedEventArgs e)
    {
        _fsIdleTimer.Stop();
        FullscreenOverlay.Visibility = Visibility.Collapsed;
        if (_interop.IsFullScreen) SetWindowFullScreen(false);
    }

    private void ApplyFullscreenPalette(BackdropPalette palette)
    {
        FsBgStopTop.Color = palette.Top;
        FsBgStopBottom.Color = palette.Bottom;
    }

    private async void OnPlayerTrackChanged(TrackDto? track)
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.IsCurrent = track is not null && row.Id == track.Id;
        }

        if (track is null)
        {
            NowPlayingTitle.Text = Loc.Get("NothingPlaying");
            NowPlayingArtist.Text = Loc.Get("SelectTrack");
            BarQualityBadge.Visibility = Visibility.Collapsed;
            FsQualityBadge.Visibility = Visibility.Collapsed;
            FsTitleText.Text = string.Empty;
            FsArtistText.Text = string.Empty;
            FsAlbumText.Text = string.Empty;
            BarCoverImage.Source = null;
            FsCoverImage.Source = null;
            BarNoCoverIcon.Visibility = Visibility.Visible;
            FsNoCoverIcon.Visibility = Visibility.Visible;
            ApplyFullscreenPalette(CoverColorExtractor.Default);
            _lyricsCts?.Cancel();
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
            FsLyricsEmptyText.Visibility = Visibility.Collapsed;
            _tray.UpdateTooltip("MWL Music");
            return;
        }

        NowPlayingTitle.Text = track.Title;
        NowPlayingArtist.Text = track.ArtistName;
        var quality = AudioQualityFormatter.FormatFullBadge(track);
        BarQualityText.Text = AudioQualityFormatter.FormatCompactBadge(track);
        BarQualityBadge.Visibility = string.IsNullOrEmpty(BarQualityText.Text) ? Visibility.Collapsed : Visibility.Visible;
        ToolTipService.SetToolTip(BarQualityBadge, quality);

        FsQualityText.Text = quality;
        FsQualityBadge.Visibility = string.IsNullOrEmpty(quality) ? Visibility.Collapsed : Visibility.Visible;

        BarLikeIcon.Glyph = track.IsLiked ? "\uEB52" : "\uEB51";
        BarLikeIcon.Foreground = GetThemeBrush(track.IsLiked ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");

        FsTitleText.Text = track.Title;
        FsArtistText.Text = track.ArtistName;
        FsAlbumText.Text = track.AlbumTitle;
        _tray.UpdateTooltip($"{track.Title} — {track.ArtistName}");

        _ = LoadLyricsForTrackAsync(track);

        try
        {
            var thumbPath = await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "thumb");
            if (_player.CurrentTrack?.Id == track.Id)
            {
                if (thumbPath is not null)
                {
                    BarCoverImage.Source = CoverLoaderService.CreateBitmapFromFile(thumbPath, decodePixelWidth: 48);
                    BarNoCoverIcon.Visibility = Visibility.Collapsed;
                    _player.UpdateSmtcThumbnail(thumbPath);
                }
                else
                {
                    BarCoverImage.Source = null;
                    BarNoCoverIcon.Visibility = Visibility.Visible;
                }
            }
        }
        catch
        {
            if (_player.CurrentTrack?.Id == track.Id)
            {
                BarCoverImage.Source = null;
                BarNoCoverIcon.Visibility = Visibility.Visible;
            }
        }

        try
        {
            var fullPath = await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "full");
            if (_player.CurrentTrack?.Id == track.Id)
            {
                if (fullPath is not null)
                {
                    var full = CoverLoaderService.CreateBitmapFromFile(fullPath, decodePixelWidth: 336);
                    FsCoverImage.Source = full;
                    FsNoCoverIcon.Visibility = Visibility.Collapsed;
                    var palette = await CoverColorExtractor.ExtractAsync(fullPath);
                    if (_player.CurrentTrack?.Id == track.Id)
                    {
                        ApplyFullscreenPalette(palette);
                    }
                }
                else
                {
                    FsCoverImage.Source = null;
                    FsNoCoverIcon.Visibility = Visibility.Visible;
                    ApplyFullscreenPalette(CoverColorExtractor.Default);
                }
            }
        }
        catch
        {
            if (_player.CurrentTrack?.Id == track.Id)
            {
                FsCoverImage.Source = null;
                FsNoCoverIcon.Visibility = Visibility.Visible;
                ApplyFullscreenPalette(CoverColorExtractor.Default);
            }
        }
    }

    private async Task LoadLyricsForTrackAsync(TrackDto track)
    {
        if (_lyricsTrackId == track.Id) return;
        _lyricsTrackId = track.Id;

        _lyricsCts?.Cancel();
        _lyricsCts?.Dispose();
        _lyricsCts = new CancellationTokenSource();
        var ct = _lyricsCts.Token;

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

        string? content = null;
        try
        {
            var res = await _api.GetLyricsAsync(track.Id, ct);
            if (ct.IsCancellationRequested || _player.CurrentTrack?.Id != track.Id) return;
            _cache.PutLyrics(track.Id, res.Content, res.IsSynced);
            content = res.Content;
        }
        catch (OperationCanceledException)
        {
            if (_lyricsTrackId == track.Id) _lyricsTrackId = null;
            return;
        }
        catch
        {
            var cached = _cache.GetLyrics(track.Id);
            if (cached is not null && !ct.IsCancellationRequested && _player.CurrentTrack?.Id == track.Id)
            {
                content = cached.Value.Content;
            }
            else if (!ct.IsCancellationRequested && _lyricsTrackId == track.Id)
            {
                // Allow retry on replay when network fetch failed with no cache.
                _lyricsTrackId = null;
            }
        }

        if (ct.IsCancellationRequested || _player.CurrentTrack?.Id != track.Id) return;
        _lyricsRawText = content;
        _parsedLyrics = LrcParser.Parse(content);

        FsLyricsListView.IsItemClickEnabled = _parsedLyrics.IsSynced;
        FsLyricsListView.ItemContainerStyle = _parsedLyrics.IsSynced
            ? _defaultLyricContainerStyle
            : _staticLyricContainerStyle;

        for (var i = 0; i < _parsedLyrics.Lines.Count; i++)
        {
            var line = _parsedLyrics.Lines[i];
            var vm = new LyricLineViewModel(i, line.Time, line.Text, _parsedLyrics.IsSynced);
            if (_parsedLyrics.IsSynced) vm.SetDistance(i + 1);
            _lyricLines.Add(vm);
        }

        FsLyricsEmptyText.Visibility = _lyricLines.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        FsTranslateButton.IsEnabled = _lyricLines.Count > 0;
        FsRomanizeButton.IsEnabled = _lyricLines.Count > 0;
    }

    private void OnTranslateLangChanged(object sender, SelectionChangedEventArgs e)
    {
        if (FsTranslateLangBox.SelectedItem is not ComboBoxItem item || item.Tag is not string lang) return;
        if (_settings.Data.TranslateTargetLang == lang) return;

        _settings.Data.TranslateTargetLang = lang;
        _settings.Save();
        foreach (var line in _lyricLines)
        {
            line.TranslatedText = null;
            line.ShowTranslation = false;
        }
        _showLyricsTranslation = false;
        FsTranslateButton.Content = Loc.Get("Translate");

        _translatedArtistBio = null;
        _showingTranslatedArtistBio = false;
        var bioEn = _openedArtistInfo?.BioEn ?? _openedArtist?.BioEn;
        if (!string.IsNullOrWhiteSpace(bioEn))
        {
            ArtistBioText.Text = bioEn;
            ArtistBioTranslateBtn.Content = Loc.Get("Translate");
        }
    }

    private async void OnToggleLyricsTranslationClick(object sender, RoutedEventArgs e)
    {
        if (_lyricLines.Count == 0 || _isTranslatingLyrics) return;

        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.TranslatedText)))
        {
            _showLyricsTranslation = !_showLyricsTranslation;
            foreach (var l in _lyricLines) l.ShowTranslation = _showLyricsTranslation;
            FsTranslateButton.Content = _showLyricsTranslation ? Loc.Get("HideTranslation") : Loc.Get("Translate");
            return;
        }

        var trackId = _player.CurrentTrack?.Id;
        if (trackId is null) return;
        var ct = _lyricsCts?.Token ?? CancellationToken.None;

        _isTranslatingLyrics = true;
        FsTranslateButton.IsEnabled = false;
        try
        {
            var targetLang = _settings.Data.TranslateTargetLang;
            var batch = TranslationAligner.Prepare(_lyricLines.Select(l => l.Text).ToList());
            if (batch.OriginalIndices.Count == 0) return;

            var cached = _cache.GetTranslation(batch.PayloadText, targetLang);
            var translated = cached ?? await _api.TranslateAsync(batch.PayloadText, targetLang, ct);
            if (ct.IsCancellationRequested || _player.CurrentTrack?.Id != trackId || _settings.Data.TranslateTargetLang != targetLang) return;

            if (cached is null)
            {
                _cache.PutTranslation(batch.PayloadText, targetLang, translated);
            }

            var aligned = TranslationAligner.Align(_lyricLines.Count, batch, translated);
            for (var i = 0; i < _lyricLines.Count; i++)
            {
                _lyricLines[i].TranslatedText = aligned[i];
                _lyricLines[i].ShowTranslation = true;
            }
            _showLyricsTranslation = true;
            FsTranslateButton.Content = Loc.Get("HideTranslation");
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            if (!ct.IsCancellationRequested && _player.CurrentTrack?.Id == trackId)
            {
                ShowStatus($"Translation failed: {ex.Message}", InfoBarSeverity.Error);
            }
        }
        finally
        {
            _isTranslatingLyrics = false;
            FsTranslateButton.IsEnabled = _lyricLines.Count > 0;
        }
    }

    private async void OnToggleLyricsRomanizationClick(object sender, RoutedEventArgs e)
    {
        if (_lyricLines.Count == 0 || _isRomanizingLyrics) return;

        if (_lyricLines.Any(l => !string.IsNullOrWhiteSpace(l.RomanizedText)))
        {
            _showLyricsRomanization = !_showLyricsRomanization;
            foreach (var l in _lyricLines) l.ShowRomanization = _showLyricsRomanization;
            FsRomanizeButton.Content = _showLyricsRomanization ? Loc.Get("HideRomanization") : Loc.Get("Romanize");
            return;
        }

        var trackId = _player.CurrentTrack?.Id;
        if (trackId is null) return;
        var ct = _lyricsCts?.Token ?? CancellationToken.None;

        _isRomanizingLyrics = true;
        FsRomanizeButton.IsEnabled = false;
        try
        {
            var sourceLines = _lyricLines.Select(l => l.Text).ToList();
            var batch = TranslationAligner.Prepare(sourceLines);
            if (batch.OriginalIndices.Count == 0) return;

            var cached = _cache.GetTranslation(batch.PayloadText, Romanizer.CacheLangKey);
            string? romanized = cached;
            var shouldCache = false;

            if (romanized is null)
            {
                try
                {
                    romanized = await _api.RomanizeAsync(batch.PayloadText, ct);
                    shouldCache = !string.IsNullOrWhiteSpace(romanized);
                }
                catch (MwlApiException ex) when (ex.StatusCode == 404)
                {
                    // Fallback for older server deployments without /api/v1/romanize.
                    try
                    {
                        romanized = await Romanizer.RomanizeViaTranslateEndpointAsync(batch.PayloadText, ct);
                        shouldCache = !string.IsNullOrWhiteSpace(romanized);
                    }
                    catch (Exception fallbackEx) when (OfflineSyncService.IsNetworkError(fallbackEx))
                    {
                        romanized = Romanizer.RomanizeOffline(batch.PayloadText);
                    }
                }
                catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
                {
                    romanized = Romanizer.RomanizeOffline(batch.PayloadText);
                }
            }

            if (ct.IsCancellationRequested || _player.CurrentTrack?.Id != trackId) return;

            if (shouldCache && !string.IsNullOrWhiteSpace(romanized))
            {
                _cache.PutTranslation(batch.PayloadText, Romanizer.CacheLangKey, romanized);
            }

            var aligned = TranslationAligner.Align(_lyricLines.Count, batch, romanized ?? string.Empty);
            for (var i = 0; i < _lyricLines.Count; i++)
            {
                var candidate = aligned[i]?.Trim();
                var original = _lyricLines[i].Text.Trim();
                var isDuplicate = !string.IsNullOrEmpty(candidate)
                    && string.Equals(candidate, original, StringComparison.OrdinalIgnoreCase);
                _lyricLines[i].RomanizedText = isDuplicate ? null : candidate;
                _lyricLines[i].ShowRomanization = true;
            }
            _showLyricsRomanization = true;
            FsRomanizeButton.Content = Loc.Get("HideRomanization");
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            if (!ct.IsCancellationRequested && _player.CurrentTrack?.Id == trackId)
            {
                ShowStatus($"Romanization failed: {ex.Message}", InfoBarSeverity.Error);
            }
        }
        finally
        {
            _isRomanizingLyrics = false;
            FsRomanizeButton.IsEnabled = _lyricLines.Count > 0;
        }
    }

    private void OnLyricLineClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is LyricLineViewModel line && line.IsSynced)
        {
            _player.Seek(line.Time);
        }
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
                    var durText = TrackRowViewModel.FormatTime(dur);
                    TotalTimeText.Text = durText;
                    FsTotalTimeText.Text = durText;
                    _player.UpdateSmtcTimeline(pos, dur);
                }
                var posText = TrackRowViewModel.FormatTime(pos);
                CurrentTimeText.Text = posText;
                FsCurrentTimeText.Text = posText;
            }
            finally
            {
                _isUpdatingSeek = false;
            }
        }

        if (_parsedLyrics.IsSynced && _lyricLines.Count > 0)
        {
            var nextIdx = LrcParser.FindActiveIndex(_parsedLyrics, pos);
            if (nextIdx != _activeLyricIdx)
            {
                _activeLyricIdx = nextIdx;
                for (var i = 0; i < _lyricLines.Count; i++)
                {
                    _lyricLines[i].SetDistance(_activeLyricIdx < 0 ? 1 + i : Math.Abs(i - _activeLyricIdx));
                }
                if (_activeLyricIdx >= 0 && _activeLyricIdx < _lyricLines.Count)
                {
                    ScrollToActiveLyric(force: false);
                }
            }
        }
    }

    private void ScrollToActiveLyric(bool force)
    {
        if (FullscreenOverlay.Visibility != Visibility.Visible) return;
        if (!force && DateTimeOffset.UtcNow < _manualScrollUntil) return;
        if (_activeLyricIdx < 0 || _activeLyricIdx >= _lyricLines.Count) return;

        var item = _lyricLines[_activeLyricIdx];
        if (FsLyricsListView.ContainerFromIndex(_activeLyricIdx) is FrameworkElement container
            && FindDescendant<ScrollViewer>(FsLyricsListView) is { } sv)
        {
            try
            {
                var pt = container.TransformToVisual(sv).TransformPoint(new global::Windows.Foundation.Point(0, 0));
                var target = Math.Max(0, sv.VerticalOffset + pt.Y - (sv.ViewportHeight / 2) + (container.ActualHeight / 2));
                sv.ChangeView(null, target, null, disableAnimation: false);
                return;
            }
            catch
            {
                // Fallback when container is not yet measured.
            }
        }
        FsLyricsListView.ScrollIntoView(item, ScrollIntoViewAlignment.Default);
    }

    private void UpdatePlayPauseIcons(bool playing)
    {
        var glyph = playing ? "\uE769" : "\uE768";
        PlayPauseIcon.Glyph = glyph;
        FsPlayPauseIcon.Glyph = glyph;
    }

    private void OnPlayPauseClick(object sender, RoutedEventArgs e) => _player.TogglePlayPause();
    private async void OnNextClick(object sender, RoutedEventArgs e) => await _player.NextAsync();
    private async void OnPrevClick(object sender, RoutedEventArgs e) => await _player.PreviousAsync();

    private void CommitSeekFromSlider(Slider slider, bool isFs)
    {
        if (!ReferenceEquals(_seekingSlider, slider)) return;
        _seekingSlider = null;
        if (double.IsFinite(slider.Value))
        {
            _player.Seek(TimeSpan.FromSeconds(slider.Value));
        }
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
        if (isFs)
        {
            if (_fsPointerInside)
            {
                _fsIdleTimer.Stop();
                _fsIdleTimer.Start();
            }
            else
            {
                SetFsControlsVisible(false);
            }
        }
    }

    private void OnSeekSliderReleased(object sender, PointerRoutedEventArgs e) => CommitSeekFromSlider(SeekSlider, isFs: false);
    private void OnFsSeekSliderReleased(object sender, PointerRoutedEventArgs e) => CommitSeekFromSlider(FsSeekSlider, isFs: true);

    private void OnSeekSliderValueChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_isUpdatingSeek || _isUserSeeking || !double.IsFinite(e.NewValue)) return;
        if (Math.Abs(e.NewValue - _player.Position.TotalSeconds) > 0.75)
        {
            _player.Seek(TimeSpan.FromSeconds(e.NewValue));
        }
    }

    private void OnFsSeekSliderValueChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_isUpdatingSeek || _isUserSeeking || !double.IsFinite(e.NewValue)) return;
        if (Math.Abs(e.NewValue - _player.Position.TotalSeconds) > 0.75)
        {
            _player.Seek(TimeSpan.FromSeconds(e.NewValue));
        }
    }

    private void OnVolumeChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_player is null || _isUpdatingVolume || !double.IsFinite(e.NewValue)) return;
        _isUpdatingVolume = true;
        try
        {
            var vol = Math.Clamp(e.NewValue / 100.0, 0.0, 1.0);
            _player.Volume = vol;
            _settings.Data.Volume = vol;
            if (vol > 0.01)
            {
                _lastNonZeroVolume = vol;
                _settings.Data.LastNonZeroVolume = vol;
            }
            VolumeSlider.Value = vol * 100.0;
            FsVolumeSlider.Value = vol * 100.0;
            UpdateVolumeIcons(vol);
        }
        finally
        {
            _isUpdatingVolume = false;
        }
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

    private void PopulateTrackRows(ObservableCollection<TrackRowViewModel> target, IReadOnlyList<TrackDto> tracks, bool canRemoveFromPlaylist = false)
    {
        target.Clear();
        AppendTrackRows(target, tracks, canRemoveFromPlaylist);
    }

    private void AppendTrackRows(ObservableCollection<TrackRowViewModel> target, IReadOnlyList<TrackDto> tracks, bool canRemoveFromPlaylist = false)
    {
        var pinnedIds = _cache.GetPinnedTrackIds();
        var currentId = _player.CurrentTrack?.Id;
        var baseIdx = target.Count;
        for (var i = 0; i < tracks.Count; i++)
        {
            var t = tracks[i];
            var row = new TrackRowViewModel(t, baseIdx + i + 1, pinnedIds.Contains(t.Id), currentId == t.Id, canRemoveFromPlaylist);
            target.Add(row);
            _ = LoadRowCoverAsync(row, t);
        }
    }

    private void PopulateAlbumCards(ObservableCollection<AlbumCardViewModel> target, IReadOnlyList<AlbumDto> albums)
    {
        target.Clear();
        foreach (var album in albums)
        {
            var card = new AlbumCardViewModel(album);
            target.Add(card);
            _ = LoadAlbumCardCoverAsync(card);
        }
    }

    private void PopulateArtistCards(ObservableCollection<ArtistCardViewModel> target, IReadOnlyList<ArtistDto> artists)
    {
        target.Clear();
        foreach (var artist in artists)
        {
            var card = new ArtistCardViewModel(artist);
            target.Add(card);
            _ = LoadArtistCardImageAsync(card);
        }
    }

    private async Task LoadRowCoverAsync(TrackRowViewModel row, TrackDto track)
    {
        try
        {
            var path = await _covers.GetCachedOrFetchTrackCoverPathAsync(track.Id, track.CoverHash, "thumb");
            if (path is not null)
            {
                DispatcherQueue.TryEnqueue(() => row.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 40));
            }
        }
        catch { }
    }

    private async Task LoadAlbumCardCoverAsync(AlbumCardViewModel card)
    {
        try
        {
            var path = await _covers.GetCachedOrFetchAlbumCoverPathAsync(card.Id, card.Album.CoverHash, "thumb");
            if (path is not null)
            {
                DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 152));
            }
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
                    DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 136));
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
                        if (card.CoverImage is null)
                        {
                            card.CoverImage = CoverLoaderService.CreateBitmapFromFile(coverPath, decodePixelWidth: 136);
                        }
                    });
                }
            }

            if (_isOffline || _tokens.CurrentSession is null) return;
            lock (_attemptedArtistInfoIds)
            {
                if (!_attemptedArtistInfoIds.Add(card.Id)) return;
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
                        DispatcherQueue.TryEnqueue(() => card.CoverImage = CoverLoaderService.CreateBitmapFromFile(photoPath, decodePixelWidth: 136));
                    }
                }
            }
            finally
            {
                _artistInfoFetchLimiter.Release();
            }
        }
        catch { }
    }

    private static void UpdateEmptyState(bool isEmpty, FrameworkElement container, TextBlock textBlock, string message)
    {
        textBlock.Text = message;
        container.Visibility = isEmpty ? Visibility.Visible : Visibility.Collapsed;
    }

    private static T? FindDescendant<T>(DependencyObject root) where T : DependencyObject
    {
        var count = VisualTreeHelper.GetChildrenCount(root);
        for (var i = 0; i < count; i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if (child is T match) return match;
            var nested = FindDescendant<T>(child);
            if (nested is not null) return nested;
        }
        return null;
    }

    private IEnumerable<ObservableCollection<TrackRowViewModel>> AllTrackCollections()
    {
        yield return _homeTracks;
        yield return _tracks;
        yield return _searchTracks;
        yield return _albumDetailTracks;
        yield return _artistDetailTracks;
        yield return _playlistDetailTracks;
    }

    private TrackRowViewModel? FindTrackRow(string trackId)
    {
        foreach (var col in AllTrackCollections())
        {
            var match = col.FirstOrDefault(r => r.Id == trackId);
            if (match is not null) return match;
        }
        return null;
    }

    private static Brush GetThemeBrush(string key) =>
        Application.Current.Resources.TryGetValue(key, out var val) && val is Brush brush
            ? brush
            : new SolidColorBrush(Microsoft.UI.Colors.Gray);

    private void ShowAuthError(string message)
    {
        AuthErrorBar.Message = message;
        AuthErrorBar.IsOpen = true;
    }

    private void ShowStatus(string message, InfoBarSeverity severity)
    {
        StatusBanner.Severity = severity;
        StatusBanner.Message = message;
        StatusBanner.IsOpen = true;
    }
}
