package com.mwl.music.data

object Romanizer {
    const val CACHE_LANG_KEY = "romaji"

    fun needsRomanization(text: String?): Boolean {
        if (text.isNullOrBlank()) return false
        for (ch in text) {
            if (isHiragana(ch) || isKatakana(ch) || isCjk(ch) ||
                isHangul(ch) || isCyrillic(ch) || isArabic(ch) || isGreek(ch)
            ) {
                return true
            }
        }
        return false
    }

    /**
     * Offline transliteration fallback for Japanese Kana and Cyrillic.
     */
    fun romanizeOffline(text: String): String {
        if (text.isEmpty()) return ""

        val sb = StringBuilder(text.length * 2)
        var i = 0
        var sokuon = false

        while (i < text.length) {
            val ch = text[i]

            if (ch == 'っ' || ch == 'ッ') {
                sokuon = true
                i++
                continue
            }

            if (ch == 'ー' && sb.isNotEmpty() && isLatinVowel(sb[sb.lastIndex])) {
                sb.append(sb[sb.lastIndex])
                i++
                continue
            }

            val norm = toHiragana(ch)
            if (i + 1 < text.length) {
                val nextNorm = toHiragana(text[i + 1])
                val digraph = "$norm$nextNorm"
                val romDigraph = KANA_DIGRAPHS[digraph]
                if (romDigraph != null) {
                    if (sokuon && romDigraph.isNotEmpty()) {
                        sb.append(if (romDigraph[0] == 'c') 't' else romDigraph[0])
                        sokuon = false
                    }
                    sb.append(romDigraph)
                    i += 2
                    continue
                }
            }

            val romKana = KANA_MAP[norm]
            if (romKana != null) {
                if (sokuon) {
                    if (romKana.isNotEmpty() && !isLatinVowel(romKana[0]) && romKana[0] != 'n') {
                        sb.append(if (romKana[0] == 'c') 't' else romKana[0])
                    }
                    sokuon = false
                }
                sb.append(romKana)
                i++
                continue
            }

            val romCyr = CYRILLIC_MAP[ch]
            if (romCyr != null) {
                sokuon = false
                sb.append(romCyr)
                i++
                continue
            }

            sokuon = false
            sb.append(ch)
            i++
        }

        return sb.toString()
    }

    private fun toHiragana(c: Char): Char =
        if (c in '\u30A1'..'\u30F6') (c.code - 0x60).toChar() else c

    private fun isLatinVowel(c: Char): Boolean =
        c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u' ||
            c == 'A' || c == 'E' || c == 'I' || c == 'O' || c == 'U'

    private fun isHiragana(c: Char): Boolean = c in '\u3040'..'\u309F'
    private fun isKatakana(c: Char): Boolean = c in '\u30A0'..'\u30FF'
    private fun isCjk(c: Char): Boolean = c in '\u4E00'..'\u9FFF' || c in '\u3400'..'\u4DBF'
    private fun isHangul(c: Char): Boolean = c in '\uAC00'..'\uD7AF' || c in '\u1100'..'\u11FF'
    private fun isCyrillic(c: Char): Boolean = c in '\u0400'..'\u04FF'
    private fun isArabic(c: Char): Boolean = c in '\u0600'..'\u06FF'
    private fun isGreek(c: Char): Boolean = c in '\u0370'..'\u03FF'

    private val KANA_DIGRAPHS = mapOf(
        "きゃ" to "kya", "きゅ" to "kyu", "きょ" to "kyo",
        "ぎゃ" to "gya", "ぎゅ" to "gyu", "ぎょ" to "gyo",
        "しゃ" to "sha", "しゅ" to "shu", "しょ" to "sho", "しぇ" to "she",
        "じゃ" to "ja",  "じゅ" to "ju",  "じょ" to "jo",  "じぇ" to "je",
        "ちゃ" to "cha", "ちゅ" to "chu", "ちょ" to "cho", "ちぇ" to "che",
        "にゃ" to "nya", "にゅ" to "nyu", "にょ" to "nyo",
        "ひゃ" to "hya", "ひゅ" to "hyu", "ひょ" to "hyo",
        "びゃ" to "bya", "びゅ" to "byu", "びょ" to "byo",
        "ぴゃ" to "pya", "ぴゅ" to "pyu", "ぴょ" to "pyo",
        "みゃ" to "mya", "みゅ" to "myu", "みょ" to "myo",
        "りゃ" to "rya", "りゅ" to "ryu", "りょ" to "ryo",
        "てぃ" to "ti",  "でぃ" to "di",  "ふぁ" to "fa",  "ふぃ" to "fi",
        "ふぇ" to "fe",  "ふぉ" to "fo",  "うぃ" to "wi",  "うぇ" to "we",
        "うぉ" to "wo",  "ゔぁ" to "va",  "ゔぃ" to "vi",  "ゔぇ" to "ve",
        "ゔぉ" to "vo"
    )

