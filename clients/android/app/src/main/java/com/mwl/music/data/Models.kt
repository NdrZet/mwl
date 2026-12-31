package com.mwl.music.data

import kotlinx.serialization.Serializable

enum class AppLanguage {
    AUTO,
    EN,
    RU
}

enum class AppThemeMode {
    SYSTEM,
    DARK,
    LIGHT
}

@Serializable
data class ApiErrorEnvelope(
    val error: ApiErrorBody? = null
)

@Serializable
data class ApiErrorBody(
    val code: String,
    val message: String
)

@Serializable
data class PagedResponse<T>(
    val items: List<T> = emptyList(),
    val nextCursor: String? = null
)

@Serializable
data class ItemsResponse<T>(
    val items: List<T> = emptyList()
)

@Serializable
data class UserDto(
    val id: String,
    val username: String,
    val email: String? = null,
    val role: String,
    val isActive: Boolean = true,
    val createdAt: String = ""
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
data class SessionDto(
    val id: String,
    val deviceName: String,
    val platform: String,
    val isCurrent: Boolean = false,
    val lastUsedAt: String = "",
    val expiresAt: String = "",
    val createdAt: String = ""
)

@Serializable
data class TrackDto(
    val id: String = "",
    val title: String = "",
    val artistId: String = "",
    val artistName: String = "",
    val albumId: String = "",
    val albumTitle: String = "",
    val trackNumber: Int? = null,
    val discNumber: Int? = null,
    val year: Int? = null,
    val genre: String? = null,
    val durationSec: Double = 0.0,
    val bitrateKbps: Int? = null,
    val sampleRate: Int? = null,
    val mimeType: String = "",
    val fileSize: Long = 0,
    val contentEtag: String = "",
    val coverHash: String? = null,
    val isAvailable: Boolean = true,
    val isLiked: Boolean = false,
    val updatedAt: String = "",
    val createdAt: String? = null,
    val playCount: Int? = null,
    val isExternal: Boolean = false,
    val externalId: String? = null,
    val provider: String? = null,
    val isPreview: Boolean = false,
    val streamUrl: String? = null,
    val coverUrl: String? = null,
    val canImport: Boolean = false,
    val inLibrary: Boolean = false,
    val localTrackId: String? = null,
    val releaseYear: Int? = null,
    val explicit: Boolean = false,
    val artist: String? = null,
    val album: String? = null,
    val isLossless: Boolean = false,
    val qualityLabel: String? = null
) {
    val resolvedId: String
        get() = when {
            id.isNotBlank() -> id
            !provider.isNullOrBlank() && !externalId.isNullOrBlank() ->
                ExternalTrackDto.buildStableId(provider, externalId)
            else -> id
        }

    fun normalized(): TrackDto {
        val ext = isExternal || (!provider.isNullOrBlank() && !externalId.isNullOrBlank())
        val safeId = resolvedId
        val resolvedArtist = artistName.ifBlank { artist.orEmpty() }
        val resolvedAlbum = albumTitle.ifBlank { album.orEmpty() }
        val resolvedMime = mimeType.ifBlank {
            if (ext) {
                if (provider.equals("itunes", ignoreCase = true)) "audio/mp4" else "audio/mpeg"
            } else {
                ""
            }
        }
        return copy(
            id = safeId,
            artistName = resolvedArtist,
            albumTitle = resolvedAlbum,
            year = year ?: releaseYear,
            releaseYear = releaseYear ?: year,
            mimeType = resolvedMime,
            isAvailable = if (ext) true else isAvailable,
            isExternal = ext
        )
    }
}

@Serializable
data class AlbumDto(
    val id: String,
    val title: String,
    val albumArtist: String,
    val albumArtistId: String? = null,
    val year: Int? = null,
    val coverHash: String? = null,
    val coverUrl: String? = null,
    val trackCount: Int = 0,
    val totalDurationSec: Double = 0.0,
    val updatedAt: String = "",
    val isExternal: Boolean = false,
    val provider: String? = null,
    val externalId: String? = null,
    val localAlbumId: String? = null
)

@Serializable
data class AlbumDetailDto(
    val id: String,
    val title: String,
    val albumArtist: String,
    val albumArtistId: String? = null,
    val year: Int? = null,
    val coverHash: String? = null,
    val coverUrl: String? = null,
    val trackCount: Int = 0,
    val totalDurationSec: Double = 0.0,
    val updatedAt: String = "",
    val isExternal: Boolean = false,
    val tracks: List<TrackDto> = emptyList()
)

@Serializable
data class ArtistDto(
    val id: String,
    val name: String,
    val thumbUrl: String? = null,
    val bannerUrl: String? = null,
    val genre: String? = null,
    val albumCount: Int = 0,
    val trackCount: Int = 0,
    val updatedAt: String = "",
    val coverHash: String? = null,
    val isExternal: Boolean = false,
    val provider: String? = null,
    val externalId: String? = null,
    val localArtistId: String? = null
)

@Serializable
data class ArtistDetailDto(
    val id: String,
    val name: String,
    val bioEn: String? = null,
    val bioRu: String? = null,
    val bannerUrl: String? = null,
    val thumbUrl: String? = null,
    val genre: String? = null,
    val updatedAt: String = "",
    val albums: List<AlbumDto> = emptyList(),
    val tracks: List<TrackDto> = emptyList(),
    val coverHash: String? = null,
    val isExternal: Boolean = false
)

@Serializable
data class ArtistInfoDto(
    val id: String,
    val name: String,
    val bannerUrl: String? = null,
    val thumbUrl: String? = null,
    val bioEn: String? = null,
    val bioRu: String? = null,
    val genre: String? = null
)

@Serializable
data class SearchMetaDto(
    val quality: String = "any",
    val includeExternal: Boolean = true,
    val externalIncluded: Boolean = false,
    val losslessExternalAvailable: Boolean = false
)

@Serializable
data class SearchResponseDto(
    val tracks: List<TrackDto> = emptyList(),
    val albums: List<AlbumDto> = emptyList(),
    val artists: List<ArtistDto> = emptyList(),
    val meta: SearchMetaDto? = null
)

@Serializable
data class SyncResponseDto(
    val serverTime: String,
    val tracks: List<TrackDto> = emptyList(),
    val albums: List<AlbumDto> = emptyList(),
    val artists: List<ArtistDto> = emptyList(),
    val deletedTrackIds: List<String> = emptyList(),
    val deletedPlaylistIds: List<String> = emptyList(),
    val hasMore: Boolean = false,
    val nextCursor: String? = null,
    val likes: List<String> = emptyList(),
    val playlists: List<PlaylistDto> = emptyList()
)

@Serializable
data class LyricsResponseDto(
    val trackId: String,
    val content: String? = null,
    val isSynced: Boolean = false,
    val source: String = "none"
)

@Serializable
data class TranslateResponseDto(
    val translatedText: String = ""
)

@Serializable
data class RomanizeResponseDto(
    val romanizedText: String = ""
)

@Serializable
data class LikesResponseDto(
    val trackIds: List<String> = emptyList()
)

@Serializable
data class PlaylistDto(
    val id: String,
    val name: String,
    val description: String = "",
    val coverHash: String? = null,
    val trackCount: Int = 0,
    val createdAt: String = "",
    val updatedAt: String = ""
)

@Serializable
data class PlaylistDetailDto(
    val id: String,
    val name: String,
    val description: String = "",
    val coverHash: String? = null,
    val trackCount: Int = 0,
    val createdAt: String = "",
    val updatedAt: String = "",
    val tracks: List<TrackDto> = emptyList()
)

@Serializable
data class PlaylistTracksUpdatedDto(
    val id: String,
    val trackCount: Int = 0,
    val deduplicatedCount: Int = 0,
    val updatedAt: String = "",
    val coverHash: String? = null
)

@Serializable
data class TopTrackStatDto(
    val id: String,
    val title: String,
    val artistName: String,
    val coverHash: String? = null,
    val playCount: Int = 0,
    val listenedSec: Double = 0.0
)

@Serializable
data class TopArtistStatDto(
    val id: String,
    val name: String,
    val playCount: Int = 0,
    val listenedSec: Double = 0.0
)

@Serializable
data class StatsResponseDto(
    val range: String,
    val playCount: Int = 0,
    val totalListenedSec: Double = 0.0,
    val topTracks: List<TopTrackStatDto> = emptyList(),
    val topArtists: List<TopArtistStatDto> = emptyList()
)

data class LrcLine(
    val timeMs: Long,
    val text: String
)

data class ParsedLyrics(
    val isSynced: Boolean,
    val lines: List<LrcLine>
)

@Serializable
data class ExternalTrackDto(
    val externalId: String,
    val provider: String,
    val title: String,
    val artist: String? = null,
    val artistName: String? = null,
    val album: String? = null,
    val albumTitle: String? = null,
    val durationSec: Double = 0.0,
    val coverUrl: String? = null,
    val isPreview: Boolean = true,
    val streamUrl: String? = null,
    val canImport: Boolean = false,
    val inLibrary: Boolean = false,
    val localTrackId: String? = null,
    val releaseYear: Int? = null,
    val genre: String? = null,
    val explicit: Boolean = false,
    val isExternal: Boolean = true,
    val id: String? = null,
    val isLossless: Boolean = false,
    val qualityLabel: String? = null,
    val mimeType: String? = null
) {
    fun toTrackDto(): TrackDto {
        val safeProvider = provider.trim().lowercase()
        val safeExternalId = externalId.trim()
        val resolvedId = when {
            !id.isNullOrBlank() -> id
            safeProvider.isNotEmpty() && safeExternalId.isNotEmpty() ->
                buildStableId(safeProvider, safeExternalId)
            else -> ""
        }
        val resolvedArtist = artistName?.takeIf { it.isNotBlank() } ?: artist.orEmpty()
        val resolvedAlbum = albumTitle?.takeIf { it.isNotBlank() } ?: album.orEmpty()
        val mime = mimeType?.takeIf { it.isNotBlank() }
            ?: if (safeProvider == "itunes") "audio/mp4" else "audio/mpeg"

        return TrackDto(
            id = resolvedId,
            title = title,
            artistId = "",
            artistName = resolvedArtist,
            albumId = "",
            albumTitle = resolvedAlbum,
            year = releaseYear,
            genre = genre,
            durationSec = durationSec,
            mimeType = mime,
            isAvailable = true,
            isLiked = false,
            isExternal = true,
            externalId = safeExternalId,
            provider = safeProvider,
            isPreview = isPreview,
            streamUrl = streamUrl,
            coverUrl = coverUrl,
            canImport = canImport,
            inLibrary = inLibrary,
            localTrackId = localTrackId,
            releaseYear = releaseYear,
            explicit = explicit,
            artist = artist ?: resolvedArtist,
            album = album ?: resolvedAlbum,
            isLossless = isLossless,
            qualityLabel = qualityLabel
        )
    }

    companion object {
        fun buildStableId(provider: String, externalId: String): String =
            "ext:${provider.trim().lowercase()}:${externalId.trim()}"
    }
}

@Serializable
data class ExternalArtistDto(
    val externalId: String,
    val provider: String,
    val name: String,
    val imageUrl: String? = null,
    val genre: String? = null,
    val inLibrary: Boolean = false,
    val localArtistId: String? = null
)

@Serializable
data class ExternalAlbumDto(
    val externalId: String,
    val provider: String,
    val title: String,
    val artistName: String? = null,
    val coverUrl: String? = null,
    val releaseYear: Int? = null,
    val trackCount: Int? = null,
    val inLibrary: Boolean = false,
    val localAlbumId: String? = null
)

@Serializable
data class MixCardDto(
    val id: String,
    val title: String,
    val subtitle: String = "",
    val kind: String = "",
    val accentColor: String? = null,
    val coverHash: String? = null,
    val coverUrl: String? = null,
    val trackIds: List<String> = emptyList(),
    val tracks: List<TrackDto> = emptyList()
)

@Serializable
data class BecauseYouListenedToDto(
    val seedArtist: ArtistDto? = null,
    val seedTrack: TrackDto? = null,
    val tracks: List<TrackDto> = emptyList()
)

@Serializable
data class HomeRecommendationsDto(
    val quickPicks: List<TrackDto> = emptyList(),
    val recentlyPlayed: List<TrackDto> = emptyList(),
    val madeForYou: List<MixCardDto> = emptyList(),
    val recommendedTracks: List<TrackDto> = emptyList(),
    val becauseYouListenedTo: BecauseYouListenedToDto? = null,
    val topArtists: List<ArtistDto> = emptyList(),
    val discoverOnline: List<ExternalTrackDto> = emptyList()
)

@Serializable
data class RadioSeedDto(
    val type: String,
    val id: String? = null,
    val title: String = ""
)

@Serializable
data class RadioResponseDto(
    val seed: RadioSeedDto,
    val tracks: List<TrackDto> = emptyList()
)

@Serializable
data class SimilarArtistsResponseDto(
    val local: List<ArtistDto> = emptyList(),
    val external: List<ExternalArtistDto> = emptyList()
)

@Serializable
data class DiscoverCapabilitiesDto(
    val enabled: Boolean = false,
    val providers: List<String> = emptyList(),
    val canFullStream: Boolean = false,
    val canPreviewStream: Boolean = false,
    val canImport: Boolean = false,
    val importerAvailable: Boolean = false,
    val importRootConfigured: Boolean = false,
    val autoPersistStreams: Boolean = false,
    val flacOnlySearch: Boolean = false,
    val losslessProviders: List<String> = emptyList(),
    val losslessExternalAvailable: Boolean = false
)

@Serializable
data class ResolveExternalRequestDto(
    val provider: String,
    val externalId: String,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val coverUrl: String? = null,
    val like: Boolean? = null,
    val playlistId: String? = null
)

@Serializable
data class ResolveExternalResponseDto(
    val track: TrackDto,
    val persisted: Boolean = false,
    val existed: Boolean = false,
    val quality: String = ""
)

@Serializable
data class DiscoverSearchResponseDto(
    val tracks: List<ExternalTrackDto> = emptyList(),
    val artists: List<ExternalArtistDto> = emptyList(),
    val albums: List<ExternalAlbumDto> = emptyList()
)

@Serializable
data class DiscoverTrendingResponseDto(
    val tracks: List<ExternalTrackDto> = emptyList(),
    val provider: String = ""
)

@Serializable
data class DiscoverRelatedResponseDto(
    val tracks: List<ExternalTrackDto> = emptyList(),
    val artists: List<ExternalArtistDto> = emptyList()
)

@Serializable
data class ImportJobDto(
    val id: String,
    val userId: String = "",
    val provider: String,
    val externalId: String,
    val title: String,
    val artist: String,
    val album: String? = null,
    val status: String,
    val progress: Double = 0.0,
    val mode: String = "none",
    val error: String? = null,
    val localTrackId: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
    val finishedAt: String? = null
)

@Serializable
data class ImportJobResponseDto(
    val job: ImportJobDto
)

@Serializable
data class ImportJobsResponseDto(
    val jobs: List<ImportJobDto> = emptyList()
)

@Serializable
data class ImportTrackRequestDto(
    val provider: String,
    val externalId: String,
    val title: String,
    val artist: String,
    val album: String? = null,
    val coverUrl: String? = null,
    val allowPreviewFallback: Boolean = false
)

data class PinnedTrackEntry(
    val track: TrackDto,
    val localFilePath: String,
    val sizeBytes: Long,
    val downloadedAtEpochMs: Long
)
