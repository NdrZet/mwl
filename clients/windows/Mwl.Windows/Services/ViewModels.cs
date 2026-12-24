using System.ComponentModel;
using System.Runtime.CompilerServices;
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

internal static class ThemeBrushes
{
    public static Brush Get(string key) =>
        Application.Current.Resources.TryGetValue(key, out var val) && val is Brush brush
            ? brush
            : new SolidColorBrush(Microsoft.UI.Colors.Gray);
}

public sealed record PlaylistRowItem(string Id, string Name, string TrackCountLabel, PlaylistDto Playlist)
{
    public string DeleteLabel => Loc.Get("Delete");
}

public sealed class TrackRowViewModel : ObservableObject
{
    private bool _isLiked;
    private bool _isPinned;
    private bool _isCurrent;
    private BitmapImage? _coverImage;
    private int _indexNumber;

    public TrackDto Track { get; private set; }
    public string Id => Track.Id;
    public string Title => Track.Title;
    public string ArtistName => Track.ArtistName;
    public string AlbumTitle => Track.AlbumTitle;
    public string DurationDisplay { get; }
    public string QualityBadge { get; }
    public string QualityFullTooltip { get; }
    public Visibility QualityVisibility => string.IsNullOrEmpty(QualityBadge) ? Visibility.Collapsed : Visibility.Visible;
    public Visibility RemoveFromPlaylistVisibility { get; }

    public int IndexNumber
    {
        get => _indexNumber;
        set => SetProperty(ref _indexNumber, value);
    }

    public TrackRowViewModel(TrackDto track, int indexNumber, bool isPinned, bool isCurrent, bool canRemoveFromPlaylist = false)
    {
        Track = track;
        _indexNumber = indexNumber;
        _isLiked = track.IsLiked;
        _isPinned = isPinned;
        _isCurrent = isCurrent;
        DurationDisplay = FormatTime(TimeSpan.FromSeconds(Math.Max(0, track.DurationSec)));
        QualityBadge = AudioQualityFormatter.FormatCompactBadge(track);
        QualityFullTooltip = AudioQualityFormatter.FormatFullBadge(track);
        RemoveFromPlaylistVisibility = canRemoveFromPlaylist ? Visibility.Visible : Visibility.Collapsed;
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
    public string LikeGlyph => _isLiked ? "\uEB52" : "\uEB51";
    public Brush LikeBrush => ThemeBrushes.Get(_isLiked ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");
    public string OfflineGlyph => _isPinned ? "\uE73E" : "\uE896";
    public string OfflineTooltip => Loc.Get(_isPinned ? "SavedOfflineTooltip" : "SaveOfflineTooltip");
    public Brush OfflineBrush => ThemeBrushes.Get(_isPinned ? "AccentTextFillColorPrimaryBrush" : "TextFillColorSecondaryBrush");
    public Brush TitleBrush => ThemeBrushes.Get(_isCurrent ? "AccentTextFillColorPrimaryBrush" : "TextFillColorPrimaryBrush");

    public void RefreshThemeBrushes()
    {
        RaisePropertyChanged(nameof(LikeBrush));
        RaisePropertyChanged(nameof(OfflineBrush));
        RaisePropertyChanged(nameof(TitleBrush));
        RaisePropertyChanged(nameof(OfflineTooltip));
        RaisePropertyChanged(nameof(LikeTooltip));
        RaisePropertyChanged(nameof(MoreActionsTooltip));
    }

    public string LikeTooltip => Loc.Get("Like");
    public string MoreActionsTooltip => Loc.Get("MoreActions");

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

    public TrackDto Track { get; }
    public string Title => Track.Title;
    public string ArtistName => Track.ArtistName;
    public string DurationDisplay { get; }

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

    public Brush TitleBrush => ThemeBrushes.Get(_isCurrent ? "AccentTextFillColorPrimaryBrush" : "TextFillColorPrimaryBrush");

    public void RefreshThemeBrushes()
    {
        RaisePropertyChanged(nameof(TitleBrush));
        RaisePropertyChanged(nameof(RemoveTooltip));
    }

    public string RemoveTooltip => Loc.Get("Remove");

    public QueueItemViewModel(TrackDto track, int queueIndex, bool isCurrent)
    {
        Track = track;
        _queueIndex = queueIndex;
        _isCurrent = isCurrent;
        DurationDisplay = TrackRowViewModel.FormatTime(TimeSpan.FromSeconds(Math.Max(0, track.DurationSec)));
    }
}

public sealed class AlbumCardViewModel : ObservableObject
{
    private BitmapImage? _coverImage;

    public AlbumDto Album { get; }
    public string Id => Album.Id;
    public string Title => Album.Title;
    public string Subtitle => Album.Year.HasValue ? $"{Album.AlbumArtist} · {Album.Year}" : Album.AlbumArtist;
    public string TrackCountLabel => $"{Album.TrackCount} {(Album.TrackCount == 1 ? "track" : "tracks")}";

    public AlbumCardViewModel(AlbumDto album) => Album = album;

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
}

public sealed class ArtistCardViewModel : ObservableObject
{
    private BitmapImage? _coverImage;

    public ArtistDto Artist { get; }
    public string Id => Artist.Id;
    public string Name => Artist.Name;
    public string Subtitle => $"{Artist.TrackCount} {(Artist.TrackCount == 1 ? "track" : "tracks")}";

    public ArtistCardViewModel(ArtistDto artist) => Artist = artist;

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

    public bool IsActive
    {
        get => _isActive;
        set
        {
            if (_isActive == value) return;
            _isActive = value;
            RaisePropertyChanged();
            RaisePropertyChanged(nameof(LineOpacity));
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
            if (!IsSynced) return 0.9;
            return _distance switch
            {
                0 => 1.0,
                1 => 0.42,
                2 => 0.24,
                3 => 0.14,
                4 => 0.08,
                _ => 0.03,
            };
        }
    }
}
