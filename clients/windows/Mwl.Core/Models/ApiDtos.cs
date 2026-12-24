using System.Text.Json.Serialization;

namespace Mwl.Core.Models;

public sealed record ApiErrorEnvelope(
    [property: JsonPropertyName("error")] ApiErrorBody? Error);

public sealed record ApiErrorBody(
    [property: JsonPropertyName("code")] string Code,
    [property: JsonPropertyName("message")] string Message);

public sealed record PagedResponse<T>(
    [property: JsonPropertyName("items")] IReadOnlyList<T> Items,
    [property: JsonPropertyName("nextCursor")] string? NextCursor);

public sealed record ItemsResponse<T>(
    [property: JsonPropertyName("items")] IReadOnlyList<T> Items);

public sealed record UserDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("username")] string Username,
    [property: JsonPropertyName("email")] string? Email,
    [property: JsonPropertyName("role")] string Role,
    [property: JsonPropertyName("isActive")] bool IsActive,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public sealed record AuthTokensResponse(
    [property: JsonPropertyName("user")] UserDto User,
    [property: JsonPropertyName("accessToken")] string AccessToken,
    [property: JsonPropertyName("refreshToken")] string RefreshToken,
    [property: JsonPropertyName("expiresIn")] int ExpiresIn);

public sealed record SessionDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("deviceName")] string DeviceName,
    [property: JsonPropertyName("platform")] string Platform,
    [property: JsonPropertyName("isCurrent")] bool IsCurrent,
    [property: JsonPropertyName("lastUsedAt")] string LastUsedAt,
    [property: JsonPropertyName("expiresAt")] string ExpiresAt,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public sealed record TrackDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artistId")] string ArtistId,
    [property: JsonPropertyName("artistName")] string ArtistName,
    [property: JsonPropertyName("albumId")] string AlbumId,
    [property: JsonPropertyName("albumTitle")] string AlbumTitle,
    [property: JsonPropertyName("trackNumber")] int? TrackNumber,
    [property: JsonPropertyName("discNumber")] int? DiscNumber,
    [property: JsonPropertyName("year")] int? Year,
    [property: JsonPropertyName("genre")] string? Genre,
    [property: JsonPropertyName("durationSec")] double DurationSec,
    [property: JsonPropertyName("bitrateKbps")] int? BitrateKbps,
    [property: JsonPropertyName("sampleRate")] int? SampleRate,
    [property: JsonPropertyName("mimeType")] string MimeType,
    [property: JsonPropertyName("fileSize")] long FileSize,
    [property: JsonPropertyName("contentEtag")] string ContentEtag,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("isAvailable")] bool IsAvailable,
    [property: JsonPropertyName("isLiked")] bool IsLiked,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("createdAt")] string? CreatedAt = null);

public sealed record AlbumDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("albumArtist")] string AlbumArtist,
    [property: JsonPropertyName("year")] int? Year,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("totalDurationSec")] double TotalDurationSec,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("albumArtistId")] string? AlbumArtistId = null);

public sealed record AlbumDetailDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("albumArtist")] string AlbumArtist,
    [property: JsonPropertyName("year")] int? Year,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("totalDurationSec")] double TotalDurationSec,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks,
    [property: JsonPropertyName("albumArtistId")] string? AlbumArtistId = null);

public sealed record ArtistDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("thumbUrl")] string? ThumbUrl,
    [property: JsonPropertyName("bannerUrl")] string? BannerUrl,
    [property: JsonPropertyName("genre")] string? Genre,
    [property: JsonPropertyName("albumCount")] int AlbumCount,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("coverHash")] string? CoverHash = null);

public sealed record ArtistDetailDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("bioEn")] string? BioEn,
    [property: JsonPropertyName("bioRu")] string? BioRu,
    [property: JsonPropertyName("bannerUrl")] string? BannerUrl,
    [property: JsonPropertyName("thumbUrl")] string? ThumbUrl,
    [property: JsonPropertyName("genre")] string? Genre,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("albums")] IReadOnlyList<AlbumDto> Albums,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks,
    [property: JsonPropertyName("coverHash")] string? CoverHash = null);

public sealed record ArtistInfoDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("bannerUrl")] string? BannerUrl,
    [property: JsonPropertyName("thumbUrl")] string? ThumbUrl,
    [property: JsonPropertyName("bioEn")] string? BioEn,
    [property: JsonPropertyName("bioRu")] string? BioRu,
    [property: JsonPropertyName("genre")] string? Genre);

