package com.mwl.music.data

import java.util.Locale
import kotlin.math.floor

object AudioFormatters {
    fun formatDuration(seconds: Double): String {
        if (!seconds.isFinite() || seconds <= 0.0) return "0:00"
        val totalSeconds = floor(seconds).toLong().coerceAtLeast(0L)
        val hours = totalSeconds / 3600L
        val minutes = (totalSeconds % 3600L) / 60L
        val secs = totalSeconds % 60L
        return if (hours > 0L) {
            String.format(Locale.US, "%d:%02d:%02d", hours, minutes, secs)
        } else {
            String.format(Locale.US, "%d:%02d", minutes, secs)
        }
    }

    fun formatDurationMs(ms: Long): String {
        if (ms <= 0L) return "0:00"
        return formatDuration((ms / 1000L).toDouble())
    }

    fun isLossless(track: TrackDto): Boolean {
        if (track.isLossless) return true
        val mime = track.mimeType.lowercase(Locale.US)
        return mime.contains("flac") ||
            mime.contains("alac") ||
            mime.contains("wav") ||
            mime.contains("wave") ||
            mime.contains("aiff")
    }

    fun formatQualityBadge(track: TrackDto): String? {
        if (track.isExternal && track.isPreview) return null
        val explicitLabel = track.qualityLabel?.trim()?.takeIf { label ->
            label.isNotEmpty() && !label.equals("preview", ignoreCase = true)
        }
        val mime = track.mimeType.lowercase(Locale.US)
        val kbps = track.bitrateKbps?.takeIf { it > 0 }
        val sampleRate = track.sampleRate?.takeIf { it > 0 }

        return when {
            explicitLabel != null -> explicitLabel
            mime.contains("flac") -> {
                if (sampleRate != null && sampleRate > 48_000) {
                    "FLAC ${formatSampleRateKhz(sampleRate)}kHz"
                } else {
                    "FLAC"
                }
            }
            mime.contains("alac") -> "ALAC"
            mime.contains("wav") || mime.contains("wave") -> "WAV"
            mime.contains("aiff") -> "AIFF"
            track.isLossless -> "LOSSLESS"
            mime.contains("opus") -> if (kbps != null) "OPUS ${kbps}k" else "OPUS"
            mime.contains("ogg") || mime.contains("vorbis") -> if (kbps != null) "OGG ${kbps}k" else "OGG"
            mime.contains("mpeg") || mime.contains("mp3") -> if (kbps != null) "MP3 ${kbps}k" else "MP3"
            mime.contains("mp4") || mime.contains("aac") || mime.contains("m4a") ->
                if (kbps != null) "AAC ${kbps}k" else "AAC"
            kbps != null -> "$kbps kbps"
            else -> null
        }
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "0 B"
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var value = bytes.toDouble()
        var unitIndex = 0
        while (value >= 1024.0 && unitIndex < units.lastIndex) {
            value /= 1024.0
            unitIndex++
        }
        return if (unitIndex == 0) {
            String.format(Locale.US, "%d %s", bytes, units[unitIndex])
        } else if (value >= 100.0) {
            String.format(Locale.US, "%.0f %s", value, units[unitIndex])
        } else {
            String.format(Locale.US, "%.1f %s", value, units[unitIndex])
        }
    }

    private fun formatSampleRateKhz(sampleRateHz: Int): String {
        val khz = sampleRateHz / 1000.0
        return if (khz % 1.0 == 0.0) {
            String.format(Locale.US, "%.0f", khz)
        } else {
            String.format(Locale.US, "%.1f", khz)
        }
    }
}
