using System.Collections.ObjectModel;
using Microsoft.UI.Composition.SystemBackdrops;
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
    private readonly DispatcherTimer _volumeSaveTimer;
    private readonly DispatcherTimer _sleepTimer;
    private readonly DispatcherTimer _importPollTimer;

    private XamlRoot? _trackedXamlRoot;
    private bool _isDialogOpen;
    private bool _isOffline;
    private bool _isExiting;
    private bool _isRegisterMode;
    private bool _isMiniPlayer;
    private bool _cleanedUp;

    private readonly SemaphoreSlim _artistInfoFetchLimiter = new(2, 2);
    private readonly HashSet<string> _attemptedArtistInfoIds = new(StringComparer.Ordinal);
    private readonly HashSet<string> _pinningTrackIds = new(StringComparer.Ordinal);
    private readonly HashSet<DependencyObject> _attachedScrollControls = [];
    private readonly List<(ScrollViewer Sv, EventHandler<ScrollViewerViewChangedEventArgs> Handler)> _scrollViewHandlers = [];
    private readonly List<(ScrollViewer Sv, PointerEventHandler WheelHandler, EventHandler<ScrollViewerViewChangedEventArgs> ViewHandler, SizeChangedEventHandler SizeHandler)> _carouselHooks = [];
    private readonly List<TrackTableBinding> _trackTables = [];
    private readonly Dictionary<ListViewBase, TrackTableBinding> _trackTableByList = [];
    private readonly List<(DependencyObject Obj, DependencyProperty Prop, long Token)> _propCallbacks = [];

    private sealed record TrackTableBinding(Grid? Header, ListView List, bool HideAlbum, bool HideCover);

    private bool _didApplyStartupMinimize;
    private bool _isUpdatingTitleBarMetrics;

    private global::Windows.UI.Color _centerAmbientBase = global::Windows.UI.Color.FromArgb(255, 100, 116, 139);
    private bool _suppressThemeRerender;
    private EventHandler<TrackDto?>? _trackChangedHandler;
    private EventHandler<bool>? _isPlayingChangedHandler;
    private EventHandler? _queueChangedHandler;
    private EventHandler<string>? _playbackErrorHandler;
    private EventHandler? _sessionExpiredHandler;
    private EventHandler? _autoplayNeededHandler;
    private EventHandler? _sleepEndOfTrackHandler;
    private EventHandler<SyncConflictEventArgs>? _syncOpDroppedHandler;

    private PointerEventHandler? _seekPressedHandler;
    private PointerEventHandler? _seekReleasedHandler;
    private PointerEventHandler? _seekCanceledHandler;
    private PointerEventHandler? _fsSeekPressedHandler;
    private PointerEventHandler? _fsSeekReleasedHandler;
    private PointerEventHandler? _fsSeekCanceledHandler;
    private PointerEventHandler? _lyricsWheelHandler;
    private PointerEventHandler? _barVolumeWheelHandler;
    private PointerEventHandler? _fsVolumeWheelHandler;

    private Action? _trayOpenHandler;
    private Action? _trayPlayPauseHandler;
    private Action? _trayNextHandler;
    private Action? _trayPrevHandler;
    private Action? _trayExitHandler;

    private readonly ObservableCollection<TrackRowViewModel> _homeTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _homeBecauseTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _homeDiscoverTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _discoverTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _tracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _searchTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _searchOnlineTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _albumDetailTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _artistDetailTracks = [];
    private readonly ObservableCollection<TrackRowViewModel> _playlistDetailTracks = [];

    private readonly ObservableCollection<QuickPickViewModel> _homeQuickPicks = [];
    private readonly ObservableCollection<MixCardViewModel> _homeMadeForYou = [];
    private readonly ObservableCollection<AlbumCardViewModel> _homeAlbums = [];
    private readonly ObservableCollection<ArtistCardViewModel> _homeTopArtists = [];
    private readonly ObservableCollection<AlbumCardViewModel> _albums = [];
    private readonly ObservableCollection<AlbumCardViewModel> _searchAlbums = [];
    private readonly ObservableCollection<AlbumCardViewModel> _artistDetailAlbums = [];
    private readonly ObservableCollection<ArtistCardViewModel> _artists = [];
    private readonly ObservableCollection<ArtistCardViewModel> _searchArtists = [];
    private readonly ObservableCollection<ArtistCardViewModel> _artistSimilar = [];
    private readonly ObservableCollection<SearchMixedRowViewModel> _searchMixed = [];
    private readonly ObservableCollection<PlaylistRowItem> _playlists = [];
    private readonly ObservableCollection<LibraryItemViewModel> _libraryItems = [];
    private readonly ObservableCollection<QueueItemViewModel> _queueItems = [];
    private readonly ObservableCollection<QueueItemViewModel> _recentQueueItems = [];
    private readonly ObservableCollection<LyricLineViewModel> _lyricLines = [];
    private readonly ObservableCollection<ImportJobViewModel> _importJobs = [];

    private readonly List<TrackDto> _recentPlayedTracks = [];
    private readonly Dictionary<string, ExternalTrackMeta> _externalTracksById = new(StringComparer.Ordinal);
    private readonly Dictionary<string, ArtistDetailCacheStub> _externalArtistsById = new(StringComparer.Ordinal);
    private readonly Style? _defaultLyricContainerStyle;
    private readonly Style? _staticLyricContainerStyle;

    private sealed record ExternalTrackMeta(string Provider, string ExternalId, bool IsPreview, string? CoverUrl, bool InLibrary, string? LocalTrackId);
    private sealed record ArtistDetailCacheStub(string Provider, string ExternalId, string Name, string? ImageUrl);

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

        ThemeBrushes.SetThemeRoot(RootGrid);
        ThemeBrushes.RegisterProbe("AccentTextFillColorPrimaryBrush", ProbeAccentText);
        ThemeBrushes.RegisterProbe("AccentFillColorDefaultBrush", ProbeAccentFill);
        ThemeBrushes.RegisterProbe("TextFillColorPrimaryBrush", ProbeTextPrimary);
        ThemeBrushes.RegisterProbe("TextFillColorSecondaryBrush", ProbeTextSecondary);
        ThemeBrushes.RegisterProbe("TextFillColorTertiaryBrush", ProbeTextTertiary);
        ThemeBrushes.RegisterProbe("CardBackgroundFillColorDefaultBrush", ProbeCardBg);
        ThemeBrushes.RegisterProbe("ControlFillColorDefaultBrush", ProbeControlBg);
        ThemeBrushes.RegisterProbe("ControlStrokeColorDefaultBrush", ProbeControlStroke);
        ThemeBrushes.RegisterProbe("SystemFillColorCriticalBrush", ProbeCriticalText);
        ThemeBrushes.RegisterProbe("SolidBackgroundFillColorBaseBrush", ProbeSolidBg);
        ThemeBrushes.RegisterProbe("LayerFillColorDefaultBrush", ProbeLayerBg);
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
        _trayOpenHandler = () => DispatcherQueue.TryEnqueue(RestoreFromExternalActivation);
        _trayPlayPauseHandler = () => DispatcherQueue.TryEnqueue(() => _player.TogglePlayPause());
        _trayNextHandler = () => DispatcherQueue.TryEnqueue(async () => await _player.NextAsync());
        _trayPrevHandler = () => DispatcherQueue.TryEnqueue(async () => await _player.PreviousAsync());
        _trayExitHandler = () => DispatcherQueue.TryEnqueue(ExitApplication);
        _tray.OpenRequested += _trayOpenHandler;
        _tray.PlayPauseRequested += _trayPlayPauseHandler;
        _tray.NextRequested += _trayNextHandler;
        _tray.PreviousRequested += _trayPrevHandler;
        _tray.ExitRequested += _trayExitHandler;

        ExtendsContentIntoTitleBar = true;
        _interop.AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        RootGrid.SizeChanged += OnRootGridSizeChanged;
        AppTitleBar.SizeChanged += OnAppTitleBarSizeChanged;
        TopLeftNavGroup.SizeChanged += OnAppTitleBarSizeChanged;
        TopRightActionsGroup.SizeChanged += OnAppTitleBarSizeChanged;
        PlayerBar.SizeChanged += OnPlayerBarSizeChanged;
        FullscreenOverlay.SizeChanged += OnFullscreenOverlaySizeChanged;
        MainShellGrid.SizeChanged += OnMainShellSizeChanged;
        HomeQuickPicksGrid.SizeChanged += OnHomeQuickPicksSizeChanged;
        HomeQuickPicksGrid.Loaded += OnHomeQuickPicksLoaded;
        RightNpCoverBorder.SizeChanged += OnRightNpCoverBorderSizeChanged;
        GlobalSearchBox.GotFocus += OnSearchBoxGotFocus;
        GlobalSearchBox.LostFocus += OnSearchBoxLostFocus;
        RootGrid.Loaded += OnRootLoaded;
        RootGrid.ActualThemeChanged += OnRootActualThemeChanged;

        RegisterPropCallback(OfflinePill, UIElement.VisibilityProperty, () => UpdateTitleBarMetrics());
        RegisterPropCallback(TopAdminBtn, UIElement.VisibilityProperty, () => UpdateTitleBarMetrics());
        RegisterPropCallback(AuthOverlay, UIElement.VisibilityProperty, UpdateTitleBarDragRegion);
        RegisterPropCallback(MiniPlayerOverlay, UIElement.VisibilityProperty, UpdateTitleBarDragRegion);
        RegisterPropCallback(FullscreenOverlay, UIElement.VisibilityProperty, UpdateTitleBarDragRegion);
        RegisterPropCallback(FsBgStopTop, GradientStop.ColorProperty, SyncFsFadeMask);
        RegisterPropCallback(FsBgStopBottom, GradientStop.ColorProperty, SyncFsFadeMask);

        ApplyBackdropPreference();
        ApplyTheme(_settings.Data.Theme, allowRerender: false);
        if (!_settings.Data.ShowRightPanelOnStartup)
        {
            _settings.Data.RightPanelMode = "none";
        }
        if (_settings.Data.ForceOfflineMode)
        {
            _isOffline = true;
            OfflinePill.Visibility = Visibility.Visible;
        }
        UpdateTitleBarDragRegion();
        SyncFsFadeMask();

        _defaultLyricContainerStyle = FsLyricsListView.ItemContainerStyle;
        if (Application.Current.Resources.TryGetValue("StaticLyricItemStyle", out var styleObj) && styleObj is Style s)
        {
            _staticLyricContainerStyle = s;
        }

        _progressTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        _progressTimer.Tick += OnProgressTick;

        _searchDebounceTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(220) };
        _searchDebounceTimer.Tick += OnSearchDebounceTick;

        _playlistReorderTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(350) };
        _playlistReorderTimer.Tick += OnPlaylistReorderTick;

        _fsIdleTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2.5) };
        _fsIdleTimer.Tick += OnFsIdleTick;

        _volumeSaveTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(400) };
        _volumeSaveTimer.Tick += OnVolumeSaveTick;

        _sleepTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _sleepTimer.Tick += OnSleepTimerTick;

        _importPollTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2.5) };
        _importPollTimer.Tick += OnImportPollTick;

        BindCollections();
        RegisterTrackTables();
        AttachCarouselNavigation();
        PopulateSelectors();
        BuildSleepTimerMenu();
        ApplyLocalization();
        ApplyDisplayPreferences();
        ApplyLibraryLayout();
        ApplyRightPanelLayout();
        UpdatePlayerBarLayout();

        _lastNonZeroVolume = _settings.Data.LastNonZeroVolume;
        _isUpdatingVolume = true;
        VolumeSlider.Value = _settings.Data.Volume * 100.0;
        FsVolumeSlider.Value = _settings.Data.Volume * 100.0;
        UpdateVolumeIcons(_settings.Data.Volume);
        _isUpdatingVolume = false;

        _player.RestoreState(_settings.Data);
        _ = _player.SetAudioDeviceAsync(_settings.Data.AudioDeviceId);
        UpdateShuffleAndRepeatUI();
        UpdateAutoplayUI();

        AttachInputHandlers();

        _trackChangedHandler = (_, track) => DispatcherQueue.TryEnqueue(() => OnPlayerTrackChanged(track));
        _isPlayingChangedHandler = (_, playing) => DispatcherQueue.TryEnqueue(() => OnIsPlayingChanged(playing));
        _queueChangedHandler = (_, _) => DispatcherQueue.TryEnqueue(RefreshQueueUI);
        _playbackErrorHandler = (_, msg) => DispatcherQueue.TryEnqueue(() => ShowStatus(msg, InfoBarSeverity.Error));
        _sessionExpiredHandler = (_, _) => DispatcherQueue.TryEnqueue(HandleSessionExpired);
        _autoplayNeededHandler = (_, _) => DispatcherQueue.TryEnqueue(() => _ = FetchAndAppendAutoplayAsync());
        _sleepEndOfTrackHandler = (_, _) => DispatcherQueue.TryEnqueue(() =>
        {
            _sleepEndOfTrack = false;
            UpdateSleepBadge();
            ShowStatus(Loc.Get("SleepTimer") + " — paused.", InfoBarSeverity.Informational);
        });
        _syncOpDroppedHandler = (_, args) => DispatcherQueue.TryEnqueue(() =>
            ShowStatus($"Sync dropped {args.OpType}: {args.Message}", InfoBarSeverity.Warning));

        _player.TrackChanged += _trackChangedHandler;
        _player.IsPlayingChanged += _isPlayingChangedHandler;
        _player.QueueChanged += _queueChangedHandler;
        _player.PlaybackError += _playbackErrorHandler;
        _player.AutoplayNeeded += _autoplayNeededHandler;
        _player.SleepEndOfTrackTriggered += _sleepEndOfTrackHandler;
        _tokens.SessionExpired += _sessionExpiredHandler;
        _sync.OperationDropped += _syncOpDroppedHandler;

        _playlistDetailTracks.CollectionChanged += OnPlaylistDetailTracksChanged;
        _queueItems.CollectionChanged += OnQueueItemsCollectionChanged;
        Closed += OnWindowClosed;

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

    private void AttachInputHandlers()
    {
        _seekPressedHandler = (s, e) =>
        {
            if (e.GetCurrentPoint((UIElement)s).Properties.IsLeftButtonPressed) _seekingSlider = SeekSlider;
        };
        _seekReleasedHandler = (_, _) => CommitSeekFromSlider(SeekSlider, isFs: false);
        _seekCanceledHandler = (_, _) => CancelSeekFromSlider(SeekSlider, isFs: false);
        SeekSlider.AddHandler(UIElement.PointerPressedEvent, _seekPressedHandler, handledEventsToo: true);
        SeekSlider.AddHandler(UIElement.PointerReleasedEvent, _seekReleasedHandler, handledEventsToo: true);
        SeekSlider.AddHandler(UIElement.PointerCanceledEvent, _seekCanceledHandler, handledEventsToo: true);
        SeekSlider.ValueChanged += OnSeekSliderValueChanged;

        _fsSeekPressedHandler = (s, e) =>
        {
            if (e.GetCurrentPoint((UIElement)s).Properties.IsLeftButtonPressed) _seekingSlider = FsSeekSlider;
        };
        _fsSeekReleasedHandler = (_, _) => CommitSeekFromSlider(FsSeekSlider, isFs: true);
        _fsSeekCanceledHandler = (_, _) => CancelSeekFromSlider(FsSeekSlider, isFs: true);
        FsSeekSlider.AddHandler(UIElement.PointerPressedEvent, _fsSeekPressedHandler, handledEventsToo: true);
        FsSeekSlider.AddHandler(UIElement.PointerReleasedEvent, _fsSeekReleasedHandler, handledEventsToo: true);
        FsSeekSlider.AddHandler(UIElement.PointerCanceledEvent, _fsSeekCanceledHandler, handledEventsToo: true);
        FsSeekSlider.ValueChanged += OnFsSeekSliderValueChanged;

        _lyricsWheelHandler = (_, _) => _manualScrollUntil = DateTimeOffset.UtcNow.AddSeconds(4);
        FsLyricsListView.AddHandler(UIElement.PointerWheelChangedEvent, _lyricsWheelHandler, handledEventsToo: true);

        // Do NOT pass handledEventsToo: true here so focused VolumeSlider doesn't double-step on mouse wheel.
        _barVolumeWheelHandler = (s, e) => OnVolumePointerWheelChanged(s, e, isFs: false);
        _fsVolumeWheelHandler = (s, e) => OnVolumePointerWheelChanged(s, e, isFs: true);
        BarVolumePanel.AddHandler(UIElement.PointerWheelChangedEvent, _barVolumeWheelHandler, handledEventsToo: false);
        FsVolumePanel.AddHandler(UIElement.PointerWheelChangedEvent, _fsVolumeWheelHandler, handledEventsToo: false);

        VolumeSlider.ValueChanged += OnVolumeChanged;
        FsVolumeSlider.ValueChanged += OnVolumeChanged;
        RootGrid.PreviewKeyDown += OnRootPreviewKeyDown;
    }

    private void BindCollections()
    {
        HomeQuickPicksGrid.ItemsSource = _homeQuickPicks;
        HomeMadeForYouGrid.ItemsSource = _homeMadeForYou;
        HomeAlbumsGrid.ItemsSource = _homeAlbums;
        HomeBecauseTracksList.ItemsSource = _homeBecauseTracks;
        HomeTracksList.ItemsSource = _homeTracks;
        HomeDiscoverTracksList.ItemsSource = _homeDiscoverTracks;
        HomeTopArtistsGrid.ItemsSource = _homeTopArtists;

        DiscoverTracksList.ItemsSource = _discoverTracks;
        TracksListView.ItemsSource = _tracks;
        SearchArtistsGrid.ItemsSource = _searchArtists;
        SearchAlbumsGrid.ItemsSource = _searchAlbums;
        SearchMixedList.ItemsSource = _searchMixed;
        SearchTracksList.ItemsSource = _searchTracks;
        SearchOnlineTracksList.ItemsSource = _searchOnlineTracks;
        AlbumsGridView.ItemsSource = _albums;
        AlbumDetailTracksList.ItemsSource = _albumDetailTracks;
        ArtistsGridView.ItemsSource = _artists;
        ArtistDetailTracksList.ItemsSource = _artistDetailTracks;
        ArtistDetailAlbumsGrid.ItemsSource = _artistDetailAlbums;
        ArtistSimilarGrid.ItemsSource = _artistSimilar;
        PlaylistsListView.ItemsSource = _playlists;
        PlaylistDetailTracksList.ItemsSource = _playlistDetailTracks;
        LibraryListView.ItemsSource = _libraryItems;
        QueueListView.ItemsSource = _queueItems;
        RecentPlayedListView.ItemsSource = _recentQueueItems;
        FsLyricsListView.ItemsSource = _lyricLines;
        SideLyricsListView.ItemsSource = _lyricLines;
        ImportJobsList.ItemsSource = _importJobs;

        TracksListView.Loaded += OnTracksListViewLoaded;
        AlbumsGridView.Loaded += OnAlbumsGridViewLoaded;
        ArtistsGridView.Loaded += OnArtistsGridViewLoaded;
    }

    private void OnTracksListViewLoaded(object sender, RoutedEventArgs e) =>
        TryAttachScrollHook(TracksListView, async () =>
        {
            if (_activeNav is "library" or "liked" && _tracksNextCursor is not null && !_tracksLoadMoreFailed)
            {
                await LoadMoreTracksAsync();
            }
        });

    private void OnAlbumsGridViewLoaded(object sender, RoutedEventArgs e) =>
        TryAttachScrollHook(AlbumsGridView, async () =>
        {
            if (_activeNav == "albums" && _albumsNextCursor is not null && !_albumsLoadMoreFailed)
            {
                await LoadMoreAlbumsAsync();
            }
        });

    private void OnArtistsGridViewLoaded(object sender, RoutedEventArgs e) =>
        TryAttachScrollHook(ArtistsGridView, async () =>
        {
            if (_activeNav == "artists" && _artistsNextCursor is not null && !_artistsLoadMoreFailed)
            {
                await LoadMoreArtistsAsync();
            }
        });

    private void TryAttachScrollHook(DependencyObject root, Func<Task> onNearBottom)
    {
        if (_attachedScrollControls.Contains(root)) return;
        var sv = FindDescendant<ScrollViewer>(root);
        if (sv is null) return;
        _attachedScrollControls.Add(root);
        EventHandler<ScrollViewerViewChangedEventArgs> handler = async (_, _) =>
        {
            if (_cleanedUp) return;
            if (sv.ScrollableHeight > 0 && sv.VerticalOffset >= sv.ScrollableHeight - 280)
            {
                await onNearBottom();
            }
        };
        sv.ViewChanged += handler;
        _scrollViewHandlers.Add((sv, handler));
    }

    private void PopulateSelectors()
    {
        FsTranslateLangBox.Items.Clear();
        for (var i = 0; i < TranslateLanguages.Length; i++)
        {
            var (code, label) = TranslateLanguages[i];
            FsTranslateLangBox.Items.Add(new ComboBoxItem { Content = label, Tag = code });
            if (string.Equals(code, _settings.Data.TranslateTargetLang, StringComparison.OrdinalIgnoreCase))
            {
                FsTranslateLangBox.SelectedIndex = i;
            }
        }
        if (FsTranslateLangBox.SelectedIndex < 0)
        {
            FsTranslateLangBox.SelectedIndex = 0;
            _settings.Data.TranslateTargetLang = TranslateLanguages[0].Code;
        }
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
            TrackSortBox.SelectedIndex = _settings.Data.TrackSort switch { "added" => 1, "recent" => 2, _ => 0 };

            AlbumSortBox.Items.Clear();
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortTitle"), Tag = "title" });
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortYearDesc"), Tag = "year_desc" });
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortYearAsc"), Tag = "year_asc" });
            AlbumSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortArtist"), Tag = "artist" });
            AlbumSortBox.SelectedIndex = _settings.Data.AlbumSort switch { "year_desc" => 1, "year_asc" => 2, "artist" => 3, _ => 0 };

            PlaylistSortBox.Items.Clear();
            PlaylistSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortRecent"), Tag = "custom" });
            PlaylistSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortTitle"), Tag = "title" });
            PlaylistSortBox.Items.Add(new ComboBoxItem { Content = Loc.Get("SortArtist"), Tag = "artist" });
            PlaylistSortBox.SelectedIndex = 0;
        }
        finally
        {
            _suppressSortEvents = false;
        }
    }

    private void ApplyLocalization()
    {
        GlobalSearchBox.PlaceholderText = Loc.Get("SearchPlaceholder");
        LibraryPanelTitle.Text = Loc.Get("NavYourLibrary");
        LibraryCreateBtnText.Text = Loc.Get("NewPlaylist");
        LibraryFilterBox.PlaceholderText = Loc.Get("FilterLibraryPlaceholder");
        LibFilterAllBtn.Content = Loc.Get("FilterAll");
        LibFilterPlaylistsBtn.Content = Loc.Get("NavPlaylists");
        LibFilterArtistsBtn.Content = Loc.Get("NavArtists");
        LibFilterAlbumsBtn.Content = Loc.Get("NavAlbums");
        LibFilterDownloadsBtn.Content = Loc.Get("NavDownloads");

        HomeFilterAllBtn.Content = Loc.Get("FilterAll");
        HomeFilterMusicBtn.Content = Loc.Get("FilterMusic");
        HomeFilterDiscoverBtn.Content = Loc.Get("FilterDiscoverOnline");
        HomeMadeForYouEyebrow.Text = Loc.Get("MadeForYouEyebrow");
        HomeMadeForYouTitle.Text = Loc.Get("MixesTitle");
        HomeAlbumsTitle.Text = Loc.Get("JumpBackIn");
        HomeSeeAllAlbumsBtn.Content = Loc.Get("SeeAll");
        HomeTracksTitle.Text = Loc.Get("RecommendedForToday");
        HomeSeeAllTracksBtn.Content = Loc.Get("SeeAll");
        HomeDiscoverTitle.Text = Loc.Get("DiscoverOnlineShelf");
        HomeSeeAllDiscoverBtn.Content = Loc.Get("SeeAll");
        HomeTopArtistsTitle.Text = Loc.Get("TopArtists");
        HomeSeeAllArtistsBtn.Content = Loc.Get("SeeAll");

        DiscoverTitleText.Text = Loc.Get("DiscoverHubTitle");
        DiscoverSubtitleText.Text = Loc.Get("DiscoverHubSubtitle");
        DiscoverTrendingHeader.Text = Loc.Get("TrendingOnline");
        DiscoverEmptyText.Text = Loc.Get("EmptyDiscover");

        LikedHeroEyebrow.Text = Loc.Get("CollectionEyebrow");
        LikedHeroTitle.Text = Loc.Get("NavLiked");
        LikedHeroSubtitle.Text = Loc.Get("LikedSubtitle");
        TracksColTitle.Text = Loc.Get("ColTitle");
        TracksColAlbum.Text = Loc.Get("ColAlbum");
        TracksColPlays.Text = Loc.Get("ColPlays");
        HomeTracksColTitle.Text = Loc.Get("ColTitle");
        HomeTracksColAlbum.Text = Loc.Get("ColAlbum");
        HomeTracksColPlays.Text = Loc.Get("ColPlays");
        DiscoverColTitle.Text = Loc.Get("ColTitle");
        DiscoverColAlbum.Text = Loc.Get("ColAlbum");
        DiscoverColPlays.Text = Loc.Get("ColPlays");
        SearchColTitle.Text = Loc.Get("ColTitle");
        SearchColAlbum.Text = Loc.Get("ColAlbum");
        SearchColPlays.Text = Loc.Get("ColPlays");
        SearchOnlineColTitle.Text = Loc.Get("ColTitle");
        SearchOnlineColAlbum.Text = Loc.Get("ColAlbum");
        SearchOnlineColPlays.Text = Loc.Get("ColPlays");
        AlbumColTitle.Text = Loc.Get("ColTitle");
        AlbumColPlays.Text = Loc.Get("ColPlays");
        ArtistColTitle.Text = Loc.Get("ColTitle");
        ArtistColAlbum.Text = Loc.Get("ColAlbum");
        ArtistColPlays.Text = Loc.Get("ColPlays");
        PlaylistColTitle.Text = Loc.Get("ColTitle");
        PlaylistColAlbum.Text = Loc.Get("ColAlbum");
        PlaylistColPlays.Text = Loc.Get("ColPlays");
        ToolTipService.SetToolTip(BarMoreControlsBtn, Loc.Get("MoreControls"));
        ToolTipService.SetToolTip(ShuffleLikedBtn, Loc.Get("Shuffle"));
        DownloadsPlayAllBtn.Content = Loc.Get("PlayAll");
        DownloadsUnpinAllBtn.Content = Loc.Get("UnpinAll");
        TracksLoadMoreBtn.Content = Loc.Get("LoadMore");
        AlbumsLoadMoreBtn.Content = Loc.Get("LoadMore");
        ArtistsLoadMoreBtn.Content = Loc.Get("LoadMore");

        SearchPageTitle.Text = Loc.Get("NavSearch");
        SearchChipAll.Content = Loc.Get("FilterAll");
        SearchChipSongs.Content = Loc.Get("FilterSongs");
        SearchChipArtists.Content = Loc.Get("NavArtists");
        SearchChipAlbums.Content = Loc.Get("NavAlbums");
        SearchChipPlaylists.Content = Loc.Get("NavPlaylists");
        SearchChipOnline.Content = Loc.Get("FilterOnline");
        SearchTopResultEyebrow.Text = Loc.Get("TopResult");
        SearchArtistsHeader.Text = Loc.Get("NavArtists");
        SearchAlbumsHeader.Text = Loc.Get("NavAlbums");
        SearchPlaylistsHeader.Text = Loc.Get("NavPlaylists");
        SearchTracksHeader.Text = Loc.Get("TracksHeader");
        SearchOnlineHeader.Text = Loc.Get("DiscoverOnlineNotInLibrary");
        if (string.IsNullOrEmpty(_pendingSearchQuery))
        {
            SearchSubtitle.Text = Loc.Get("SearchSubtitlePrompt");
            SearchEmptyText.Text = Loc.Get("SearchPrompt");
        }

        AlbumsPageTitle.Text = Loc.Get("NavAlbums");
        AlbumsPageSubtitle.Text = Loc.Get("AlbumsSubtitle");
        ArtistsPageTitle.Text = Loc.Get("NavArtists");
        ArtistsPageSubtitle.Text = Loc.Get("ArtistsSubtitle");
        ArtistTracksHeader.Text = Loc.Get("PopularTracks");
        ArtistAlbumsHeader.Text = Loc.Get("Discography");
        ArtistDiscAllBtn.Content = Loc.Get("FilterPopularReleases");
        ArtistDiscAlbumsBtn.Content = Loc.Get("NavAlbums");
        ArtistDiscSinglesBtn.Content = Loc.Get("FilterSingles");
        ArtistSimilarHeader.Text = Loc.Get("FansAlsoLike");
        ArtistRadioBtn.Content = Loc.Get("StartArtistRadio");
        ArtistBioHeader.Text = Loc.Get("About");
        ArtistBioTranslateBtn.Content = _showingTranslatedArtistBio ? Loc.Get("ShowOriginal") : Loc.Get("Translate");
        ArtistShowMoreTracksBtn.Content = _artistTracksExpanded ? Loc.Get("ShowLess") : Loc.Get("ShowMore");

        PlaylistsPageTitle.Text = Loc.Get("NavPlaylists");
        PlaylistsPageSubtitle.Text = Loc.Get("PlaylistsSubtitle");
        PlaylistDetailType.Text = Loc.Get("PlaylistEyebrow");
        PlaylistFilterBox.PlaceholderText = Loc.Get("FilterInPlaylistPlaceholder");
        NewPlaylistBtn.Content = Loc.Get("NewPlaylistFull");
        BackToAlbumsBtn.Content = Loc.Get("BackToAlbums");
        BackToArtistsBtn.Content = Loc.Get("BackToArtists");
        BackToPlaylistsBtn.Content = Loc.Get("BackToPlaylists");
        DownloadAlbumBtn.Content = Loc.Get("SaveOffline");
        DownloadPlaylistBtn.Content = Loc.Get("SaveOffline");
        EditPlaylistBtn.Content = Loc.Get("Edit");
        DeletePlaylistDetailBtn.Content = Loc.Get("Delete");

        QueueTabBtn.Content = Loc.Get("Queue");
        RecentTabBtn.Content = Loc.Get("RecentlyPlayed");
        QueueSectionLabel.Text = Loc.Get("NextInQueue");
        ClearQueueBtn.Content = Loc.Get("ClearQueue");
        QueueEmptyText.Text = Loc.Get("EmptyQueue");
        RightAboutArtistHeader.Text = Loc.Get("AboutArtist");
        RightAboutArtistOpenBtn.Content = Loc.Get("GoToArtist");
        RightNextQueueHeader.Text = Loc.Get("NextInQueue");
        RightOpenQueueLink.Content = Loc.Get("OpenQueue");
        RightLyricsTitle.Text = Loc.Get("Lyrics");
        SideLyricsEmptyText.Text = Loc.Get("NoLyrics");
        FsLyricsEmptyText.Text = Loc.Get("NoLyrics");
        FsTranslateButton.Content = _showLyricsTranslation ? Loc.Get("HideTranslation") : Loc.Get("Translate");
        FsRomanizeButton.Content = _showLyricsRomanization ? Loc.Get("HideRomanization") : Loc.Get("Romanize");

        ImportJobsHeader.Text = Loc.Get("ImportJobs");
        ImportJobsEmptyText.Text = Loc.Get("NoImportJobs");
        OfflinePillText.Text = Loc.Get("Offline");
        MenuStatsItem.Text = Loc.Get("NavStats");
        MenuSettingsItem.Text = Loc.Get("SettingsTitle");
        MenuAdminItem.Text = Loc.Get("NavAdmin");
        MenuWebAdminItem.Text = Loc.Get("OpenWebAdmin");
        MenuSignOutItem.Text = Loc.Get("SignOut");

        AuthTitleText.Text = Loc.Get("AuthTitle");
        AuthSubtitleText.Text = Loc.Get("AuthSubtitle");
        ServerUrlBox.Header = Loc.Get("ServerUrl");
        UsernameBox.Header = Loc.Get("Username");
        PasswordBox.Header = Loc.Get("Password");
        InviteCodeBox.Header = Loc.Get("InviteCode");
        InviteCodeBox.PlaceholderText = Loc.Get("InviteCodePlaceholder");
        AuthSubmitButton.Content = Loc.Get(_isRegisterMode ? "CreateAccount" : "SignIn");
        AuthModeToggleButton.Content = Loc.Get(_isRegisterMode ? "AuthSwitchToLogin" : "AuthSwitchToRegister");

        ToolTipService.SetToolTip(NavBackBtn, Loc.Get("Back"));
        ToolTipService.SetToolTip(NavForwardBtn, Loc.Get("Forward"));
        ToolTipService.SetToolTip(TopHomeBtn, Loc.Get("NavHome"));
        ToolTipService.SetToolTip(TopDiscoverBtn, Loc.Get("DiscoverHubTitle"));
        ToolTipService.SetToolTip(ImportJobsBtn, Loc.Get("ImportJobs"));
        ToolTipService.SetToolTip(TopAdminBtn, Loc.Get("NavAdmin"));
        ToolTipService.SetToolTip(TopStatsBtn, Loc.Get("NavStats"));
        ToolTipService.SetToolTip(BarCoverBtn, Loc.Get("ShowRightPanel"));
        ToolTipService.SetToolTip(BarLikeButton, Loc.Get("Like"));
        ToolTipService.SetToolTip(BarShuffleBtn, $"{Loc.Get("Shuffle")} (Ctrl+S)");
        ToolTipService.SetToolTip(BarPrevBtn, $"{Loc.Get("Previous")} (Ctrl+←)");
        ToolTipService.SetToolTip(PlayPauseButton, $"{Loc.Get("PlayPause")} (Space)");
        ToolTipService.SetToolTip(BarNextBtn, $"{Loc.Get("Next")} (Ctrl+→)");
        ToolTipService.SetToolTip(BarRepeatBtn, $"{Loc.Get("Repeat")} (Ctrl+R)");
        ToolTipService.SetToolTip(NpToggleBtn, Loc.Get("NowPlaying"));
        ToolTipService.SetToolTip(LyricsToggleBtn, Loc.Get("Lyrics"));
        ToolTipService.SetToolTip(QueueToggleBtn, Loc.Get("Queue"));
        ToolTipService.SetToolTip(AutoplayToggleBtn, Loc.Get("AutoplayTooltip"));
        ToolTipService.SetToolTip(SleepTimerBtn, Loc.Get("SleepTimer"));
        ToolTipService.SetToolTip(DevicePickerBtn, Loc.Get("ConnectDevice"));
        ToolTipService.SetToolTip(BarMuteBtn, $"{Loc.Get("Mute")} (M)");
        ToolTipService.SetToolTip(MiniPlayerBtn, Loc.Get("MiniPlayer"));
        ToolTipService.SetToolTip(MiniExpandBtn, Loc.Get("ExitMiniPlayer"));
        ToolTipService.SetToolTip(FullscreenBtn, Loc.Get("FullscreenPlayer"));
        ToolTipService.SetToolTip(FsCloseBtn, Loc.Get("CloseEsc"));
        ToolTipService.SetToolTip(RightPeekOpenBtn, Loc.Get("ShowRightPanel"));

        if (_player.CurrentTrack is null)
        {
            NowPlayingTitle.Text = Loc.Get("NothingPlaying");
            NowPlayingArtist.Text = Loc.Get("SelectTrack");
            RightNpTitle.Text = Loc.Get("NothingPlaying");
            RightNpArtist.Text = Loc.Get("SelectTrack");
            MiniTitleText.Text = Loc.Get("NothingPlaying");
            MiniArtistText.Text = Loc.Get("SelectTrack");
        }

        RefreshRowLocalization();
        BuildSleepTimerMenu();
        RebuildSortBoxes();
        RebuildLibrarySidebar();
    }

    private void RefreshRowLocalization()
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.RefreshThemeBrushes();
        }
        foreach (var item in _queueItems) item.RefreshThemeBrushes();
        foreach (var item in _recentQueueItems) item.RefreshThemeBrushes();
        foreach (var a in _homeAlbums) a.RefreshLocalization();
        foreach (var a in _albums) a.RefreshLocalization();
        foreach (var a in _searchAlbums) a.RefreshLocalization();
        foreach (var a in _artistDetailAlbums) a.RefreshLocalization();
        foreach (var ar in _homeTopArtists) ar.RefreshLocalization();
        foreach (var ar in _artists) ar.RefreshLocalization();
        foreach (var ar in _searchArtists) ar.RefreshLocalization();
        foreach (var ar in _artistSimilar) ar.RefreshLocalization();
        foreach (var p in _playlists) p.RefreshLocalization();
    }

    public void RestoreFromExternalActivation()
    {
        _interop.ShowAndFocus();
        if (_tokens.CurrentSession is not null) _progressTimer.Start();
    }

    private void OnAppWindowClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        if (!_isMiniPlayer) _interop.SaveBounds(_settings.Data);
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
            try { _sync.QueuePlaylistReplaceTracks(_pendingReorderPlaylistId, pendingIds); } catch { }
            _pendingReorderPlaylistId = null;
            _pendingReorderTrackIds = null;
        }
    }

    private void ExitApplication()
    {
        _isExiting = true;
        if (!_isMiniPlayer) _interop.SaveBounds(_settings.Data);
        _player.SaveState(_settings.Data);
        _settings.Save();
        Close();
    }

    private void OnRootLoaded(object sender, RoutedEventArgs e)
    {
        if (RootGrid.XamlRoot is not null && !ReferenceEquals(_trackedXamlRoot, RootGrid.XamlRoot))
        {
            if (_trackedXamlRoot is not null) _trackedXamlRoot.Changed -= OnXamlRootChanged;
            _trackedXamlRoot = RootGrid.XamlRoot;
            _trackedXamlRoot.Changed += OnXamlRootChanged;
        }
        UpdateTitleBarMetrics();
        UpdateTitleBarColors();
        UpdateTitleBarDragRegion();
        RefreshAllThemeVisuals(allowRerender: false);
        UpdateFsCoverSize();
        UpdateFullscreenResponsiveMargins();
        UpdateQuickPicksLayout();
        UpdatePlayerBarLayout();
        ApplyResponsiveShell();
        RefreshAllTrackTables();
        if (!_didApplyStartupMinimize && _settings.Data.StartMinimized && _tokens.CurrentSession is not null)
        {
            _didApplyStartupMinimize = true;
            if (_settings.Data.MinimizeToTrayOnClose)
            {
                _progressTimer.Stop();
                _interop.HideToTray();
            }
            else if (_interop.AppWindow.Presenter is OverlappedPresenter op)
            {
                op.Minimize();
            }
        }
    }

    private void OnRootActualThemeChanged(FrameworkElement sender, object args)
    {
        UpdateTitleBarColors();
        RefreshAllThemeVisuals(allowRerender: !_suppressThemeRerender);
    }

    private void ApplyTheme(string? preference, bool allowRerender = true)
    {
        var normalized = (preference ?? "system").Trim().ToLowerInvariant();
        var target = normalized switch
        {
            "light" => ElementTheme.Light,
            "dark" => ElementTheme.Dark,
            _ => ElementTheme.Default,
        };
        var previousActual = RootGrid.ActualTheme;
        _suppressThemeRerender = !allowRerender;
        try
        {
            RootGrid.RequestedTheme = target;
        }
        finally
        {
            _suppressThemeRerender = false;
        }

        // If ActualTheme changed, WinUI raises ActualThemeChanged which refreshes everything.
        // If only RequestedTheme mode changed (e.g., system -> dark on a dark OS), still sync titlebar cleanly.
        if (RootGrid.ActualTheme == previousActual)
        {
            UpdateTitleBarColors();
            RefreshAllThemeVisuals(allowRerender: false);
        }
    }

    private void UpdateTitleBarColors()
    {
        if (!AppWindowTitleBar.IsCustomizationSupported()) return;
        var titleBar = _interop.AppWindow.TitleBar;
        var isLight = ThemeBrushes.IsLightTheme;

        titleBar.ButtonBackgroundColor = Microsoft.UI.Colors.Transparent;
        titleBar.ButtonInactiveBackgroundColor = Microsoft.UI.Colors.Transparent;

        if (isLight)
        {
            titleBar.ButtonForegroundColor = global::Windows.UI.Color.FromArgb(255, 24, 24, 24);
            titleBar.ButtonInactiveForegroundColor = global::Windows.UI.Color.FromArgb(140, 24, 24, 24);
            titleBar.ButtonHoverBackgroundColor = global::Windows.UI.Color.FromArgb(18, 0, 0, 0);
            titleBar.ButtonHoverForegroundColor = Microsoft.UI.Colors.Black;
            titleBar.ButtonPressedBackgroundColor = global::Windows.UI.Color.FromArgb(30, 0, 0, 0);
            titleBar.ButtonPressedForegroundColor = Microsoft.UI.Colors.Black;
        }
        else
        {
            titleBar.ButtonForegroundColor = global::Windows.UI.Color.FromArgb(255, 242, 242, 242);
            titleBar.ButtonInactiveForegroundColor = global::Windows.UI.Color.FromArgb(140, 242, 242, 242);
            titleBar.ButtonHoverBackgroundColor = global::Windows.UI.Color.FromArgb(22, 255, 255, 255);
            titleBar.ButtonHoverForegroundColor = Microsoft.UI.Colors.White;
            titleBar.ButtonPressedBackgroundColor = global::Windows.UI.Color.FromArgb(36, 255, 255, 255);
            titleBar.ButtonPressedForegroundColor = Microsoft.UI.Colors.White;
        }
    }

    private void SetCenterAmbientColor(global::Windows.UI.Color color)
    {
        _centerAmbientBase = color;
        ApplyCenterAmbientGradient();
    }

    private void ApplyCenterAmbientGradient()
    {
        var alpha = ThemeBrushes.IsLightTheme ? (byte)0x24 : (byte)0x40;
        CenterBgStopTop.Color = global::Windows.UI.Color.FromArgb(alpha, _centerAmbientBase.R, _centerAmbientBase.G, _centerAmbientBase.B);
        CenterBgStopBottom.Color = global::Windows.UI.Color.FromArgb(0, _centerAmbientBase.R, _centerAmbientBase.G, _centerAmbientBase.B);
    }

    private void RefreshAllThemeVisuals(bool allowRerender)
    {
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.RefreshThemeBrushes();
        }
        foreach (var item in _queueItems) item.RefreshThemeBrushes();
        foreach (var item in _recentQueueItems) item.RefreshThemeBrushes();
        foreach (var item in _libraryItems) item.RefreshThemeBrushes();
        foreach (var job in _importJobs) job.RefreshThemeBrushes();

        TopHomeIcon.Foreground = _activeNav == "home" ? ThemeBrushes.TextPrimary : ThemeBrushes.TextSecondary;
        if (_activeNav == "home")
        {
            SetCenterAmbientColor(ThemeBrushes.AccentColor);
        }
        else
        {
            ApplyCenterAmbientGradient();
        }

        UpdateSearchPillBorder();
        UpdateShuffleAndRepeatUI();
        UpdateAutoplayUI();
        UpdateSleepBadge();
        UpdateRightPanelToggleButtons();
        ApplyRightPanelLayout();
        UpdateCurrentLikeIcons(_player.CurrentTrack?.IsLiked == true);
        RefreshQueueTabColors();

        if (!allowRerender) return;
        switch (_activeNav)
        {
            case "settings":
                _ = RenderSettingsAsync();
                break;
            case "stats":
                _ = LoadStatsAsync();
                break;
            case "admin":
                _ = LoadAdminAsync();
                break;
        }
    }

    private void OnSearchBoxGotFocus(object sender, RoutedEventArgs e) => UpdateSearchPillBorder();
    private void OnSearchBoxLostFocus(object sender, RoutedEventArgs e) => UpdateSearchPillBorder();

    private void UpdateSearchPillBorder()
    {
        var focused = GlobalSearchBox.FocusState != FocusState.Unfocused;
        SearchPillBorder.BorderBrush = focused ? ThemeBrushes.AccentFill : ThemeBrushes.ControlStroke;
    }

    private void OnXamlRootChanged(XamlRoot sender, XamlRootChangedEventArgs args) => UpdateTitleBarMetrics();
    private void OnRootGridSizeChanged(object sender, SizeChangedEventArgs e)
    {
        UpdateTitleBarMetrics();
        UpdatePlayerBarLayout();
    }
    private void OnAppTitleBarSizeChanged(object sender, SizeChangedEventArgs e) => UpdateTitleBarMetrics();
    private void OnPlayerBarSizeChanged(object sender, SizeChangedEventArgs e) => UpdatePlayerBarLayout();
    private void OnFullscreenOverlaySizeChanged(object sender, SizeChangedEventArgs e)
    {
        UpdateFsCoverSize();
        UpdateFullscreenResponsiveMargins();
        UpdateTitleBarMetrics();
        SyncFsFadeMask();
    }
    private void OnMainShellSizeChanged(object sender, SizeChangedEventArgs e) => ApplyResponsiveShell();
    private void OnHomeQuickPicksLoaded(object sender, RoutedEventArgs e) => UpdateQuickPicksLayout();
    private void OnHomeQuickPicksSizeChanged(object sender, SizeChangedEventArgs e) => UpdateQuickPicksLayout();
    private void OnRightNpCoverBorderSizeChanged(object sender, SizeChangedEventArgs e)
    {
        if (e.NewSize.Width > 0 && Math.Abs(RightNpCoverBorder.Height - e.NewSize.Width) > 0.5)
        {
            RightNpCoverBorder.Height = Math.Max(120, e.NewSize.Width);
        }
    }

    private void RegisterPropCallback(DependencyObject obj, DependencyProperty prop, Action callback)
    {
        var token = obj.RegisterPropertyChangedCallback(prop, (_, _) => callback());
        _propCallbacks.Add((obj, prop, token));
    }

    private void ApplyBackdropPreference()
    {
        var pref = (_settings.Data.Backdrop ?? "mica_alt").Trim().ToLowerInvariant();
        try
        {
            SystemBackdrop = pref switch
            {
                "acrylic" when DesktopAcrylicController.IsSupported() => new DesktopAcrylicBackdrop(),
                "mica" when MicaController.IsSupported() => new MicaBackdrop { Kind = MicaKind.Base },
                _ when MicaController.IsSupported() => new MicaBackdrop { Kind = MicaKind.BaseAlt },
                _ when DesktopAcrylicController.IsSupported() => new DesktopAcrylicBackdrop(),
                _ => SystemBackdrop,
            };
        }
        catch
        {
            // Keep existing backdrop if host OS rejects the transition.
        }
    }

    private void ApplyDisplayPreferences()
    {
        // Library compact mode
        var compactRow = _settings.Data.LibraryCompactMode;
        foreach (var item in _libraryItems)
        {
            item.IsCompactRow = compactRow;
        }
        ApplyLibraryLayout();

        // Audio quality badges
        TrackRowViewModel.GlobalShowQualityBadges = _settings.Data.ShowAudioQualityBadges;
        foreach (var col in AllTrackCollections())
        {
            foreach (var row in col) row.RefreshQualityVisibility();
        }
        RefreshCurrentQualityBadges();
        UpdateRightNpBadgeVisibility();

        // Fullscreen lyrics font scale (default 30px / 38 line height)
        var (fsSize, fsLineHeight) = (_settings.Data.LyricsFontScale ?? "normal").Trim().ToLowerInvariant() switch
        {
            "compact" => (24.0, 32.0),
            "large" => (36.0, 46.0),
            _ => (30.0, 38.0),
        };
        LyricLineViewModel.GlobalFullscreenFontSize = fsSize;
        LyricLineViewModel.GlobalFullscreenLineHeight = fsLineHeight;
        foreach (var line in _lyricLines) line.RefreshFontScale();

        // Online discovery visibility
        var onlineOn = _settings.Data.EnableOnlineDiscovery;
        var discVis = onlineOn ? Visibility.Visible : Visibility.Collapsed;
        TopDiscoverBtn.Visibility = discVis;
        SearchDiscoverDivider.Visibility = discVis;
        HomeFilterDiscoverBtn.Visibility = discVis;
        SearchChipOnline.Visibility = discVis;
        if (!onlineOn)
        {
            if (_settings.Data.HomeFilter == "discover")
            {
                _settings.Data.HomeFilter = "all";
                ApplyHomeFilterPills();
            }
            if (_searchActiveChip == "online")
            {
                _searchActiveChip = "all";
                ApplySearchChipVisibility();
            }
            if (_activeNav == "discover")
            {
                _ = NavigateAsync(new NavRoute("home"));
            }
        }
        ApplyHomeSectionVisibility();
        ApplySearchChipVisibility();
        UpdateTitleBarMetrics();
    }

    private void SetForceOfflineMode(bool offline)
    {
        _settings.Data.ForceOfflineMode = offline;
        if (offline)
        {
            SetOfflineState(true);
        }
        else
        {
            _isOffline = false;
            OfflinePill.Visibility = Visibility.Collapsed;
            StatusBanner.IsOpen = false;
        }
        UpdateTitleBarMetrics();
    }

    private void UpdateTitleBarDragRegion()
    {
        try
        {
            if (AuthOverlay.Visibility == Visibility.Visible)
            {
                SetTitleBar(AuthTitleBarDragArea);
            }
            else if (_isMiniPlayer || MiniPlayerOverlay.Visibility == Visibility.Visible)
            {
                SetTitleBar(MiniDragArea);
            }
            else if (FullscreenOverlay.Visibility == Visibility.Visible)
            {
                SetTitleBar(FsTitleBarDragArea);
            }
            else
            {
                SetTitleBar(TitleBarDragArea);
            }
            DispatcherQueue.TryEnqueue(UpdateTitleBarMetrics);
        }
        catch
        {
            // Ignore during window teardown.
        }
    }

    private void UpdateFullscreenResponsiveMargins()
    {
        var w = FullscreenOverlay.ActualWidth;
        if (w <= 0) return;
        if (w < 1120)
        {
            FsMainGrid.Margin = new Thickness(28, 36, 28, 28);
            FsMainGrid.ColumnSpacing = 28;
            FsLyricsColumnGrid.Margin = new Thickness(0, 52, 0, 0);
        }
        else
        {
            FsMainGrid.Margin = new Thickness(56, 44, 56, 44);
            FsMainGrid.ColumnSpacing = 48;
            FsLyricsColumnGrid.Margin = new Thickness(0, 32, 0, 0);
        }
    }

    private void SyncFsFadeMask()
    {
        var top = FsBgStopTop.Color;
        var bottom = FsBgStopBottom.Color;
        FsFadeTopStop0.Color = global::Windows.UI.Color.FromArgb(255, top.R, top.G, top.B);
        FsFadeTopStop1.Color = global::Windows.UI.Color.FromArgb(0, top.R, top.G, top.B);
        FsFadeBottomStop0.Color = global::Windows.UI.Color.FromArgb(0, bottom.R, bottom.G, bottom.B);
        FsFadeBottomStop1.Color = global::Windows.UI.Color.FromArgb(255, bottom.R, bottom.G, bottom.B);
    }

    private void UpdateQuickPicksLayout()
    {
        if (HomeQuickPicksGrid.ItemsPanelRoot is not ItemsWrapGrid wrap) return;
        var w = HomeQuickPicksGrid.ActualWidth;
        if (w <= 0) return;
        var logicalCw = Math.Max(0, w - 8);
        // Require >= 840px so 960×600 (~772px center) renders crisp 2x4 tiles without mid-word wrapping.
        var cols = logicalCw >= 840 ? 4 : logicalCw >= 360 ? 2 : 1;
        wrap.MaximumRowsOrColumns = cols;
        wrap.ItemHeight = 72; // 64px tile + 8px bottom margin (zero artwork crop).
        wrap.ItemWidth = Math.Max(140, Math.Floor((w - 1) / cols));
    }

    private void UpdateTitleBarMetrics()
    {
        if (_isUpdatingTitleBarMetrics) return;
        _isUpdatingTitleBarMetrics = true;
        try
        {
            var scale = RootGrid.XamlRoot?.RasterizationScale ?? 1.0;
            if (scale <= 0) scale = 1.0;
            var titleBar = _interop.AppWindow.TitleBar;
            var leftInsetDip = titleBar.LeftInset > 0 ? titleBar.LeftInset / scale : 0.0;
            // WinUI 3 may report RightInset == 0 right after SetTitleBar/unmaximize/resize; keep >=144 DIPs when windowed.
            var rightInsetDip = _interop.IsFullScreen
                ? 0.0
                : (titleBar.RightInset > 0 ? Math.Max(144.0, titleBar.RightInset / scale) : 144.0);
            var leftPad = Math.Max(12.0, leftInsetDip + 8.0);
            var rightPad = _interop.IsFullScreen ? 12.0 : Math.Max(154.0, rightInsetDip + 10.0);

            AppTitleBar.Padding = new Thickness(leftPad, 0, rightPad, 0);
            AuthTitleBarDragArea.Margin = new Thickness(0, 0, rightPad + 8, 0);
            if (_interop.IsFullScreen)
            {
                FsTopRightControls.Margin = new Thickness(0, 16, 20, 0);
                FsTitleBarDragArea.Margin = new Thickness(0, 0, 128, 0);
            }
            else
            {
                FsTopRightControls.Margin = new Thickness(0, 8, rightPad + 4, 0);
                FsTitleBarDragArea.Margin = new Thickness(0, 0, rightPad + 104, 0);
            }

            // Always measure against RootGrid so a stale pixel spacer can never pin AppTitleBar wider than the window.
            var totalW = RootGrid.ActualWidth > 0 ? RootGrid.ActualWidth : AppTitleBar.ActualWidth;
            if (totalW <= 0) return;

            var homeSize = totalW < 1060 ? 40.0 : 44.0;
            if (Math.Abs(TopHomeBtn.Width - homeSize) > 0.5)
            {
                TopHomeBtn.Width = homeSize;
                TopHomeBtn.Height = homeSize;
                TopHomeBtn.CornerRadius = new CornerRadius(homeSize / 2.0);
            }

            var leftUsed = TopLeftNavGroup.ActualWidth > 0 ? TopLeftNavGroup.ActualWidth : 106.0;
            var rightUsed = TopRightActionsGroup.ActualWidth > 0
                ? TopRightActionsGroup.ActualWidth
                : (OfflinePill.Visibility == Visibility.Visible ? 220.0 : 156.0);

            const double colSpacing = 8.0;
            const double minDrag = 64.0;
            const double homeGap = 8.0;
            var homeUsed = homeSize + homeGap;
            // 5 columns => 4 inter-column gaps of 8px each.
            var availForCenter = totalW - leftPad - rightPad - leftUsed - rightUsed - (4 * colSpacing);
            var targetPillW = Math.Clamp(availForCenter - homeUsed - minDrag, 140, 474);
            if (Math.Abs(SearchPillBorder.Width - targetPillW) > 0.5)
            {
                SearchPillBorder.Width = targetPillW;
            }

            var centerW = homeUsed + targetPillW;
            var desiredLeftX = (totalW - centerW) / 2.0;
            var minLeftX = leftPad + leftUsed + (2 * colSpacing);
            var maxLeftX = totalW - rightPad - rightUsed - (2 * colSpacing) - minDrag - centerW;
            var freeSlack = Math.Max(0.0, maxLeftX - minLeftX);
            double spacerPx;
            if (desiredLeftX >= minLeftX && desiredLeftX <= maxLeftX)
            {
                spacerPx = Math.Round(desiredLeftX - minLeftX);
            }
            else
            {
                spacerPx = Math.Round(Math.Clamp(desiredLeftX - minLeftX, 0.0, freeSlack));
            }
            if (!TopBarLeftSpacer.Width.IsAbsolute || Math.Abs(TopBarLeftSpacer.Width.Value - spacerPx) > 0.5)
            {
                TopBarLeftSpacer.Width = new GridLength(spacerPx, GridUnitType.Pixel);
            }
        }
        finally
        {
            _isUpdatingTitleBarMetrics = false;
        }
    }

    private void UpdatePlayerBarLayout()
    {
        var w = PlayerBar.ActualWidth;
        if (w <= 0) return;

        var fold = w < 1160;
        var secondaryVis = fold ? Visibility.Collapsed : Visibility.Visible;
        AutoplayToggleSlot.Visibility = secondaryVis;
        SleepTimerBtn.Visibility = secondaryVis;
        DevicePickerBtn.Visibility = secondaryVis;
        BarMoreControlsBtn.Visibility = fold ? Visibility.Visible : Visibility.Collapsed;

        var volW = w < 1020 ? 60.0 : w < 1160 ? 64.0 : w < 1280 ? 72.0 : 88.0;
        if (Math.Abs(VolumeSlider.Width - volW) > 0.5)
        {
            VolumeSlider.Width = volW;
        }
    }

    private async void OnBarMoreControlsClick(object sender, RoutedEventArgs e)
    {
        BarMoreControlsFlyout.Items.Clear();
        var autoplayItem = new ToggleMenuFlyoutItem
        {
            Text = Loc.Get("AutoplayTooltip"),
            IsChecked = _settings.Data.AutoplayEnabled,
        };
        autoplayItem.Click += (_, _) => OnToggleAutoplayClick(this, new RoutedEventArgs());
        BarMoreControlsFlyout.Items.Add(autoplayItem);

        var sleepSub = new MenuFlyoutSubItem { Text = Loc.Get("SleepTimer"), Icon = new FontIcon { Glyph = "\uEC92" } };
        PopulateSleepTimerItems(sleepSub.Items);
        BarMoreControlsFlyout.Items.Add(sleepSub);

        var devicesSub = new MenuFlyoutSubItem { Text = Loc.Get("ConnectDevice"), Icon = new FontIcon { Glyph = "\uE958" } };
        BarMoreControlsFlyout.Items.Add(devicesSub);
        try
        {
            var devices = await _player.GetAudioOutputDevicesAsync();
            var selected = _settings.Data.AudioDeviceId ?? string.Empty;
            foreach (var d in devices)
            {
                var item = new RadioMenuFlyoutItem
                {
                    Text = d.Name,
                    IsChecked = (d.Id ?? string.Empty) == selected,
                    GroupName = "BarMoreAudioDevices",
                };
                var captured = d.Id;
                item.Click += async (_, _) =>
                {
                    _settings.Data.AudioDeviceId = captured;
                    _settings.Save();
                    await _player.SetAudioDeviceAsync(captured);
                };
                devicesSub.Items.Add(item);
            }
        }
        catch { }
    }

    // ==================== TRACK TABLE SYNC ====================

    private void RegisterTrackTables()
    {
        AddTrackTable(TracksTableHeader, TracksListView, hideAlbum: false, hideCover: false);
        AddTrackTable(HomeTracksTableHeader, HomeTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(null, HomeBecauseTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(null, HomeDiscoverTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(DiscoverTracksTableHeader, DiscoverTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(SearchTracksTableHeader, SearchTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(SearchOnlineTableHeader, SearchOnlineTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(AlbumDetailTableHeader, AlbumDetailTracksList, hideAlbum: true, hideCover: true);
        AddTrackTable(ArtistTracksTableHeader, ArtistDetailTracksList, hideAlbum: false, hideCover: false);
        AddTrackTable(PlaylistTableHeader, PlaylistDetailTracksList, hideAlbum: false, hideCover: false);
    }

    private void AddTrackTable(Grid? header, ListView list, bool hideAlbum, bool hideCover)
    {
        var binding = new TrackTableBinding(header, list, hideAlbum, hideCover);
        _trackTables.Add(binding);
        _trackTableByList[list] = binding;
        list.SizeChanged += (_, _) => ApplyTrackTableLayout(binding);
        list.Loaded += (_, _) => ApplyTrackTableLayout(binding);
        if (header is not null) header.SizeChanged += (_, _) => ApplyTrackTableLayout(binding);
    }

    private void RefreshAllTrackTables()
    {
        foreach (var table in _trackTables) ApplyTrackTableLayout(table);
    }

    private void ApplyTrackTableLayout(TrackTableBinding table)
    {
        var tw = table.List.ActualWidth > 0 ? table.List.ActualWidth : (table.Header?.ActualWidth ?? 0);
        if (tw <= 0) tw = MainShellGrid.ActualWidth > 0 ? Math.Max(400, MainShellGrid.ActualWidth - 400) : 900;

        var showCover = !table.HideCover;
        var showAlbum = !table.HideAlbum && tw >= 600;
        var showPlays = tw >= 760;

        if (table.Header is { ColumnDefinitions.Count: >= 9 } hdr)
        {
            ApplyGridColumns(hdr, showCover, showAlbum, showPlays);
        }

        for (var i = 0; i < table.List.Items.Count; i++)
        {
            if (table.List.ContainerFromIndex(i) is ListViewItem lvi && lvi.ContentTemplateRoot is Grid row)
            {
                ApplyGridColumns(row, showCover, showAlbum, showPlays);
            }
        }
    }

    private void ApplyTrackRowLayoutForContainer(ListViewBase sender, DependencyObject container)
    {
        if (!_trackTableByList.TryGetValue(sender, out var table)) return;
        if (container is not ListViewItem lvi || lvi.ContentTemplateRoot is not Grid row) return;
        var tw = table.List.ActualWidth > 0 ? table.List.ActualWidth : (table.Header?.ActualWidth ?? 0);
        if (tw <= 0) tw = MainShellGrid.ActualWidth > 0 ? Math.Max(400, MainShellGrid.ActualWidth - 400) : 900;
        ApplyGridColumns(row, !table.HideCover, !table.HideAlbum && tw >= 600, tw >= 760);
    }

    private static void ApplyGridColumns(Grid grid, bool showCover, bool showAlbum, bool showPlays)
    {
        if (grid.ColumnDefinitions.Count < 9) return;
        grid.ColumnDefinitions[1].Width = showCover ? new GridLength(50) : new GridLength(0);
        grid.ColumnDefinitions[3].Width = showAlbum ? new GridLength(1.2, GridUnitType.Star) : new GridLength(0);
        grid.ColumnDefinitions[4].Width = showPlays ? new GridLength(108) : new GridLength(0);

        foreach (var child in grid.Children)
        {
            if (child is not FrameworkElement fe) continue;
            var col = Grid.GetColumn(fe);
            if (col == 1) fe.Visibility = showCover ? Visibility.Visible : Visibility.Collapsed;
            else if (col == 3) fe.Visibility = showAlbum ? Visibility.Visible : Visibility.Collapsed;
            else if (col == 4) fe.Visibility = showPlays ? Visibility.Visible : Visibility.Collapsed;
        }
    }

    // ==================== CAROUSEL CHEVRONS + SHIFT+WHEEL ====================

    private void AttachCarouselNavigation()
    {
        HookScrollViewerChevrons(LibraryFilterRow, LibFilterLeftBtn, LibFilterRightBtn);
        HookGridViewCarousel(HomeMadeForYouGrid, HomeMixesLeftBtn, HomeMixesRightBtn);
        HookGridViewCarousel(HomeAlbumsGrid, HomeAlbumsLeftBtn, HomeAlbumsRightBtn);
        HookGridViewCarousel(HomeTopArtistsGrid, HomeArtistsLeftBtn, HomeArtistsRightBtn);
        HookGridViewCarousel(SearchArtistsGrid, SearchArtistsLeftBtn, SearchArtistsRightBtn);
        HookGridViewCarousel(SearchAlbumsGrid, SearchAlbumsLeftBtn, SearchAlbumsRightBtn);
        HookGridViewCarousel(ArtistDetailAlbumsGrid, ArtistAlbumsLeftBtn, ArtistAlbumsRightBtn);
        HookGridViewCarousel(ArtistSimilarGrid, ArtistSimilarLeftBtn, ArtistSimilarRightBtn);
    }

    private void HookGridViewCarousel(GridView gv, Button leftBtn, Button rightBtn)
    {
        void TryHook()
        {
            var sv = FindDescendant<ScrollViewer>(gv);
            if (sv is not null) HookScrollViewerChevrons(sv, leftBtn, rightBtn);
        }
        gv.Loaded += (_, _) => TryHook();
        gv.SizeChanged += (_, _) =>
        {
            var sv = FindDescendant<ScrollViewer>(gv);
            if (sv is not null) UpdateChevronVisibility(sv, leftBtn, rightBtn);
        };
        if (gv.ItemsSource is System.Collections.Specialized.INotifyCollectionChanged ncc)
        {
            ncc.CollectionChanged += (_, _) => DispatcherQueue.TryEnqueue(() =>
            {
                var sv = FindDescendant<ScrollViewer>(gv);
                if (sv is not null)
                {
                    HookScrollViewerChevrons(sv, leftBtn, rightBtn);
                    UpdateChevronVisibility(sv, leftBtn, rightBtn);
                }
            });
        }
    }

    private void HookScrollViewerChevrons(ScrollViewer sv, Button leftBtn, Button rightBtn)
    {
        if (_attachedScrollControls.Contains(sv))
        {
            UpdateChevronVisibility(sv, leftBtn, rightBtn);
            return;
        }
        _attachedScrollControls.Add(sv);

        void Update() => UpdateChevronVisibility(sv, leftBtn, rightBtn);
        leftBtn.Click += (_, _) =>
        {
            var step = Math.Max(140, sv.ViewportWidth * 0.72);
            sv.ChangeView(Math.Max(0, sv.HorizontalOffset - step), null, null, disableAnimation: !_settings.Data.EnableAnimations);
        };
        rightBtn.Click += (_, _) =>
        {
            var step = Math.Max(140, sv.ViewportWidth * 0.72);
            sv.ChangeView(Math.Min(sv.ScrollableWidth, sv.HorizontalOffset + step), null, null, disableAnimation: !_settings.Data.EnableAnimations);
        };

        PointerEventHandler wheel = (_, e) =>
        {
            var shift = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Shift).HasFlag(CoreVirtualKeyStates.Down);
            if (!shift || sv.ScrollableWidth <= 0) return;
            var delta = e.GetCurrentPoint(sv).Properties.MouseWheelDelta;
            if (delta == 0) return;
            var next = Math.Clamp(sv.HorizontalOffset - delta, 0, sv.ScrollableWidth);
            sv.ChangeView(next, null, null, disableAnimation: true);
            e.Handled = true;
        };
        EventHandler<ScrollViewerViewChangedEventArgs> viewHandler = (_, _) => Update();
        SizeChangedEventHandler sizeHandler = (_, _) => Update();

        sv.AddHandler(UIElement.PointerWheelChangedEvent, wheel, handledEventsToo: true);
        sv.ViewChanged += viewHandler;
        sv.SizeChanged += sizeHandler;
        _carouselHooks.Add((sv, wheel, viewHandler, sizeHandler));
        Update();
    }

    private static void UpdateChevronVisibility(ScrollViewer sv, Button leftBtn, Button rightBtn)
    {
        leftBtn.Visibility = sv.HorizontalOffset > 2 ? Visibility.Visible : Visibility.Collapsed;
        rightBtn.Visibility = sv.ScrollableWidth > 2 && sv.HorizontalOffset < sv.ScrollableWidth - 2 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void OnWindowClosed(object sender, WindowEventArgs args) => CleanupResources();

    private void CleanupResources()
    {
        if (_cleanedUp) return;
        _cleanedUp = true;

        _progressTimer.Stop();
        _progressTimer.Tick -= OnProgressTick;
        _searchDebounceTimer.Stop();
        _searchDebounceTimer.Tick -= OnSearchDebounceTick;
        _playlistReorderTimer.Stop();
        _playlistReorderTimer.Tick -= OnPlaylistReorderTick;
        _fsIdleTimer.Stop();
        _fsIdleTimer.Tick -= OnFsIdleTick;
        _volumeSaveTimer.Stop();
        _volumeSaveTimer.Tick -= OnVolumeSaveTick;
        _sleepTimer.Stop();
        _sleepTimer.Tick -= OnSleepTimerTick;
        _importPollTimer.Stop();
        _importPollTimer.Tick -= OnImportPollTick;
        _scanPollTimer?.Stop();

        CancelAndDispose(ref _pinBatchCts);
        CancelAndDispose(ref _lyricsCts);
        CancelAndDispose(ref _artistCts);
        CancelAndDispose(ref _searchCts);
        CancelAndDispose(ref _coverLoadCts);

        if (_trackChangedHandler is not null) _player.TrackChanged -= _trackChangedHandler;
        if (_isPlayingChangedHandler is not null) _player.IsPlayingChanged -= _isPlayingChangedHandler;
        if (_queueChangedHandler is not null) _player.QueueChanged -= _queueChangedHandler;
        if (_playbackErrorHandler is not null) _player.PlaybackError -= _playbackErrorHandler;
        if (_autoplayNeededHandler is not null) _player.AutoplayNeeded -= _autoplayNeededHandler;
        if (_sleepEndOfTrackHandler is not null) _player.SleepEndOfTrackTriggered -= _sleepEndOfTrackHandler;
        if (_sessionExpiredHandler is not null) _tokens.SessionExpired -= _sessionExpiredHandler;
        if (_syncOpDroppedHandler is not null) _sync.OperationDropped -= _syncOpDroppedHandler;

        if (_seekPressedHandler is not null) SeekSlider.RemoveHandler(UIElement.PointerPressedEvent, _seekPressedHandler);
        if (_seekReleasedHandler is not null) SeekSlider.RemoveHandler(UIElement.PointerReleasedEvent, _seekReleasedHandler);
        if (_seekCanceledHandler is not null) SeekSlider.RemoveHandler(UIElement.PointerCanceledEvent, _seekCanceledHandler);
        SeekSlider.ValueChanged -= OnSeekSliderValueChanged;

        if (_fsSeekPressedHandler is not null) FsSeekSlider.RemoveHandler(UIElement.PointerPressedEvent, _fsSeekPressedHandler);
        if (_fsSeekReleasedHandler is not null) FsSeekSlider.RemoveHandler(UIElement.PointerReleasedEvent, _fsSeekReleasedHandler);
        if (_fsSeekCanceledHandler is not null) FsSeekSlider.RemoveHandler(UIElement.PointerCanceledEvent, _fsSeekCanceledHandler);
        FsSeekSlider.ValueChanged -= OnFsSeekSliderValueChanged;

        if (_lyricsWheelHandler is not null) FsLyricsListView.RemoveHandler(UIElement.PointerWheelChangedEvent, _lyricsWheelHandler);
        if (_barVolumeWheelHandler is not null) BarVolumePanel.RemoveHandler(UIElement.PointerWheelChangedEvent, _barVolumeWheelHandler);
        if (_fsVolumeWheelHandler is not null) FsVolumePanel.RemoveHandler(UIElement.PointerWheelChangedEvent, _fsVolumeWheelHandler);
        VolumeSlider.ValueChanged -= OnVolumeChanged;
        FsVolumeSlider.ValueChanged -= OnVolumeChanged;

        foreach (var (sv, h) in _scrollViewHandlers)
        {
            sv.ViewChanged -= h;
        }
        _scrollViewHandlers.Clear();

        TracksListView.Loaded -= OnTracksListViewLoaded;
        AlbumsGridView.Loaded -= OnAlbumsGridViewLoaded;
        ArtistsGridView.Loaded -= OnArtistsGridViewLoaded;

        if (_trackedXamlRoot is not null)
        {
            _trackedXamlRoot.Changed -= OnXamlRootChanged;
            _trackedXamlRoot = null;
        }

        foreach (var (sv, wheel, vh, sh) in _carouselHooks)
        {
            sv.RemoveHandler(UIElement.PointerWheelChangedEvent, wheel);
            sv.ViewChanged -= vh;
            sv.SizeChanged -= sh;
        }
        _carouselHooks.Clear();

        foreach (var (obj, prop, token) in _propCallbacks)
        {
            try { obj.UnregisterPropertyChangedCallback(prop, token); } catch { }
        }
        _propCallbacks.Clear();

        RootGrid.SizeChanged -= OnRootGridSizeChanged;
        AppTitleBar.SizeChanged -= OnAppTitleBarSizeChanged;
        TopLeftNavGroup.SizeChanged -= OnAppTitleBarSizeChanged;
        TopRightActionsGroup.SizeChanged -= OnAppTitleBarSizeChanged;
        PlayerBar.SizeChanged -= OnPlayerBarSizeChanged;
        FullscreenOverlay.SizeChanged -= OnFullscreenOverlaySizeChanged;
        MainShellGrid.SizeChanged -= OnMainShellSizeChanged;
        HomeQuickPicksGrid.SizeChanged -= OnHomeQuickPicksSizeChanged;
        HomeQuickPicksGrid.Loaded -= OnHomeQuickPicksLoaded;
        RightNpCoverBorder.SizeChanged -= OnRightNpCoverBorderSizeChanged;
        GlobalSearchBox.GotFocus -= OnSearchBoxGotFocus;
        GlobalSearchBox.LostFocus -= OnSearchBoxLostFocus;
        RootGrid.Loaded -= OnRootLoaded;
        RootGrid.ActualThemeChanged -= OnRootActualThemeChanged;
        RootGrid.PreviewKeyDown -= OnRootPreviewKeyDown;

        _playlistDetailTracks.CollectionChanged -= OnPlaylistDetailTracksChanged;
        _queueItems.CollectionChanged -= OnQueueItemsCollectionChanged;
        _interop.AppWindow.Closing -= OnAppWindowClosing;
        Closed -= OnWindowClosed;

        if (_trayOpenHandler is not null) _tray.OpenRequested -= _trayOpenHandler;
        if (_trayPlayPauseHandler is not null) _tray.PlayPauseRequested -= _trayPlayPauseHandler;
        if (_trayNextHandler is not null) _tray.NextRequested -= _trayNextHandler;
        if (_trayPrevHandler is not null) _tray.PreviousRequested -= _trayPrevHandler;
        if (_trayExitHandler is not null) _tray.ExitRequested -= _trayExitHandler;

        _artistInfoFetchLimiter.Dispose();
        _coverBatchLimiter.Dispose();
        _tray.Dispose();
        _interop.Dispose();
    }

    private static void CancelAndDispose(ref CancellationTokenSource? slot)
    {
        var old = Interlocked.Exchange(ref slot, null);
        if (old is null) return;
        try { old.Cancel(); } catch { }
        try { old.Dispose(); } catch { }
    }

    private static CancellationTokenSource ReplaceCts(ref CancellationTokenSource? slot)
    {
        var next = new CancellationTokenSource();
        var old = Interlocked.Exchange(ref slot, next);
        if (old is not null)
        {
            try { old.Cancel(); } catch { }
            // Defer dispose slightly or cancel safely; active async tasks catch OperationCanceledException.
            try { old.Dispose(); } catch { }
        }
        return next;
    }

    private async Task StartupSyncAndLoadAsync()
    {
        var syncTask = _sync.SyncNowAsync(includeCatalog: true);
        _ = LoadLibrarySidebarAsync();
        await NavigateAsync(new NavRoute("home"));
        var res = await syncTask;
        if (_tokens.CurrentSession is null) return;
        SetOfflineState(res.IsOffline);
        if (!res.IsOffline && res.Succeeded)
        {
            _ = LoadLibrarySidebarAsync();
            if (_activeNav == "home") await LoadHomeAsync();
        }
    }

    private void SetOfflineState(bool offline)
    {
        if (_settings.Data.ForceOfflineMode && !offline) return;
        _isOffline = offline;
        OfflinePill.Visibility = offline ? Visibility.Visible : Visibility.Collapsed;
        if (offline) ShowStatus(Loc.Get("OfflineBanner"), InfoBarSeverity.Warning);
        UpdateTitleBarMetrics();
    }

    private void OnRootPreviewKeyDown(object sender, KeyRoutedEventArgs e)
    {
        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(CoreVirtualKeyStates.Down);
        var alt = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Menu).HasFlag(CoreVirtualKeyStates.Down);
        var shift = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Shift).HasFlag(CoreVirtualKeyStates.Down);
        var focused = FocusManager.GetFocusedElement(RootGrid.XamlRoot);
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
            else if (_isMiniPlayer)
            {
                SetMiniPlayerMode(false);
                e.Handled = true;
            }
            else if (_rightPanelDrawerOpen)
            {
                _rightPanelDrawerOpen = false;
                ApplyRightPanelLayout();
                e.Handled = true;
            }
            else if (_settings.Data.RightPanelMode != "none")
            {
                SetRightPanelMode("none");
                e.Handled = true;
            }
            return;
        }

        if (e.Key == VirtualKey.F11)
        {
            if (shift)
            {
                SetWindowFullScreen(!_interop.IsFullScreen);
            }
            else if (_tokens.CurrentSession is not null && _player.CurrentTrack is not null)
            {
                ToggleFullscreenLyricsOverlay();
            }
            e.Handled = true;
            return;
        }

        if (_tokens.CurrentSession is null) return;

        if (ctrl && e.Key is VirtualKey.K or VirtualKey.F)
        {
            GlobalSearchBox.Focus(FocusState.Keyboard);
            GlobalSearchBox.SelectAll();
            e.Handled = true;
            return;
        }

        if (alt && e.Key == VirtualKey.Left)
        {
            NavigateHistoryBack();
            e.Handled = true;
            return;
        }

        if (alt && e.Key == VirtualKey.Right)
        {
            NavigateHistoryForward();
            e.Handled = true;
            return;
        }

        if (inTextInput) return;

        if (ctrl && e.Key == VirtualKey.Right) { _ = _player.NextAsync(); e.Handled = true; return; }
        if (ctrl && e.Key == VirtualKey.Left) { _ = _player.PreviousAsync(); e.Handled = true; return; }
        if (ctrl && e.Key == VirtualKey.Up) { AdjustVolumeBy(5); e.Handled = true; return; }
        if (ctrl && e.Key == VirtualKey.Down) { AdjustVolumeBy(-5); e.Handled = true; return; }
        if (ctrl && e.Key == VirtualKey.L) { OnToggleCurrentLikeClick(this, new RoutedEventArgs()); e.Handled = true; return; }
        if (ctrl && e.Key == VirtualKey.S) { OnToggleShuffleClick(this, new RoutedEventArgs()); e.Handled = true; return; }
        if (ctrl && e.Key == VirtualKey.R) { OnCycleRepeatClick(this, new RoutedEventArgs()); e.Handled = true; return; }

        if (e.Key == VirtualKey.Right && _player.CurrentTrack is not null)
        {
            _player.Seek(_player.Position + TimeSpan.FromSeconds(5));
            e.Handled = true;
            return;
        }
        if (e.Key == VirtualKey.Left && _player.CurrentTrack is not null)
        {
            _player.Seek(TimeSpan.FromSeconds(Math.Max(0, _player.Position.TotalSeconds - 5)));
            e.Handled = true;
            return;
        }

        var inInteractiveControl = focused is Microsoft.UI.Xaml.Controls.Primitives.ButtonBase
            or Microsoft.UI.Xaml.Controls.Primitives.SelectorItem
            or Slider
            or ToggleSwitch;
        if (e.Key == VirtualKey.Space && !inInteractiveControl)
        {
            _player.TogglePlayPause();
            e.Handled = true;
        }
        else if (e.Key == VirtualKey.M)
        {
            OnToggleMuteClick(this, new RoutedEventArgs());
            e.Handled = true;
        }
    }

    private void AdjustVolumeBy(double deltaPct)
    {
        VolumeSlider.Value = Math.Clamp(VolumeSlider.Value + deltaPct, 0.0, 100.0);
        ScheduleVolumeSave();
    }

    private void HandleSessionExpired()
    {
        SignOutAndClearAll();
    }

    private void SignOutAndClearAll()
    {
        _player.StopAndClear(suppressFlush: true);
        _cache.ClearMirror();
        try { _cache.ClearCoverCache(); } catch { }
        try { _cache.EvictAutoCache(0); } catch { }
        try
        {
            foreach (var id in _cache.GetPinnedTrackIds()) _cache.RemoveTrack(id);
        }
        catch { }
        ShowAuthView();
    }

    private void ShowAuthView()
    {
        Interlocked.Increment(ref _homeVersion);
        Interlocked.Increment(ref _discoverVersion);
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
        _volumeSaveTimer.Stop();
        _sleepTimer.Stop();
        _importPollTimer.Stop();
        _scanPollTimer?.Stop();

        CancelAndDispose(ref _pinBatchCts);
        CancelAndDispose(ref _lyricsCts);
        CancelAndDispose(ref _artistCts);
        CancelAndDispose(ref _searchCts);
        CancelAndDispose(ref _coverLoadCts);

        _navHistory.Clear();
        UpdateNavButtons();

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
        _suppressSearchBox = true;
        GlobalSearchBox.Text = string.Empty;
        _suppressSearchBox = false;
        SearchClearBtn.Visibility = Visibility.Collapsed;

        _homeQuickPicks.Clear();
        _homeMadeForYou.Clear();
        _homeAlbums.Clear();
        _homeBecauseTracks.Clear();
        _homeTracks.Clear();
        _homeDiscoverTracks.Clear();
        _homeTopArtists.Clear();
        _discoverTracks.Clear();
        _tracks.Clear();
        _searchTracks.Clear();
        _searchOnlineTracks.Clear();
        _searchMixed.Clear();
        _albumDetailTracks.Clear();
        _artistDetailTracks.Clear();
        _playlistDetailTracks.Clear();
        _albums.Clear();
        _searchAlbums.Clear();
        _artistDetailAlbums.Clear();
        _artists.Clear();
        _searchArtists.Clear();
        _artistSimilar.Clear();
        _playlists.Clear();
        _libraryItems.Clear();
        _queueItems.Clear();
        _recentQueueItems.Clear();
        _recentPlayedTracks.Clear();
        _lyricLines.Clear();
        _importJobs.Clear();
        _loadedTrackDtos.Clear();
        _loadedAlbumDtos.Clear();
        _loadedArtistDtos.Clear();
        _externalTracksById.Clear();
        _externalArtistsById.Clear();
        lock (_attemptedArtistInfoIds) _attemptedArtistInfoIds.Clear();

        _player.StopAndClear();
        _sleepRemaining = null;
        _sleepEndOfTrack = false;
        UpdateSleepBadge();
        if (_isMiniPlayer) SetMiniPlayerMode(false);
        FullscreenOverlay.Visibility = Visibility.Collapsed;
        if (_interop.IsFullScreen) SetWindowFullScreen(false);
        SetOfflineState(false);

        AuthOverlay.Visibility = Visibility.Visible;
        AppTitleBar.Visibility = Visibility.Collapsed;
        MainShellGrid.Visibility = Visibility.Collapsed;
        PlayerBar.Visibility = Visibility.Collapsed;
        TopAdminBtn.Visibility = Visibility.Collapsed;
        MenuAdminItem.Visibility = Visibility.Collapsed;
        MenuWebAdminItem.Visibility = Visibility.Collapsed;
        StatusBanner.IsOpen = false;
    }

    private void ShowMainShell()
    {
        var session = _tokens.CurrentSession;
        var isAdmin = string.Equals(session?.Role, "admin", StringComparison.OrdinalIgnoreCase);
        AuthOverlay.Visibility = Visibility.Collapsed;
        AppTitleBar.Visibility = Visibility.Visible;
        MainShellGrid.Visibility = Visibility.Visible;
        PlayerBar.Visibility = Visibility.Visible;
        var username = session?.Username ?? "User";
        MenuUserHeader.Text = $"{username} ({session?.Role ?? "member"})";
        ProfileInitialText.Text = string.IsNullOrEmpty(username) ? "M" : username[..1].ToUpperInvariant();
        TopAdminBtn.Visibility = isAdmin ? Visibility.Visible : Visibility.Collapsed;
        MenuAdminItem.Visibility = isAdmin ? Visibility.Visible : Visibility.Collapsed;
        MenuWebAdminItem.Visibility = isAdmin ? Visibility.Visible : Visibility.Collapsed;
        _progressTimer.Start();
    }

    private void OnAuthFieldKeyDown(object sender, KeyRoutedEventArgs e)
    {
        if (e.Key == VirtualKey.Enter && AuthSubmitButton.IsEnabled)
        {
            e.Handled = true;
            OnAuthSubmitClick(this, new RoutedEventArgs());
        }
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

    private async void OnProfileSignOutClick(object sender, RoutedEventArgs e)
    {
        _player.StopAndClear();
        try { await _api.LogoutAsync(); } catch { _tokens.Clear(); }
        SignOutAndClearAll();
    }

    private void OnOpenWebAdminFromMenuClick(object sender, RoutedEventArgs e) => OpenWebAdminInBrowser();

    private void OpenWebAdminInBrowser()
    {
        try
        {
            var url = new Uri(new Uri(_api.BaseUrl.TrimEnd('/') + "/"), "admin/");
            if (url.Scheme is "http" or "https")
            {
                _ = Launcher.LaunchUriAsync(url);
            }
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task<ContentDialogResult?> ShowDialogAsync(ContentDialog dialog)
    {
        if (_isDialogOpen) return null;
        _isDialogOpen = true;
        dialog.RequestedTheme = RootGrid.RequestedTheme;
        try { return await dialog.ShowAsync(); }
        catch { return null; }
        finally { _isDialogOpen = false; }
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
        yield return _homeBecauseTracks;
        yield return _homeDiscoverTracks;
        yield return _discoverTracks;
        yield return _tracks;
        yield return _searchTracks;
        yield return _searchOnlineTracks;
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

    private static Brush GetThemeBrush(string key) => ThemeBrushes.Get(key);
    private void ShowAuthError(string message) { AuthErrorBar.Message = message; AuthErrorBar.IsOpen = true; }
    private void ShowStatus(string message, InfoBarSeverity severity) { StatusBanner.Severity = severity; StatusBanner.Message = message; StatusBanner.IsOpen = true; }
}
