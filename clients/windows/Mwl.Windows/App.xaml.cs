using Microsoft.UI.Xaml;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public partial class App : Application
{
    private Window? _window;

    public AuthTokenManager TokenManager { get; }
    public MwlApiClient ApiClient { get; }
    public OfflineCacheStore CacheStore { get; }
    public AudioPlayerService Player { get; }

    public App()
    {
        InitializeComponent();

        var tokenStore = new CredentialManagerTokenStore();
        TokenManager = new AuthTokenManager(tokenStore);

        var initialUrl = TokenManager.BaseUrl ?? "http://127.0.0.1:3001";
        ApiClient = new MwlApiClient(initialUrl, TokenManager);

        var cacheDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "MWL",
            "cache");
        CacheStore = new OfflineCacheStore(cacheDir);
        Player = new AudioPlayerService(ApiClient, CacheStore);
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        _window = new MainWindow(TokenManager, ApiClient, CacheStore, Player);
        _window.Closed += (_, _) =>
        {
            Player.Dispose();
            ApiClient.Dispose();
            TokenManager.Dispose();
            CacheStore.Dispose();
        };
        _window.Activate();
    }
}
