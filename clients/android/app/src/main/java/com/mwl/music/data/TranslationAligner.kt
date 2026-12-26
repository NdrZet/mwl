package com.mwl.music.data

data class TranslationBatch(
    val originalIndices: List<Int>,
    val payloadText: String
)

object TranslationAligner {
    private val MWL_MARKER_REGEX = Regex("""\[\s*\[\s*MWL\s*:\s*(\d+)\s*]\s*]""", RegexOption.IGNORE_CASE)
    private val INLINE_MARKER_REGEX = Regex("""\[\s*(\d+)\s*]""")

    private data class MarkerMatch(
        val slot: Int,
        val start: Int,
        val endExclusive: Int
    )

    fun prepare(lines: List<String>): TranslationBatch {
        val indices = ArrayList<Int>(lines.size)
        val payloadLines = ArrayList<String>(lines.size)

        for (i in lines.indices) {
            val trimmed = lines[i].trim()
            if (trimmed.isEmpty()) continue
            indices.add(i)
            // Prefixing each non-empty line with an unambiguous marker stops MT engines from
            // merging lines or colliding with literal lyric brackets like "[2]".
            payloadLines.add("[[MWL:${indices.size - 1}]] $trimmed")
        }

        return TranslationBatch(indices, payloadLines.joinToString("\n"))
    }

    fun align(totalLineCount: Int, batch: TranslationBatch, translatedText: String): List<String?> {
        val result = MutableList<String?>(totalLineCount.coerceAtLeast(0)) { null }
        if (batch.originalIndices.isEmpty() || translatedText.isBlank()) {
            return result
        }

        val normalized = translatedText.replace("\r\n", "\n").replace('\r', '\n')
        val minRequired = maxOf(1, batch.originalIndices.size / 2)

        // Prefer explicit [[MWL:n]] tokens; fall back to legacy [n] only when all contiguous
        // slots 0..N-1 start at the beginning.
        var matches = extractSequentialMarkers(MWL_MARKER_REGEX, normalized, batch.originalIndices.size)
        if (matches.size < minRequired) {
            val inline = extractContiguousLeadingMarkers(INLINE_MARKER_REGEX, normalized, batch.originalIndices.size)
            if (inline.size == batch.originalIndices.size) {
                matches = inline
            }
        }

        if (matches.size >= minRequired) {
            for (i in matches.indices) {
                val current = matches[i]
                val textEnd = if (i + 1 < matches.size) matches[i + 1].start else normalized.length
                val segment = normalized.substring(current.endExclusive, textEnd).trim()
                val targetIndex = batch.originalIndices[current.slot]
                if (segment.isNotEmpty() && targetIndex in result.indices) {
                    result[targetIndex] = segment
                }
            }
            return result
        }

        // Fallback when translator stripped markers: align non-empty lines positionally.
        val rawLines = normalized
            .split('\n')
            .map { it.trim() }
            .filter { it.isNotEmpty() }

        val count = minOf(rawLines.size, batch.originalIndices.size)
        for (i in 0 until count) {
            val targetIndex = batch.originalIndices[i]
            if (targetIndex in result.indices) {
                result[targetIndex] = rawLines[i]
            }
        }
        return result
    }

    private fun extractContiguousLeadingMarkers(
        regex: Regex,
        normalized: String,
        expectedCount: Int
    ): List<MarkerMatch> {
        val result = ArrayList<MarkerMatch>(expectedCount)
        var nextSlot = 0
        for (match in regex.findAll(normalized)) {
            val slot = match.groupValues[1].toIntOrNull() ?: continue
            if (slot != nextSlot) continue

            if (nextSlot == 0 && normalized.substring(0, match.range.first).isNotBlank()) {
                // Reject mid-line literal brackets like "Chorus [0] ..." when [[MWL:n]] was stripped.
                return emptyList()
            }

            result.add(MarkerMatch(slot, match.range.first, match.range.last + 1))
            nextSlot++
            if (nextSlot >= expectedCount) break
        }
        return if (result.size == expectedCount) result else emptyList()
    }

    private fun extractSequentialMarkers(
        regex: Regex,
        normalized: String,
        expectedCount: Int
    ): List<MarkerMatch> {
        val matches = ArrayList<MarkerMatch>()
        var lastSlot = -1
        for (match in regex.findAll(normalized)) {
            val slot = match.groupValues[1].toIntOrNull() ?: continue
            if (slot in 0 until expectedCount && slot > lastSlot) {
                matches.add(MarkerMatch(slot, match.range.first, match.range.last + 1))
                lastSlot = slot
            }
        }
        return matches
    }
}
