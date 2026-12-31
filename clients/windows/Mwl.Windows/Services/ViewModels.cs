using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Windows.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Mwl.Core.Media;
using Mwl.Core.Models;

namespace Mwl.Windows.Services;

public abstract class ObservableObject : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;

    protected void SetProperty<T>(ref T field, T value, [CallerMemberName] string? name = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return;
        field = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
    }

    protected void RaisePropertyChanged([CallerMemberName] string? name = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
}

public sealed class RelayCommand : ICommand
{
    private readonly Action<object?> _execute;
    private readonly Func<object?, bool>? _canExecute;

    public event EventHandler? CanExecuteChanged;

    public RelayCommand(Action execute, Func<bool>? canExecute = null)
    {
        _execute = _ => execute();
        _canExecute = canExecute is null ? null : _ => canExecute();
    }

    public RelayCommand(Action<object?> execute, Func<object?, bool>? canExecute = null)
    {
        _execute = execute;
        _canExecute = canExecute;
    }

    public bool CanExecute(object? parameter) => _canExecute?.Invoke(parameter) ?? true;
    public void Execute(object? parameter) => _execute(parameter);
    public void RaiseCanExecuteChanged() => CanExecuteChanged?.Invoke(this, EventArgs.Empty);
}

internal static class ThemeBrushes
{
    private static WeakReference<FrameworkElement>? _themeRoot;
    private static readonly Dictionary<string, WeakReference<Microsoft.UI.Xaml.Controls.Border>> Probes = new(StringComparer.Ordinal);

    public static void SetThemeRoot(FrameworkElement root) => _themeRoot = new WeakReference<FrameworkElement>(root);

    public static void RegisterProbe(string key, Microsoft.UI.Xaml.Controls.Border probe) =>
        Probes[key] = new WeakReference<Microsoft.UI.Xaml.Controls.Border>(probe);

    public static ElementTheme EffectiveTheme
    {
        get
        {
            if (_themeRoot is not null && _themeRoot.TryGetTarget(out var root))
            {
                var actual = root.ActualTheme;
                if (actual is ElementTheme.Light or ElementTheme.Dark) return actual;
            }
            return Application.Current.RequestedTheme == ApplicationTheme.Light
                ? ElementTheme.Light
                : ElementTheme.Dark;
        }
    }

    public static bool IsLightTheme => EffectiveTheme == ElementTheme.Light;

    public static Brush Get(string key)
    {
        // 1. Live WinUI 3 ThemeResource probe (accurate immediately after RootGrid.RequestedTheme changes,
        //    including system accent color variants and High Contrast).
        if (Probes.TryGetValue(key, out var probeRef) && probeRef.TryGetTarget(out var probe) && probe.Background is Brush probeBrush)
        {
            return probeBrush;
        }

        // 2. Walk ResourceDictionary.ThemeDictionaries for the active ElementTheme (for custom Fluent* tokens).
        var theme = EffectiveTheme;
        var primary = theme == ElementTheme.Light ? "Light" : "Dark";
        var fallback = theme == ElementTheme.Light ? "Light" : "Default";
        if (TryResolveFromDictionary(Application.Current.Resources, key, primary, fallback, out var themedBrush))
        {
            return themedBrush;
        }

        // 3. Fallback to direct application resources lookup.
        if (Application.Current.Resources.TryGetValue(key, out var val) && val is Brush brush)
        {
            return brush;
        }

        return new SolidColorBrush(Microsoft.UI.Colors.Gray);
    }

    private static bool TryResolveFromDictionary(
        ResourceDictionary dict,
        string key,
        string primaryTheme,
        string fallbackTheme,
        out Brush brush)
    {
        for (var i = dict.MergedDictionaries.Count - 1; i >= 0; i--)
        {
            if (TryResolveFromDictionary(dict.MergedDictionaries[i], key, primaryTheme, fallbackTheme, out brush))
                return true;
        }

        if (dict.ThemeDictionaries.Count > 0)
        {
            if (TryGetThemeDictBrush(dict.ThemeDictionaries, primaryTheme, key, out brush)
                || TryGetThemeDictBrush(dict.ThemeDictionaries, fallbackTheme, key, out brush))
            {
                return true;
            }
        }

        if (dict.TryGetValue(key, out var direct) && direct is Brush directBrush)
        {
            brush = directBrush;
            return true;
        }

        brush = null!;
        return false;
    }

