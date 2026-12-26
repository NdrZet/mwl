package com.mwl.music.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Album
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.SubcomposeAsyncImage
import coil.request.ImageRequest
import kotlin.math.abs

private val PlaceholderGradients: List<Pair<Color, Color>> = listOf(
    Color(0xFF1E3A5F) to Color(0xFF0F1E33),
    Color(0xFF1B4332) to Color(0xFF0D2118),
    Color(0xFF3F2B56) to Color(0xFF1D132B),
    Color(0xFF5A2A3B) to Color(0xFF28121B),
    Color(0xFF234E52) to Color(0xFF10282A),
    Color(0xFF4A3B1F) to Color(0xFF221A0D),
    Color(0xFF2C3A47) to Color(0xFF141B22),
    Color(0xFF3B3561) to Color(0xFF1A172F),
    Color(0xFF1F4E5F) to Color(0xFF0E252E),
    Color(0xFF4C3344) to Color(0xFF21151E)
)

private fun seededGradient(seed: String): Brush {
    val index = (abs(seed.hashCode().toLong()) % PlaceholderGradients.size).toInt()
    val (start, end) = PlaceholderGradients[index]
    return Brush.linearGradient(
        colors = listOf(start, end),
        start = Offset.Zero,
        end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY)
    )
}

@Composable
fun TrackArtwork(
    imageUrl: String?,
    title: String,
    size: Dp = 48.dp,
    cornerRadius: Dp = 8.dp,
    modifier: Modifier = Modifier
) {
    val shape = RoundedCornerShape(cornerRadius)
    ArtworkImage(
        imageUrl = imageUrl,
        contentDescription = title,
        seed = title,
        fallbackIcon = Icons.Rounded.MusicNote,
        iconFraction = 0.45f,
        shape = shape,
        modifier = modifier.size(size)
    )
}

@Composable
fun AlbumArtwork(
    imageUrl: String?,
    title: String,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 10.dp
) {
    val shape = RoundedCornerShape(cornerRadius)
    ArtworkImage(
        imageUrl = imageUrl,
        contentDescription = title,
        seed = title,
        fallbackIcon = Icons.Rounded.Album,
        iconFraction = 0.42f,
        shape = shape,
        modifier = modifier.aspectRatio(1f)
    )
}

@Composable
fun ArtistAvatar(
    imageUrl: String?,
    name: String,
    size: Dp = 64.dp,
    modifier: Modifier = Modifier
) {
    val trimmed = name.trim()
    val initial = remember(trimmed) {
        trimmed.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString()
    }
    val brush = remember(name) { seededGradient(name) }

    val fallback: @Composable () -> Unit = {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(brush),
            contentAlignment = Alignment.Center
        ) {
            if (initial != null) {
                Text(
                    text = initial,
                    style = MaterialTheme.typography.titleLarge.copy(
                        fontSize = (size.value * 0.38f).coerceIn(14f, 44f).sp,
                        fontWeight = FontWeight.SemiBold
                    ),
                    color = Color.White.copy(alpha = 0.88f)
                )
            } else {
                Icon(
                    imageVector = Icons.Rounded.Person,
                    contentDescription = null,
                    tint = Color.White.copy(alpha = 0.72f),
                    modifier = Modifier.size(size * 0.48f)
                )
            }
        }
    }

    val containerModifier = modifier
        .size(size)
        .clip(CircleShape)

    if (imageUrl.isNullOrBlank()) {
        Box(modifier = containerModifier) {
            fallback()
        }
    } else {
        val context = LocalContext.current
        val request = remember(context, imageUrl) {
            ImageRequest.Builder(context)
                .data(imageUrl)
                .crossfade(true)
                .build()
        }
        SubcomposeAsyncImage(
            model = request,
            contentDescription = name,
            contentScale = ContentScale.Crop,
            modifier = containerModifier,
            loading = { fallback() },
            error = { fallback() }
        )
    }
}

@Composable
private fun ArtworkImage(
    imageUrl: String?,
    contentDescription: String,
    seed: String,
    fallbackIcon: ImageVector,
    iconFraction: Float,
    shape: Shape,
    modifier: Modifier = Modifier
) {
    val brush = remember(seed) { seededGradient(seed) }

    val fallback: @Composable () -> Unit = {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .background(brush),
            contentAlignment = Alignment.Center
        ) {
            val iconSize = (minOf(maxWidth, maxHeight) * iconFraction).coerceAtLeast(16.dp)
            Icon(
                imageVector = fallbackIcon,
                contentDescription = null,
                tint = Color.White.copy(alpha = 0.65f),
                modifier = Modifier.size(iconSize)
            )
        }
    }

    val clippedModifier = modifier.clip(shape)

    if (imageUrl.isNullOrBlank()) {
        Box(modifier = clippedModifier) {
            fallback()
        }
    } else {
        val context = LocalContext.current
        val request = remember(context, imageUrl) {
            ImageRequest.Builder(context)
                .data(imageUrl)
                .crossfade(true)
                .build()
        }
        SubcomposeAsyncImage(
            model = request,
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = clippedModifier,
            loading = { fallback() },
            error = { fallback() }
        )
    }
}
