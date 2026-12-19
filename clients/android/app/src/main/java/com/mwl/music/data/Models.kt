package com.mwl.music.data

import kotlinx.serialization.Serializable

@Serializable
data class ApiErrorEnvelope(val error: ApiErrorBody? = null)

@Serializable
data class ApiErrorBody(val code: String, val message: String)

@Serializable
data class PagedResponse<T>(
    val items: List<T>,
    val nextCursor: String? = null
)

@Serializable
data class ItemsResponse<T>(val items: List<T>)

@Serializable
data class UserDto(
    val id: String,
    val username: String,
    val email: String? = null,
    val role: String,
    val isActive: Boolean,
    val createdAt: String
)

@Serializable
data class AuthTokensResponse(
    val user: UserDto,
    val accessToken: String,
    val refreshToken: String,
    val expiresIn: Int
)

@Serializable
data class StoredSession(
    val serverUrl: String,
    val accessToken: String,
    val refreshToken: String,
    val accessExpiresAtEpochMs: Long,
    val username: String,
    val role: String
)

@Serializable
data class TrackDto(
    val id: String,
    val title: String,
    val artistId: String,
    val artistName: String,
    val albumId: String,
    val albumTitle: String,
    val trackNumber: Int? = null,
    val discNumber: Int? = null,
    val year: Int? = null,
    val genre: String? = null,
    val durationSec: Double,
    val bitrateKbps: Int? = null,
    val sampleRate: Int? = null,
    val mimeType: String,
    val fileSize: Long,
    val contentEtag: String,
    val coverHash: String? = null,
    val isAvailable: Boolean,
    val isLiked: Boolean,
    val updatedAt: String
)

@Serializable
data class AlbumDto(
    val id: String,
    val title: String,
    val albumArtist: String,
    val year: Int? = null,
    val coverHash: String? = null,
    val trackCount: Int,
    val totalDurationSec: Double,
    val updatedAt: String
)

@Serializable
data class ArtistDto(
    val id: String,
    val name: String,
    val thumbUrl: String? = null,
    val bannerUrl: String? = null,
    val genre: String? = null,
    val albumCount: Int,
    val trackCount: Int,
    val updatedAt: String
)

@Serializable
data class SearchResponseDto(
    val tracks: List<TrackDto>,
    val albums: List<AlbumDto>,
    val artists: List<ArtistDto>
)

@Serializable
data class LyricsResponseDto(
    val trackId: String,
    val content: String? = null,
    val isSynced: Boolean,
    val source: String
)

@Serializable
data class TranslateResponseDto(val translatedText: String)

@Serializable
data class PlaylistDto(
    val id: String,
    val name: String,
    val description: String,
    val coverHash: String? = null,
    val trackCount: Int,
    val createdAt: String,
    val updatedAt: String
)

@Serializable
data class TopTrackStatDto(
    val id: String,
    val title: String,
    val artistName: String,
    val coverHash: String? = null,
    val playCount: Int,
    val listenedSec: Double
)

@Serializable
data class StatsResponseDto(
    val range: String,
    val playCount: Int,
    val totalListenedSec: Double,
    val topTracks: List<TopTrackStatDto>
)

data class LrcLine(val timeMs: Long, val text: String)

data class ParsedLyrics(val isSynced: Boolean, val lines: List<LrcLine>)