    private static bool TryGetThemeDictBrush(IDictionary<object, object> themeDicts, string themeKey, string key, out Brush brush)
    {
        if (themeDicts.TryGetValue(themeKey, out var obj) && obj is ResourceDictionary subDict
            && subDict.TryGetValue(key, out var val) && val is Brush found)
        {
            brush = found;
            return true;
        }
        brush = null!;
        return false;
    }

    public static Brush Accent => Get("AccentTextFillColorPrimaryBrush");
    public static Brush AccentFill => Get("AccentFillColorDefaultBrush");
    public static Brush TextPrimary => Get("TextFillColorPrimaryBrush");
    public static Brush TextSecondary => Get("TextFillColorSecondaryBrush");
    public static Brush TextSubtle => Get("TextFillColorTertiaryBrush");
    public static Brush CardBg => Get("CardBackgroundFillColorDefaultBrush");
    public static Brush ControlBg => Get("ControlFillColorDefaultBrush");
    public static Brush ControlStroke => Get("ControlStrokeColorDefaultBrush");
    public static Brush CriticalText => Get("SystemFillColorCriticalBrush");

    public static global::Windows.UI.Color AccentColor =>
        AccentFill is SolidColorBrush scb ? scb.Color : global::Windows.UI.Color.FromArgb(255, 0, 120, 212);
}

public sealed record NavRoute(string Key, string? EntityId = null, string? Query = null);

public sealed class PlaylistRowItem : ObservableObject
{
    public string Id => Playlist.Id;
    public string Name => Playlist.Name;
    public string TrackCountLabel => Loc.FormatTracks(Playlist.TrackCount);
    public PlaylistDto Playlist { get; set; }
    public string DeleteLabel => Loc.Get("Delete");
    public ICommand? DeleteCommand { get; set; }

    public PlaylistRowItem(PlaylistDto playlist, Action<PlaylistDto>? onDelete = null)
    {
        Playlist = playlist;
        if (onDelete is not null) DeleteCommand = new RelayCommand(() => onDelete(Playlist));
    }

    public void RefreshLocalization()
    {
        RaisePropertyChanged(nameof(TrackCountLabel));
        RaisePropertyChanged(nameof(DeleteLabel));
    }

    public override string ToString() => Name;
}

public sealed class TrackRowViewModel : ObservableObject
{
    private string _qualityBadge;
    private string _qualityFullTooltip;
    private bool _isExternal;
    private bool _isLiked;
    private bool _isPinned;
    private bool _isCurrent;
    private bool _isHovered;
    private bool _isPlaying;
    private BitmapImage? _coverImage;
    private int _indexNumber;

    public TrackDto Track { get; private set; }
    public string Id => Track.Id;
    public string Title => Track.Title;
    public string ArtistName => Track.ArtistName;
    public string AlbumTitle => Track.AlbumTitle;
    public string DurationDisplay { get; }
    public string PlayCountDisplay { get; }
    public string QualityBadge => _qualityBadge;
    public string QualityFullTooltip => _qualityFullTooltip;
    public bool IsExternal => _isExternal;
    public string? ExternalProvider { get; }
    public string? ExternalId { get; }
    public string? ExternalCoverUrl { get; }

    public static bool GlobalShowQualityBadges { get; set; } = true;

    public Visibility QualityVisibility => GlobalShowQualityBadges && !string.IsNullOrEmpty(QualityBadge) ? Visibility.Visible : Visibility.Collapsed;
    public Visibility LocalActionsVisibility => IsExternal ? Visibility.Collapsed : Visibility.Visible;
    public Visibility RemoveFromPlaylistVisibility { get; }

    public ICommand? ToggleLikeCommand { get; set; }
    public ICommand? TogglePinCommand { get; set; }
    public ICommand? MoreCommand { get; set; }

    public int IndexNumber
    {
        get => _indexNumber;
        set => SetProperty(ref _indexNumber, value);
    }

