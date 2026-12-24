using System.Text.Json;
using Microsoft.Win32;
using Mwl.Core.Models;

namespace Mwl.Windows.Services;

public sealed class AppSettingsData
{
    public int? WindowX { get; set; }
    public int? WindowY { get; set; }
    public int WindowWidth { get; set; } = 1280;
    public int WindowHeight { get; set; } = 820;
    public bool WindowMaximized { get; set; }

    public double Volume { get; set; } = 0.5;
    public double LastNonZeroVolume { get; set; } = 0.5;
    public bool IsShuffleEnabled { get; set; }
    public QueueRepeatMode RepeatMode { get; set; } = QueueRepeatMode.Off;
    public List<TrackDto> LastQueue { get; set; } = [];
    public List<TrackDto> LastOriginalQueue { get; set; } = [];
    public int LastQueueIndex { get; set; } = -1;
    public double LastPositionSec { get; set; }

    public long MaxAutoCacheBytes { get; set; } = 2L * 1024 * 1024 * 1024;
    public long MaxCoverCacheBytes { get; set; } = 256L * 1024 * 1024;
    public string? AudioDeviceId { get; set; }

    public bool MinimizeToTrayOnClose { get; set; } = true;
    public bool StartWithWindows { get; set; }
    public string TranslateTargetLang { get; set; } = "ru";
    public string UiLanguage { get; set; } = "auto";
    public string TrackSort { get; set; } = "title";
    public string AlbumSort { get; set; } = "title";
    public string StatsRange { get; set; } = "30d";
}

public sealed class AppSettingsStore
{
    public const long MinAutoCacheBytes = 500L * 1024 * 1024;
    public const long MaxAutoCacheBytes = 20L * 1024 * 1024 * 1024;
    public const long MinCoverCacheBytes = 50L * 1024 * 1024;
    public const long MaxCoverCacheBytes = 2L * 1024 * 1024 * 1024;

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
                if (parsed is null) return new AppSettingsData();

                parsed.Volume = double.IsFinite(parsed.Volume) ? Math.Clamp(parsed.Volume, 0.0, 1.0) : 0.5;
                parsed.LastNonZeroVolume = double.IsFinite(parsed.LastNonZeroVolume) && parsed.LastNonZeroVolume > 0.01
                    ? Math.Clamp(parsed.LastNonZeroVolume, 0.01, 1.0)
                    : 0.5;
                parsed.MaxAutoCacheBytes = Math.Clamp(parsed.MaxAutoCacheBytes, MinAutoCacheBytes, MaxAutoCacheBytes);
                parsed.MaxCoverCacheBytes = Math.Clamp(parsed.MaxCoverCacheBytes, MinCoverCacheBytes, MaxCoverCacheBytes);
                parsed.WindowWidth = Math.Max(960, parsed.WindowWidth);
                parsed.WindowHeight = Math.Max(600, parsed.WindowHeight);
                parsed.LastQueue ??= [];
                parsed.LastOriginalQueue ??= [];
                return parsed;
            }
            catch
            {
                // Preserve corrupt settings for diagnostics instead of silently overwriting them.
                try { File.Copy(_settingsPath, $"{_settingsPath}.corrupt", overwrite: true); } catch { }
                return new AppSettingsData();
            }
        }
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
