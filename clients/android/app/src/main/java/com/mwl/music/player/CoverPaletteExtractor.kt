package com.mwl.music.player

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.util.LruCache
import androidx.core.graphics.ColorUtils
import androidx.palette.graphics.Palette
import coil.imageLoader
import coil.request.ImageRequest
import coil.request.SuccessResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

data class CoverBackdropColors(
    val primary: Int,
    val secondary: Int
)

class CoverPaletteExtractor(context: Context) {
    private val appContext = context.applicationContext ?: context
    private val cache = LruCache<String, CoverBackdropColors>(CACHE_MAX_ENTRIES)

    val defaultColors: CoverBackdropColors = CoverBackdropColors(
        primary = DEFAULT_PRIMARY,
        secondary = DEFAULT_SECONDARY
    )

    suspend fun extractFromUrl(key: String, imageUrl: String?): CoverBackdropColors {
        if (key.isBlank() || imageUrl.isNullOrBlank()) {
            return defaultColors
        }

        synchronized(cache) {
            cache.get(key)?.let { return it }
        }

        val request = ImageRequest.Builder(appContext)
            .data(imageUrl)
            .size(DECODE_SIZE_PX)
            .allowHardware(false)
            .build()

        val result = runCatching { appContext.imageLoader.execute(request) }.getOrNull()
        val drawable = (result as? SuccessResult)?.drawable ?: return defaultColors

        val extracted = withContext(Dispatchers.Default) {
            extractFromDrawable(drawable)
        } ?: return defaultColors

        synchronized(cache) {
            cache.put(key, extracted)
        }
        return extracted
    }

    private fun extractFromDrawable(drawable: Drawable): CoverBackdropColors? {
        val (bitmap, shouldRecycle) = toSoftwareBitmap(drawable) ?: return null
        return try {
            val palette = Palette.from(bitmap)
                .maximumColorCount(16)
                .generate()

            val primarySeed = palette.darkVibrantSwatch?.rgb
                ?: palette.vibrantSwatch?.rgb
                ?: palette.darkMutedSwatch?.rgb
                ?: palette.mutedSwatch?.rgb
                ?: palette.dominantSwatch?.rgb
                ?: return null

            val secondarySeed = palette.darkMutedSwatch?.rgb?.takeIf { it != primarySeed }
                ?: palette.mutedSwatch?.rgb?.takeIf { it != primarySeed }
                ?: palette.dominantSwatch?.rgb?.takeIf { it != primarySeed }
                ?: primarySeed

            val primary = darkenForLightText(
                rawColor = primarySeed,
                maxLightness = PRIMARY_MAX_LIGHTNESS,
                maxSaturation = PRIMARY_MAX_SATURATION
            )
            val blendedSecondary = ColorUtils.blendARGB(
                secondarySeed or OPAQUE_ALPHA,
                DEFAULT_SECONDARY,
                SECONDARY_DARK_BLEND
            )
            val secondary = darkenForLightText(
                rawColor = blendedSecondary,
                maxLightness = SECONDARY_MAX_LIGHTNESS,
                maxSaturation = SECONDARY_MAX_SATURATION
            )
            CoverBackdropColors(primary = primary, secondary = secondary)
        } finally {
            if (shouldRecycle && !bitmap.isRecycled) {
                bitmap.recycle()
            }
        }
    }

    private fun toSoftwareBitmap(drawable: Drawable): Pair<Bitmap, Boolean>? {
        if (drawable is BitmapDrawable) {
            val source = drawable.bitmap ?: return null
            if (source.isRecycled || source.width <= 0 || source.height <= 0) {
                return null
            }
            return if (source.config == Bitmap.Config.HARDWARE) {
                val copy = source.copy(Bitmap.Config.ARGB_8888, false) ?: return null
                copy to true
            } else {
                source to false
            }
        }

        val width = drawable.intrinsicWidth.coerceIn(1, DECODE_SIZE_PX)
        val height = drawable.intrinsicHeight.coerceIn(1, DECODE_SIZE_PX)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawable.setBounds(0, 0, canvas.width, canvas.height)
        drawable.draw(canvas)
        return bitmap to true
    }

    private fun darkenForLightText(
        rawColor: Int,
        maxLightness: Float,
        maxSaturation: Float
    ): Int {
        val opaque = rawColor or OPAQUE_ALPHA
        val hsl = FloatArray(3)
        ColorUtils.colorToHSL(opaque, hsl)
        hsl[1] = hsl[1].coerceIn(0f, maxSaturation)
        hsl[2] = hsl[2].coerceAtMost(maxLightness)

        var candidate = ColorUtils.HSLToColor(hsl) or OPAQUE_ALPHA
        while (hsl[2] > 0.02f &&
            ColorUtils.calculateContrast(LIGHT_TEXT_COLOR, candidate) < MIN_CONTRAST_RATIO
        ) {
            hsl[2] = (hsl[2] - LIGHTNESS_STEP).coerceAtLeast(0f)
            candidate = ColorUtils.HSLToColor(hsl) or OPAQUE_ALPHA
        }

        return if (ColorUtils.calculateContrast(LIGHT_TEXT_COLOR, candidate) >= MIN_CONTRAST_RATIO) {
            candidate
        } else {
            DEFAULT_SECONDARY
        }
    }

    private companion object {
        const val CACHE_MAX_ENTRIES = 64
        const val DECODE_SIZE_PX = 128
        const val OPAQUE_ALPHA = 0xFF000000.toInt()
        const val DEFAULT_PRIMARY = 0xFF1B2432.toInt()
        const val DEFAULT_SECONDARY = 0xFF0D0F14.toInt()
        const val LIGHT_TEXT_COLOR = 0xFFF5F7FA.toInt()
        const val MIN_CONTRAST_RATIO = 4.5
        const val PRIMARY_MAX_LIGHTNESS = 0.26f
        const val PRIMARY_MAX_SATURATION = 0.65f
        const val SECONDARY_MAX_LIGHTNESS = 0.14f
        const val SECONDARY_MAX_SATURATION = 0.50f
        const val SECONDARY_DARK_BLEND = 0.55f
        const val LIGHTNESS_STEP = 0.02f
    }
}
