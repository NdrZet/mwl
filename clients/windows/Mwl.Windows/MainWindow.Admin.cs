using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Mwl.Windows.Services;
using Windows.ApplicationModel.DataTransfer;
using Windows.System;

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
        AdminContent.Children.Clear();
        AdminContent.Children.Add(new TextBlock
        {
            Text = Loc.Get("AdminTitle"),
            Style = (Style)Application.Current.Resources["TitleTextBlockStyle"],
        });

        var headerActions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        var openWebBtn = new Button { Content = Loc.Get("OpenWebAdmin") };
        openWebBtn.Click += async (_, _) =>
        {
            try
            {
                var url = new Uri(new Uri(_api.BaseUrl), "admin/");
                if (url.Scheme is "http" or "https")
                {
                    await Launcher.LaunchUriAsync(url);
                }
            }
            catch (Exception ex)
            {
                ShowStatus(ex.Message, InfoBarSeverity.Error);
            }
        };
        headerActions.Children.Add(openWebBtn);
        AdminContent.Children.Add(headerActions);

        // Library Scan card
        var scanPanel = new StackPanel { Spacing = 10 };
        var forceCheck = new CheckBox { Content = Loc.Get("ForceRescan") };
        var scanStatusText = new TextBlock { Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextWrapping = TextWrapping.Wrap };
        var startScanBtn = new Button { Content = Loc.Get("StartScan"), Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        startScanBtn.Click += async (_, _) =>
        {
            startScanBtn.IsEnabled = false;
            try
            {
                var job = await _api.StartScanAsync(forceRescan: forceCheck.IsChecked == true);
                _activeScanJobId = job.Id;
                scanStatusText.Text = $"Scan {job.Status}: {job.Processed}/{job.TotalFiles} (added {job.Added}, updated {job.Updated}, missing {job.Missing})";
                StartScanPolling(scanStatusText, startScanBtn);
            }
            catch (Exception ex)
            {
                ShowStatus(ex.Message, InfoBarSeverity.Error);
                startScanBtn.IsEnabled = true;
            }
        };
        scanPanel.Children.Add(startScanBtn);
        scanPanel.Children.Add(forceCheck);
        scanPanel.Children.Add(scanStatusText);

        try
        {
            var jobs = await _api.GetScanJobsAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            var running = jobs.FirstOrDefault(j => j.Status is "queued" or "running");
            if (running is not null)
            {
                _activeScanJobId = running.Id;
                startScanBtn.IsEnabled = false;
                scanStatusText.Text = $"Scan {running.Status}: {running.Processed}/{running.TotalFiles}";
                StartScanPolling(scanStatusText, startScanBtn);
            }
            else if (jobs.Count > 0)
            {
                var latest = jobs[0];
                scanStatusText.Text = $"Last scan ({latest.Status}): +{latest.Added} added, {latest.Updated} updated, {latest.Missing} missing";
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            scanStatusText.Text = ex.Message;
        }
        AdminContent.Children.Add(MakeCard(scanPanel));

        // Invites card
        var invitePanel = new StackPanel { Spacing = 10 };
        var emailBox = new TextBox { PlaceholderText = "Optional email hint", Width = 280, HorizontalAlignment = HorizontalAlignment.Left };
        var inviteResultBox = new TextBox { IsReadOnly = true, Visibility = Visibility.Collapsed };
        var copyInviteBtn = new Button { Content = Loc.Get("Copy"), Visibility = Visibility.Collapsed };
        copyInviteBtn.Click += (_, _) =>
        {
            try
            {
                var pkg = new DataPackage();
                pkg.SetText(inviteResultBox.Text);
                Clipboard.SetContent(pkg);
                ShowStatus("Invite code copied.", InfoBarSeverity.Success);
            }
            catch (Exception ex)
            {
                ShowStatus(ex.Message, InfoBarSeverity.Error);
            }
        };
        var createInviteBtn = new Button { Content = Loc.Get("CreateInvite") };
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
            catch (Exception ex)
            {
                ShowStatus(ex.Message, InfoBarSeverity.Error);
            }
            finally
            {
                createInviteBtn.IsEnabled = true;
            }
        };
        var inviteRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        inviteRow.Children.Add(emailBox);
        inviteRow.Children.Add(createInviteBtn);
        invitePanel.Children.Add(inviteRow);
        var createdRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        createdRow.Children.Add(inviteResultBox);
        createdRow.Children.Add(copyInviteBtn);
        invitePanel.Children.Add(createdRow);
        AdminContent.Children.Add(MakeCard(invitePanel));

        // Users card
        var usersPanel = new StackPanel { Spacing = 8 };
        usersPanel.Children.Add(new TextBlock { Text = Loc.Get("Users"), Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"] });
        try
        {
            var users = await _api.GetAdminUsersAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            if (users.Count == 0)
            {
                usersPanel.Children.Add(new TextBlock { Text = Loc.Get("EmptyUsers"), Foreground = GetThemeBrush("TextFillColorSecondaryBrush") });
            }
            foreach (var u in users)
            {
                var row = new Grid { ColumnSpacing = 12 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var meta = new StackPanel();
                meta.Children.Add(new TextBlock { Text = $"{u.Username} ({u.Role})", FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
                meta.Children.Add(new TextBlock { Text = u.IsActive ? "Active" : "Disabled", FontSize = 12, Foreground = GetThemeBrush("TextFillColorSecondaryBrush") });
                Grid.SetColumn(meta, 0);
                row.Children.Add(meta);

                var toggleBtn = new Button { Content = u.IsActive ? "Disable" : "Enable" };
                toggleBtn.IsEnabled = !string.Equals(u.Username, _tokens.CurrentSession?.Username, StringComparison.OrdinalIgnoreCase);
                toggleBtn.Click += async (_, _) =>
                {
                    toggleBtn.IsEnabled = false;
                    try
                    {
                        await _api.SetUserActiveAsync(u.Id, !u.IsActive);
                        await LoadAdminAsync();
                    }
                    catch (Exception ex)
                    {
                        toggleBtn.IsEnabled = true;
                        ShowStatus(ex.Message, InfoBarSeverity.Error);
                    }
                };
                Grid.SetColumn(toggleBtn, 1);
                row.Children.Add(toggleBtn);
                usersPanel.Children.Add(row);
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            usersPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextWrapping = TextWrapping.Wrap });
        }
        AdminContent.Children.Add(MakeCard(usersPanel));

        // Library roots card
        var rootsPanel = new StackPanel { Spacing = 6 };
        rootsPanel.Children.Add(new TextBlock { Text = Loc.Get("LibraryRoots"), Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"] });
        try
        {
            var roots = await _api.GetLibraryRootsAsync();
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            if (roots.Count == 0)
            {
                rootsPanel.Children.Add(new TextBlock { Text = Loc.Get("EmptyRoots"), Foreground = GetThemeBrush("TextFillColorSecondaryBrush") });
            }
            foreach (var r in roots)
            {
                rootsPanel.Children.Add(new TextBlock { Text = $"{r.Label} — {r.Path}", Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextWrapping = TextWrapping.Wrap });
            }
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _adminRenderVersion)) return;
            rootsPanel.Children.Add(new TextBlock { Text = ex.Message, Foreground = GetThemeBrush("TextFillColorSecondaryBrush"), TextWrapping = TextWrapping.Wrap });
        }
        AdminContent.Children.Add(MakeCard(rootsPanel));
    }

    private void StartScanPolling(TextBlock statusText, Button startBtn)
    {
        _scanPollTimer?.Stop();
        _isPollingScan = false;
        _scanPollTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        _scanPollTimer.Tick += async (_, _) =>
        {
            if (_isPollingScan) return;
            if (string.IsNullOrEmpty(_activeScanJobId))
            {
                _scanPollTimer.Stop();
                startBtn.IsEnabled = true;
                return;
            }
            _isPollingScan = true;
            try
            {
                var job = await _api.GetScanJobAsync(_activeScanJobId);
                statusText.Text = $"Scan {job.Status}: {job.Processed}/{job.TotalFiles} (added {job.Added}, updated {job.Updated}, missing {job.Missing})";
                if (job.Status is "completed" or "failed")
                {
                    _scanPollTimer.Stop();
                    _activeScanJobId = null;
                    startBtn.IsEnabled = true;
                    if (job.Status == "completed")
                    {
                        _ = _sync.SyncNowAsync(includeCatalog: true);
                    }
                }
            }
            catch
            {
                _scanPollTimer.Stop();
                startBtn.IsEnabled = true;
            }
            finally
            {
                _isPollingScan = false;
            }
        };
        _scanPollTimer.Start();
    }
}
