using System.Text.Json;
using Microsoft.Win32;
using Mwl.Core.Models;

namespace Mwl.Windows.Services;

public sealed class AppSettingsData
{
    public int? WindowX { get; set; }
    public int? WindowY { get; set; }
    public int WindowWidth { get; set; } = 1360;
    public int WindowHeight { get; set; } = 840;
    public bool WindowMaximized { get; set; }

    public bool LibraryExpanded { get; set; } = true;
    public double LibraryWidth { get; set; } = 320;
    public string RightPanelMode { get; set; } = "nowplaying"; // none | nowplaying | queue | lyrics
    public string HomeFilter { get; set; } = "all"; // all | music | discover

    public double Volume { get; set; } = 0.5;
    public double LastNonZeroVolume { get; set; } = 0.5;
    public bool IsShuffleEnabled { get; set; }
    public bool AutoplayEnabled { get; set; } = true;
    public QueueRepeatMode RepeatMode { get; set; } = QueueRepeatMode.Off;
    public List<TrackDto> LastQueue { get; set; } = [];
    public List<TrackDto> LastOriginalQueue { get; set; } = [];
    public int LastQueueIndex { get; set; } = -1;
    public double LastPositionSec { get; set; }

    public long MaxAutoCacheBytes { get; set; } = 2L * 1024 * 1024 * 1024;
    public long MaxCoverCacheBytes { get; set; } = 256L * 1024 * 1024;
    public string? AudioDeviceId { get; set; }

    public bool MinimizeToTrayOnClose { get; set; } = true;
    public bool StartMinimized { get; set; }
    public bool StartWithWindows { get; set; }
    public string TranslateTargetLang { get; set; } = "ru";
    public string UiLanguage { get; set; } = "auto";
    public string Theme { get; set; } = "system"; // system | dark | light
    public string Backdrop { get; set; } = "mica_alt"; // mica_alt | mica | acrylic
    public bool LibraryCompactMode { get; set; }
    public bool ShowRightPanelOnStartup { get; set; } = true;
    public bool OpenNowPlayingOnPlay { get; set; }
    public bool ShowAudioQualityBadges { get; set; } = true;
    public bool EnableAnimations { get; set; } = true;
    public bool GaplessPlayback { get; set; } = true;
    public bool RestoreQueueOnLaunch { get; set; } = true;
    public bool EnableSmtc { get; set; } = true;
    public bool ForceOfflineMode { get; set; }
    public bool AutoTranslateLyrics { get; set; }
    public bool AutoRomanizeLyrics { get; set; }
    public string LyricsFontScale { get; set; } = "normal"; // compact | normal | large
    public bool EnableOnlineDiscovery { get; set; } = true;
    public bool IncludeExternalInRadio { get; set; } = true;
    public string TrackSort { get; set; } = "title";
    public string AlbumSort { get; set; } = "title";
    public string StatsRange { get; set; } = "30d";
}

public sealed class AppSettingsStore
{
    public const long MinAutoCacheBytes = 512L * 1024 * 1024;
    public const long MaxAutoCacheBytes = 20L * 1024 * 1024 * 1024;
    public const long MinCoverCacheBytes = 50L * 1024 * 1024;
    public const long MaxCoverCacheBytes = 2L * 1024 * 1024 * 1024;

    private static readonly HashSet<string> SupportedTranslateLangs = new(StringComparer.OrdinalIgnoreCase)
    {
        "ru", "en", "es", "de", "fr", "uk", "it", "pt", "ja", "zh-CN",
    };

    private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "MWL.PrivateMusic";
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    private readonly string _settingsPath;
    private readonly Lock _gate = new();

    public AppSettingsData Data { get; private set; }

    public AppSettingsStore(string appDataDir)
    {
        Directory.CreateDirectory(appDataDir);
        _settingsPath = Path.Combine(appDataDir, "settings.json");
        Data = Load();
    }

    private AppSettingsData Load()
    {
        lock (_gate)
        {
            if (!File.Exists(_settingsPath)) return new AppSettingsData();
            try
            {
                var json = File.ReadAllText(_settingsPath);
                var parsed = JsonSerializer.Deserialize<AppSettingsData>(json);
                return parsed is null ? new AppSettingsData() : Normalize(parsed);
            }
            catch
            {
                try { File.Copy(_settingsPath, $"{_settingsPath}.corrupt", overwrite: true); } catch { }
                return new AppSettingsData();
            }
        }
    }

