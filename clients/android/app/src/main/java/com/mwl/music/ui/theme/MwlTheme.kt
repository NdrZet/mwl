package com.mwl.music.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mwl.music.data.AppLanguage
import com.mwl.music.data.AppThemeMode
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.i18n.MwlStrings
import com.mwl.music.ui.i18n.resolveStrings

@Immutable
data class MwlExtendedColors(
    val previewBadgeBg: Color,
    val previewBadgeContent: Color,
    val onlineBadgeBg: Color,
    val onlineBadgeContent: Color,
    val offlineBadgeBg: Color,
    val offlineBadgeContent: Color,
    val warningBg: Color,
    val warningContent: Color,
    val scrim: Color
)

private val DarkExtendedColors = MwlExtendedColors(
    previewBadgeBg = Color(0xFF3A2908),
    previewBadgeContent = Color(0xFFFBBF24),
    onlineBadgeBg = Color(0xFF0C354A),
    onlineBadgeContent = Color(0xFF7DD3FC),
    offlineBadgeBg = Color(0xFF1A3826),
    offlineBadgeContent = Color(0xFF86EFAC),
    warningBg = Color(0xFF3A2908),
    warningContent = Color(0xFFFDE68A),
    scrim = Color(0xB3000000)
)

private val LightExtendedColors = MwlExtendedColors(
    previewBadgeBg = Color(0xFFFEF3C7),
    previewBadgeContent = Color(0xFF92400E),
    onlineBadgeBg = Color(0xFFE0F2FE),
    onlineBadgeContent = Color(0xFF075985),
    offlineBadgeBg = Color(0xFFDCFCE7),
    offlineBadgeContent = Color(0xFF166534),
    warningBg = Color(0xFFFEF3C7),
    warningContent = Color(0xFF92400E),
    scrim = Color(0x80000000)
)

val LocalExtendedColors = staticCompositionLocalOf { DarkExtendedColors }

val MwlDarkColorScheme = darkColorScheme(
    primary = Color(0xFF1ED760),
    onPrimary = Color(0xFF04210E),
    primaryContainer = Color(0xFF1A3826),
    onPrimaryContainer = Color(0xFF86EFAC),
    secondary = Color(0xFF38BDF8),
    onSecondary = Color(0xFF042130),
    secondaryContainer = Color(0xFF0C354A),
    onSecondaryContainer = Color(0xFFBAE6FD),
    tertiary = Color(0xFFF59E0B),
    onTertiary = Color(0xFF2A1800),
    tertiaryContainer = Color(0xFF422A06),
    onTertiaryContainer = Color(0xFFFDE68A),
    error = Color(0xFFF87171),
    onError = Color(0xFF300808),
    errorContainer = Color(0xFF4C1414),
    onErrorContainer = Color(0xFFFECACA),
    background = Color(0xFF0D0F14),
    onBackground = Color(0xFFF3F4F6),
    surface = Color(0xFF12151C),
    onSurface = Color(0xFFF3F4F6),
    surfaceVariant = Color(0xFF1F2430),
    onSurfaceVariant = Color(0xFF9DA5B4),
    surfaceDim = Color(0xFF090B0F),
    surfaceBright = Color(0xFF272E3D),
    surfaceContainerLowest = Color(0xFF090B0F),
    surfaceContainerLow = Color(0xFF12151C),
    surfaceContainer = Color(0xFF181C26),
    surfaceContainerHigh = Color(0xFF1F2430),
    surfaceContainerHighest = Color(0xFF272E3D),
    outline = Color(0xFF384152),
    outlineVariant = Color(0xFF252C3A),
    scrim = Color(0xFF000000)
)

val MwlLightColorScheme = lightColorScheme(
    primary = Color(0xFF15803D),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFDCFCE7),
    onPrimaryContainer = Color(0xFF052E16),
    secondary = Color(0xFF0284C7),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFE0F2FE),
    onSecondaryContainer = Color(0xFF0C4A6E),
    tertiary = Color(0xFFB45309),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFFEF3C7),
    onTertiaryContainer = Color(0xFF78350F),
    error = Color(0xFFDC2626),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFEE2E2),
    onErrorContainer = Color(0xFF7F1D1D),
    background = Color(0xFFF6F7FA),
    onBackground = Color(0xFF111827),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF111827),
    surfaceVariant = Color(0xFFE6E9F0),
    onSurfaceVariant = Color(0xFF566074),
    surfaceDim = Color(0xFFDCE0EA),
    surfaceBright = Color(0xFFFFFFFF),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF6F7FA),
    surfaceContainer = Color(0xFFEFF1F6),
    surfaceContainerHigh = Color(0xFFE6E9F0),
    surfaceContainerHighest = Color(0xFFDCE0EA),
    outline = Color(0xFFB8C0CE),
    outlineVariant = Color(0xFFDDE2EC),
    scrim = Color(0xFF000000)
)

val TabularTextStyle: TextStyle = TextStyle(fontFeatureSettings = "tnum")

val MwlTypography = Typography(
    displaySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Bold,
        fontSize = 32.sp,
        lineHeight = 38.sp,
        letterSpacing = (-0.5).sp
    ),
    headlineLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Bold,
        fontSize = 28.sp,
        lineHeight = 34.sp,
        letterSpacing = (-0.4).sp
    ),
    headlineMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 24.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.25).sp
    ),
    headlineSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        letterSpacing = (-0.15).sp
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
        letterSpacing = 0.sp
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
        letterSpacing = 0.1.sp
    ),
    titleSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.1.sp
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 15.sp,
        lineHeight = 21.sp,
        letterSpacing = 0.15.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.15.sp
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        letterSpacing = 0.2.sp
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.1.sp
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        letterSpacing = 0.3.sp
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 10.sp,
        lineHeight = 14.sp,
        letterSpacing = 0.4.sp
    )
)

val MwlShapes = Shapes(
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(24.dp)
)

fun isDarkTheme(themeMode: AppThemeMode, systemDark: Boolean): Boolean = when (themeMode) {
    AppThemeMode.SYSTEM -> systemDark
    AppThemeMode.DARK -> true
    AppThemeMode.LIGHT -> false
}

@Composable
fun shouldUseDarkTheme(themeMode: AppThemeMode): Boolean =
    isDarkTheme(themeMode = themeMode, systemDark = isSystemInDarkTheme())

object MwlThemeTokens {
    val extendedColors: MwlExtendedColors
        @Composable
        @ReadOnlyComposable
        get() = LocalExtendedColors.current

    val strings: MwlStrings
        @Composable
        @ReadOnlyComposable
        get() = LocalStrings.current
}

@Composable
fun MwlTheme(
    themeMode: AppThemeMode = AppThemeMode.SYSTEM,
    dynamicColor: Boolean = false,
    language: AppLanguage = AppLanguage.AUTO,
    content: @Composable () -> Unit
) {
    val darkTheme = shouldUseDarkTheme(themeMode)
    val context = LocalContext.current

    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> MwlDarkColorScheme
        else -> MwlLightColorScheme
    }

    val extendedColors = if (darkTheme) DarkExtendedColors else LightExtendedColors
    val strings = remember(language) { resolveStrings(language) }

    CompositionLocalProvider(
        LocalExtendedColors provides extendedColors,
        LocalStrings provides strings
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = MwlTypography,
            shapes = MwlShapes,
            content = content
        )
    }
}
