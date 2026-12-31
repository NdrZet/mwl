package com.mwl.music.ui.i18n

import com.mwl.music.data.AppLanguage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class StringsParityTest {
    @Test
    fun resolveStringsHonorsExplicitAndSystemLanguages() {
        assertSame(EnglishStrings, resolveStrings(AppLanguage.EN, Locale.forLanguageTag("ru-RU")))
        assertSame(RussianStrings, resolveStrings(AppLanguage.RU, Locale.US))
        assertSame(RussianStrings, resolveStrings(AppLanguage.AUTO, Locale.forLanguageTag("ru-RU")))
        assertSame(EnglishStrings, resolveStrings(AppLanguage.AUTO, Locale.US))
    }

    @Test
    fun englishAndRussianStringsAreNonBlankAndLocalized() {
        assertFalse(EnglishStrings.isRussian)
        assertTrue(RussianStrings.isRussian)

        assertEquals("Trending", EnglishStrings.trendingTitle)
        assertEquals("Популярное", RussianStrings.trendingTitle)
        assertEquals("FLAC only", EnglishStrings.flacOnlyLabel)
        assertEquals("Только FLAC", RussianStrings.flacOnlyLabel)
        assertEquals("Full-screen lyrics", EnglishStrings.expandLyrics)
        assertEquals("Текст на весь экран", RussianStrings.expandLyrics)

        assertEquals("1 track", EnglishStrings.tracksCount(1))
        assertEquals("3 tracks", EnglishStrings.tracksCount(3))
        assertEquals("1 трек", RussianStrings.tracksCount(1))
        assertEquals("3 трека", RussianStrings.tracksCount(3))
        assertEquals("5 треков", RussianStrings.tracksCount(5))
    }
}
