using System.Globalization;
using Mwl.Core.Models;

namespace Mwl.Core.Media;

public static class AudioQualityFormatter
{
    public static string GetCodecLabel(string? mimeType) => (mimeType ?? string.Empty).Trim().ToLowerInvariant() switch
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
        var codec = GetCodecLabel(track.MimeType);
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