    public TrackRowViewModel(
        TrackDto track,
        int indexNumber,
        bool isPinned,
        bool isCurrent,
        bool isPlaying = false,
        bool canRemoveFromPlaylist = false,
        bool isExternal = false,
        string? externalProvider = null,
        string? externalId = null,
        string? externalCoverUrl = null,
        long playCount = 0)
    {
        Track = track;
        _indexNumber = indexNumber;
        _isLiked = track.IsLiked;
        _isPinned = isPinned;
        _isCurrent = isCurrent;
        _isPlaying = isPlaying;
        _isExternal = isExternal;
        ExternalProvider = externalProvider;
        ExternalId = externalId;
        ExternalCoverUrl = externalCoverUrl;
        DurationDisplay = FormatTime(TimeSpan.FromSeconds(Math.Max(0, track.DurationSec)));
        PlayCountDisplay = playCount > 0 ? playCount.ToString("N0") : string.Empty;
        _qualityBadge = AudioQualityFormatter.FormatCompactBadge(track);
        _qualityFullTooltip = AudioQualityFormatter.FormatFullBadge(track);
        RemoveFromPlaylistVisibility = canRemoveFromPlaylist ? Visibility.Visible : Visibility.Collapsed;
    }

    public void UpdateTrack(TrackDto updated)
    {
        Track = updated;
        _isLiked = updated.IsLiked;
        _isExternal = updated.IsExternal;
        _qualityBadge = AudioQualityFormatter.FormatCompactBadge(updated);
        _qualityFullTooltip = AudioQualityFormatter.FormatFullBadge(updated);
        RaisePropertyChanged(nameof(Id));
        RaisePropertyChanged(nameof(Title));
        RaisePropertyChanged(nameof(ArtistName));
        RaisePropertyChanged(nameof(AlbumTitle));
        RaisePropertyChanged(nameof(IsExternal));
        RaisePropertyChanged(nameof(LocalActionsVisibility));
        RaisePropertyChanged(nameof(QualityBadge));
        RaisePropertyChanged(nameof(QualityFullTooltip));
        RaisePropertyChanged(nameof(QualityVisibility));
        RaisePropertyChanged(nameof(LikeGlyph));
        RaisePropertyChanged(nameof(LikeBrush));
    }

    public bool IsLiked
    {
        get => _isLiked;
        set
        {
            if (_isLiked == value) return;
            _isLiked = value;
            Track = Track with { IsLiked = value };
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(LikeGlyph));
            RaisePropertyChanged(nameof(LikeBrush));
            RaisePropertyChanged(nameof(LikeTooltip));
        }
    }

    public bool IsPinned
    {
        get => _isPinned;
        set
        {
            if (_isPinned == value) return;
            _isPinned = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(OfflineGlyph));
            RaisePropertyChanged(nameof(OfflineTooltip));
            RaisePropertyChanged(nameof(OfflineBrush));
        }
    }

    public bool IsCurrent
    {
        get => _isCurrent;
        set
        {
            if (_isCurrent == value) return;
            _isCurrent = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(TitleBrush));
            RaisePropertyChanged(nameof(IndexBrush));
            RaisePropertyChanged(nameof(IndexNumberVisibility));
            RaisePropertyChanged(nameof(HoverPlayVisibility));
            RaisePropertyChanged(nameof(EqualizerVisibility));
        }
    }

    public bool IsPlaying
    {
        get => _isPlaying;
        set
        {
            if (_isPlaying == value) return;
            _isPlaying = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(IndexNumberVisibility));
            RaisePropertyChanged(nameof(HoverPlayVisibility));
            RaisePropertyChanged(nameof(EqualizerVisibility));
        }
    }

    public bool IsHovered
    {
        get => _isHovered;
        set
        {
            if (_isHovered == value) return;
            _isHovered = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(IndexNumberVisibility));
            RaisePropertyChanged(nameof(HoverPlayVisibility));
            RaisePropertyChanged(nameof(EqualizerVisibility));
        }
    }

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public Visibility HasCover => _coverImage is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoCoverVisibility => _coverImage is null ? Visibility.Visible : Visibility.Collapsed;
    public Visibility IndexNumberVisibility => !_isHovered && !(_isCurrent && _isPlaying) ? Visibility.Visible : Visibility.Collapsed;
    public Visibility HoverPlayVisibility => _isHovered ? Visibility.Visible : Visibility.Collapsed;
    public Visibility EqualizerVisibility => !_isHovered && _isCurrent && _isPlaying ? Visibility.Visible : Visibility.Collapsed;

    public string LikeGlyph => _isLiked ? "\uE73E" : "\uEB51";
    public Brush LikeBrush => _isLiked ? ThemeBrushes.Accent : ThemeBrushes.TextSecondary;
    public string OfflineGlyph => _isPinned ? "\uE73E" : "\uE896";
    public string OfflineTooltip => Loc.Get(_isPinned ? "SavedOfflineTooltip" : "SaveOfflineTooltip");
    public Brush OfflineBrush => _isPinned ? ThemeBrushes.Accent : ThemeBrushes.TextSecondary;
    public Brush TitleBrush => _isCurrent ? ThemeBrushes.Accent : ThemeBrushes.TextPrimary;
    public Brush IndexBrush => _isCurrent ? ThemeBrushes.Accent : ThemeBrushes.TextSecondary;

    public string LikeTooltip => Loc.Get(_isLiked ? "Unlike" : "Like");
    public string MoreActionsTooltip => Loc.Get("MoreActions");

    public void RefreshThemeBrushes()
    {
        RaisePropertyChanged(nameof(LikeBrush));
        RaisePropertyChanged(nameof(OfflineBrush));
        RaisePropertyChanged(nameof(TitleBrush));
        RaisePropertyChanged(nameof(IndexBrush));
        RaisePropertyChanged(nameof(OfflineTooltip));
        RaisePropertyChanged(nameof(LikeTooltip));
        RaisePropertyChanged(nameof(MoreActionsTooltip));
        RaisePropertyChanged(nameof(QualityVisibility));
    }

    public void RefreshQualityVisibility() => RaisePropertyChanged(nameof(QualityVisibility));

    public override string ToString() => string.IsNullOrWhiteSpace(ArtistName) ? Title : $"{Title} — {ArtistName}";

    public static string FormatTime(TimeSpan time)
    {
        if (time < TimeSpan.Zero || double.IsNaN(time.TotalSeconds) || double.IsInfinity(time.TotalSeconds))
            return "0:00";
        return time.TotalHours >= 1 ? time.ToString(@"h\:mm\:ss") : time.ToString(@"m\:ss");
    }
}

