using Microsoft.UI.Xaml;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public partial class App : Application
{
    private SingleInstanceGuard? _singleInstance;
    private MainWindow? _window;
    private readonly string? _profile;

    public AppSettingsStore Settings { get; }
    public AuthTokenManager TokenManager { get; }
    public MwlApiClient ApiClient { get; }
    public OfflineCacheStore CacheStore { get; }
    public OfflineSyncService SyncService { get; }
    public CoverLoaderService CoverLoader { get; }
    public AudioPlayerService Player { get; }

    public App()
    {
        _profile = CredentialManagerTokenStore.NormalizeProfile(Environment.GetEnvironmentVariable("MWL_PROFILE"));
        var folderName = _profile is null ? "MWL" : $"MWL-{_profile}";
        var appDataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            folderName);
        Settings = new AppSettingsStore(appDataDir);
        Loc.Configure(Settings.Data.UiLanguage);

        InitializeComponent();

        var tokenStore = new CredentialManagerTokenStore(_profile);
        TokenManager = new AuthTokenManager(tokenStore);

        var initialUrl = TokenManager.BaseUrl ?? "http://127.0.0.1:3001";
        ApiClient = new MwlApiClient(initialUrl, TokenManager);

        CacheStore = new OfflineCacheStore(Path.Combine(appDataDir, "cache"));
        SyncService = new OfflineSyncService(ApiClient, CacheStore);
        CoverLoader = new CoverLoaderService(ApiClient, CacheStore)
        {
            MaxCoverCacheBytes = Settings.Data.MaxCoverCacheBytes,
        };
        Player = new AudioPlayerService(ApiClient, CacheStore, SyncService, Settings.Data.MaxAutoCacheBytes);
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        _singleInstance = new SingleInstanceGuard(() =>
        {
            _window?.DispatcherQueue.TryEnqueue(() => _window?.RestoreFromExternalActivation());
        }, _profile);

        if (!_singleInstance.IsPrimaryInstance)
        {
            _singleInstance.SignalPrimaryInstance();
            _singleInstance.Dispose();
            Environment.Exit(0);
            return;
        }

        _window = new MainWindow(Settings, TokenManager, ApiClient, CacheStore, SyncService, CoverLoader, Player);
        _window.Closed += (_, _) =>
        {
            Player.SaveState(Settings.Data);
            Settings.Save();
            Player.Dispose();
            CoverLoader.Dispose();
            SyncService.Dispose();
            ApiClient.Dispose();
            Mwl.Core.Lyrics.Romanizer.DisposeHttpClient();
            TokenManager.Dispose();
            CacheStore.Dispose();
            _singleInstance?.Dispose();
        };
        _window.Activate();
    }
}
