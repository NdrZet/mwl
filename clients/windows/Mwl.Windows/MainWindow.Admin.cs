using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Mwl.Windows.Services;
using Windows.ApplicationModel.DataTransfer;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private DispatcherTimer? _scanPollTimer;
    private string? _activeScanJobId;
    private bool _isPollingScan;
    private long _adminRenderVersion;

    private async Task LoadAdminAsync()
    {
        var version = Interlocked.Increment(ref _adminRenderVersion);
        _scanPollTimer?.Stop();
        AdminContent.Children.Clear();

        var titleRow = new Grid { ColumnSpacing = 12 };
        titleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        titleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        titleRow.Children.Add(new TextBlock
        {
            Text = Loc.Get("AdminTitle"),
            FontSize = 30,
            FontWeight = FontWeights.Bold,
            Foreground = ThemeBrushes.TextPrimary,
        });
        var openWebBtn = new Button
        {
            Content = Loc.Get("OpenWebAdmin"),
            Style = (Style)Application.Current.Resources["FluentAccentPillButtonStyle"],
        };
        openWebBtn.Click += (_, _) => OpenWebAdminInBrowser();
        Grid.SetColumn(openWebBtn, 1);
        titleRow.Children.Add(openWebBtn);
        AdminContent.Children.Add(titleRow);

        // Overview stats KPI row (best effort for v2 server)
        try
        {
            var ov = await _api.GetAdminOverviewAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            var kpi = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 24 };
            void AddKpi(string label, string val)
            {
                var sp = new StackPanel { Spacing = 2 };
                sp.Children.Add(new TextBlock { Text = val, FontSize = 20, FontWeight = FontWeights.Bold, Foreground = ThemeBrushes.Accent });
                sp.Children.Add(new TextBlock { Text = label, FontSize = 12, Foreground = ThemeBrushes.TextSecondary });
                kpi.Children.Add(sp);
            }
            AddKpi(Loc.Get("AdminTotalsTracks"), ov.Totals.AvailableTracks.ToString("N0"));
            AddKpi(Loc.Get("AdminTotalsAlbums"), ov.Totals.Albums.ToString("N0"));
            AddKpi(Loc.Get("AdminTotalsArtists"), ov.Totals.Artists.ToString("N0"));
            AddKpi(Loc.Get("AdminTotalsUsers"), ov.Totals.Users.ToString("N0"));
            AddKpi(Loc.Get("AdminTotalsPlays"), ov.Totals.TotalPlays.ToString("N0"));
            AdminContent.Children.Add(MakeCard(kpi));
        }
        catch { }

        // Library Scan card (with Start / Cancel / History)
        var scanPanel = new StackPanel { Spacing = 10 };
        scanPanel.Children.Add(new TextBlock { Text = Loc.Get("AdminScanTitle"), FontSize = 18, FontWeight = FontWeights.Bold, Foreground = ThemeBrushes.TextPrimary });
        var forceCheck = new CheckBox { Content = Loc.Get("ForceRescan") };
        var scanStatusText = new TextBlock { Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap };
        var scanActions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        var startScanBtn = new Button { Content = Loc.Get("StartScan"), Style = (Style)Application.Current.Resources["FluentAccentPillButtonStyle"] };
        var cancelScanBtn = new Button { Content = Loc.Get("CancelScan"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"], Visibility = Visibility.Collapsed };

        startScanBtn.Click += async (_, _) =>
        {
            startScanBtn.IsEnabled = false;
            try
            {
                var job = await _api.StartScanAsync(forceRescan: forceCheck.IsChecked == true);
                _activeScanJobId = job.Id;
                cancelScanBtn.Visibility = Visibility.Visible;
                scanStatusText.Text = $"Scan {job.Status}: {job.Processed}/{job.TotalFiles} (+{job.Added}, ~{job.Updated}, -{job.Missing})";
                StartScanPolling(scanStatusText, startScanBtn, cancelScanBtn, version);
            }
            catch (Exception ex)
            {
                ShowStatus(ex.Message, InfoBarSeverity.Error);
                startScanBtn.IsEnabled = true;
            }
        };
        cancelScanBtn.Click += async (_, _) =>
        {
            if (string.IsNullOrEmpty(_activeScanJobId)) return;
            cancelScanBtn.IsEnabled = false;
            try
            {
                await _api.CancelScanAsync(_activeScanJobId);
                ShowStatus(Loc.Get("AdminCancelRequested"), InfoBarSeverity.Informational);
            }
            catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
            finally { cancelScanBtn.IsEnabled = true; }
        };

        scanActions.Children.Add(startScanBtn);
        scanActions.Children.Add(cancelScanBtn);
        scanPanel.Children.Add(scanActions);
        scanPanel.Children.Add(forceCheck);
        scanPanel.Children.Add(scanStatusText);

        var historyPanel = new StackPanel { Spacing = 4 };
        try
        {
            var jobs = await _api.GetScanJobsAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            var running = jobs.FirstOrDefault(j => j.Status is "queued" or "running");
            if (running is not null)
            {
                _activeScanJobId = running.Id;
                startScanBtn.IsEnabled = false;
                cancelScanBtn.Visibility = Visibility.Visible;
                scanStatusText.Text = $"Scan {running.Status}: {running.Processed}/{running.TotalFiles}";
                StartScanPolling(scanStatusText, startScanBtn, cancelScanBtn, version);
            }
            else if (jobs.Count > 0)
            {
                var latest = jobs[0];
                scanStatusText.Text = $"Last scan ({latest.Status}): +{latest.Added} added, {latest.Updated} updated, {latest.Missing} missing";
            }

            if (jobs.Count > 0)
            {
                historyPanel.Children.Add(new TextBlock { Text = Loc.Get("ScanHistory"), FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = ThemeBrushes.TextPrimary, Margin = new Thickness(0, 6, 0, 2) });
                foreach (var j in jobs.Take(5))
                {
                    historyPanel.Children.Add(new TextBlock
                    {
                        Text = $"• [{j.Status}] {j.Processed}/{j.TotalFiles} (+{j.Added}, ~{j.Updated}, -{j.Missing})",
                        FontSize = 12,
                        Foreground = ThemeBrushes.TextSecondary,
                    });
                }
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            scanStatusText.Text = ex.Message;
        }
        scanPanel.Children.Add(historyPanel);
        AdminContent.Children.Add(MakeCard(scanPanel));

        // Invites card (create + list + revoke)
        var invitePanel = new StackPanel { Spacing = 10 };
        invitePanel.Children.Add(new TextBlock { Text = Loc.Get("Invites"), FontSize = 18, FontWeight = FontWeights.Bold, Foreground = ThemeBrushes.TextPrimary });
        var emailBox = new TextBox { PlaceholderText = Loc.Get("AdminInviteHintPlaceholder"), MinWidth = 140, HorizontalAlignment = HorizontalAlignment.Stretch };
        var inviteResultBox = new TextBox { IsReadOnly = true, MinWidth = 220, Visibility = Visibility.Collapsed };
        var copyInviteBtn = new Button { Content = Loc.Get("Copy"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"], Visibility = Visibility.Collapsed };
        copyInviteBtn.Click += (_, _) =>
        {
            try
            {
                var pkg = new DataPackage();
                pkg.SetText(inviteResultBox.Text);
                Clipboard.SetContent(pkg);
                ShowStatus(Loc.Get("InviteCopied"), InfoBarSeverity.Success);
            }
            catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
        };
        var createInviteBtn = new Button { Content = Loc.Get("CreateInvite"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
        createInviteBtn.Click += async (_, _) =>
        {
            createInviteBtn.IsEnabled = false;
            try
            {
                var created = await _api.CreateInviteAsync(emailBox.Text, ttlHours: 72);
                inviteResultBox.Text = created.InviteCode;
                inviteResultBox.Visibility = Visibility.Visible;
                copyInviteBtn.Visibility = Visibility.Visible;
            }
            catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
            finally { createInviteBtn.IsEnabled = true; }
        };
        var inviteRow = new Grid { ColumnSpacing = 8 };
        inviteRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        inviteRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(emailBox, 0);
        Grid.SetColumn(createInviteBtn, 1);
        inviteRow.Children.Add(emailBox);
        inviteRow.Children.Add(createInviteBtn);
        invitePanel.Children.Add(inviteRow);
        var createdRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        createdRow.Children.Add(inviteResultBox);
        createdRow.Children.Add(copyInviteBtn);
        invitePanel.Children.Add(createdRow);

        try
        {
            var invites = await _api.GetInvitesAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            foreach (var inv in invites.Take(10))
            {
                var row = new Grid { ColumnSpacing = 12 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var status = string.IsNullOrEmpty(inv.UsedAt) ? Loc.Get("AdminUnused") : $"Used by {inv.UsedByUsername ?? "user"}";
                row.Children.Add(new TextBlock
                {
                    Text = $"{(string.IsNullOrEmpty(inv.EmailHint) ? Loc.Get("AdminInvite") : inv.EmailHint)} · {status}",
                    FontSize = 12.5,
                    Foreground = ThemeBrushes.TextSecondary,
                    VerticalAlignment = VerticalAlignment.Center,
                });
                if (string.IsNullOrEmpty(inv.UsedAt))
                {
                    var revokeBtn = new Button { Content = Loc.Get("Delete"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"], Padding = new Thickness(10, 3, 10, 3), MinHeight = 26, FontSize = 12 };
                    var invId = inv.Id;
                    revokeBtn.Click += async (_, _) =>
                    {
                        try { await _api.DeleteInviteAsync(invId); await LoadAdminAsync(); }
                        catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); }
                    };
                    Grid.SetColumn(revokeBtn, 1);
                    row.Children.Add(revokeBtn);
                }
                invitePanel.Children.Add(row);
            }
        }
        catch { }
        AdminContent.Children.Add(MakeCard(invitePanel));

        // Users card
        var usersPanel = new StackPanel { Spacing = 8 };
        usersPanel.Children.Add(new TextBlock { Text = Loc.Get("Users"), FontSize = 18, FontWeight = FontWeights.Bold, Foreground = ThemeBrushes.TextPrimary });
        try
        {
            var users = await _api.GetAdminUsersAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            if (users.Count == 0) usersPanel.Children.Add(new TextBlock { Text = Loc.Get("EmptyUsers"), Foreground = ThemeBrushes.TextSecondary });
            foreach (var u in users)
            {
                var row = new Grid { ColumnSpacing = 12 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var meta = new StackPanel();
                meta.Children.Add(new TextBlock { Text = $"{u.Username} ({u.Role})", FontWeight = FontWeights.SemiBold, Foreground = ThemeBrushes.TextPrimary });
                meta.Children.Add(new TextBlock { Text = u.IsActive ? Loc.Get("AdminActive") : Loc.Get("AdminDisabled"), FontSize = 12, Foreground = ThemeBrushes.TextSecondary });
                Grid.SetColumn(meta, 0);
                row.Children.Add(meta);
                var toggleBtn = new Button { Content = u.IsActive ? Loc.Get("AdminDisable") : Loc.Get("AdminEnable"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
                toggleBtn.IsEnabled = !string.Equals(u.Username, _tokens.CurrentSession?.Username, StringComparison.OrdinalIgnoreCase);
                toggleBtn.Click += async (_, _) =>
                {
                    toggleBtn.IsEnabled = false;
                    try { await _api.SetUserActiveAsync(u.Id, !u.IsActive); await LoadAdminAsync(); }
                    catch (Exception ex) { toggleBtn.IsEnabled = true; ShowStatus(ex.Message, InfoBarSeverity.Error); }
                };
                Grid.SetColumn(toggleBtn, 1);
                row.Children.Add(toggleBtn);
                usersPanel.Children.Add(row);
            }
        }
        catch (Exception ex)
        {
            if (version == Interlocked.Read(ref _adminRenderVersion))
                usersPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap });
        }
        AdminContent.Children.Add(MakeCard(usersPanel));

        // Library roots card (list + add root, responsive Grid row)
        var rootsPanel = new StackPanel { Spacing = 8 };
        rootsPanel.Children.Add(new TextBlock { Text = Loc.Get("LibraryRoots"), FontSize = 18, FontWeight = FontWeights.Bold, Foreground = ThemeBrushes.TextPrimary });
        var addRootRow = new Grid { ColumnSpacing = 8 };
        addRootRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MinWidth = 100 });
        addRootRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star), MinWidth = 140 });
        addRootRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var labelBox = new TextBox { PlaceholderText = Loc.Get("RootLabel"), HorizontalAlignment = HorizontalAlignment.Stretch };
        var pathBox = new TextBox { PlaceholderText = Loc.Get("RootPath"), HorizontalAlignment = HorizontalAlignment.Stretch };
        var addRootBtn = new Button { Content = Loc.Get("AddRoot"), Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"] };
        addRootBtn.Click += async (_, _) =>
        {
            var l = labelBox.Text.Trim();
            var p = pathBox.Text.Trim();
            if (string.IsNullOrEmpty(l) || string.IsNullOrEmpty(p)) return;
            addRootBtn.IsEnabled = false;
            try { await _api.CreateLibraryRootAsync(l, p); await LoadAdminAsync(); }
            catch (Exception ex) { ShowStatus(ex.Message, InfoBarSeverity.Error); addRootBtn.IsEnabled = true; }
        };
        Grid.SetColumn(labelBox, 0);
        Grid.SetColumn(pathBox, 1);
        Grid.SetColumn(addRootBtn, 2);
        addRootRow.Children.Add(labelBox);
        addRootRow.Children.Add(pathBox);
        addRootRow.Children.Add(addRootBtn);
        rootsPanel.Children.Add(addRootRow);

        try
        {
            var roots = await _api.GetLibraryRootsAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            if (roots.Count == 0) rootsPanel.Children.Add(new TextBlock { Text = Loc.Get("EmptyRoots"), Foreground = ThemeBrushes.TextSecondary });
            foreach (var r in roots)
            {
                rootsPanel.Children.Add(new TextBlock { Text = $"{r.Label} — {r.Path}", Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap });
            }
        }
        catch (Exception ex)
        {
            if (version == Interlocked.Read(ref _adminRenderVersion))
                rootsPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap });
        }
        AdminContent.Children.Add(MakeCard(rootsPanel));

        // Background Import / Auto-Ingest Jobs card (admin-only monitoring)
        var importPanel = new StackPanel { Spacing = 8 };
        var importHeader = new Grid { ColumnSpacing = 8 };
        importHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        importHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        importHeader.Children.Add(new TextBlock
        {
            Text = Loc.Get("ImportJobs"),
            FontSize = 18,
            FontWeight = FontWeights.Bold,
            Foreground = ThemeBrushes.TextPrimary,
            VerticalAlignment = VerticalAlignment.Center,
        });
        var refreshJobsBtn = new Button
        {
            Content = Loc.Get("AdminRefresh"),
            Style = (Style)Application.Current.Resources["FluentOutlinedPillButtonStyle"],
        };
        refreshJobsBtn.Click += async (_, _) => await LoadAdminAsync();
        Grid.SetColumn(refreshJobsBtn, 1);
        importHeader.Children.Add(refreshJobsBtn);
        importPanel.Children.Add(importHeader);

        try
        {
            var jobs = await _api.GetImportJobsAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            if (jobs.Count == 0)
            {
                importPanel.Children.Add(new TextBlock { Text = Loc.Get("NoImportJobs"), Foreground = ThemeBrushes.TextSecondary });
            }
            else
            {
                foreach (var j in jobs.Take(12))
                {
                    var pct = j.Progress <= 1.0 ? j.Progress * 100.0 : j.Progress;
                    var statusSuffix = j.Status is "queued" or "running" ? $" ({pct:0}%)" : string.Empty;
                    var rowText = $"• [{j.Status.ToUpperInvariant()}{statusSuffix}] {j.Artist} — {j.Title} ({j.Mode})";
                    importPanel.Children.Add(new TextBlock
                    {
                        Text = string.IsNullOrWhiteSpace(j.Error) ? rowText : $"{rowText} — {j.Error}",
                        FontSize = 12.5,
                        Foreground = j.Status == "failed" ? ThemeBrushes.CriticalText : ThemeBrushes.TextSecondary,
                        TextWrapping = TextWrapping.Wrap,
                    });
                }
            }
        }
        catch (Exception ex)
        {
            if (version == Interlocked.Read(ref _adminRenderVersion))
                importPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = ThemeBrushes.TextSecondary, TextWrapping = TextWrapping.Wrap });
        }
        AdminContent.Children.Add(MakeCard(importPanel));
    }

    private void StartScanPolling(TextBlock statusText, Button startBtn, Button cancelBtn, long version)
    {
        _scanPollTimer?.Stop();
        _isPollingScan = false;
        _scanPollTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        _scanPollTimer.Tick += async (_, _) =>
        {
            if (_cleanedUp || _activeNav != "admin" || version != Interlocked.Read(ref _adminRenderVersion))
            {
                _scanPollTimer.Stop();
                return;
            }
            if (_isPollingScan) return;
            if (string.IsNullOrEmpty(_activeScanJobId))
            {
                _scanPollTimer.Stop();
                startBtn.IsEnabled = true;
                cancelBtn.Visibility = Visibility.Collapsed;
                return;
            }
            _isPollingScan = true;
            try
            {
                var job = await _api.GetScanJobAsync(_activeScanJobId);
                if (version != Interlocked.Read(ref _adminRenderVersion)) return;
                statusText.Text = $"Scan {job.Status}: {job.Processed}/{job.TotalFiles} (+{job.Added}, ~{job.Updated}, -{job.Missing})";
                if (job.Status is "completed" or "failed" or "cancelled")
                {
                    _scanPollTimer.Stop();
                    _activeScanJobId = null;
                    startBtn.IsEnabled = true;
                    cancelBtn.Visibility = Visibility.Collapsed;
                    if (job.Status == "completed")
                    {
                        await _sync.SyncNowAsync(includeCatalog: true);
                        _ = LoadLibrarySidebarAsync();
                        if (_activeNav == "admin") await LoadAdminAsync();
                    }
                }
            }
            catch
            {
                _scanPollTimer.Stop();
                startBtn.IsEnabled = true;
                cancelBtn.Visibility = Visibility.Collapsed;
            }
            finally { _isPollingScan = false; }
        };
        _scanPollTimer.Start();
    }
}
