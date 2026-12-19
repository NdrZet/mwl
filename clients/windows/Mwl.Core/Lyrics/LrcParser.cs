using System.Text.RegularExpressions;
using Mwl.Core.Models;

namespace Mwl.Core.Lyrics;

public static partial class LrcParser
{
    [GeneratedRegex(@"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")]
    private static partial Regex TimestampRegex();

    [GeneratedRegex(@"^\[(ar|ti|al|au|by|length|re|ve|id):.*\]$", RegexOptions.IgnoreCase)]
    private static partial Regex MetaTagRegex();

    [GeneratedRegex(@"^\[offset:\s*([+-]?\d+)\s*\]$", RegexOptions.IgnoreCase)]
    private static partial Regex OffsetTagRegex();

    public static ParsedLyrics Parse(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return new ParsedLyrics(false, []);
        }

        var lines = raw.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        var offsetMs = 0;
        var syncedLines = new List<LrcLine>();
        var plainLines = new List<string>();

        foreach (var rawLine in lines)
        {
            var trimmed = rawLine.Trim();
            if (trimmed.Length == 0) continue;

            var offsetMatch = OffsetTagRegex().Match(trimmed);
            if (offsetMatch.Success && int.TryParse(offsetMatch.Groups[1].Value, out var parsedOffset))
            {
                offsetMs = parsedOffset;
                continue;
            }

            if (MetaTagRegex().IsMatch(trimmed))
            {
                continue;
            }

            var matches = TimestampRegex().Matches(trimmed);
            if (matches.Count > 0)
            {
                var text = TimestampRegex().Replace(trimmed, string.Empty).Trim();
                foreach (Match m in matches)
                {
                    var minutes = int.Parse(m.Groups[1].Value);
                    var seconds = int.Parse(m.Groups[2].Value);
                    var fracStr = m.Groups[3].Value;
                    var ms = fracStr.Length switch
                    {
                        0 => 0,
                        1 => int.Parse(fracStr) * 100,
                        2 => int.Parse(fracStr) * 10,
                        _ => int.Parse(fracStr[..3]),
                    };

                    var totalMs = Math.Max(0, ((minutes * 60 + seconds) * 1000) + ms - offsetMs);
                    syncedLines.Add(new LrcLine(TimeSpan.FromMilliseconds(totalMs), text));
                }
            }
            else
            {
                plainLines.Add(trimmed);
            }
        }

        if (syncedLines.Count > 0)
        {
            syncedLines.Sort((a, b) => a.Time.CompareTo(b.Time));
            return new ParsedLyrics(true, syncedLines);
        }

        return new ParsedLyrics(
            false,
            plainLines.Select(text => new LrcLine(TimeSpan.Zero, text)).ToList());
    }

    public static int FindActiveIndex(ParsedLyrics lyrics, TimeSpan position)
    {
        if (!lyrics.IsSynced || lyrics.Lines.Count == 0) return -1;

        var lo = 0;
        var hi = lyrics.Lines.Count - 1;
        var result = -1;
        while (lo <= hi)
        {
            var mid = lo + ((hi - lo) / 2);
            if (lyrics.Lines[mid].Time <= position)
            {
                result = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }
        return result;
    }
}