public sealed class QueueItemViewModel : ObservableObject
{
    private int _queueIndex;
    private bool _isCurrent;
    private BitmapImage? _coverImage;

    public TrackDto Track { get; }
    public string Title => Track.Title;
    public string ArtistName => Track.ArtistName;
    public string DurationDisplay { get; }
    public ICommand? RemoveCommand { get; set; }

    public Visibility RemoveVisibility => RemoveCommand is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility HasCover => _coverImage is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoCoverVisibility => _coverImage is null ? Visibility.Visible : Visibility.Collapsed;

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public int QueueIndex
    {
        get => _queueIndex;
        set => SetProperty(ref _queueIndex, value);
    }

    public bool IsCurrent
    {
        get => _isCurrent;
        set
        {
            if (_isCurrent == value) return;
            _isCurrent = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(TitleBrush));
        }
    }

    public Brush TitleBrush => _isCurrent ? ThemeBrushes.Accent : ThemeBrushes.TextPrimary;
    public string RemoveTooltip => Loc.Get("Remove");

    public void RefreshThemeBrushes()
    {
        RaisePropertyChanged(nameof(TitleBrush));
        RaisePropertyChanged(nameof(RemoveTooltip));
    }

    public QueueItemViewModel(TrackDto track, int queueIndex, bool isCurrent, Action<int>? onRemove = null)
    {
        Track = track;
        _queueIndex = queueIndex;
        _isCurrent = isCurrent;
        DurationDisplay = TrackRowViewModel.FormatTime(TimeSpan.FromSeconds(Math.Max(0, track.DurationSec)));
        if (onRemove is not null) RemoveCommand = new RelayCommand(() => onRemove(QueueIndex));
    }

    public override string ToString() => string.IsNullOrWhiteSpace(ArtistName) ? Title : $"{Title} — {ArtistName}";
}

public sealed class AlbumCardViewModel : ObservableObject
{
    private BitmapImage? _coverImage;
    private bool _isHovered;

    public AlbumDto Album { get; }
    public string Id => Album.Id;
    public string Title => Album.Title;
    public string Subtitle => Album.Year.HasValue ? $"{Album.Year} · {Album.AlbumArtist}" : Album.AlbumArtist;
    public string TrackCountLabel => Loc.FormatTracks(Album.TrackCount);
    public string PlayTooltip => Loc.Get("Play");
    public double PlayButtonOpacity => _isHovered ? 1.0 : 0.0;
    public ICommand? PlayCommand { get; set; }

    public AlbumCardViewModel(AlbumDto album, Action<AlbumDto>? onPlay = null)
    {
        Album = album;
        if (onPlay is not null) PlayCommand = new RelayCommand(() => onPlay(Album));
    }