public sealed record SearchResponseDto(
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks,
    [property: JsonPropertyName("albums")] IReadOnlyList<AlbumDto> Albums,
    [property: JsonPropertyName("artists")] IReadOnlyList<ArtistDto> Artists);

public sealed record SyncResponseDto(
    [property: JsonPropertyName("serverTime")] string ServerTime,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks,
    [property: JsonPropertyName("likes")] IReadOnlyList<string> Likes,
    [property: JsonPropertyName("playlists")] IReadOnlyList<PlaylistDto> Playlists);

public sealed record LyricsResponseDto(
    [property: JsonPropertyName("trackId")] string TrackId,
    [property: JsonPropertyName("content")] string? Content,
    [property: JsonPropertyName("isSynced")] bool IsSynced,
    [property: JsonPropertyName("source")] string Source);

public sealed record TranslateResponseDto(
    [property: JsonPropertyName("translatedText")] string TranslatedText);

public sealed record RomanizeResponseDto(
    [property: JsonPropertyName("romanizedText")] string RomanizedText);

public sealed record LikesResponseDto(
    [property: JsonPropertyName("trackIds")] IReadOnlyList<string> TrackIds);

public sealed record PlaylistDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("description")] string Description,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("createdAt")] string CreatedAt,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt);

public sealed record PlaylistDetailDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("description")] string Description,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("createdAt")] string CreatedAt,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks);

public sealed record PlaylistTracksUpdatedDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("coverHash")] string? CoverHash = null);

public sealed record TopTrackStatDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artistName")] string ArtistName,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("playCount")] int PlayCount,
    [property: JsonPropertyName("listenedSec")] double ListenedSec);

public sealed record TopArtistStatDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("playCount")] int PlayCount,
    [property: JsonPropertyName("listenedSec")] double ListenedSec);

public sealed record StatsResponseDto(
    [property: JsonPropertyName("range")] string Range,
    [property: JsonPropertyName("playCount")] int PlayCount,
    [property: JsonPropertyName("totalListenedSec")] double TotalListenedSec,
    [property: JsonPropertyName("topTracks")] IReadOnlyList<TopTrackStatDto> TopTracks,
    [property: JsonPropertyName("topArtists")] IReadOnlyList<TopArtistStatDto> TopArtists);

public sealed record LrcLine(TimeSpan Time, string Text);

public sealed record ParsedLyrics(bool IsSynced, IReadOnlyList<LrcLine> Lines);

public sealed record CachedTrackEntry(
    string TrackId,
    string LocalFilePath,
    long SizeBytes,
    string ContentEtag,
    bool IsPinned,
    DateTimeOffset LastAccessedAt,
    DateTimeOffset DownloadedAt);

public sealed record PendingOpEntry(
    long Id,
    string OpType,
    string PayloadJson,
    DateTimeOffset CreatedAt);

public sealed record OfflineStorageStats(
    long PinnedBytes,
    int PinnedCount,
    long AutoCacheBytes,
    int AutoCacheCount,
    long CoverCacheBytes,
    int CoverCacheCount);

public sealed record PinnedTrackItem(
    CachedTrackEntry CacheEntry,
    TrackDto? Track);

public sealed record InviteDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("emailHint")] string? EmailHint,
    [property: JsonPropertyName("expiresAt")] string ExpiresAt,
    [property: JsonPropertyName("usedAt")] string? UsedAt,
    [property: JsonPropertyName("usedByUsername")] string? UsedByUsername,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public sealed record CreatedInviteDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("inviteCode")] string InviteCode,
    [property: JsonPropertyName("emailHint")] string? EmailHint,
    [property: JsonPropertyName("expiresAt")] string ExpiresAt,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public sealed record LibraryRootDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("label")] string Label,
    [property: JsonPropertyName("path")] string Path,
    [property: JsonPropertyName("isEnabled")] bool IsEnabled,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public sealed record ScanJobDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("rootId")] string? RootId,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("totalFiles")] int TotalFiles,
    [property: JsonPropertyName("processed")] int Processed,
    [property: JsonPropertyName("added")] int Added,
    [property: JsonPropertyName("updated")] int Updated,
    [property: JsonPropertyName("missing")] int Missing,
    [property: JsonPropertyName("error")] string? Error,
    [property: JsonPropertyName("startedAt")] string? StartedAt,
    [property: JsonPropertyName("finishedAt")] string? FinishedAt,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public enum QueueRepeatMode
{
    Off = 0,
    All = 1,
    One = 2,
}
