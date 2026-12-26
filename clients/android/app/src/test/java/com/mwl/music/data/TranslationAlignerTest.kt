package com.mwl.music.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TranslationAlignerTest {
    @Test
    fun prepareSkipsEmptyLinesAndPrefixesMwlMarkers() {
        val batch = TranslationAligner.prepare(listOf("Hello", "   ", "World [2]"))
        assertEquals(listOf(0, 2), batch.originalIndices)
        assertEquals("[[MWL:0]] Hello\n[[MWL:1]] World [2]", batch.payloadText)
    }

    @Test
    fun alignUsesMwlMarkersIgnoringLiteralBrackets() {
        val lines = listOf("First", "", "Chorus [0] line")
        val batch = TranslationAligner.prepare(lines)
        val translated = "[[ mwl : 0 ]] Первая\r\n[[MWL:1]] Припев [0] строка"
        val aligned = TranslationAligner.align(lines.size, batch, translated)

        assertEquals("Первая", aligned[0])
        assertNull(aligned[1])
        assertEquals("Припев [0] строка", aligned[2])
    }

    @Test
    fun alignSupportsContiguousLeadingInlineMarkersFallback() {
        val lines = listOf("Line A", "Line B")
        val batch = TranslationAligner.prepare(lines)
        val aligned = TranslationAligner.align(lines.size, batch, "[0] Строка А\n[1] Строка Б")
        assertEquals(listOf("Строка А", "Строка Б"), aligned)
    }

    @Test
    fun alignRejectsMidLineZeroBracketAndFallsBackPositionally() {
        val lines = listOf("Chorus [0] line", "Second line")
        val batch = TranslationAligner.prepare(lines)
        val aligned = TranslationAligner.align(
            lines.size,
            batch,
            "Припев [0] строка\nВторая строка"
        )
        assertEquals(listOf("Припев [0] строка", "Вторая строка"), aligned)
    }
}