    public bool IsHovered
    {
        get => _isHovered;
        set
        {
            if (_isHovered == value) return;
            _isHovered = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(PlayButtonOpacity));
        }
    }

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public Visibility HasCover => _coverImage is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoCoverVisibility => _coverImage is null ? Visibility.Visible : Visibility.Collapsed;

    public void RefreshLocalization()
    {
        RaisePropertyChanged(nameof(TrackCountLabel));
        RaisePropertyChanged(nameof(PlayTooltip));
    }

    public override string ToString() => string.IsNullOrWhiteSpace(Subtitle) ? Title : $"{Title} · {Subtitle}";
}

public sealed class ArtistCardViewModel : ObservableObject
{
    private BitmapImage? _coverImage;
    private bool _isHovered;

    public ArtistDto Artist { get; }
    public string Id => Artist.Id;
    public string Name => Artist.Name;
    public bool IsExternal { get; }
    public string? ExternalImageUrl { get; }
    public string Subtitle => IsExternal || Artist.TrackCount <= 0 ? Loc.Get("ArtistEyebrow") : Loc.FormatTracks(Artist.TrackCount);
    public double PlayButtonOpacity => _isHovered ? 1.0 : 0.0;
    public ICommand? PlayCommand { get; set; }

    public ArtistCardViewModel(ArtistDto artist, bool isExternal = false, string? externalImageUrl = null, Action<ArtistDto>? onPlay = null)
    {
        Artist = artist;
        IsExternal = isExternal || artist.IsExternal || (!string.IsNullOrEmpty(artist.Id) && artist.Id.StartsWith("ext:", StringComparison.OrdinalIgnoreCase));
        ExternalImageUrl = externalImageUrl;
        if (onPlay is not null) PlayCommand = new RelayCommand(() => onPlay(Artist));
    }

    public override string ToString() => Name;

    public bool IsHovered
    {
        get => _isHovered;
        set
        {
            if (_isHovered == value) return;
            _isHovered = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(PlayButtonOpacity));
        }
    }

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public Visibility HasCover => _coverImage is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoCoverVisibility => _coverImage is null ? Visibility.Visible : Visibility.Collapsed;

    public void RefreshLocalization() => RaisePropertyChanged(nameof(Subtitle));
}

public sealed class QuickPickViewModel : ObservableObject
{
    private BitmapImage? _coverImage;
    private bool _isHovered;

    public string Key { get; }
    public string Title { get; }
    public string Kind { get; } // liked | downloads | playlist | track | album
    public string? EntityId { get; }
    public TrackDto? Track { get; }
    public bool IsLikedTile => Kind == "liked";
    public bool IsDownloadsTile => Kind == "downloads";
    public double PlayButtonOpacity => _isHovered ? 1.0 : 0.0;
    public ICommand? PlayCommand { get; set; }

    public QuickPickViewModel(string key, string title, string kind, string? entityId = null, TrackDto? track = null, Action? onPlay = null)
    {
        Key = key;
        Title = title;
        Kind = kind;
        EntityId = entityId;
        Track = track;
        if (onPlay is not null) PlayCommand = new RelayCommand(onPlay);
    }

    public bool IsHovered
    {
        get => _isHovered;
        set
        {
            if (_isHovered == value) return;
            _isHovered = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(PlayButtonOpacity));
        }
    }

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public Visibility LikedGradientVisibility => IsLikedTile ? Visibility.Visible : Visibility.Collapsed;
    public Visibility DownloadsGradientVisibility => IsDownloadsTile ? Visibility.Visible : Visibility.Collapsed;
    public Visibility HasCover => !IsLikedTile && !IsDownloadsTile && _coverImage is not null ? Visibility.Visible : Visibility.Collapsed;
    public Visibility NoCoverVisibility => !IsLikedTile && !IsDownloadsTile && _coverImage is null ? Visibility.Visible : Visibility.Collapsed;

    public override string ToString() => Title;
}

public sealed class MixCardViewModel : ObservableObject
{
    private BitmapImage? _coverImage;
    private bool _isHovered;

    public string Id { get; }
    public string Title { get; }
    public string Subtitle { get; }
    public string? CoverHash { get; }
    public string? CoverUrl { get; }
    public Brush AccentBrush { get; }
    public IReadOnlyList<TrackDto> Tracks { get; }
    public double PlayButtonOpacity => _isHovered ? 1.0 : 0.0;
    public Visibility LabelBandVisibility => Visibility.Visible;
    public ICommand? PlayCommand { get; set; }

