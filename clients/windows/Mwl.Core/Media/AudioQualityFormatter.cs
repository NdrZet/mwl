using System.Globalization;
using Mwl.Core.Models;

namespace Mwl.Core.Media;

public static class AudioQualityFormatter
{
    public static bool IsFlacMime(string? mimeType)
    {
        var baseMime = (mimeType ?? string.Empty).Split(';', 2)[0].Trim().ToLowerInvariant();
        return baseMime is "audio/flac" or "audio/x-flac";
    }

    public static bool IsFlacTrack(TrackDto track) =>
        IsFlacMime(track.MimeType)
        || (track.IsLossless && string.Equals(GetCodecLabel(track.MimeType), "FLAC", StringComparison.OrdinalIgnoreCase))
        || (track.IsLossless && string.IsNullOrWhiteSpace(track.MimeType));

    public static bool IsLosslessMime(string? mimeType)
    {
        var baseMime = (mimeType ?? string.Empty).Split(';', 2)[0].Trim().ToLowerInvariant();
        return baseMime is "audio/flac" or "audio/x-flac" or "audio/wav" or "audio/x-wav" or "audio/wave"
            or "audio/alac" or "audio/aiff" or "audio/x-aiff";
    }

    public static bool IsLosslessTrack(TrackDto track) =>
        track.IsLossless || IsLosslessMime(track.MimeType);

    public static string GetCodecLabel(string? mimeType) => (mimeType ?? string.Empty).Split(';', 2)[0].Trim().ToLowerInvariant() switch
    {
        "audio/flac" or "audio/x-flac" => "FLAC",
        "audio/wav" or "audio/x-wav" or "audio/wave" => "WAV",
        "audio/alac" => "ALAC",
        "audio/aiff" or "audio/x-aiff" => "AIFF",
        "audio/ogg" => "OGG",
        "audio/opus" => "OPUS",
        "audio/mp4" or "audio/x-m4a" => "AAC",
        "audio/aac" => "AAC",
        "audio/mpeg" or "audio/mp3" => "MP3",
        "audio/webm" => "WEBM",
        _ => string.Empty,
    };

    public static string FormatFullBadge(TrackDto track)
    {
        var parts = new List<string>(3);
        var codec = GetCodecLabel(track.MimeType);
        if (codec.Length > 0) parts.Add(codec);
        else if (track.IsLossless) parts.Add("FLAC");
        else if (!string.IsNullOrWhiteSpace(track.QualityLabel)) parts.Add(track.QualityLabel.Trim());

        if (track.SampleRate is > 0)
        {
            var khz = track.SampleRate.Value / 1000.0;
            parts.Add(khz % 1 == 0
                ? string.Create(CultureInfo.InvariantCulture, $"{khz:0} kHz")
                : string.Create(CultureInfo.InvariantCulture, $"{khz:0.#} kHz"));
        }

        if (track.BitrateKbps is > 0)
        {
            parts.Add(string.Create(CultureInfo.InvariantCulture, $"{track.BitrateKbps.Value} kbps"));
        }

        return string.Join(" · ", parts);
    }

    public static string FormatCompactBadge(TrackDto track)
    {
        if (track.IsExternal && !track.IsLossless && string.IsNullOrWhiteSpace(track.QualityLabel) && track.BitrateKbps is null)
        {
            return string.Empty;
        }
        var codec = GetCodecLabel(track.MimeType);
        if (codec.Length == 0 && track.IsLossless) codec = "FLAC";
        if (codec is "FLAC" or "WAV" or "ALAC" or "AIFF")
        {
            if (track.SampleRate is >= 88200)
            {
                var khz = track.SampleRate.Value / 1000.0;
                var rate = khz % 1 == 0
                    ? string.Create(CultureInfo.InvariantCulture, $"{khz:0}")
                    : string.Create(CultureInfo.InvariantCulture, $"{khz:0.#}");
                return $"{codec} {rate}";
            }
            return codec;
        }

        if (!string.IsNullOrWhiteSpace(track.QualityLabel) && codec.Length == 0)
        {
            return track.QualityLabel.Trim();
        }

        if (track.BitrateKbps is > 0)
        {
            return codec.Length > 0
                ? string.Create(CultureInfo.InvariantCulture, $"{codec} {track.BitrateKbps.Value}")
                : string.Create(CultureInfo.InvariantCulture, $"{track.BitrateKbps.Value}k");
        }
        return codec;
    }

    public static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return string.Create(CultureInfo.InvariantCulture, $"{Math.Max(0, bytes)} B");
        if (bytes < 1024 * 1024) return string.Create(CultureInfo.InvariantCulture, $"{bytes / 1024.0:0.#} KB");
        if (bytes < 1024L * 1024 * 1024) return string.Create(CultureInfo.InvariantCulture, $"{bytes / (1024.0 * 1024.0):0.#} MB");
        return string.Create(CultureInfo.InvariantCulture, $"{bytes / (1024.0 * 1024.0 * 1024.0):0.##} GB");
    }
}
