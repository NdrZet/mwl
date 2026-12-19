using System.Collections.ObjectModel;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Core.Lyrics;
using Mwl.Core.Models;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed record TrackRowItem(
    TrackDto Track,
    string Id,
    string Title,
    string ArtistName,
    string AlbumTitle,
    string DurationDisplay,
    string LikeLabel,
    string OfflineLabel);

public sealed partial class MainWindow : Window
{
    private readonly AuthTokenManager _tokens;
    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly AudioPlayerService _player;
    private readonly DispatcherTimer _progressTimer;
    private readonly ObservableCollection<TrackRowItem> _trackItems = [];

    private List<TrackDto> _currentTracks = [];
    private string _activeTag = "tracks";
    private bool _isRegisterMode;
    private bool _isUserSeeking;

    public MainWindow(
        AuthTokenManager tokens,
        MwlApiClient api,
        OfflineCacheStore cache,
        AudioPlayerService player)
    {
        InitializeComponent();
        _tokens = tokens;
        _api = api;
        _cache = cache;
        _player = player;

        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);

        TracksListView.ItemsSource = _trackItems;
        SeekSlider.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((_, _) => _isUserSeeking = true), handledEventsToo: true);

        _player.TrackChanged += (_, track) => DispatcherQueue.TryEnqueue(() => UpdateNowPlaying(track));
        _player.IsPlayingChanged += (_, playing) => DispatcherQueue.TryEnqueue(() =>
        {
            PlayPauseButton.Content = playing ? "⏸" : "▶";
        });
        _player.PlaybackError += (_, message) => DispatcherQueue.TryEnqueue(() => ShowStatus(message, InfoBarSeverity.Error));
        _tokens.SessionExpired += (_, _) => DispatcherQueue.TryEnqueue(ShowAuthView);

        _progressTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        _progressTimer.Tick += OnProgressTick;

        Closed += (_, _) =>
        {
            _progressTimer.Stop();
            _progressTimer.Tick -= OnProgressTick;
        };

        if (_tokens.CurrentSession is not null)
        {
            ServerUrlBox.Text = _tokens.CurrentSession.ServerUrl.TrimEnd('/');
            _api.BaseUrl = _tokens.CurrentSession.ServerUrl;
            ShowMainView();
            _ = LoadTracksAsync(likedOnly: false);
        }
        else
        {
            ShowAuthView();
        }
    }

    private void ShowAuthView()
    {
        _progressTimer.Stop();
        _player.StopAndClear();
        AuthOverlay.Visibility = Visibility.Visible;
        NavView.Visibility = Visibility.Collapsed;
        PlayerBar.Visibility = Visibility.Collapsed;
    }

    private void ShowMainView()
    {
        AuthOverlay.Visibility = Visibility.Collapsed;
        NavView.Visibility = Visibility.Visible;
        PlayerBar.Visibility = Visibility.Visible;
        NavView.SelectedItem = NavView.MenuItems[0];
        _progressTimer.Start();
    }

    private void OnAuthModeToggleClick(object sender, RoutedEventArgs e)
    {
        _isRegisterMode = !_isRegisterMode;
        InviteCodeBox.Visibility = _isRegisterMode ? Visibility.Visible : Visibility.Collapsed;
        AuthSubmitButton.Content = _isRegisterMode ? "Create Account" : "Sign In";
        AuthModeToggleButton.Content = _isRegisterMode
            ? "Already have an account? Sign in"
            : "Have an invite code? Create account";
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
            ShowMainView();
            await LoadTracksAsync(likedOnly: false);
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
        if (args.IsSettingsSelected)
        {
            _activeTag = "settings";
            ShowSettingsView();
            return;
        }

        var tag = (args.SelectedItemContainer as NavigationViewItem)?.Tag?.ToString() ?? "tracks";
        _activeTag = tag;
        switch (tag)
        {
            case "tracks":
                await LoadTracksAsync(likedOnly: false);
                break;
            case "likes":
                await LoadTracksAsync(likedOnly: true);
                break;
            case "playlists":
                await LoadPlaylistsViewAsync();
                break;
            case "stats":
                await LoadStatsViewAsync();
                break;
        }
    }

    private async void OnRefreshClick(object sender, RoutedEventArgs e)
    {
        if (_activeTag == "likes") await LoadTracksAsync(likedOnly: true);
        else if (_activeTag == "playlists") await LoadPlaylistsViewAsync();
        else if (_activeTag == "stats") await LoadStatsViewAsync();
        else if (_activeTag == "settings") ShowSettingsView();
        else await LoadTracksAsync(likedOnly: false);
    }

    private async void OnSearchSubmitted(AutoSuggestBox sender, AutoSuggestBoxQuerySubmittedEventArgs args)
    {
        var query = args.QueryText.Trim();
        if (string.IsNullOrEmpty(query))
        {
            await LoadTracksAsync(likedOnly: _activeTag == "likes");
            return;
        }

        try
        {
            PageTitleText.Text = $"Search: {query}";
            TracksListView.Visibility = Visibility.Visible;
            SecondaryPanel.Visibility = Visibility.Collapsed;
            var res = await _api.SearchAsync(query, limit: 50);
            PopulateTracks(res.Tracks);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadTracksAsync(bool likedOnly)
    {
        PageTitleText.Text = likedOnly ? "Liked Tracks" : "Tracks";
        TracksListView.Visibility = Visibility.Visible;
        SecondaryPanel.Visibility = Visibility.Collapsed;
        try
        {
            var page = await _api.GetTracksAsync(limit: 200, likedOnly: likedOnly);
            PopulateTracks(page.Items);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void PopulateTracks(IReadOnlyList<TrackDto> tracks)
    {
        _currentTracks = tracks.ToList();
        _trackItems.Clear();
        foreach (var t in tracks)
        {
            var cached = _cache.GetValidTrack(t.Id, t.ContentEtag);
            _trackItems.Add(new TrackRowItem(
                t,
                t.Id,
                t.Title,
                t.ArtistName,
                t.AlbumTitle,
                FormatTime(TimeSpan.FromSeconds(Math.Max(0, t.DurationSec))),
                t.IsLiked ? "♥" : "♡",
                cached?.IsPinned == true ? "Saved" : "Save"));
        }
    }

    private async Task LoadPlaylistsViewAsync()
    {
        PageTitleText.Text = "Playlists";
        TracksListView.Visibility = Visibility.Collapsed;
        SecondaryPanel.Visibility = Visibility.Visible;
        SecondaryContent.Children.Clear();

        try
        {
            var playlists = await _api.GetPlaylistsAsync();
            if (playlists.Count == 0)
            {
                SecondaryContent.Children.Add(new TextBlock { Text = "No playlists yet.", Opacity = 0.7 });
                return;
            }
            foreach (var p in playlists)
            {
                SecondaryContent.Children.Add(new TextBlock
                {
                    Text = $"{p.Name} ({p.TrackCount} tracks)",
                    FontSize = 15,
                });
            }
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task LoadStatsViewAsync()
    {
        PageTitleText.Text = "Listening Stats";
        TracksListView.Visibility = Visibility.Collapsed;
        SecondaryPanel.Visibility = Visibility.Visible;
        SecondaryContent.Children.Clear();

        try
        {
            var stats = await _api.GetStatsAsync("30d");
            SecondaryContent.Children.Add(new TextBlock
            {
                Text = $"Last 30 days: {stats.PlayCount} plays · {Math.Round(stats.TotalListenedSec / 60)} min listened",
                FontSize = 16,
                FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            });
            foreach (var t in stats.TopTracks)
            {
                SecondaryContent.Children.Add(new TextBlock
                {
                    Text = $"{t.Title} — {t.ArtistName} ({t.PlayCount} plays)",
                });
            }
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void ShowSettingsView()
    {
        PageTitleText.Text = "Settings";
        TracksListView.Visibility = Visibility.Collapsed;
        SecondaryPanel.Visibility = Visibility.Visible;
        SecondaryContent.Children.Clear();

        var session = _tokens.CurrentSession;
        var cacheMb = Math.Round(_cache.GetTotalAutoCacheBytes() / (1024.0 * 1024.0), 1);

        SecondaryContent.Children.Add(new TextBlock
        {
            Text = $"Signed in as: {session?.Username ?? "Unknown"} ({session?.Role ?? "member"})",
            FontSize = 15,
        });
        SecondaryContent.Children.Add(new TextBlock
        {
            Text = $"Server: {session?.ServerUrl ?? _api.BaseUrl}",
            Opacity = 0.75,
        });
        SecondaryContent.Children.Add(new TextBlock
        {
            Text = $"Auto-cache usage: {cacheMb} MB",
            Opacity = 0.75,
        });

        var clearCacheBtn = new Button { Content = "Clear Auto-Cache" };
        clearCacheBtn.Click += (_, _) =>
        {
            _cache.EvictAutoCache(0);
            ShowStatus("Auto-cache cleared (pinned tracks kept).", InfoBarSeverity.Success);
            ShowSettingsView();
        };
        SecondaryContent.Children.Add(clearCacheBtn);

        var signOutBtn = new Button { Content = "Sign Out" };
        signOutBtn.Click += async (_, _) =>
        {
            await _api.LogoutAsync();
            ShowAuthView();
        };
        SecondaryContent.Children.Add(signOutBtn);
    }

    private async void OnTrackItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is TrackRowItem row)
        {
            await _player.PlayTrackAsync(row.Track, _currentTracks);
        }
    }

    private async void OnToggleLikeClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string trackId) return;
        var idx = _currentTracks.FindIndex(t => t.Id == trackId);
        if (idx < 0) return;

        var old = _currentTracks[idx];
        var nextLiked = !old.IsLiked;
        try
        {
            await _api.SetLikeAsync(trackId, nextLiked);
            _currentTracks[idx] = old with { IsLiked = nextLiked };
            PopulateTracks(_currentTracks);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnTogglePinClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string trackId) return;
        var track = _currentTracks.FirstOrDefault(t => t.Id == trackId);
        if (track is null) return;

        try
        {
            var cached = _cache.GetValidTrack(track.Id, track.ContentEtag);
            if (cached?.IsPinned == true)
            {
                _cache.SetPinned(track.Id, false);
                ShowStatus($"Unpinned \"{track.Title}\" from offline storage.", InfoBarSeverity.Informational);
            }
            else
            {
                await _cache.DownloadTrackAsync(
                    _api.HttpClient,
                    _api.GetStreamUri(track.Id),
                    track,
                    isPinned: true,
                    _player.MaxAutoCacheBytes);
                ShowStatus($"Saved \"{track.Title}\" for offline playback.", InfoBarSeverity.Success);
            }
            PopulateTracks(_currentTracks);
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OnShowLyricsClick(object sender, RoutedEventArgs e)
    {
        var track = _player.CurrentTrack;
        if (track is null) return;

        try
        {
            var res = await _api.GetLyricsAsync(track.Id);
            _cache.PutLyrics(track.Id, res.Content, res.IsSynced);
            var parsed = LrcParser.Parse(res.Content);
            var bodyText = parsed.Lines.Count > 0
                ? string.Join('\n', parsed.Lines.Select(l => l.Text))
                : "No lyrics available for this track.";

            var dialog = new ContentDialog
            {
                Title = $"{track.Title} — {track.ArtistName}",
                Content = new ScrollViewer
                {
                    MaxHeight = 460,
                    Content = new TextBlock { Text = bodyText, TextWrapping = TextWrapping.Wrap },
                },
                CloseButtonText = "Close",
                XamlRoot = Content.XamlRoot,
            };
            await dialog.ShowAsync();
        }
        catch (Exception ex)
        {
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private void OnPlayPauseClick(object sender, RoutedEventArgs e) => _player.TogglePlayPause();
    private async void OnNextClick(object sender, RoutedEventArgs e) => await _player.NextAsync();
    private async void OnPrevClick(object sender, RoutedEventArgs e) => await _player.PreviousAsync();

    private void OnSeekSliderReleased(object sender, PointerRoutedEventArgs e)
    {
        _isUserSeeking = false;
        _player.Seek(TimeSpan.FromSeconds(SeekSlider.Value));
    }

    private void OnVolumeChanged(object sender, Microsoft.UI.Xaml.Controls.Primitives.RangeBaseValueChangedEventArgs e)
    {
        if (_player is null) return;
        _player.Volume = e.NewValue / 100.0;
    }

    private void OnProgressTick(object? sender, object e)
    {
        if (_isUserSeeking || _player.CurrentTrack is null) return;
        var pos = _player.Position;
        var dur = _player.Duration;
        if (dur > TimeSpan.Zero && double.IsFinite(dur.TotalSeconds))
        {
            SeekSlider.Maximum = dur.TotalSeconds;
            SeekSlider.Value = Math.Clamp(pos.TotalSeconds, 0, dur.TotalSeconds);
            TotalTimeText.Text = FormatTime(dur);
        }
        CurrentTimeText.Text = FormatTime(pos);
    }

    private void UpdateNowPlaying(TrackDto? track)
    {
        if (track is null)
        {
            NowPlayingTitle.Text = "Nothing playing";
            NowPlayingArtist.Text = "Select a track";
            CurrentTimeText.Text = "0:00";
            TotalTimeText.Text = "0:00";
            SeekSlider.Value = 0;
            return;
        }
        NowPlayingTitle.Text = track.Title;
        NowPlayingArtist.Text = track.ArtistName;
    }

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

    private static string FormatTime(TimeSpan time)
    {
        if (time < TimeSpan.Zero || double.IsNaN(time.TotalSeconds) || double.IsInfinity(time.TotalSeconds))
            return "0:00";
        return time.TotalHours >= 1
            ? time.ToString(@"h\:mm\:ss")
            : time.ToString(@"m\:ss");
    }
}