    public MixCardViewModel(string id, string title, string subtitle, string? accentHex, string? coverHash, string? coverUrl, IReadOnlyList<TrackDto> tracks, Action? onPlay = null)
    {
        Id = id;
        Title = title;
        Subtitle = subtitle;
        CoverHash = coverHash;
        CoverUrl = coverUrl;
        AccentBrush = ParseHexBrush(accentHex);
        Tracks = tracks;
        if (onPlay is not null) PlayCommand = new RelayCommand(onPlay);
    }

    public bool IsHovered
    {
        get => _isHovered;
        set
        {
            if (_isHovered == value) return;
            _isHovered = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(PlayButtonOpacity));
        }
    }

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public Visibility HasCover => _coverImage is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoCoverVisibility => _coverImage is null ? Visibility.Visible : Visibility.Collapsed;

    public override string ToString() => Title;

    private static Brush ParseHexBrush(string? hex)
    {
        if (!string.IsNullOrWhiteSpace(hex))
        {
            var raw = hex.Trim().TrimStart('#');
            if (raw.Length == 6
                && byte.TryParse(raw[..2], System.Globalization.NumberStyles.HexNumber, null, out var r)
                && byte.TryParse(raw[2..4], System.Globalization.NumberStyles.HexNumber, null, out var g)
                && byte.TryParse(raw[4..6], System.Globalization.NumberStyles.HexNumber, null, out var b))
            {
                return new SolidColorBrush(global::Windows.UI.Color.FromArgb(255, r, g, b));
            }
        }
        return ThemeBrushes.ControlBg;
    }
}

public sealed class LibraryItemViewModel : ObservableObject
{
    private BitmapImage? _coverImage;
    private bool _isActiveContext;
    private bool _isCompact;
    private bool _isCompactRow;

    public string Key { get; }
    public string Kind { get; } // liked | downloads | playlist | artist | album
    public string? EntityId { get; }
    public string Title { get; }
    public string Subtitle { get; }
    public bool IsPinned { get; }
    public string? CoverHash { get; }
    public string? ThumbUrl { get; }

    public LibraryItemViewModel(
        string key,
        string kind,
        string? entityId,
        string title,
        string subtitle,
        bool isPinned = false,
        string? coverHash = null,
        string? thumbUrl = null,
        bool isCompact = false,
        bool isCompactRow = false)
    {
        Key = key;
        Kind = kind;
        EntityId = entityId;
        Title = title;
        Subtitle = subtitle;
        IsPinned = isPinned;
        CoverHash = coverHash;
        ThumbUrl = thumbUrl;
        _isCompact = isCompact;
        _isCompactRow = isCompactRow;
    }

    public double ArtworkSize => _isCompact ? 44 : _isCompactRow ? 28 : 48;
    public double ArtworkIconSize => _isCompact ? 17 : _isCompactRow ? 13 : 18;
    public double RowHeight => _isCompact ? 56 : _isCompactRow ? 40 : 64;
    public Thickness RowPadding => _isCompact ? new Thickness(0, 6, 0, 6) : _isCompactRow ? new Thickness(8, 4, 8, 4) : new Thickness(8, 6, 8, 6);
    public double RowSpacing => _isCompact ? 0 : _isCompactRow ? 10 : 12;
    public HorizontalAlignment RowHorizontalAlignment => _isCompact ? HorizontalAlignment.Center : HorizontalAlignment.Stretch;
    public double TitleFontSize => _isCompactRow ? 13.5 : 14.5;
    public CornerRadius ArtworkCornerRadius => Kind == "artist" ? new CornerRadius(ArtworkSize / 2.0) : new CornerRadius(4);
    public string FallbackGlyph => Kind switch { "artist" => "\uE77B", "album" => "\uE93C", _ => "\uE90B" };
    public Visibility LikedGradientVisibility => Kind == "liked" ? Visibility.Visible : Visibility.Collapsed;
    public Visibility DownloadsGradientVisibility => Kind == "downloads" ? Visibility.Visible : Visibility.Collapsed;
    public Visibility HasCover => Kind is not ("liked" or "downloads") && _coverImage is not null ? Visibility.Visible : Visibility.Collapsed;
    public Visibility FallbackIconVisibility => Kind is not ("liked" or "downloads") && _coverImage is null ? Visibility.Visible : Visibility.Collapsed;
    public Visibility PinnedVisibility => IsPinned ? Visibility.Visible : Visibility.Collapsed;
    public Visibility TextVisibility => _isCompact ? Visibility.Collapsed : Visibility.Visible;
    public Visibility SubtitleVisibility => !_isCompact && !_isCompactRow ? Visibility.Visible : Visibility.Collapsed;
    public Brush TitleBrush => _isActiveContext ? ThemeBrushes.Accent : ThemeBrushes.TextPrimary;

