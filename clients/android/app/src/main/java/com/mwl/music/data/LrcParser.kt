package com.mwl.music.data

object LrcParser {
    private val TIMESTAMP_RE = Regex("""\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?]""")
    private val META_TAG_RE = Regex("""^\[(ar|ti|al|au|by|length|re|ve|id):.*]$""", RegexOption.IGNORE_CASE)
    private val OFFSET_TAG_RE = Regex("""^\[offset:\s*([+-]?\d+)\s*]$""", RegexOption.IGNORE_CASE)

    fun parse(raw: String?): ParsedLyrics {
        if (raw.isNullOrBlank()) return ParsedLyrics(isSynced = false, lines = emptyList())

        var offsetMs = 0L
        val rawSynced = mutableListOf<Pair<Long, String>>()
        val plain = mutableListOf<String>()

        raw.replace("\r\n", "\n").replace('\r', '\n').lineSequence().forEach { line ->
            val trimmed = line.trim()
            if (trimmed.isEmpty()) return@forEach

            val offsetMatch = OFFSET_TAG_RE.matchEntire(trimmed)
            if (offsetMatch != null) {
                offsetMs = offsetMatch.groupValues[1].toLongOrNull() ?: 0L
                return@forEach
            }
            if (META_TAG_RE.matches(trimmed)) return@forEach

            val matches = TIMESTAMP_RE.findAll(trimmed).toList()
            if (matches.isNotEmpty()) {
                val text = TIMESTAMP_RE.replace(trimmed, "").trim()
                for (m in matches) {
                    val minutes = m.groupValues[1].toLong()
                    val seconds = m.groupValues[2].toLong()
                    val frac = m.groupValues[3]
                    val ms = when (frac.length) {
                        0 -> 0L
                        1 -> frac.toLong() * 100L
                        2 -> frac.toLong() * 10L
                        else -> frac.take(3).toLong()
                    }
                    rawSynced.add(((minutes * 60L + seconds) * 1000L + ms) to text)
                }
            } else {
                plain.add(trimmed)
            }
        }

        return if (rawSynced.isNotEmpty()) {
            val adjusted = rawSynced
                .map { (rawMs, text) -> LrcLine((rawMs - offsetMs).coerceAtLeast(0L), text) }
                .sortedBy { it.timeMs }
            ParsedLyrics(isSynced = true, lines = adjusted)
        } else {
            ParsedLyrics(isSynced = false, lines = plain.map { LrcLine(0L, it) })
        }
    }

    fun findActiveIndex(lyrics: ParsedLyrics, positionMs: Long): Int {
        if (!lyrics.isSynced || lyrics.lines.isEmpty()) return -1
        var lo = 0
        var hi = lyrics.lines.lastIndex
        var result = -1
        while (lo <= hi) {
            val mid = lo + (hi - lo) / 2
            if (lyrics.lines[mid].timeMs <= positionMs) {
                result = mid
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        return result
    }
}
