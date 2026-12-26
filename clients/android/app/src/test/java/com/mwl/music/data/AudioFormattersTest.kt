package com.mwl.music.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AudioFormattersTest {
    @Test
    fun formatDurationHandlesEdgeCasesAndHours() {
        assertEquals("0:00", AudioFormatters.formatDuration(0.0))
        assertEquals("0:00", AudioFormatters.formatDuration(-5.0))
        assertEquals("0:00", AudioFormatters.formatDuration(Double.NaN))
        assertEquals("0:00", AudioFormatters.formatDuration(Double.POSITIVE_INFINITY))
        assertEquals("0:09", AudioFormatters.formatDuration(9.8))
        assertEquals("3:05", AudioFormatters.formatDuration(185.0))
        assertEquals("1:02:03", AudioFormatters.formatDuration(3723.0))
        assertEquals("3:05", AudioFormatters.formatDurationMs(185_900L))
        assertEquals("0:00", AudioFormatters.formatDurationMs(-100L))
    }

    @Test
    fun formatQualityBadgeCoversFormatsAndPreviews() {
        assertEquals("PREVIEW", AudioFormatters.formatQualityBadge(TrackDto(isExternal = true, isPreview = true)))
        assertEquals("FLAC", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/flac", sampleRate = 44100)))
        assertEquals("FLAC 96kHz", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/flac", sampleRate = 96000)))
        assertEquals("WAV", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/wav")))
        assertEquals("ALAC", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/alac")))
        assertEquals("OPUS 160k", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/opus", bitrateKbps = 160)))
        assertEquals("MP3 320k", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/mpeg", bitrateKbps = 320)))
        assertEquals("AAC 256k", AudioFormatters.formatQualityBadge(TrackDto(mimeType = "audio/mp4", bitrateKbps = 256)))
        assertNull(AudioFormatters.formatQualityBadge(TrackDto()))
    }

    @Test
    fun formatBytesUsesReadableUnits() {
        assertEquals("0 B", AudioFormatters.formatBytes(0L))
        assertEquals("0 B", AudioFormatters.formatBytes(-42L))
        assertEquals("512 B", AudioFormatters.formatBytes(512L))
        assertEquals("1.5 KB", AudioFormatters.formatBytes(1536L))
        assertEquals("2.0 GB", AudioFormatters.formatBytes(2L * 1024L * 1024L * 1024L))
    }
}