    public void RefreshThemeBrushes() => RaisePropertyChanged(nameof(TitleBrush));

    public bool IsActiveContext
    {
        get => _isActiveContext;
        set
        {
            if (_isActiveContext == value) return;
            _isActiveContext = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(TitleBrush));
        }
    }

    public bool IsCompact
    {
        get => _isCompact;
        set
        {
            if (_isCompact == value) return;
            _isCompact = value;
            RaisePropertyChanged();
            RaiseLayoutProperties();
        }
    }

    public bool IsCompactRow
    {
        get => _isCompactRow;
        set
        {
            if (_isCompactRow == value) return;
            _isCompactRow = value;
            RaisePropertyChanged();
            RaiseLayoutProperties();
        }
    }

    private void RaiseLayoutProperties()
    {
        RaisePropertyChanged(nameof(TextVisibility));
        RaisePropertyChanged(nameof(SubtitleVisibility));
        RaisePropertyChanged(nameof(ArtworkSize));
        RaisePropertyChanged(nameof(ArtworkIconSize));
        RaisePropertyChanged(nameof(ArtworkCornerRadius));
        RaisePropertyChanged(nameof(RowHeight));
        RaisePropertyChanged(nameof(RowPadding));
        RaisePropertyChanged(nameof(RowSpacing));
        RaisePropertyChanged(nameof(RowHorizontalAlignment));
        RaisePropertyChanged(nameof(TitleFontSize));
    }

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(FallbackIconVisibility));
        }
    }

    public override string ToString() => string.IsNullOrWhiteSpace(Subtitle) ? Title : $"{Title} · {Subtitle}";
}

public sealed class SearchMixedRowViewModel : ObservableObject
{
    private BitmapImage? _coverImage;

    public string Kind { get; } // album | artist | playlist
    public string EntityId { get; }
    public string Title { get; }
    public string Subtitle { get; }
    public string TypeBadge { get; }
    public CornerRadius CornerRadius => Kind == "artist" ? new CornerRadius(24) : new CornerRadius(4);
    public string FallbackGlyph => Kind switch { "artist" => "\uE77B", "album" => "\uE93C", _ => "\uE90B" };
    public Visibility HasCover => _coverImage is null ? Visibility.Collapsed : Visibility.Visible;
    public Visibility NoCoverVisibility => _coverImage is null ? Visibility.Visible : Visibility.Collapsed;

    public BitmapImage? CoverImage
    {
        get => _coverImage;
        set
        {
            SetProperty(ref _coverImage, value);
            RaisePropertyChanged(nameof(HasCover));
            RaisePropertyChanged(nameof(NoCoverVisibility));
        }
    }

    public SearchMixedRowViewModel(string kind, string entityId, string title, string subtitle, string typeBadge)
    {
        Kind = kind;
        EntityId = entityId;
        Title = title;
        Subtitle = subtitle;
        TypeBadge = typeBadge;
    }

    public override string ToString() => Title;
}

public sealed class ImportJobViewModel : ObservableObject
{
    public string Id { get; }
    public string Title { get; }
    public string Subtitle { get; }
    public string Status { get; }
    public double ProgressPercent { get; }
    public string? Error { get; }
    public string StatusLabel => Status.ToUpperInvariant();
    public Visibility ProgressVisibility => Status is "queued" or "running" ? Visibility.Visible : Visibility.Collapsed;
    public Visibility ErrorVisibility => !string.IsNullOrWhiteSpace(Error) ? Visibility.Visible : Visibility.Collapsed;
    public Brush StatusBrush => Status switch
    {
        "completed" => ThemeBrushes.Accent,
        "failed" or "cancelled" => ThemeBrushes.CriticalText,
        _ => ThemeBrushes.TextSecondary,
    };

    public void RefreshThemeBrushes() => RaisePropertyChanged(nameof(StatusBrush));

