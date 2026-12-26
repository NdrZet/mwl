package com.mwl.music.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LrcParserTest {
    @Test
    fun parseBlankReturnsEmptyUnsynced() {
        val parsed = LrcParser.parse("   \n\r\n  ")
        assertFalse(parsed.isSynced)
        assertTrue(parsed.lines.isEmpty())
    }

    @Test
    fun parseSyncedWithMetadataMultipleTimestampsAndOffset() {
        val lrc = """
            [ti:Sample]
            [ar:Artist]
            [offset:500]
            [00:10.50][01:00.00]Chorus line
            [00:05.2]Opening line
        """.trimIndent().replace("\n", "\r\n")

        val parsed = LrcParser.parse(lrc)
        assertTrue(parsed.isSynced)
        assertEquals(3, parsed.lines.size)
        assertEquals(LrcLine(4700L, "Opening line"), parsed.lines[0])
        assertEquals(LrcLine(10000L, "Chorus line"), parsed.lines[1])
        assertEquals(LrcLine(59500L, "Chorus line"), parsed.lines[2])
    }

    @Test
    fun parsePlainLyricsFallback() {
        val parsed = LrcParser.parse("Line one\rLine two\nLine three")
        assertFalse(parsed.isSynced)
        assertEquals(listOf("Line one", "Line two", "Line three"), parsed.lines.map { it.text })
    }

    @Test
    fun findActiveIndexBinarySearch() {
        val parsed = LrcParser.parse("[00:02.00]A\n[00:05.00]B\n[00:09.00]C")
        assertEquals(-1, LrcParser.findActiveIndex(parsed, 1999L))
        assertEquals(0, LrcParser.findActiveIndex(parsed, 2000L))
        assertEquals(0, LrcParser.findActiveIndex(parsed, 4999L))
        assertEquals(1, LrcParser.findActiveIndex(parsed, 5000L))
        assertEquals(2, LrcParser.findActiveIndex(parsed, 15000L))
    }
}
