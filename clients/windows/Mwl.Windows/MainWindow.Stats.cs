using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Mwl.Core.Sync;
using Mwl.Windows.Services;

namespace Mwl.Windows;

public sealed partial class MainWindow
{
    private long _statsRenderVersion;

    private async Task LoadStatsAsync()
    {
        var version = Interlocked.Increment(ref _statsRenderVersion);
        StatsContent.Children.Clear();
        var range = _settings.Data.StatsRange is "7d" or "30d" or "all" ? _settings.Data.StatsRange : "30d";

        StatsContent.Children.Add(new TextBlock
        {
            Text = Loc.Get("StatsTitle"),
            FontSize = 30,
            FontWeight = FontWeights.Bold,
            Foreground = ThemeBrushes.TextPrimary,
        });

        var filterBar = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        foreach (var (key, labelKey) in new[] { ("7d", "Stats7d"), ("30d", "Stats30d"), ("all", "StatsAll") })
        {
            var btn = new Button
            {
                Content = Loc.Get(labelKey),
                Style = (Style)Application.Current.Resources[key == range ? "FluentPillActiveButtonStyle" : "FluentPillButtonStyle"],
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

        if (_isOffline)
        {
            StatsContent.Children.Add(new TextBlock
            {
                Text = Loc.Get("OfflineBanner"),
                Foreground = ThemeBrushes.TextSecondary,
                TextWrapping = TextWrapping.Wrap,
            });
            return;
        }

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
                Text = $"{rangeLabel} · {Loc.FormatPlays(stats.PlayCount)} · {Loc.FormatMinutes(stats.TotalListenedSec / 60.0)}",
                FontSize = 16,
                FontWeight = FontWeights.SemiBold,
                Foreground = ThemeBrushes.TextPrimary,
                TextWrapping = TextWrapping.Wrap,
            }));

            if (stats.TopTracks.Count == 0 && stats.TopArtists.Count == 0)
            {
                StatsContent.Children.Add(new TextBlock
                {
                    Text = Loc.Get("EmptyStats"),
                    Foreground = ThemeBrushes.TextSecondary,
                    TextWrapping = TextWrapping.Wrap,
                });
            }

            if (stats.TopTracks.Count > 0)
            {
                StatsContent.Children.Add(new TextBlock
                {
                    Text = Loc.Get("TopTracks"),
                    FontSize = 20,
                    FontWeight = FontWeights.Bold,
                    Foreground = ThemeBrushes.TextPrimary,
                    Margin = new Thickness(0, 8, 0, 0),
                });
                foreach (var t in stats.TopTracks)
                {
                    var row = new Grid { ColumnSpacing = 12 };
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(44) });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                    var thumbImg = new Image { Stretch = Stretch.UniformToFill };
                    var thumbIcon = new FontIcon { Glyph = "\uE8D6", FontSize = 14, Foreground = ThemeBrushes.TextSubtle, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
                    var thumbGrid = new Grid();
                    thumbGrid.Children.Add(thumbIcon);
                    thumbGrid.Children.Add(thumbImg);
                    var thumbBorder = new Border
                    {
                        Width = 44,
                        Height = 44,
                        CornerRadius = new CornerRadius(4),
                        Background = ThemeBrushes.Get("ControlFillColorSecondaryBrush"),
                        Child = thumbGrid,
                    };
                    Grid.SetColumn(thumbBorder, 0);
                    row.Children.Add(thumbBorder);

                    var meta = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Spacing = 2 };
                    meta.Children.Add(new TextBlock { Text = t.Title, FontWeight = FontWeights.SemiBold, Foreground = ThemeBrushes.TextPrimary, TextTrimming = TextTrimming.CharacterEllipsis });
                    meta.Children.Add(new TextBlock { Text = t.ArtistName, FontSize = 12.5, Foreground = ThemeBrushes.TextSecondary, TextTrimming = TextTrimming.CharacterEllipsis });
                    Grid.SetColumn(meta, 1);
                    row.Children.Add(meta);

                    var countText = new TextBlock
                    {
                        Text = Loc.FormatPlays(t.PlayCount),
                        VerticalAlignment = VerticalAlignment.Center,
                        Foreground = ThemeBrushes.Accent,
                        FontWeight = FontWeights.SemiBold,
                        FontSize = 12.5,
                    };
                    Grid.SetColumn(countText, 2);
                    row.Children.Add(countText);

                    StatsContent.Children.Add(MakeCard(row, padding: 12));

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
                                    thumbImg.Source = CoverLoaderService.CreateBitmapFromFile(path, decodePixelWidth: 44);
                                    thumbIcon.Visibility = Visibility.Collapsed;
                                });
                            }
                        }
                        catch { }
                    });
                }
            }

            if (stats.TopArtists.Count > 0)
            {
                StatsContent.Children.Add(new TextBlock
                {
                    Text = Loc.Get("TopArtists"),
                    FontSize = 20,
                    FontWeight = FontWeights.Bold,
                    Foreground = ThemeBrushes.TextPrimary,
                    Margin = new Thickness(0, 8, 0, 0),
                });
                foreach (var a in stats.TopArtists)
                {
                    StatsContent.Children.Add(MakeCard(new TextBlock
                    {
                        Text = $"{a.Name} · {Loc.FormatPlays(a.PlayCount)}",
                        Foreground = ThemeBrushes.TextPrimary,
                        FontSize = 14,
                    }, padding: 12));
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
                Foreground = ThemeBrushes.TextSecondary,
                TextWrapping = TextWrapping.Wrap,
            });
        }
        catch (Exception ex)
        {
            if (version != Interlocked.Read(ref _statsRenderVersion)) return;
            ShowStatus(ex.Message, InfoBarSeverity.Error);
        }
    }
}