    public static AppSettingsData Normalize(AppSettingsData parsed)
    {
        parsed.Volume = double.IsFinite(parsed.Volume) ? Math.Clamp(parsed.Volume, 0.0, 1.0) : 0.5;
        parsed.LastNonZeroVolume = double.IsFinite(parsed.LastNonZeroVolume) && parsed.LastNonZeroVolume > 0.01
            ? Math.Clamp(parsed.LastNonZeroVolume, 0.01, 1.0)
            : 0.5;
        parsed.MaxAutoCacheBytes = Math.Clamp(parsed.MaxAutoCacheBytes, MinAutoCacheBytes, MaxAutoCacheBytes);
        parsed.MaxCoverCacheBytes = Math.Clamp(parsed.MaxCoverCacheBytes, MinCoverCacheBytes, MaxCoverCacheBytes);
        parsed.WindowWidth = Math.Max(960, parsed.WindowWidth);
        parsed.WindowHeight = Math.Max(600, parsed.WindowHeight);
        parsed.LibraryWidth = double.IsFinite(parsed.LibraryWidth) ? Math.Clamp(parsed.LibraryWidth, 260, 420) : 320;
        parsed.RightPanelMode = parsed.RightPanelMode is "none" or "nowplaying" or "queue" or "lyrics"
            ? parsed.RightPanelMode
            : "nowplaying";
        parsed.HomeFilter = parsed.HomeFilter is "all" or "music" or "discover"
            ? parsed.HomeFilter
            : "all";
        if (!SupportedTranslateLangs.Contains(parsed.TranslateTargetLang ?? string.Empty))
        {
            parsed.TranslateTargetLang = "ru";
        }
        var normalizedUiLang = (parsed.UiLanguage ?? "auto").Trim().ToLowerInvariant();
        parsed.UiLanguage = normalizedUiLang is "auto" or "en" or "ru" ? normalizedUiLang : "auto";
        var normalizedTheme = (parsed.Theme ?? "system").Trim().ToLowerInvariant();
        parsed.Theme = normalizedTheme is "system" or "dark" or "light" ? normalizedTheme : "system";
        var normalizedBackdrop = (parsed.Backdrop ?? "mica_alt").Trim().ToLowerInvariant();
        parsed.Backdrop = normalizedBackdrop is "mica_alt" or "mica" or "acrylic" ? normalizedBackdrop : "mica_alt";
        var normalizedScale = (parsed.LyricsFontScale ?? "normal").Trim().ToLowerInvariant();
        parsed.LyricsFontScale = normalizedScale is "compact" or "normal" or "large" ? normalizedScale : "normal";
        parsed.TrackSort = parsed.TrackSort is "title" or "added" or "recent" ? parsed.TrackSort : "title";
        parsed.AlbumSort = parsed.AlbumSort is "title" or "year_desc" or "year_asc" or "artist" ? parsed.AlbumSort : "title";
        parsed.StatsRange = parsed.StatsRange is "7d" or "30d" or "all" ? parsed.StatsRange : "30d";
        parsed.LastQueue ??= [];
        parsed.LastOriginalQueue ??= [];
        return parsed;
    }

    public void Save()
    {
        lock (_gate)
        {
            try
            {
                var tmpPath = $"{_settingsPath}.tmp";
                var bytes = JsonSerializer.SerializeToUtf8Bytes(Data, JsonOpts);
                using (var fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    fs.Write(bytes);
                    fs.Flush(flushToDisk: true);
                }
                File.Move(tmpPath, _settingsPath, overwrite: true);
            }
            catch
            {
                // Non-critical persistence error.
            }
        }
    }

    public static bool IsAutoStartEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, writable: false);
            return key?.GetValue(RunValueName) is string val && val.Length > 0;
        }
        catch
        {
            return false;
        }
    }

    public static void SetAutoStartEnabled(bool enabled)
    {
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(RunKeyPath, writable: true);
            if (key is null) return;
            if (enabled)
            {
                var exePath = Environment.ProcessPath;
                if (!string.IsNullOrEmpty(exePath))
                {
                    key.SetValue(RunValueName, $"\"{exePath}\"");
                }
            }
            else
            {
                key.DeleteValue(RunValueName, throwOnMissingValue: false);
            }
        }
        catch
        {
            // Ignore registry write failures in restricted environments.
        }
    }
}
