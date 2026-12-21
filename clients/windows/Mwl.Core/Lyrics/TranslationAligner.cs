using System.Text.RegularExpressions;

namespace Mwl.Core.Lyrics;

public sealed record TranslationBatch(
    IReadOnlyList<int> OriginalIndices,
    string PayloadText);

public static partial class TranslationAligner
{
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
            // Prefixing each non-empty line with a numeric marker stops MT engines from merging adjacent lines.
            payloadLines.Add($"[{indices.Count - 1}] {trimmed}");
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

        // Handle translators/romanizers (e.g. Google dt=rm) that strip newlines and add spaces inside "[0 ]".
        var inlineMatches = new List<(int Slot, int Start, int End)>();
        var lastSlot = -1;
        foreach (Match m in InlineMarkerRegex().Matches(normalized))
        {
            if (int.TryParse(m.Groups[1].Value, out var slot)
                && slot >= 0
                && slot < batch.OriginalIndices.Count
                && slot > lastSlot)
            {
                inlineMatches.Add((slot, m.Index, m.Index + m.Length));
                lastSlot = slot;
            }
        }

        if (inlineMatches.Count >= Math.Max(1, batch.OriginalIndices.Count / 2))
        {
            for (var i = 0; i < inlineMatches.Count; i++)
            {
                var current = inlineMatches[i];
                var textEnd = i + 1 < inlineMatches.Count ? inlineMatches[i + 1].Start : normalized.Length;
                var segment = normalized[current.End..textEnd].Trim();
                // Clean any accidental leading space before Japanese suffixes like "[16]-kun".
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
}
