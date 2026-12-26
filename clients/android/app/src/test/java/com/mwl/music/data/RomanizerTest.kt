package com.mwl.music.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RomanizerTest {
    @Test
    fun needsRomanizationDetectsNonLatinScripts() {
        assertFalse(Romanizer.needsRomanization(null))
        assertFalse(Romanizer.needsRomanization("   "))
        assertFalse(Romanizer.needsRomanization("Hello World 123!"))
        assertTrue(Romanizer.needsRomanization("あいう"))
        assertTrue(Romanizer.needsRomanization("カタカナ"))
        assertTrue(Romanizer.needsRomanization("漢字"))
        assertTrue(Romanizer.needsRomanization("안녕"))
        assertTrue(Romanizer.needsRomanization("Привет"))
        assertTrue(Romanizer.needsRomanization("مرحبا"))
        assertTrue(Romanizer.needsRomanization("Ελλάδα"))
    }

    @Test
    fun romanizeOfflineHandlesKanaDigraphsSokuonAndChoonpu() {
        assertEquals("gakkou", Romanizer.romanizeOffline("がっこう"))
        assertEquals("matchi", Romanizer.romanizeOffline("マッチ"))
        assertEquals("kya shokudo", Romanizer.romanizeOffline("きゃ しょくど"))
        assertEquals("suupaa", Romanizer.romanizeOffline("スーパー"))
        assertEquals("raamen", Romanizer.romanizeOffline("ラーメン"))
        assertEquals("faia", Romanizer.romanizeOffline("ファイア"))
    }

    @Test
    fun romanizeOfflineHandlesCyrillicPreservingCase() {
        assertEquals("Privet, mir!", Romanizer.romanizeOffline("Привет, мир!"))
        assertEquals("Yozhik i Shchuka", Romanizer.romanizeOffline("Ёжик и Щука"))
    }
}
