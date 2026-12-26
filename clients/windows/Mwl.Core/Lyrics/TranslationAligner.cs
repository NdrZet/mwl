using System.Text.RegularExpressions;

namespace Mwl.Core.Lyrics;

public sealed record TranslationBatch(
    IReadOnlyList<int> OriginalIndices,
    string PayloadText);

public static partial class TranslationAligner
{
    [GeneratedRegex(@"\[\s*\[\s*MWL\s*:\s*(\d+)\s*\]\s*\]", RegexOptions.IgnoreCase)]
    private static partial Regex MwlMarkerRegex();

    [GeneratedRegex(@"\[\s*(\d+)\s*\]")]
    private static partial Regex InlineMarkerRegex();

    public static TranslationBatch Prepare(IReadOnlyList<string> lines)
    {
        var indices = new List<int>(lines.Count);
        var payloadLines = new List<string>(lines.Count);

        for (var i = 0; i < lines.Count; i++)
        {
            var trimmed = (lines[i] ?? string.Empty).Trim();
            if (trimmed.Length == 0) continue;
            indices.Add(i);
            // Prefixing each non-empty line with an unambiguous marker stops MT engines from merging lines or colliding with lyric brackets like "[2]".
            payloadLines.Add($"[[MWL:{indices.Count - 1}]] {trimmed}");
        }

        return new TranslationBatch(indices, string.Join('\n', payloadLines));
    }

    public static string?[] Align(int totalLineCount, TranslationBatch batch, string translatedText)
    {
        var result = new string?[totalLineCount];
        if (batch.OriginalIndices.Count == 0 || string.IsNullOrWhiteSpace(translatedText))
        {
            return result;
        }

        var normalized = translatedText.Replace("\r\n", "\n").Replace('\r', '\n');
        var minRequired = Math.Max(1, batch.OriginalIndices.Count / 2);

        // Prefer explicit [[MWL:n]] tokens; fall back to legacy [n] only when all contiguous slots 0..N-1 start at the beginning.
        var matches = ExtractSequentialMarkers(MwlMarkerRegex(), normalized, batch.OriginalIndices.Count);
        if (matches.Count < minRequired)
        {
            var inline = ExtractContiguousLeadingMarkers(InlineMarkerRegex(), normalized, batch.OriginalIndices.Count);
            if (inline.Count == batch.OriginalIndices.Count)
            {
                matches = inline;
            }
        }

        if (matches.Count >= minRequired)
        {
            for (var i = 0; i < matches.Count; i++)
            {
                var current = matches[i];
                var textEnd = i + 1 < matches.Count ? matches[i + 1].Start : normalized.Length;
                var segment = normalized[current.End..textEnd].Trim();
                if (segment.Length > 0)
                {
                    result[batch.OriginalIndices[current.Slot]] = segment;
                }
            }
            return result;
        }

        // Fallback when translator stripped markers: align non-empty lines positionally to OriginalIndices.
        var rawLines = normalized
            .Split('\n')
            .Select(l => l.Trim())
            .Where(l => l.Length > 0)
            .ToList();

        var count = Math.Min(rawLines.Count, batch.OriginalIndices.Count);
        for (var i = 0; i < count; i++)
        {
            result[batch.OriginalIndices[i]] = rawLines[i];
        }
        return result;
    }

    private static List<(int Slot, int Start, int End)> ExtractContiguousLeadingMarkers(Regex regex, string normalized, int expectedCount)
    {
        var result = new List<(int Slot, int Start, int End)>(expectedCount);
        var nextSlot = 0;
        foreach (Match m in regex.Matches(normalized))
        {
            if (!int.TryParse(m.Groups[1].Value, out var slot) || slot != nextSlot)
            {
                continue;
            }

            if (nextSlot == 0 && !string.IsNullOrWhiteSpace(normalized[..m.Index]))
            {
                // Reject mid-line literal brackets like "Chorus [0] ..." when explicit [[MWL:n]] markers were stripped.
                return [];
            }

            result.Add((slot, m.Index, m.Index + m.Length));
            nextSlot++;
            if (nextSlot >= expectedCount) break;
        }
        return result.Count == expectedCount ? result : [];
    }

    private static List<(int Slot, int Start, int End)> ExtractSequentialMarkers(Regex regex, string normalized, int expectedCount)
    {
        var inlineMatches = new List<(int Slot, int Start, int End)>();
        var lastSlot = -1;
        foreach (Match m in regex.Matches(normalized))
        {
            if (int.TryParse(m.Groups[1].Value, out var slot)
                && slot >= 0
                && slot < expectedCount
                && slot > lastSlot)
            {
                inlineMatches.Add((slot, m.Index, m.Index + m.Length));
                lastSlot = slot;
            }
        }
        return inlineMatches;
    }
}
