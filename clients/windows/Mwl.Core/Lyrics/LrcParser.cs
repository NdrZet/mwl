using System.Text.RegularExpressions;
using Mwl.Core.Models;

namespace Mwl.Core.Lyrics;

public static partial class LrcParser
{
    [GeneratedRegex(@"\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]")]
    private static partial Regex TimestampRegex();

    [GeneratedRegex(@"<\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?>")]
    private static partial Regex WordTimestampRegex();

    [GeneratedRegex(@"[ \t]{2,}")]
    private static partial Regex MultiSpaceRegex();

    [GeneratedRegex(@"^\[(ar|ti|al|au|by|length|re|ve|id|la|tl|lang|tool|total):.*\]$", RegexOptions.IgnoreCase)]
    private static partial Regex MetaTagRegex();

    [GeneratedRegex(@"^\[offset:\s*([+-]?\d+)\s*\]$", RegexOptions.IgnoreCase)]
    private static partial Regex OffsetTagRegex();

    public static ParsedLyrics Parse(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return new ParsedLyrics(false, []);
        }

        var cleaned = raw.TrimStart('\uFEFF');
        var lines = cleaned.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        long offsetMs = 0;
        var syncedEntries = new List<(long TotalMs, string Text)>();
        var plainLines = new List<string>();

        // Scan offset tags across the full file first so trailing [offset:...] tags apply globally.
        foreach (var rawLine in lines)
        {
            var trimmed = rawLine.Trim();
            if (trimmed.Length == 0) continue;
            var offsetMatch = OffsetTagRegex().Match(trimmed);
            if (offsetMatch.Success && long.TryParse(offsetMatch.Groups[1].Value, out var parsedOffset))
            {
                offsetMs = Math.Clamp(parsedOffset, int.MinValue, int.MaxValue);
            }
        }

        foreach (var rawLine in lines)
        {
            var trimmed = rawLine.Trim();
            if (trimmed.Length == 0) continue;

            if (OffsetTagRegex().IsMatch(trimmed) || MetaTagRegex().IsMatch(trimmed))
            {
                continue;
            }

            var matches = TimestampRegex().Matches(trimmed);
            if (matches.Count > 0)
            {
                var withoutLineTs = TimestampRegex().Replace(trimmed, string.Empty);
                var hadWordTs = WordTimestampRegex().IsMatch(withoutLineTs);
                var text = hadWordTs
                    ? MultiSpaceRegex().Replace(WordTimestampRegex().Replace(withoutLineTs, " "), " ").Trim()
                    : withoutLineTs.Trim();
                foreach (Match m in matches)
                {
                    var minutes = long.Parse(m.Groups[1].Value);
                    var seconds = long.Parse(m.Groups[2].Value);
                    var fracStr = m.Groups[3].Value;
                    var ms = fracStr.Length switch
                    {
                        0 => 0L,
                        1 => long.Parse(fracStr) * 100L,
                        2 => long.Parse(fracStr) * 10L,
                        _ => long.Parse(fracStr[..3]),
                    };

                    var rawMs = ((minutes * 60L) + seconds) * 1000L + ms;
                    var totalMs = Math.Max(0L, rawMs - offsetMs);
                    syncedEntries.Add((totalMs, text));
                }
            }
            else
            {
                plainLines.Add(trimmed);
            }
        }

        if (syncedEntries.Count > 0)
        {
            var sorted = syncedEntries
                .OrderBy(e => e.TotalMs)
                .Select(e => new LrcLine(TimeSpan.FromMilliseconds(e.TotalMs), e.Text))
                .ToList();
            return new ParsedLyrics(true, sorted);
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