    private val KANA_MAP = mapOf(
        'あ' to "a",  'い' to "i",   'う' to "u",   'え' to "e",  'お' to "o",
        'ぁ' to "a",  'ぃ' to "i",   'ぅ' to "u",   'ぇ' to "e",  'ぉ' to "o",
        'か' to "ka", 'き' to "ki",  'く' to "ku",  'け' to "ke", 'こ' to "ko",
        'が' to "ga", 'ぎ' to "gi",  'ぐ' to "gu",  'げ' to "ge", 'ご' to "go",
        'さ' to "sa", 'し' to "shi", 'す' to "su",  'せ' to "se", 'そ' to "so",
        'ざ' to "za", 'じ' to "ji",  'ず' to "zu",  'ぜ' to "ze", 'ぞ' to "zo",
        'た' to "ta", 'ち' to "chi", 'つ' to "tsu", 'て' to "te", 'と' to "to",
        'だ' to "da", 'ぢ' to "ji",  'づ' to "zu",  'で' to "de", 'ど' to "do",
        'な' to "na", 'に' to "ni",  'ぬ' to "nu",  'ね' to "ne", 'の' to "no",
        'は' to "ha", 'ひ' to "hi",  'ふ' to "fu",  'へ' to "he", 'ほ' to "ho",
        'ば' to "ba", 'び' to "bi",  'ぶ' to "bu",  'べ' to "be", 'ぼ' to "bo",
        'ぱ' to "pa", 'ぴ' to "pi",  'ぷ' to "pu",  'ぺ' to "pe", 'ぽ' to "po",
        'ま' to "ma", 'み' to "mi",  'む' to "mu",  'め' to "me", 'も' to "mo",
        'や' to "ya", 'ゆ' to "yu",  'よ' to "yo",
        'ゃ' to "ya", 'ゅ' to "yu",  'ょ' to "yo",
        'ら' to "ra", 'り' to "ri",  'る' to "ru",  'れ' to "re", 'ろ' to "ro",
        'わ' to "wa", 'ゐ' to "i",   'ゑ' to "e",   'を' to "o",  'ん' to "n",
        'ゔ' to "vu", '・' to " "
    )

    private val CYRILLIC_MAP = mapOf(
        'а' to "a",  'б' to "b",  'в' to "v",  'г' to "g",  'д' to "d",
        'е' to "e",  'ё' to "yo", 'ж' to "zh", 'з' to "z",  'и' to "i",
        'й' to "y",  'к' to "k",  'л' to "l",  'м' to "m",  'н' to "n",
        'о' to "o",  'п' to "p",  'р' to "r",  'с' to "s",  'т' to "t",
        'у' to "u",  'ф' to "f",  'х' to "kh", 'ц' to "ts", 'ч' to "ch",
        'ш' to "sh", 'щ' to "shch", 'ъ' to "", 'ы' to "y",  'ь' to "",
        'э' to "e",  'ю' to "yu", 'я' to "ya",
        'А' to "A",  'Б' to "B",  'В' to "V",  'Г' to "G",  'Д' to "D",
        'Е' to "E",  'Ё' to "Yo", 'Ж' to "Zh", 'З' to "Z",  'И' to "I",
        'Й' to "Y",  'К' to "K",  'Л' to "L",  'М' to "M",  'Н' to "N",
        'О' to "O",  'П' to "P",  'Р' to "R",  'С' to "S",  'Т' to "T",
        'У' to "U",  'Ф' to "F",  'Х' to "Kh", 'Ц' to "Ts", 'Ч' to "Ch",
        'Ш' to "Sh", 'Щ' to "Shch", 'Ъ' to "", 'Ы' to "Y",  'Ь' to "",
        'Э' to "E",  'Ю' to "Yu", 'Я' to "Ya"
    )
}
