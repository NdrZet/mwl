using System.Net;
using System.Text;
using System.Text.Json;

namespace Mwl.Core.Lyrics;

public static class Romanizer
{
    public const string CacheLangKey = "romaji";

    private static readonly Lock ClientGate = new();
    private static readonly SemaphoreSlim RateGate = new(1, 1);
    private static readonly TimeSpan MinRequestInterval = TimeSpan.FromMilliseconds(350);
    private static HttpClient? _fallbackHttp;
    private static DateTimeOffset _lastRequestUtc = DateTimeOffset.MinValue;
    private static DateTimeOffset _cooldownUntilUtc = DateTimeOffset.MinValue;

    private static HttpClient GetClient()
    {
        lock (ClientGate)
        {
            _fallbackHttp ??= new HttpClient(new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            })
            {
                Timeout = TimeSpan.FromSeconds(15),
            };
            return _fallbackHttp;
        }
    }

    public static void DisposeHttpClient()
    {
        lock (ClientGate)
        {
            _fallbackHttp?.Dispose();
            _fallbackHttp = null;
        }
    }

    public static bool NeedsRomanization(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        foreach (var ch in text)
        {
            if (IsHiragana(ch) || IsKatakana(ch) || IsCjk(ch) || IsHangul(ch) || IsCyrillic(ch) || IsArabic(ch) || IsGreek(ch))
            {
                return true;
            }
        }
        return false;
    }

    public static Task<string> RomanizeViaTranslateEndpointAsync(string text, CancellationToken ct = default) =>
        RomanizeViaTranslateEndpointAsync(text, GetClient(), ct);

    internal static async Task<string> RomanizeViaTranslateEndpointAsync(
        string text,
        HttpClient httpClient,
        CancellationToken ct = default)
    {
        await RateGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            var now = DateTimeOffset.UtcNow;
            if (now < _cooldownUntilUtc)
            {
                throw new HttpRequestException(
                    $"Romanizer endpoint is rate-limited until {_cooldownUntilUtc:O}.",
                    inner: null,
                    statusCode: HttpStatusCode.TooManyRequests);
            }

            var elapsed = now - _lastRequestUtc;
            if (elapsed < MinRequestInterval)
            {
                await Task.Delay(MinRequestInterval - elapsed, ct).ConfigureAwait(false);
            }
            _lastRequestUtc = DateTimeOffset.UtcNow;

            using var content = new FormUrlEncodedContent([new KeyValuePair<string, string>("q", text)]);
            using var res = await httpClient.PostAsync(
                "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=rm",
                content,
                ct).ConfigureAwait(false);

            if (res.StatusCode == HttpStatusCode.TooManyRequests)
            {
                var retryAfter = res.Headers.RetryAfter?.Delta
                    ?? (res.Headers.RetryAfter?.Date is { } retryDate ? retryDate - DateTimeOffset.UtcNow : (TimeSpan?)null)
                    ?? TimeSpan.FromSeconds(60);
                var clamped = TimeSpan.FromSeconds(Math.Clamp(retryAfter.TotalSeconds, 5, 300));
                _cooldownUntilUtc = DateTimeOffset.UtcNow + clamped;
            }

            res.EnsureSuccessStatusCode();

            await using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
            if (doc.RootElement.ValueKind != JsonValueKind.Array || doc.RootElement.GetArrayLength() == 0)
            {
                return string.Empty;
            }

            var segments = doc.RootElement[0];
            if (segments.ValueKind != JsonValueKind.Array) return string.Empty;

            var sb = new StringBuilder();
            foreach (var seg in segments.EnumerateArray())
            {
                if (seg.ValueKind == JsonValueKind.Array
                    && seg.GetArrayLength() > 3
                    && seg[3].ValueKind == JsonValueKind.String)
                {
                    sb.Append(seg[3].GetString());
                }
            }
            return sb.ToString();
        }
        finally
        {
            RateGate.Release();
        }
    }

    internal static void ResetRateLimitStateForTests()
    {
        _lastRequestUtc = DateTimeOffset.MinValue;
        _cooldownUntilUtc = DateTimeOffset.MinValue;
    }

    /// <summary>
    /// Offline transliteration fallback for Japanese Kana and Cyrillic.
    /// </summary>
    public static string RomanizeOffline(string text)
    {
        if (string.IsNullOrEmpty(text)) return string.Empty;

        var sb = new StringBuilder(text.Length * 2);
        var i = 0;
        var sokuon = false;

        while (i < text.Length)
        {
            var ch = text[i];

            if (ch is 'っ' or 'ッ')
            {
                sokuon = true;
                i++;
                continue;
            }

            if (ch == 'ー' && sb.Length > 0 && IsLatinVowel(sb[^1]))
            {
                sb.Append(sb[^1]);
                i++;
                continue;
            }

            var norm = ToHiragana(ch);
            if (i + 1 < text.Length)
            {
                var nextNorm = ToHiragana(text[i + 1]);
                var digraph = string.Concat(norm, nextNorm);
                if (KanaDigraphs.TryGetValue(digraph, out var romDigraph))
                {
                    if (sokuon && romDigraph.Length > 0)
                    {
                        sb.Append(romDigraph[0] == 'c' ? 't' : romDigraph[0]);
                        sokuon = false;
                    }
                    sb.Append(romDigraph);
                    i += 2;
                    continue;
                }
            }

            if (KanaMap.TryGetValue(norm, out var romKana))
            {
                if (sokuon)
                {
                    if (romKana.Length > 0 && !IsLatinVowel(romKana[0]) && romKana[0] != 'n')
                    {
                        sb.Append(romKana[0] == 'c' ? 't' : romKana[0]);
                    }
                    sokuon = false;
                }
                sb.Append(romKana);
                i++;
                continue;
            }

            if (CyrillicMap.TryGetValue(ch, out var romCyr))
            {
                sokuon = false;
                sb.Append(romCyr);
                i++;
                continue;
            }

            sokuon = false;
            sb.Append(ch);
            i++;
        }

        return sb.ToString();
    }

    private static char ToHiragana(char c) =>
        c is >= '\u30A1' and <= '\u30F6' ? (char)(c - 0x60) : c;

    private static bool IsLatinVowel(char c) =>
        c is 'a' or 'e' or 'i' or 'o' or 'u' or 'A' or 'E' or 'I' or 'O' or 'U';

    private static bool IsHiragana(char c) => c is >= '\u3040' and <= '\u309F';
    private static bool IsKatakana(char c) => c is >= '\u30A0' and <= '\u30FF';
    private static bool IsCjk(char c) => c is >= '\u4E00' and <= '\u9FFF' or >= '\u3400' and <= '\u4DBF';
    private static bool IsHangul(char c) => c is >= '\uAC00' and <= '\uD7AF' or >= '\u1100' and <= '\u11FF';
    private static bool IsCyrillic(char c) => c is >= '\u0400' and <= '\u04FF';
    private static bool IsArabic(char c) => c is >= '\u0600' and <= '\u06FF';
    private static bool IsGreek(char c) => c is >= '\u0370' and <= '\u03FF';

    private static readonly Dictionary<string, string> KanaDigraphs = new(StringComparer.Ordinal)
    {
        ["きゃ"] = "kya", ["きゅ"] = "kyu", ["きょ"] = "kyo",
        ["ぎゃ"] = "gya", ["ぎゅ"] = "gyu", ["ぎょ"] = "gyo",
        ["しゃ"] = "sha", ["しゅ"] = "shu", ["しょ"] = "sho", ["しぇ"] = "she",
        ["じゃ"] = "ja",  ["じゅ"] = "ju",  ["じょ"] = "jo",  ["じぇ"] = "je",
        ["ちゃ"] = "cha", ["ちゅ"] = "chu", ["ちょ"] = "cho", ["ちぇ"] = "che",
        ["にゃ"] = "nya", ["にゅ"] = "nyu", ["にょ"] = "nyo",
        ["ひゃ"] = "hya", ["ひゅ"] = "hyu", ["ひょ"] = "hyo",
        ["びゃ"] = "bya", ["びゅ"] = "byu", ["びょ"] = "byo",
        ["ぴゃ"] = "pya", ["ぴゅ"] = "pyu", ["ぴょ"] = "pyo",
        ["みゃ"] = "mya", ["みゅ"] = "myu", ["みょ"] = "myo",
        ["りゃ"] = "rya", ["りゅ"] = "ryu", ["りょ"] = "ryo",
        ["てぃ"] = "ti",  ["でぃ"] = "di",  ["ふぁ"] = "fa",  ["ふぃ"] = "fi",
        ["ふぇ"] = "fe",  ["ふぉ"] = "fo",  ["うぃ"] = "wi",  ["うぇ"] = "we",
        ["うぉ"] = "wo",  ["ゔぁ"] = "va",  ["ゔぃ"] = "vi",  ["ゔぇ"] = "ve",
        ["ゔぉ"] = "vo",
    };

    private static readonly Dictionary<char, string> KanaMap = new()
    {
        ['あ'] = "a",  ['い'] = "i",   ['う'] = "u",   ['え'] = "e",  ['お'] = "o",
        ['ぁ'] = "a",  ['ぃ'] = "i",   ['ぅ'] = "u",   ['ぇ'] = "e",  ['ぉ'] = "o",
        ['か'] = "ka", ['き'] = "ki",  ['く'] = "ku",  ['け'] = "ke", ['こ'] = "ko",
        ['が'] = "ga", ['ぎ'] = "gi",  ['ぐ'] = "gu",  ['げ'] = "ge", ['ご'] = "go",
        ['さ'] = "sa", ['し'] = "shi", ['す'] = "su",  ['せ'] = "se", ['そ'] = "so",
        ['ざ'] = "za", ['じ'] = "ji",  ['ず'] = "zu",  ['ぜ'] = "ze", ['ぞ'] = "zo",
        ['た'] = "ta", ['ち'] = "chi", ['つ'] = "tsu", ['て'] = "te", ['と'] = "to",
        ['だ'] = "da", ['ぢ'] = "ji",  ['づ'] = "zu",  ['で'] = "de", ['ど'] = "do",
        ['な'] = "na", ['に'] = "ni",  ['ぬ'] = "nu",  ['ね'] = "ne", ['の'] = "no",
        ['は'] = "ha", ['ひ'] = "hi",  ['ふ'] = "fu",  ['へ'] = "he", ['ほ'] = "ho",
        ['ば'] = "ba", ['び'] = "bi",  ['ぶ'] = "bu",  ['べ'] = "be", ['ぼ'] = "bo",
        ['ぱ'] = "pa", ['ぴ'] = "pi",  ['ぷ'] = "pu",  ['ぺ'] = "pe", ['ぽ'] = "po",
        ['ま'] = "ma", ['み'] = "mi",  ['む'] = "mu",  ['め'] = "me", ['も'] = "mo",
        ['や'] = "ya", ['ゆ'] = "yu",  ['よ'] = "yo",
        ['ゃ'] = "ya", ['ゅ'] = "yu",  ['ょ'] = "yo",
        ['ら'] = "ra", ['り'] = "ri",  ['る'] = "ru",  ['れ'] = "re", ['ろ'] = "ro",
        ['わ'] = "wa", ['ゐ'] = "i",   ['ゑ'] = "e",   ['を'] = "o",  ['ん'] = "n",
        ['ゔ'] = "vu", ['・'] = " ",
    };

    private static readonly Dictionary<char, string> CyrillicMap = new()
    {
        ['а'] = "a",  ['б'] = "b",  ['в'] = "v",  ['г'] = "g",  ['д'] = "d",
        ['е'] = "e",  ['ё'] = "yo", ['ж'] = "zh", ['з'] = "z",  ['и'] = "i",
        ['й'] = "y",  ['к'] = "k",  ['л'] = "l",  ['м'] = "m",  ['н'] = "n",
        ['о'] = "o",  ['п'] = "p",  ['р'] = "r",  ['с'] = "s",  ['т'] = "t",
        ['у'] = "u",  ['ф'] = "f",  ['х'] = "kh", ['ц'] = "ts", ['ч'] = "ch",
        ['ш'] = "sh", ['щ'] = "shch", ['ъ'] = "", ['ы'] = "y",  ['ь'] = "",
        ['э'] = "e",  ['ю'] = "yu", ['я'] = "ya",
        ['А'] = "A",  ['Б'] = "B",  ['В'] = "V",  ['Г'] = "G",  ['Д'] = "D",
        ['Е'] = "E",  ['Ё'] = "Yo", ['Ж'] = "Zh", ['З'] = "Z",  ['И'] = "I",
        ['Й'] = "Y",  ['К'] = "K",  ['Л'] = "L",  ['М'] = "M",  ['Н'] = "N",
        ['О'] = "O",  ['П'] = "P",  ['Р'] = "R",  ['С'] = "S",  ['Т'] = "T",
        ['У'] = "U",  ['Ф'] = "F",  ['Х'] = "Kh", ['Ц'] = "Ts", ['Ч'] = "Ch",
        ['Ш'] = "Sh", ['Щ'] = "Shch", ['Ъ'] = "", ['Ы'] = "Y",  ['Ь'] = "",
        ['Э'] = "E",  ['Ю'] = "Yu", ['Я'] = "Ya",
    };
}
