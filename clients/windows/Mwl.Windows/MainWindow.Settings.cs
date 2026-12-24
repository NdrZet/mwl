using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Mwl.Core.Media;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private long _statsRenderVersion;
    private long _settingsRenderVersion;

    private async Task LoadStatsAsync()
    {
        var version = Interlocked.Increment(ref _statsRenderVersion);
        StatsContent.Children.Clear();
        var range = _settings.Data.StatsRange is "7d" or "30d" or "all" ? _settings.Data.StatsRange : "30d";

        StatsContent.Children.Add(new TextBlock
        {
            Text = Loc.Get("StatsTitle"),
            Style = (Style)Application.Current.Resources["TitleTextBlockStyle"],
        });

        var filterBar = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        foreach (var (key, labelKey) in new[] { ("7d", "Stats7d"), ("30d", "Stats30d"), ("all", "StatsAll") })
        {
            var btn = new Button
            {
                Content = Loc.Get(labelKey),
                Style = key == range ? (Style)Application.Current.Resources["AccentButtonStyle"] : null,
            };
            var captured = key;
            btn.Click += async (_, _) =>
            {
                _settings.Data.StatsRange = captured;
                _settings.Save();
                await LoadStatsAsync();
            };
            filterBar.Children.Add(btn);
        }
        StatsContent.Children.Add(filterBar);

        try
        {
            var stats = await _api.GetStatsAsync(range);
            if (version != Interlocked.Read(ref _statsRenderVersion)) return;
            var rangeLabel = range switch
            {
                "7d" => Loc.Get("Stats7d"),
                "all" => Loc.Get("StatsAll"),
                _ => Loc.Get("Stats30d"),
            };

            StatsContent.Children.Add(MakeCard(new TextBlock
            {
                Text = $"{rangeLabel}: {stats.PlayCount} plays · {Math.Round(stats.TotalListenedSec / 60)} min listened",
                FontSize = 15,
                FontWeight = FontWeights.SemiBold,
                TextWrapping = TextWrapping.Wrap,
            }));

            if (stats.TopTracks.Count == 0 && stats.TopArtists.Count == 0)
            {
                StatsContent.Children.Add(new TextBlock
                {
                    Text = Loc.Get("EmptyStats"),
                    Foreground = GetThemeBrush("TextFillColorSecondaryBrush"),
                    Margin = new Thickness(0, 8, 0, 0),
                    TextWrapping = TextWrapping.Wrap,
                });
            }

            if (stats.TopTracks.Count > 0)
            {
                StatsContent.Children.Add(new TextBlock
                {
                    Text = Loc.Get("TopTracks"),
                    Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"],
                    Margin = new Thickness(0, 8, 0, 0),
                });
                foreach (var t in stats.TopTracks)
                {
                    var row = new Grid { ColumnSpacing = 12 };
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(42) });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                    var thumbImg = new Image { Stretch = Stretch.UniformToFill };
                    var thumbIcon = new FontIcon { Glyph = "\uE8D6", FontSize = 14, Foreground = GetThemeBrush("TextFillColorTertiaryBrush") };
                    var thumbGrid = new Grid();
                    thumbGrid.Children.Add(thumbIcon);
                    thumbGrid.Children.Add(thumbImg);
                    var thumbBorder = new Border
                    {
                        Width = 40,
                        Height = 40,
                        CornerRadius = new CornerRadius(6),
                        Background = GetThemeBrush("SubtleFillColorSecondaryBrush"),
                        Child = thumbGrid,
                    };
                    Grid.SetColumn(thumbBorder, 0);
                    row.Children.Add(thumbBorder);

                    var meta = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Spacing = 1 };
                    meta.Children.Add(new TextBlock { Text = t.Title, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis });
                    meta.Children.Add(new TextBlock { Text = t.ArtistName, FontSize = 12, Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextTrimming = TextTrimming.CharacterEllipsis });
                    Grid.SetColumn(meta, 1);
                    row.Children.Add(meta);

                    var countText = new TextBlock
                    {
                        Text = $"{t.PlayCount} {(t.PlayCount == 1 ? "play" : "plays")}",
                        VerticalAlignment = VerticalAlignment.Center,
                        Foreground = GetThemeBrush("TextFillColorSecondaryBrush"),
                        FontSize = 12.5,
                    };
                    Grid.SetColumn(countText, 2);
                    row.Children.Add(countText);

                    StatsContent.Children.Add(MakeCard(row, padding: 10));

                    var trackId = t.Id;
                    var hash = t.CoverHash;
                    var capturedVersion = version;
                    _ = Task.Run(async () =>
                    {
                        try
                        {
                            var path = await _covers.GetCachedOrFetchTrackCoverPathAsync(trackId, hash, "thumb");
                            if (path is not null && capturedVersion == Interlocked.Read(ref _statsRenderVersion))
                            {
                                DispatcherQueue.TryEnqueue(() =>
                                {
                                    if (capturedVersion != Interlocked.Read(ref _statsRenderVersion)) return;
                                    thumbImg.Source = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 40);
                                    thumbIcon.Visibility = Visibility.Collapsed;
                                });
                            }
                        }
                        catch
                        {
                            // Ignore transient cover fetch failures in stats view.
                        }
                    });
                }
            }

            if (stats.TopArtists.Count > 0)
            {
                StatsContent.Children.Add(new TextBlock
                {
                    Text = Loc.Get("TopArtists"),
                    Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"],
                    Margin = new Thickness(0, 8, 0, 0),
                });
                foreach (var a in stats.TopArtists)
                {
                    StatsContent.Children.Add(new TextBlock
                    {
                        Text = $"{a.Name} ({a.PlayCount} {(a.PlayCount == 1 ? "play" : "plays")})",
                        Foreground = GetThemeBrush("TextFillColorSecondaryBrush"),
                    });
                }
            }
            SetOfflineState(false);
        }
        catch (Exception ex) when (OfflineSyncService.IsNetworkError(ex))
        {
            if (version != Interlocked.Read(ref _statsRenderVersion)) return;
            SetOfflineState(true);
            StatsContent.Children.Add(new TextBlock
            {
                Text = Loc.Get("OfflineBanner"),
                Foreground = GetThemeBrush("TextFillColorSecondaryBrush"),
                TextWrapping = TextWrapping.Wrap,
            });
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _statsRenderVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }

    private async Task RenderSettingsAsync()
    {
        var version = Interlocked.Increment(ref _settingsRenderVersion);
        SettingsContent.Children.Clear();
        var session = _tokens.CurrentSession;

        SettingsContent.Children.Add(new TextBlock
        {
            Text = Loc.Get("SettingsTitle"),
            Style = (Style)Application.Current.Resources["TitleTextBlockStyle"],
        });

        // Account & Sync card
        var accountPanel = new StackPanel { Spacing = 8 };
        accountPanel.Children.Add(new TextBlock { Text = Loc.Get("AccountSection"), Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"] });
        accountPanel.Children.Add(new TextBlock
        {
            Text = $"{session?.Username ?? "Unknown"} ({session?.Role ?? "member"})",
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
        });
        accountPanel.Children.Add(new TextBlock
        {
            Text = session?.ServerUrl ?? _api.BaseUrl,
            Foreground = GetThemeBrush("TextFillColorSecondaryBrush"),
            TextWrapping = TextWrapping.Wrap,
        });
        var pendingOps = _cache.GetPendingOpCount();
        var lastSync = _cache.GetSyncValue("last_sync_at") ?? "—";
        accountPanel.Children.Add(new TextBlock
        {
            Text = $"Last sync: {lastSync} · Pending offline ops: {pendingOps}",
            FontSize = 12,
            Foreground = GetThemeBrush("TextFillColorTertiaryBrush"),
            TextWrapping = TextWrapping.Wrap,
        });

        var accountActions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, Margin = new Thickness(0, 6, 0, 0) };
        var syncBtn = new Button { Content = Loc.Get("SyncNow") };
        syncBtn.Click += async (_, _) =>
        {
            syncBtn.IsEnabled = false;
            var res = await _sync.SyncNowAsync(includeCatalog: true);
            SetOfflineState(res.IsOffline);
            ShowStatus(
                res.Succeeded
                    ? $"Synced {res.SyncedTracks} tracks (replayed {res.ReplayedOps} queued ops)."
                    : res.IsOffline ? Loc.Get("OfflineBanner") : res.ErrorMessage ?? "Sync failed.",
                res.Succeeded ? InfoBarSeverity.Success : InfoBarSeverity.Warning);
            await RenderSettingsAsync();
        };
        var signOutBtn = new Button { Content = Loc.Get("SignOut") };
        signOutBtn.Click += async (_, _) =>
        {
            signOutBtn.IsEnabled = false;
            // Stop playback before clearing mirror so final play flush cannot enqueue into the next session.
            _player.StopAndClear();
            try { await _api.LogoutAsync(); } catch { _tokens.Clear(); }
            _cache.ClearMirror();
            ShowAuthView();
        };
        accountActions.Children.Add(syncBtn);
        accountActions.Children.Add(signOutBtn);
        accountPanel.Children.Add(accountActions);
        SettingsContent.Children.Add(MakeCard(accountPanel));

        // Storage card
        var stats = _cache.GetStorageStats();
        var storagePanel = new StackPanel { Spacing = 8 };
        storagePanel.Children.Add(new TextBlock { Text = Loc.Get("StorageSection"), Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"] });
        storagePanel.Children.Add(new TextBlock { Text = $"Pinned downloads: {AudioQualityFormatter.FormatBytes(stats.PinnedBytes)} ({stats.PinnedCount} tracks)", Foreground = GetThemeBrush("TextFillColorSecondaryBrush") });
        storagePanel.Children.Add(new TextBlock { Text = $"Auto-cache: {AudioQualityFormatter.FormatBytes(stats.AutoCacheBytes)} ({stats.AutoCacheCount} tracks)", Foreground = GetThemeBrush("TextFillColorSecondaryBrush") });
        storagePanel.Children.Add(new TextBlock { Text = $"Covers & artist images: {AudioQualityFormatter.FormatBytes(stats.CoverCacheBytes)} ({stats.CoverCacheCount} files)", Foreground = GetThemeBrush("TextFillColorSecondaryBrush") });

        var minMb = AppSettingsStore.MinAutoCacheBytes / (1024.0 * 1024.0);
        var maxMb = AppSettingsStore.MaxAutoCacheBytes / (1024.0 * 1024.0);
        var limitMb = Math.Clamp(_settings.Data.MaxAutoCacheBytes / (1024.0 * 1024.0), minMb, maxMb);
        var limitLabel = new TextBlock { Text = $"{Loc.Get("AutoCacheLimit")}: {AudioQualityFormatter.FormatBytes(_settings.Data.MaxAutoCacheBytes)}" };
        var limitSlider = new Slider { Minimum = minMb, Maximum = maxMb, StepFrequency = 500, Value = limitMb };
        limitSlider.ValueChanged += (_, args) =>
        {
            if (!double.IsFinite(args.NewValue)) return;
            var bytes = (long)Math.Round(args.NewValue) * 1024L * 1024L;
            _settings.Data.MaxAutoCacheBytes = bytes;
            _player.MaxAutoCacheBytes = bytes;
            limitLabel.Text = $"{Loc.Get("AutoCacheLimit")}: {AudioQualityFormatter.FormatBytes(bytes)}";
        };
        limitSlider.PointerCaptureLost += (_, _) => _settings.Save();
        limitSlider.LostFocus += (_, _) => _settings.Save();
        storagePanel.Children.Add(limitLabel);
        storagePanel.Children.Add(limitSlider);

        var storageActions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, Margin = new Thickness(0, 6, 0, 0) };
        var clearAutoBtn = new Button { Content = Loc.Get("ClearAutoCache") };
        clearAutoBtn.Click += async (_, _) =>
        {
            _cache.EvictAutoCache(0);
            ShowStatus("Auto-cache cleared (pinned tracks kept).", InfoBarSeverity.Success);
            await RenderSettingsAsync();
        };
        var clearCoversBtn = new Button { Content = Loc.Get("ClearCoverCache") };
        clearCoversBtn.Click += async (_, _) =>
        {
            _cache.ClearCoverCache();
            ShowStatus("Cover cache cleared.", InfoBarSeverity.Success);
            await RenderSettingsAsync();
        };
        storageActions.Children.Add(clearAutoBtn);
        storageActions.Children.Add(clearCoversBtn);
        storagePanel.Children.Add(storageActions);
        SettingsContent.Children.Add(MakeCard(storagePanel));

        // Playback & Window card
        var playbackPanel = new StackPanel { Spacing = 10 };
        playbackPanel.Children.Add(new TextBlock { Text = Loc.Get("PlaybackSection"), Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"] });

        var devices = await _player.GetAudioOutputDevicesAsync();
        if (version != Interlocked.Read(ref _settingsRenderVersion)) return;
        var deviceBox = new ComboBox { Header = Loc.Get("AudioOutputDevice"), Width = 360 };
        for (var i = 0; i < devices.Count; i++)
        {
            deviceBox.Items.Add(new ComboBoxItem { Content = devices[i].Name, Tag = devices[i].Id ?? string.Empty });
            if ((devices[i].Id ?? string.Empty) == (_settings.Data.AudioDeviceId ?? string.Empty))
            {
                deviceBox.SelectedIndex = i;
            }
        }
        if (deviceBox.SelectedIndex < 0) deviceBox.SelectedIndex = 0;
        deviceBox.SelectionChanged += async (_, _) =>
        {
            if (deviceBox.SelectedItem is ComboBoxItem item && item.Tag is string rawId)
            {
                var id = string.IsNullOrEmpty(rawId) ? null : rawId;
                _settings.Data.AudioDeviceId = id;
                _settings.Save();
                await _player.SetAudioDeviceAsync(id);
            }
        };
        playbackPanel.Children.Add(deviceBox);

        var langBox = new ComboBox { Header = Loc.Get("UiLanguage"), Width = 220 };
        var langs = new[] { ("auto", "Auto (Windows)"), ("en", "English"), ("ru", "Русский") };
        for (var i = 0; i < langs.Length; i++)
        {
            langBox.Items.Add(new ComboBoxItem { Content = langs[i].Item2, Tag = langs[i].Item1 });
            if (langs[i].Item1 == _settings.Data.UiLanguage) langBox.SelectedIndex = i;
        }
        if (langBox.SelectedIndex < 0) langBox.SelectedIndex = 0;
        langBox.SelectionChanged += async (_, _) =>
        {
            if (langBox.SelectedItem is ComboBoxItem item && item.Tag is string code && code != _settings.Data.UiLanguage)
            {
                _settings.Data.UiLanguage = code;
                _settings.Save();
                Loc.Configure(code);
                ApplyLocalization();
                await RenderSettingsAsync();
            }
        };
        playbackPanel.Children.Add(langBox);

        var trayToggle = new ToggleSwitch { Header = Loc.Get("MinimizeToTray"), IsOn = _settings.Data.MinimizeToTrayOnClose };
        trayToggle.Toggled += (_, _) =>
        {
            _settings.Data.MinimizeToTrayOnClose = trayToggle.IsOn;
            _settings.Save();
        };
        playbackPanel.Children.Add(trayToggle);

        var startupToggle = new ToggleSwitch { Header = Loc.Get("StartWithWindows"), IsOn = AppSettingsStore.IsAutoStartEnabled() };
        startupToggle.Toggled += (_, _) =>
        {
            _settings.Data.StartWithWindows = startupToggle.IsOn;
            AppSettingsStore.SetAutoStartEnabled(startupToggle.IsOn);
            _settings.Save();
        };
        playbackPanel.Children.Add(startupToggle);
        SettingsContent.Children.Add(MakeCard(playbackPanel));

        // Active Sessions card
        var sessionsPanel = new StackPanel { Spacing = 8 };
        sessionsPanel.Children.Add(new TextBlock { Text = Loc.Get("SessionsSection"), Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"] });
        try
        {
            var sessions = await _api.GetSessionsAsync();
            if (version != Interlocked.Read(ref _settingsRenderVersion)) return;
            if (sessions.Count == 0)
            {
                sessionsPanel.Children.Add(new TextBlock
                {
                    Text = Loc.Get("NoSessions"),
                    Foreground = GetThemeBrush("TextFillColorSecondaryBrush"),
                });
            }
            foreach (var s in sessions)
            {
                var row = new Grid { ColumnSpacing = 12 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var info = new StackPanel { Spacing = 1 };
                var title = s.IsCurrent ? $"{s.DeviceName} · {Loc.Get("CurrentDevice")}" : s.DeviceName;
                info.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
                info.Children.Add(new TextBlock { Text = $"{s.Platform} · last used {s.LastUsedAt}", FontSize = 12, Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextWrapping = TextWrapping.Wrap });
                Grid.SetColumn(info, 0);
                row.Children.Add(info);

                var revokeBtn = new Button { Content = Loc.Get("Revoke"), Tag = s.Id };
                var isCurrent = s.IsCurrent;
                revokeBtn.Click += async (_, _) =>
                {
                    revokeBtn.IsEnabled = false;
                    try
                    {
                        await _api.RevokeSessionAsync(s.Id);
                        if (isCurrent)
                        {
                            _player.StopAndClear();
                            _cache.ClearMirror();
                            _tokens.Clear();
                            ShowAuthView();
                        }
                        else
                        {
                            await RenderSettingsAsync();
                        }
                    }
                    catch (Exception ex)
                    {
                        revokeBtn.IsEnabled = true;
                        ShowStatus(ex.Message, InfoBarSeverity.Error);
                    }
                };
                Grid.SetColumn(revokeBtn, 1);
                row.Children.Add(revokeBtn);
                sessionsPanel.Children.Add(row);
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _settingsRenderVersion)) return;
            sessionsPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextWrapping = TextWrapping.Wrap });
        }
        SettingsContent.Children.Add(MakeCard(sessionsPanel));
    }

    private static Border MakeCard(UIElement child, double padding = 18) => new()
    {
        Padding = new Thickness(padding),
        CornerRadius = new CornerRadius(8),
        Background = GetThemeBrush("CardBackgroundFillColorDefaultBrush"),
        BorderBrush = GetThemeBrush("CardStrokeColorDefaultBrush"),
        BorderThickness = new Thickness(1),
        Child = child,
    };
}