    public ImportJobViewModel(string id, string title, string subtitle, string status, double progressPercent, string? error)
    {
        Id = id;
        Title = title;
        Subtitle = subtitle;
        Status = status;
        ProgressPercent = progressPercent;
        Error = error;
    }
}

public sealed class LyricLineViewModel : ObservableObject
{
    private static readonly SolidColorBrush WhiteBrush = new(Microsoft.UI.Colors.White);
    private static readonly SolidColorBrush SubWhiteBrush = new(global::Windows.UI.Color.FromArgb(215, 255, 255, 255));
    private static readonly SolidColorBrush TransWhiteBrush = new(global::Windows.UI.Color.FromArgb(228, 255, 255, 255));

    private bool _isActive;
    private int _distance = 99;
    private string? _romanizedText;
    private bool _showRomanization;
    private string? _translatedText;
    private bool _showTranslation;

    public int Index { get; }
    public TimeSpan Time { get; }
    public string Text { get; }
    public bool IsSynced { get; }

    public LyricLineViewModel(int index, TimeSpan time, string text, bool isSynced)
    {
        Index = index;
        Time = time;
        Text = text;
        IsSynced = isSynced;
    }

    public static double GlobalFullscreenFontSize { get; set; } = 30.0;
    public static double GlobalFullscreenLineHeight { get; set; } = 38.0;

    public double FullscreenFontSize => GlobalFullscreenFontSize;
    public double FullscreenLineHeight => GlobalFullscreenLineHeight;

    public void RefreshFontScale()
    {
        RaisePropertyChanged(nameof(FullscreenFontSize));
        RaisePropertyChanged(nameof(FullscreenLineHeight));
    }

    public bool IsActive
    {
        get => _isActive;
        set
        {
            if (_isActive == value) return;
            _isActive = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(LineOpacity));
            RaisePropertyChanged(nameof(SideLineOpacity));
            RaisePropertyChanged(nameof(LineScale));
        }
    }

    public void SetDistance(int distance)
    {
        if (_distance == distance && _isActive == (distance == 0)) return;
        _distance = distance;
        _isActive = distance == 0;
        RaisePropertyChanged(nameof(IsActive));
        RaisePropertyChanged(nameof(LineOpacity));
        RaisePropertyChanged(nameof(SideLineOpacity));
        RaisePropertyChanged(nameof(LineScale));
    }

    public string? RomanizedText
    {
        get => _romanizedText;
        set
        {
            SetProperty(ref _romanizedText, value);
            RaisePropertyChanged(nameof(RomanizationVisibility));
        }
    }

    public bool ShowRomanization
    {
        get => _showRomanization;
        set
        {
            SetProperty(ref _showRomanization, value);
            RaisePropertyChanged(nameof(RomanizationVisibility));
        }
    }

    public string? TranslatedText
    {
        get => _translatedText;
        set
        {
            SetProperty(ref _translatedText, value);
            RaisePropertyChanged(nameof(TranslationVisibility));
        }
    }

    public bool ShowTranslation
    {
        get => _showTranslation;
        set
        {
            SetProperty(ref _showTranslation, value);
            RaisePropertyChanged(nameof(TranslationVisibility));
        }
    }

    public Visibility RomanizationVisibility =>
        _showRomanization && !string.IsNullOrWhiteSpace(_romanizedText) ? Visibility.Visible : Visibility.Collapsed;

    public Visibility TranslationVisibility =>
        _showTranslation && !string.IsNullOrWhiteSpace(_translatedText) ? Visibility.Visible : Visibility.Collapsed;

    public Brush LineBrush => WhiteBrush;
    public Brush RomanizationBrush => SubWhiteBrush;
    public Brush TranslationBrush => TransWhiteBrush;
    public double LineScale => _isActive ? 1.0 : 0.96;

    public double LineOpacity
    {
        get
        {
            if (!IsSynced) return 0.92;
            return _distance switch
            {
                0 => 1.0,
                1 => 0.45,
                2 => 0.25,
                3 => 0.14,
                4 => 0.08,
                _ => 0.04,
            };
        }
    }

    public double SideLineOpacity
    {
        get
        {
            if (!IsSynced) return 0.95;
            return _distance switch
            {
                0 => 1.0,
                1 => 0.72,
                2 => 0.58,
                3 => 0.48,
                4 => 0.40,
                _ => 0.34,
            };
        }
    }
}
