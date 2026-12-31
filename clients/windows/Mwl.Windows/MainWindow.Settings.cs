using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Mwl.Core.Media;
using Mwl.Windows.Services;
using Windows.System;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private long _settingsRenderVersion;

    private async Task RenderSettingsAsync()
    {
        var version = Interlocked.Increment(ref _settingsRenderVersion);
        SettingsContent.Children.Clear();
        SettingsContent.HorizontalAlignment = HorizontalAlignment.Stretch;
        var session = _tokens.CurrentSession;

        SettingsContent.Children.Add(new TextBlock
        {
            Text = Loc.Get("SettingsTitle"),
            FontSize = 30,
            FontWeight = FontWeights.Bold,
            Foreground = ThemeBrushes.TextPrimary,
        });

        // 1. Account & Sync
        var accountSection = MakeSection(Loc.Get("AccountSection"));
        var pendingOps = _cache.GetPendingOpCount();
        var lastSync = FormatTimestampFriendly(_cache.GetSyncValue("last_sync_at"));
        var accountGrid = new Grid { ColumnSpacing = 16, RowSpacing = 10 };
        accountGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        accountGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var accountMeta = new StackPanel { Spacing = 3, VerticalAlignment = VerticalAlignment.Center };
        accountMeta.Children.Add(new TextBlock
        {
            Text = $"{session?.Username ?? "Unknown"} ({session?.Role ?? "member"})",
            FontSize = 15,
            FontWeight = FontWeights.SemiBold,
            Foreground = ThemeBrushes.TextPrimary,
            TextWrapping = TextWrapping.Wrap,
        });
        accountMeta.Children.Add(new TextBlock
        {
            Text = session?.ServerUrl ?? _api.BaseUrl,
            FontSize = 12.5,
            Foreground = ThemeBrushes.TextSecondary,
            TextWrapping = TextWrapping.Wrap,
        });
        accountMeta.Children.Add(new TextBlock
        {
            Text = $"{Loc.Get("LastSyncLabel")}: {lastSync} · {Loc.Get("PendingOpsLabel")}: {pendingOps}",
            FontSize = 12,
            Foreground = ThemeBrushes.TextSubtle,
            TextWrapping = TextWrapping.Wrap,
        });
        Grid.SetColumn(accountMeta, 0);
        accountGrid.Children.Add(accountMeta);

        var accountActions = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = 8,
            VerticalAlignment = VerticalAlignment.Center,
        };
        var syncBtn = new Button
        {
            Content = Loc.Get("SyncNow"),
            Style = (Style)Application.Current.Resources["FluentAccentPillButtonStyle"],
            IsEnabled = !_settings.Data.ForceOfflineMode,
        };
        syncBtn.Click += async (_, _) =>
        {
            syncBtn.IsEnabled = false;
            var res = await _sync.SyncNowAsync(includeCatalog: true);
            SetOfflineState(res.IsOffline);
            ShowStatus(
                res.Succeeded
                    ? string.Format(Loc.Get("SyncSummaryFormat"), res.SyncedTracks, res.ReplayedOps)
                    : res.IsOffline ? Loc.Get("OfflineBanner") : res.ErrorMessage ?? Loc.Get("SyncFailed"),
                res.Succeeded ? InfoBarSeverity.Success : InfoBarSeverity.Warning);
            _ = LoadLibrarySidebarAsync();
            await RenderSettingsAsync();
        };
        var signOutBtn = new Button
        {
            Content = Loc.Get("SignOut"),
            Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"],
        };
        signOutBtn.Click += async (_, _) =>
        {
            signOutBtn.IsEnabled = false;
            _player.StopAndClear(suppressFlush: true);
            try { await _api.LogoutAsync(); } catch { _tokens.Clear(); }
            SignOutAndClearAll();
        };
        accountActions.Children.Add(syncBtn);
        accountActions.Children.Add(signOutBtn);
        Grid.SetColumn(accountActions, 1);
        accountGrid.Children.Add(accountActions);
        accountSection.Children.Add(MakeCard(accountGrid, padding: 16));
        SettingsContent.Children.Add(accountSection);

        // 2. Appearance & Display
        var appearanceSection = MakeSection(Loc.Get("AppearanceSection"));
        appearanceSection.Children.Add(MakeComboSettingCard(
            Loc.Get("Theme"),
            Loc.Get("ThemeSub"),
            [("system", Loc.Get("ThemeSystem")), ("dark", Loc.Get("ThemeDark")), ("light", Loc.Get("ThemeLight"))],
            _settings.Data.Theme,
            mode =>
            {
                if (mode == _settings.Data.Theme) return;
                _settings.Data.Theme = mode;
                _settings.Save();
                ApplyTheme(mode);
            }));

        appearanceSection.Children.Add(MakeComboSettingCard(
            Loc.Get("BackdropLabel"),
            Loc.Get("BackdropSub"),
            [("mica_alt", Loc.Get("BackdropMicaAlt")), ("mica", Loc.Get("BackdropMica")), ("acrylic", Loc.Get("BackdropAcrylic"))],
            _settings.Data.Backdrop,
            backdrop =>
            {
                if (backdrop == _settings.Data.Backdrop) return;
                _settings.Data.Backdrop = backdrop;
                _settings.Save();
                ApplyBackdropPreference();
            }));

        appearanceSection.Children.Add(MakeComboSettingCard(
            Loc.Get("UiLanguage"),
            Loc.Get("UiLanguageSub"),
            [("auto", Loc.Get("UiLanguageAuto")), ("en", "English"), ("ru", "Русский")],
            _settings.Data.UiLanguage,
            async code =>
            {
                if (code == _settings.Data.UiLanguage) return;
                _settings.Data.UiLanguage = code;
                _settings.Save();
                Loc.Configure(code);
                ApplyLocalization();
                await RenderSettingsAsync();
            }));

        appearanceSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("LibraryCompactMode"),
            Loc.Get("LibraryCompactModeSub"),
            _settings.Data.LibraryCompactMode,
            isOn =>
            {
                _settings.Data.LibraryCompactMode = isOn;
                _settings.Save();
                ApplyDisplayPreferences();
            }));

        appearanceSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("ShowRightPanelOnStartup"),
            Loc.Get("ShowRightPanelOnStartupSub"),
            _settings.Data.ShowRightPanelOnStartup,
            isOn =>
            {
                _settings.Data.ShowRightPanelOnStartup = isOn;
                _settings.Save();
            }));

        appearanceSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("OpenNowPlayingOnPlay"),
            Loc.Get("OpenNowPlayingOnPlaySub"),
            _settings.Data.OpenNowPlayingOnPlay,
            isOn =>
            {
                _settings.Data.OpenNowPlayingOnPlay = isOn;
                _settings.Save();
            }));

        appearanceSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("ShowAudioQualityBadges"),
            Loc.Get("ShowAudioQualityBadgesSub"),
            _settings.Data.ShowAudioQualityBadges,
            isOn =>
            {
                _settings.Data.ShowAudioQualityBadges = isOn;
                _settings.Save();
                RefreshCurrentQualityBadges();
                ApplyDisplayPreferences();
            }));

        appearanceSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("EnableAnimations"),
            Loc.Get("EnableAnimationsSub"),
            _settings.Data.EnableAnimations,
            isOn =>
            {
                _settings.Data.EnableAnimations = isOn;
                _settings.Save();
            }));
        SettingsContent.Children.Add(appearanceSection);

        // 3. Playback & Audio
        var playbackSection = MakeSection(Loc.Get("PlaybackAudioSection"));
        var devices = await _player.GetAudioOutputDevicesAsync();
        if (version != Interlocked.Read(ref _settingsRenderVersion)) return;

        var deviceOptions = devices.Select(d => (d.Id ?? string.Empty, d.Name)).ToList();
        playbackSection.Children.Add(MakeComboSettingCard(
            Loc.Get("AudioOutputDevice"),
            Loc.Get("AudioOutputDeviceSub"),
            deviceOptions,
            _settings.Data.AudioDeviceId ?? string.Empty,
            async rawId =>
            {
                var id = string.IsNullOrEmpty(rawId) ? null : rawId;
                _settings.Data.AudioDeviceId = id;
                _settings.Save();
                await _player.SetAudioDeviceAsync(id);
            },
            maxWidth: 280));

        playbackSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("AutoplayDefault"),
            Loc.Get("AutoplaySub"),
            _settings.Data.AutoplayEnabled,
            isOn =>
            {
                _settings.Data.AutoplayEnabled = isOn;
                _player.AutoplayEnabled = isOn;
                UpdateAutoplayUI();
                _settings.Save();
            }));

        playbackSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("GaplessPlayback"),
            Loc.Get("GaplessPlaybackSub"),
            _settings.Data.GaplessPlayback,
            isOn =>
            {
                _settings.Data.GaplessPlayback = isOn;
                _player.GaplessPlayback = isOn;
                _settings.Save();
            }));

        playbackSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("RestoreQueueOnLaunch"),
            Loc.Get("RestoreQueueOnLaunchSub"),
            _settings.Data.RestoreQueueOnLaunch,
            isOn =>
            {
                _settings.Data.RestoreQueueOnLaunch = isOn;
                _settings.Save();
            }));

        playbackSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("EnableSmtc"),
            Loc.Get("EnableSmtcSub"),
            _settings.Data.EnableSmtc,
            isOn =>
            {
                _settings.Data.EnableSmtc = isOn;
                _player.EnableSmtc = isOn;
                _settings.Save();
            }));

        playbackSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("ForceOfflineMode"),
            Loc.Get("ForceOfflineModeSub"),
            _settings.Data.ForceOfflineMode,
            async isOn =>
            {
                _settings.Data.ForceOfflineMode = isOn;
                _settings.Save();
                SetForceOfflineMode(isOn);
                await RenderSettingsAsync();
            }));
        SettingsContent.Children.Add(playbackSection);

        // 4. Lyrics
        var lyricsSection = MakeSection(Loc.Get("LyricsSection"));
        lyricsSection.Children.Add(MakeComboSettingCard(
            Loc.Get("TranslateTargetLang"),
            Loc.Get("TranslateTargetLangSub"),
            TranslateLanguages.ToList(),
            _settings.Data.TranslateTargetLang,
            code =>
            {
                if (string.Equals(code, _settings.Data.TranslateTargetLang, StringComparison.OrdinalIgnoreCase)) return;
                _settings.Data.TranslateTargetLang = code;
                _settings.Save();
                foreach (var line in _lyricLines) { line.TranslatedText = null; line.ShowTranslation = false; }
                _showLyricsTranslation = false;
                FsTranslateButton.Content = Loc.Get("Translate");
                PopulateSelectors();
                _translatedArtistBio = null;
                _showingTranslatedArtistBio = false;
                var bioEn = _openedArtistInfo?.BioEn ?? _openedArtist?.BioEn;
                if (!string.IsNullOrWhiteSpace(bioEn))
                {
                    ArtistBioText.Text = bioEn;
                    ArtistBioTranslateBtn.Content = Loc.Get("Translate");
                }
                if (_settings.Data.AutoTranslateLyrics && _lyricLines.Count > 0 && _player.CurrentTrack is { } cur)
                {
                    _ = RunLyricsTranslationAsync(cur.Id, _lyricsCts?.Token ?? CancellationToken.None, autoTriggered: true);
                }
            }));

        lyricsSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("AutoTranslateLyrics"),
            Loc.Get("AutoTranslateLyricsSub"),
            _settings.Data.AutoTranslateLyrics,
            isOn =>
            {
                _settings.Data.AutoTranslateLyrics = isOn;
                _settings.Save();
                ApplyAutoTranslatePreference(isOn);
            }));

        lyricsSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("AutoRomanizeLyrics"),
            Loc.Get("AutoRomanizeLyricsSub"),
            _settings.Data.AutoRomanizeLyrics,
            isOn =>
            {
                _settings.Data.AutoRomanizeLyrics = isOn;
                _settings.Save();
                ApplyAutoRomanizePreference(isOn);
            }));

        lyricsSection.Children.Add(MakeComboSettingCard(
            Loc.Get("LyricsFontScale"),
            Loc.Get("LyricsFontScaleSub"),
            [("compact", Loc.Get("LyricsScaleCompact")), ("normal", Loc.Get("LyricsScaleNormal")), ("large", Loc.Get("LyricsScaleLarge"))],
            _settings.Data.LyricsFontScale,
            scale =>
            {
                if (scale == _settings.Data.LyricsFontScale) return;
                _settings.Data.LyricsFontScale = scale;
                _settings.Save();
                ApplyDisplayPreferences();
            }));
        SettingsContent.Children.Add(lyricsSection);

        // 5. Catalog, Search & Radio
        var catalogSection = MakeSection(Loc.Get("CatalogSection"));
        catalogSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("ExtendedCatalog"),
            Loc.Get("ExtendedCatalogSub"),
            _settings.Data.EnableOnlineDiscovery,
            isOn =>
            {
                _settings.Data.EnableOnlineDiscovery = isOn;
                _settings.Save();
                ApplyDisplayPreferences();
            }));

        catalogSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("FlacOnlyLabel"),
            Loc.Get("FlacOnlySub"),
            _settings.Data.FlacOnlySearch,
            isOn =>
            {
                _settings.Data.FlacOnlySearch = isOn;
                _settings.Save();
                ApplySearchFlacChipVisual();
            }));

        catalogSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("IncludeExternalInRadio"),
            Loc.Get("IncludeExternalInRadioSub"),
            _settings.Data.IncludeExternalInRadio,
            isOn =>
            {
                _settings.Data.IncludeExternalInRadio = isOn;
                _settings.Save();
            }));
        SettingsContent.Children.Add(catalogSection);

        // 6. Desktop & Startup
        var desktopSection = MakeSection(Loc.Get("DesktopSection"));
        desktopSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("MinimizeToTray"),
            Loc.Get("MinimizeToTraySub"),
            _settings.Data.MinimizeToTrayOnClose,
            isOn =>
            {
                _settings.Data.MinimizeToTrayOnClose = isOn;
                _settings.Save();
            }));

        desktopSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("StartMinimized"),
            Loc.Get("StartMinimizedSub"),
            _settings.Data.StartMinimized,
            isOn =>
            {
                _settings.Data.StartMinimized = isOn;
                _settings.Save();
            }));

        desktopSection.Children.Add(MakeToggleSettingCard(
            Loc.Get("StartWithWindows"),
            Loc.Get("StartWithWindowsSub"),
            AppSettingsStore.IsAutoStartEnabled(),
            isOn =>
            {
                _settings.Data.StartWithWindows = isOn;
                AppSettingsStore.SetAutoStartEnabled(isOn);
                _settings.Save();
            }));
        SettingsContent.Children.Add(desktopSection);

        // 7. Storage & Maintenance
        var storageSection = MakeSection(Loc.Get("StorageSection"));
        var stats = _cache.GetStorageStats();
        var summaryPanel = new StackPanel { Spacing = 4 };
        summaryPanel.Children.Add(new TextBlock
        {
            Text = $"{Loc.Get("PinnedDownloadsLabel")}: {AudioQualityFormatter.FormatBytes(stats.PinnedBytes)} ({Loc.FormatTracks(stats.PinnedCount)})",
            Foreground = ThemeBrushes.TextSecondary,
            TextWrapping = TextWrapping.Wrap,
        });
        summaryPanel.Children.Add(new TextBlock
        {
            Text = $"{Loc.Get("AutoCacheUsageLabel")}: {AudioQualityFormatter.FormatBytes(stats.AutoCacheBytes)} ({Loc.FormatTracks(stats.AutoCacheCount)})",
            Foreground = ThemeBrushes.TextSecondary,
            TextWrapping = TextWrapping.Wrap,
        });
        summaryPanel.Children.Add(new TextBlock
        {
            Text = $"{Loc.Get("CoversUsageLabel")}: {AudioQualityFormatter.FormatBytes(stats.CoverCacheBytes)} ({string.Format(Loc.Get("FilesCountFormat"), stats.CoverCacheCount)})",
            Foreground = ThemeBrushes.TextSecondary,
            TextWrapping = TextWrapping.Wrap,
        });
        if (stats.TempPartCount > 0)
        {
            summaryPanel.Children.Add(new TextBlock
            {
                Text = $"{Loc.Get("TempFilesLabel")}: {AudioQualityFormatter.FormatBytes(stats.TempPartBytes)} ({string.Format(Loc.Get("FilesCountFormat"), stats.TempPartCount)})",
                Foreground = ThemeBrushes.TextSubtle,
                TextWrapping = TextWrapping.Wrap,
            });
        }
        storageSection.Children.Add(MakeCard(summaryPanel, padding: 16));

        var minAutoMb = AppSettingsStore.MinAutoCacheBytes / (1024.0 * 1024.0);
        var maxAutoMb = AppSettingsStore.MaxAutoCacheBytes / (1024.0 * 1024.0);
        var curAutoMb = Math.Clamp(_settings.Data.MaxAutoCacheBytes / (1024.0 * 1024.0), minAutoMb, maxAutoMb);
        storageSection.Children.Add(MakeSliderSettingCard(
            Loc.Get("AutoCacheLimit"),
            Loc.Get("AutoCacheLimitSub"),
            minAutoMb,
            maxAutoMb,
            step: 512,
            initialValue: curAutoMb,
            formatValue: mb => AudioQualityFormatter.FormatBytes((long)Math.Round(mb) * 1024L * 1024L),
            onLiveChange: mb =>
            {
                var bytes = (long)Math.Round(mb) * 1024L * 1024L;
                _settings.Data.MaxAutoCacheBytes = bytes;
                _player.MaxAutoCacheBytes = bytes;
            },
            onCommit: () =>
            {
                _settings.Save();
                var target = _settings.Data.MaxAutoCacheBytes;
                _ = Task.Run(() => _cache.EvictAutoCache(target));
            }));

        var minCoverMb = AppSettingsStore.MinCoverCacheBytes / (1024.0 * 1024.0);
        var maxCoverMb = AppSettingsStore.MaxCoverCacheBytes / (1024.0 * 1024.0);
        var curCoverMb = Math.Clamp(_settings.Data.MaxCoverCacheBytes / (1024.0 * 1024.0), minCoverMb, maxCoverMb);
        storageSection.Children.Add(MakeSliderSettingCard(
            Loc.Get("CoverCacheLimit"),
            Loc.Get("CoverCacheLimitSub"),
            minCoverMb,
            maxCoverMb,
            step: 50,
            initialValue: curCoverMb,
            formatValue: mb => AudioQualityFormatter.FormatBytes((long)Math.Round(mb) * 1024L * 1024L),
            onLiveChange: mb =>
            {
                var bytes = (long)Math.Round(mb) * 1024L * 1024L;
                _settings.Data.MaxCoverCacheBytes = bytes;
                _covers.MaxCoverCacheBytes = bytes;
            },
            onCommit: () =>
            {
                _settings.Save();
                var target = _settings.Data.MaxCoverCacheBytes;
                _ = Task.Run(() => _cache.EvictCoverCache(target));
            }));

        var actionsStack = new StackPanel { Spacing = 8 };
        var actionsRow1 = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        var actionsRow2 = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };

        var clearAutoBtn = new Button { Content = Loc.Get("ClearAutoCache"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
        clearAutoBtn.Click += async (_, _) =>
        {
            clearAutoBtn.IsEnabled = false;
            await Task.Run(() => _cache.EvictAutoCache(0));
            ShowStatus(Loc.Get("AutoCacheCleared"), InfoBarSeverity.Success);
            await RenderSettingsAsync();
        };

        var clearCoversBtn = new Button { Content = Loc.Get("ClearCoverCache"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
        clearCoversBtn.Click += async (_, _) =>
        {
            clearCoversBtn.IsEnabled = false;
            await Task.Run(() => _cache.ClearCoverCache());
            ShowStatus(Loc.Get("CoverCacheCleared"), InfoBarSeverity.Success);
            await RenderSettingsAsync();
        };

        var openFolderBtn = new Button { Content = Loc.Get("OpenCacheFolder"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
        openFolderBtn.Click += async (_, _) =>
        {
            try
            {
                var cacheRoot = Path.GetDirectoryName(_cache.TracksDirectory);
                if (!string.IsNullOrEmpty(cacheRoot) && Directory.Exists(cacheRoot))
                {
                    var opened = await Launcher.LaunchFolderPathAsync(cacheRoot);
                    if (!opened) ShowStatus(Loc.Get("OpenCacheFolderFailed"), InfoBarSeverity.Warning);
                }
                else
                {
                    ShowStatus(Loc.Get("OpenCacheFolderFailed"), InfoBarSeverity.Warning);
                }
            }
            catch
            {
                ShowStatus(Loc.Get("OpenCacheFolderFailed"), InfoBarSeverity.Error);
            }
        };

        var clearLyricsBtn = new Button { Content = Loc.Get("ClearLyricsCache"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
        clearLyricsBtn.Click += async (_, _) =>
        {
            clearLyricsBtn.IsEnabled = false;
            var (lyricsRemoved, translationsRemoved) = await Task.Run(() => _cache.ClearLyricsAndTranslationCache());
            ResetLyricsCacheState();
            ShowStatus(string.Format(Loc.Get("LyricsCacheClearedFormat"), lyricsRemoved, translationsRemoved), InfoBarSeverity.Success);
            await RenderSettingsAsync();
        };

        var unpinAllBtn = new Button
        {
            Content = Loc.Get("UnpinAll"),
            Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"],
            IsEnabled = stats.PinnedCount > 0,
        };
        unpinAllBtn.Click += async (_, _) =>
        {
            var dialog = new ContentDialog
            {
                XamlRoot = RootGrid.XamlRoot,
                Title = Loc.Get("UnpinAllConfirmTitle"),
                Content = Loc.Get("UnpinAllConfirmBody"),
                PrimaryButtonText = Loc.Get("UnpinAll"),
                CloseButtonText = Loc.Get("Cancel"),
                DefaultButton = ContentDialogButton.Close,
            };
            var result = await ShowDialogAsync(dialog);
            if (result != ContentDialogResult.Primary) return;

            unpinAllBtn.IsEnabled = false;
            await Task.Run(() =>
            {
                foreach (var id in _cache.GetPinnedTrackIds())
                {
                    _cache.SetPinned(id, false);
                }
            });
            foreach (var col in AllTrackCollections())
            {
                foreach (var row in col) row.IsPinned = false;
            }
            RebuildLibrarySidebar();
            ShowStatus(Loc.Get("AllPinsRemoved"), InfoBarSeverity.Success);
            await RenderSettingsAsync();
        };

        actionsRow1.Children.Add(clearAutoBtn);
        actionsRow1.Children.Add(clearCoversBtn);
        actionsRow1.Children.Add(openFolderBtn);
        actionsRow2.Children.Add(clearLyricsBtn);
        actionsRow2.Children.Add(unpinAllBtn);
        actionsStack.Children.Add(actionsRow1);
        actionsStack.Children.Add(actionsRow2);
        storageSection.Children.Add(MakeCard(actionsStack, padding: 14));
        SettingsContent.Children.Add(storageSection);

        // 8. Active Sessions (placeholder added immediately so Section 9 always renders without waiting on network)
        var sessionsSection = MakeSection(Loc.Get("SessionsSection"));
        var sessionsPanel = new StackPanel { Spacing = 10 };
        var offlineSessions = _settings.Data.ForceOfflineMode || _isOffline;
        if (offlineSessions)
        {
            sessionsPanel.Children.Add(new TextBlock
            {
                Text = _settings.Data.ForceOfflineMode ? Loc.Get("SessionsOfflineNotice") : Loc.Get("OfflineBanner"),
                Foreground = ThemeBrushes.TextSecondary,
                TextWrapping = TextWrapping.Wrap,
            });
        }
        else
        {
            sessionsPanel.Children.Add(new ProgressRing { IsActive = true, Width = 20, Height = 20, HorizontalAlignment = HorizontalAlignment.Left });
        }
        sessionsSection.Children.Add(MakeCard(sessionsPanel, padding: 16));
        SettingsContent.Children.Add(sessionsSection);

        // 9. Keyboard Shortcuts (collapsible Expander)
        var shortcutsContent = new StackPanel { Spacing = 8, Padding = new Thickness(0, 4, 0, 4) };
        var shortcuts = new (string Keys, string LabelKey)[]
        {
            ("Space", "ShortcutPlayPause"),
            ("Ctrl + ← / →", "ShortcutPrevNext"),
            ("← / →", "ShortcutSeek"),
            ("Ctrl + ↑ / ↓", "ShortcutVolume"),
            ("M", "ShortcutMute"),
            ("Ctrl + L", "ShortcutLike"),
            ("Ctrl + S", "ShortcutShuffle"),
            ("Ctrl + R", "ShortcutRepeat"),
            ("Ctrl + K / F", "ShortcutSearch"),
            ("Alt + ← / →", "ShortcutHistory"),
            ("F11", "ShortcutFullscreenLyrics"),
            ("Shift + F11", "ShortcutWindowFullscreen"),
            ("Esc", "ShortcutEscape"),
        };
        foreach (var (keys, labelKey) in shortcuts)
        {
            var row = new Grid { ColumnSpacing = 14 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(136) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            var keyCap = new Border
            {
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(8, 3, 8, 3),
                Background = ThemeBrushes.Get("ControlFillColorDefaultBrush"),
                BorderBrush = ThemeBrushes.Get("ControlStrokeColorDefaultBrush"),
                BorderThickness = new Thickness(1),
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = keys,
                    FontSize = 12,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = ThemeBrushes.TextPrimary,
                },
            };
            Grid.SetColumn(keyCap, 0);
            row.Children.Add(keyCap);

            var desc = new TextBlock
            {
                Text = Loc.Get(labelKey),
                FontSize = 13,
                Foreground = ThemeBrushes.TextSecondary,
                VerticalAlignment = VerticalAlignment.Center,
                TextWrapping = TextWrapping.Wrap,
            };
            Grid.SetColumn(desc, 1);
            row.Children.Add(desc);
            shortcutsContent.Children.Add(row);
        }

        var expanderHeader = new StackPanel { Spacing = 1 };
        expanderHeader.Children.Add(new TextBlock
        {
            Text = Loc.Get("ShortcutsSection"),
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            Foreground = ThemeBrushes.TextPrimary,
        });
        expanderHeader.Children.Add(new TextBlock
        {
            Text = Loc.Get("ShortcutsSubtitle"),
            FontSize = 12,
            Foreground = ThemeBrushes.TextSecondary,
            TextWrapping = TextWrapping.Wrap,
        });

        var shortcutsExpander = new Expander
        {
            Header = expanderHeader,
            Content = shortcutsContent,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            IsExpanded = false,
            CornerRadius = new CornerRadius(8),
            Margin = new Thickness(0, 8, 0, 0),
        };
        AutomationProperties.SetName(shortcutsExpander, Loc.Get("ShortcutsSection"));
        SettingsContent.Children.Add(shortcutsExpander);

        if (!offlineSessions)
        {
            await PopulateActiveSessionsAsync(sessionsPanel, version);
        }
    }

    private async Task PopulateActiveSessionsAsync(StackPanel sessionsPanel, long version)
    {
        try
        {
            var sessions = await _api.GetSessionsAsync();
            if (version != Interlocked.Read(ref _settingsRenderVersion)) return;
            sessionsPanel.Children.Clear();
            if (sessions.Count == 0)
            {
                sessionsPanel.Children.Add(new TextBlock { Text = Loc.Get("NoSessions"), Foreground = ThemeBrushes.TextSecondary });
                return;
            }
            foreach (var s in sessions)
            {
                var row = new Grid { ColumnSpacing = 12 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var info = new StackPanel { Spacing = 1, VerticalAlignment = VerticalAlignment.Center };
                var title = s.IsCurrent ? $"{s.DeviceName} · {Loc.Get("CurrentDevice")}" : s.DeviceName;
                info.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.SemiBold, Foreground = ThemeBrushes.TextPrimary, TextWrapping = TextWrapping.Wrap });
                info.Children.Add(new TextBlock { Text = $"{s.Platform} · {FormatTimestampFriendly(s.LastUsedAt)}", FontSize = 12, Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap });
                Grid.SetColumn(info, 0);
                row.Children.Add(info);

                var revokeBtn = new Button { Content = Loc.Get("Revoke"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"], VerticalAlignment = VerticalAlignment.Center };
                var isCurrent = s.IsCurrent;
                revokeBtn.Click += async (_, _) =>
                {
                    revokeBtn.IsEnabled = false;
                    try
                    {
                        await _api.RevokeSessionAsync(s.Id);
                        if (isCurrent) { _tokens.Clear(); SignOutAndClearAll(); }
                        else await RenderSettingsAsync();
                    }
                    catch (Exception ex) { revokeBtn.IsEnabled = true; ShowStatus(ex.Message, InfoBarSeverity.Error); }
                };
                Grid.SetColumn(revokeBtn, 1);
                row.Children.Add(revokeBtn);
                sessionsPanel.Children.Add(row);
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _settingsRenderVersion)) return;
            sessionsPanel.Children.Clear();
            sessionsPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap });
        }
    }

    private static StackPanel MakeSection(string title)
    {
        var section = new StackPanel
        {
            Spacing = 4,
            HorizontalAlignment = HorizontalAlignment.Stretch,
        };
        section.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            Foreground = ThemeBrushes.TextPrimary,
            Margin = new Thickness(2, 8, 0, 4),
        });
        return section;
    }

    private static Border MakeSettingsRow(string title, string? subtitle, FrameworkElement control)
    {
        var grid = new Grid { ColumnSpacing = 16 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var labels = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        labels.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            Foreground = ThemeBrushes.TextPrimary,
            TextWrapping = TextWrapping.Wrap,
        });
        if (!string.IsNullOrWhiteSpace(subtitle))
        {
            labels.Children.Add(new TextBlock
            {
                Text = subtitle,
                FontSize = 12,
                Foreground = ThemeBrushes.TextSecondary,
                TextWrapping = TextWrapping.Wrap,
            });
        }
        Grid.SetColumn(labels, 0);
        grid.Children.Add(labels);

        control.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(control, 1);
        grid.Children.Add(control);
        return MakeCard(grid, padding: 14);
    }

    private static Border MakeToggleSettingCard(string title, string subtitle, bool isOn, Action<bool> onChanged)
    {
        var toggle = new ToggleSwitch
        {
            IsOn = isOn,
            OnContent = string.Empty,
            OffContent = string.Empty,
            MinWidth = 0,
            HorizontalAlignment = HorizontalAlignment.Right,
        };
        AutomationProperties.SetName(toggle, title);
        toggle.Toggled += (_, _) => onChanged(toggle.IsOn);
        return MakeSettingsRow(title, subtitle, toggle);
    }

    private static Border MakeComboSettingCard(
        string title,
        string subtitle,
        IReadOnlyList<(string Value, string Label)> options,
        string currentValue,
        Action<string> onChanged,
        double maxWidth = 240)
    {
        var combo = new ComboBox
        {
            MinWidth = 156,
            MaxWidth = maxWidth,
            HorizontalAlignment = HorizontalAlignment.Right,
        };
        AutomationProperties.SetName(combo, title);
        var selectedIdx = 0;
        for (var i = 0; i < options.Count; i++)
        {
            combo.Items.Add(new ComboBoxItem { Content = options[i].Label, Tag = options[i].Value });
            if (string.Equals(options[i].Value, currentValue, StringComparison.OrdinalIgnoreCase))
            {
                selectedIdx = i;
            }
        }
        if (combo.Items.Count > 0) combo.SelectedIndex = selectedIdx;
        combo.SelectionChanged += (_, _) =>
        {
            if (combo.SelectedItem is ComboBoxItem item && item.Tag is string val)
            {
                onChanged(val);
            }
        };
        return MakeSettingsRow(title, subtitle, combo);
    }

    private static Border MakeSliderSettingCard(
        string title,
        string subtitle,
        double min,
        double max,
        double step,
        double initialValue,
        Func<double, string> formatValue,
        Action<double> onLiveChange,
        Action onCommit)
    {
        var panel = new StackPanel { Spacing = 8 };
        var header = new Grid { ColumnSpacing = 12 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var labels = new StackPanel { Spacing = 2 };
        labels.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            Foreground = ThemeBrushes.TextPrimary,
            TextWrapping = TextWrapping.Wrap,
        });
        labels.Children.Add(new TextBlock
        {
            Text = subtitle,
            FontSize = 12,
            Foreground = ThemeBrushes.TextSecondary,
            TextWrapping = TextWrapping.Wrap,
        });
        Grid.SetColumn(labels, 0);
        header.Children.Add(labels);

        var valueText = new TextBlock
        {
            Text = formatValue(initialValue),
            FontSize = 13.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = ThemeBrushes.Accent,
            VerticalAlignment = VerticalAlignment.Center,
        };
        Grid.SetColumn(valueText, 1);
        header.Children.Add(valueText);
        panel.Children.Add(header);

        var slider = new Slider
        {
            Minimum = min,
            Maximum = max,
            StepFrequency = step,
            Value = initialValue,
            HorizontalAlignment = HorizontalAlignment.Stretch,
        };
        AutomationProperties.SetName(slider, title);
        slider.ValueChanged += (_, args) =>
        {
            if (!double.IsFinite(args.NewValue)) return;
            valueText.Text = formatValue(args.NewValue);
            onLiveChange(args.NewValue);
        };
        slider.PointerCaptureLost += (_, _) => onCommit();
        slider.LostFocus += (_, _) => onCommit();
        panel.Children.Add(slider);

        return MakeCard(panel, padding: 14);
    }

    private static string FormatTimestampFriendly(string? iso)
    {
        if (string.IsNullOrWhiteSpace(iso)) return "—";
        return DateTimeOffset.TryParse(iso, out var dto)
            ? dto.ToLocalTime().ToString("yyyy-MM-dd HH:mm")
            : iso;
    }

    private static Border MakeCard(UIElement child, double padding = 18) => new()
    {
        Padding = new Thickness(padding),
        CornerRadius = new CornerRadius(8),
        HorizontalAlignment = HorizontalAlignment.Stretch,
        Background = ThemeBrushes.CardBg,
        BorderBrush = ThemeBrushes.Get("CardStrokeColorDefaultBrush"),
        BorderThickness = new Thickness(1),
        Child = child,
    };
}
