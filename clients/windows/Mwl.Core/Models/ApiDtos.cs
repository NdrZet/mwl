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
    [property: JsonPropertyName("createdAt")] string? CreatedAt = null,
    [property: JsonPropertyName("playCount")] int? PlayCount = null,
    [property: JsonPropertyName("isExternal")] bool IsExternal = false,
    [property: JsonPropertyName("externalId")] string? ExternalId = null,
    [property: JsonPropertyName("provider")] string? Provider = null,
    [property: JsonPropertyName("isPreview")] bool IsPreview = false,
    [property: JsonPropertyName("streamUrl")] string? StreamUrl = null,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null,
    [property: JsonPropertyName("canImport")] bool CanImport = false,
    [property: JsonPropertyName("inLibrary")] bool InLibrary = false,
    [property: JsonPropertyName("localTrackId")] string? LocalTrackId = null,
    [property: JsonPropertyName("releaseYear")] int? ReleaseYear = null,
    [property: JsonPropertyName("explicit")] bool Explicit = false,
    [property: JsonPropertyName("artist")] string? Artist = null,
    [property: JsonPropertyName("album")] string? Album = null,
    [property: JsonPropertyName("isLossless")] bool IsLossless = false,
    [property: JsonPropertyName("qualityLabel")] string? QualityLabel = null)
{
    public string ResolvedId =>
        !string.IsNullOrWhiteSpace(Id)
            ? Id
            : !string.IsNullOrWhiteSpace(Provider) && !string.IsNullOrWhiteSpace(ExternalId)
                ? ExternalTrackDto.BuildStableId(Provider, ExternalId)
                : Id ?? string.Empty;

    public TrackDto Normalize()
    {
        var isExt = IsExternal || (!string.IsNullOrWhiteSpace(Provider) && !string.IsNullOrWhiteSpace(ExternalId));
        var resolvedId = ResolvedId;
        var resolvedArtist = !string.IsNullOrWhiteSpace(ArtistName) ? ArtistName : (Artist ?? string.Empty);
        var resolvedAlbum = !string.IsNullOrWhiteSpace(AlbumTitle) ? AlbumTitle : (Album ?? string.Empty);
        var resolvedMime = !string.IsNullOrWhiteSpace(MimeType)
            ? MimeType
            : isExt
                ? (IsLossless
                    ? "audio/flac"
                    : string.Equals(Provider, "itunes", StringComparison.OrdinalIgnoreCase) ? "audio/mp4" : "audio/mpeg")
                : string.Empty;
        var resolvedLossless = IsLossless || Mwl.Core.Media.AudioQualityFormatter.IsLosslessMime(resolvedMime);

        return this with
        {
            Id = resolvedId,
            Title = Title ?? string.Empty,
            ArtistId = ArtistId ?? string.Empty,
            ArtistName = resolvedArtist,
            AlbumId = AlbumId ?? string.Empty,
            AlbumTitle = resolvedAlbum,
            Year = Year ?? ReleaseYear,
            MimeType = resolvedMime,
            ContentEtag = ContentEtag ?? string.Empty,
            IsAvailable = isExt ? true : IsAvailable,
            IsExternal = isExt,
            UpdatedAt = UpdatedAt ?? string.Empty,
            ReleaseYear = ReleaseYear ?? Year,
            IsLossless = resolvedLossless,
        };
    }
}

public sealed record AlbumDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("albumArtist")] string AlbumArtist,
    [property: JsonPropertyName("year")] int? Year,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("totalDurationSec")] double TotalDurationSec,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("albumArtistId")] string? AlbumArtistId = null,
    [property: JsonPropertyName("isExternal")] bool IsExternal = false,
    [property: JsonPropertyName("provider")] string? Provider = null,
    [property: JsonPropertyName("externalId")] string? ExternalId = null,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null);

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
    [property: JsonPropertyName("albumArtistId")] string? AlbumArtistId = null,
    [property: JsonPropertyName("isExternal")] bool IsExternal = false,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null);

public sealed record ArtistDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("thumbUrl")] string? ThumbUrl,
    [property: JsonPropertyName("bannerUrl")] string? BannerUrl,
    [property: JsonPropertyName("genre")] string? Genre,
    [property: JsonPropertyName("albumCount")] int AlbumCount,
    [property: JsonPropertyName("trackCount")] int TrackCount,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("coverHash")] string? CoverHash = null,
    [property: JsonPropertyName("isExternal")] bool IsExternal = false,
    [property: JsonPropertyName("provider")] string? Provider = null,
    [property: JsonPropertyName("externalId")] string? ExternalId = null);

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
    [property: JsonPropertyName("coverHash")] string? CoverHash = null,
    [property: JsonPropertyName("isExternal")] bool IsExternal = false);

public sealed record ArtistInfoDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("bannerUrl")] string? BannerUrl,
    [property: JsonPropertyName("thumbUrl")] string? ThumbUrl,
    [property: JsonPropertyName("bioEn")] string? BioEn,
    [property: JsonPropertyName("bioRu")] string? BioRu,
    [property: JsonPropertyName("genre")] string? Genre);

public sealed record SearchMetaDto(
    [property: JsonPropertyName("quality")] string Quality = "any",
    [property: JsonPropertyName("includeExternal")] bool IncludeExternal = true,
    [property: JsonPropertyName("externalIncluded")] bool ExternalIncluded = false,
    [property: JsonPropertyName("losslessExternalAvailable")] bool LosslessExternalAvailable = false);

public sealed record SearchResponseDto(
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks,
    [property: JsonPropertyName("albums")] IReadOnlyList<AlbumDto> Albums,
    [property: JsonPropertyName("artists")] IReadOnlyList<ArtistDto> Artists,
    [property: JsonPropertyName("meta")] SearchMetaDto? Meta = null);

public sealed record ResolveExternalRequestDto(
    [property: JsonPropertyName("provider")] string Provider,
    [property: JsonPropertyName("externalId")] string ExternalId,
    [property: JsonPropertyName("title")] string? Title = null,
    [property: JsonPropertyName("artist")] string? Artist = null,
    [property: JsonPropertyName("album")] string? Album = null,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null,
    [property: JsonPropertyName("like")] bool? Like = null,
    [property: JsonPropertyName("playlistId")] string? PlaylistId = null);

public sealed record ResolveExternalResponseDto(
    [property: JsonPropertyName("track")] TrackDto Track,
    [property: JsonPropertyName("persisted")] bool Persisted = false,
    [property: JsonPropertyName("existed")] bool Existed = false,
    [property: JsonPropertyName("quality")] string Quality = "lossy");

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
    int CoverCacheCount,
    long TempPartBytes = 0,
    int TempPartCount = 0);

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

public sealed record ExternalTrackDto(
    [property: JsonPropertyName("externalId")] string ExternalId,
    [property: JsonPropertyName("provider")] string Provider,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artist")] string? Artist = null,
    [property: JsonPropertyName("artistName")] string? ArtistName = null,
    [property: JsonPropertyName("album")] string? Album = null,
    [property: JsonPropertyName("albumTitle")] string? AlbumTitle = null,
    [property: JsonPropertyName("durationSec")] double DurationSec = 0,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null,
    [property: JsonPropertyName("isPreview")] bool IsPreview = true,
    [property: JsonPropertyName("streamUrl")] string? StreamUrl = null,
    [property: JsonPropertyName("canImport")] bool CanImport = false,
    [property: JsonPropertyName("inLibrary")] bool InLibrary = false,
    [property: JsonPropertyName("localTrackId")] string? LocalTrackId = null,
    [property: JsonPropertyName("releaseYear")] int? ReleaseYear = null,
    [property: JsonPropertyName("genre")] string? Genre = null,
    [property: JsonPropertyName("explicit")] bool Explicit = false,
    [property: JsonPropertyName("isExternal")] bool IsExternal = true,
    [property: JsonPropertyName("id")] string? Id = null,
    [property: JsonPropertyName("isLossless")] bool IsLossless = false,
    [property: JsonPropertyName("qualityLabel")] string? QualityLabel = null,
    [property: JsonPropertyName("mimeType")] string? MimeType = null)
{
    public static string BuildStableId(string provider, string externalId) =>
        $"ext:{provider.Trim().ToLowerInvariant()}:{externalId.Trim()}";

    public TrackDto ToTrackDto()
    {
        var safeProvider = (Provider ?? string.Empty).Trim().ToLowerInvariant();
        var safeExternalId = (ExternalId ?? string.Empty).Trim();
        var resolvedId = !string.IsNullOrWhiteSpace(Id)
            ? Id
            : !string.IsNullOrWhiteSpace(safeProvider) && !string.IsNullOrWhiteSpace(safeExternalId)
                ? BuildStableId(safeProvider, safeExternalId)
                : string.Empty;
        var resolvedArtist = !string.IsNullOrWhiteSpace(ArtistName) ? ArtistName : (Artist ?? string.Empty);
        var resolvedAlbum = !string.IsNullOrWhiteSpace(AlbumTitle) ? AlbumTitle : (Album ?? string.Empty);
        var mime = !string.IsNullOrWhiteSpace(MimeType)
            ? MimeType
            : IsLossless
                ? "audio/flac"
                : safeProvider == "itunes" ? "audio/mp4" : "audio/mpeg";
        var lossless = IsLossless || Mwl.Core.Media.AudioQualityFormatter.IsLosslessMime(mime);

        return new TrackDto(
            Id: resolvedId,
            Title: Title ?? string.Empty,
            ArtistId: string.Empty,
            ArtistName: resolvedArtist,
            AlbumId: string.Empty,
            AlbumTitle: resolvedAlbum,
            TrackNumber: null,
            DiscNumber: null,
            Year: ReleaseYear,
            Genre: Genre,
            DurationSec: DurationSec,
            BitrateKbps: null,
            SampleRate: null,
            MimeType: mime,
            FileSize: 0,
            ContentEtag: string.Empty,
            CoverHash: null,
            IsAvailable: true,
            IsLiked: false,
            UpdatedAt: string.Empty,
            CreatedAt: null,
            PlayCount: null,
            IsExternal: true,
            ExternalId: safeExternalId,
            Provider: safeProvider,
            IsPreview: IsPreview,
            StreamUrl: StreamUrl,
            CoverUrl: CoverUrl,
            CanImport: CanImport,
            InLibrary: InLibrary,
            LocalTrackId: LocalTrackId,
            ReleaseYear: ReleaseYear,
            Explicit: Explicit,
            Artist: Artist ?? resolvedArtist,
            Album: Album ?? resolvedAlbum,
            IsLossless: lossless,
            QualityLabel: QualityLabel);
    }
}

public sealed record ExternalArtistDto(
    [property: JsonPropertyName("externalId")] string ExternalId,
    [property: JsonPropertyName("provider")] string Provider,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("imageUrl")] string? ImageUrl = null,
    [property: JsonPropertyName("genre")] string? Genre = null,
    [property: JsonPropertyName("inLibrary")] bool InLibrary = false,
    [property: JsonPropertyName("localArtistId")] string? LocalArtistId = null);

public sealed record ExternalAlbumDto(
    [property: JsonPropertyName("externalId")] string ExternalId,
    [property: JsonPropertyName("provider")] string Provider,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artistName")] string? ArtistName = null,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null,
    [property: JsonPropertyName("releaseYear")] int? ReleaseYear = null,
    [property: JsonPropertyName("trackCount")] int? TrackCount = null,
    [property: JsonPropertyName("inLibrary")] bool InLibrary = false,
    [property: JsonPropertyName("localAlbumId")] string? LocalAlbumId = null);

public sealed record MixCardDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("subtitle")] string Subtitle,
    [property: JsonPropertyName("kind")] string Kind,
    [property: JsonPropertyName("accentColor")] string? AccentColor,
    [property: JsonPropertyName("coverHash")] string? CoverHash,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl,
    [property: JsonPropertyName("trackIds")] IReadOnlyList<string> TrackIds,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks);

public sealed record BecauseYouListenedToDto(
    [property: JsonPropertyName("seedArtist")] ArtistDto? SeedArtist,
    [property: JsonPropertyName("seedTrack")] TrackDto? SeedTrack,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks);

public sealed record HomeRecommendationsDto(
    [property: JsonPropertyName("quickPicks")] IReadOnlyList<TrackDto> QuickPicks,
    [property: JsonPropertyName("recentlyPlayed")] IReadOnlyList<TrackDto> RecentlyPlayed,
    [property: JsonPropertyName("madeForYou")] IReadOnlyList<MixCardDto> MadeForYou,
    [property: JsonPropertyName("recommendedTracks")] IReadOnlyList<TrackDto> RecommendedTracks,
    [property: JsonPropertyName("becauseYouListenedTo")] BecauseYouListenedToDto? BecauseYouListenedTo,
    [property: JsonPropertyName("topArtists")] IReadOnlyList<ArtistDto> TopArtists,
    [property: JsonPropertyName("discoverOnline")] IReadOnlyList<ExternalTrackDto> DiscoverOnline);

public sealed record RadioSeedDto(
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("id")] string? Id,
    [property: JsonPropertyName("title")] string Title);

public sealed record RadioResponseDto(
    [property: JsonPropertyName("seed")] RadioSeedDto Seed,
    [property: JsonPropertyName("tracks")] IReadOnlyList<TrackDto> Tracks);

public sealed record SimilarArtistsResponseDto(
    [property: JsonPropertyName("local")] IReadOnlyList<ArtistDto> Local,
    [property: JsonPropertyName("external")] IReadOnlyList<ExternalArtistDto> External);

public sealed record DiscoverCapabilitiesDto(
    [property: JsonPropertyName("enabled")] bool Enabled,
    [property: JsonPropertyName("providers")] IReadOnlyList<string> Providers,
    [property: JsonPropertyName("canFullStream")] bool CanFullStream,
    [property: JsonPropertyName("canPreviewStream")] bool CanPreviewStream,
    [property: JsonPropertyName("canImport")] bool CanImport,
    [property: JsonPropertyName("importerAvailable")] bool ImporterAvailable,
    [property: JsonPropertyName("importRootConfigured")] bool ImportRootConfigured,
    [property: JsonPropertyName("autoPersistStreams")] bool AutoPersistStreams = false,
    [property: JsonPropertyName("flacOnlySearch")] bool FlacOnlySearch = false,
    [property: JsonPropertyName("losslessProviders")] IReadOnlyList<string>? LosslessProviders = null,
    [property: JsonPropertyName("losslessExternalAvailable")] bool LosslessExternalAvailable = false);

public sealed record DiscoverSearchResponseDto(
    [property: JsonPropertyName("tracks")] IReadOnlyList<ExternalTrackDto> Tracks,
    [property: JsonPropertyName("artists")] IReadOnlyList<ExternalArtistDto> Artists,
    [property: JsonPropertyName("albums")] IReadOnlyList<ExternalAlbumDto> Albums);

public sealed record DiscoverTrendingResponseDto(
    [property: JsonPropertyName("tracks")] IReadOnlyList<ExternalTrackDto> Tracks,
    [property: JsonPropertyName("provider")] string Provider);

public sealed record DiscoverRelatedResponseDto(
    [property: JsonPropertyName("tracks")] IReadOnlyList<ExternalTrackDto> Tracks,
    [property: JsonPropertyName("artists")] IReadOnlyList<ExternalArtistDto> Artists);

public sealed record ImportJobDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("userId")] string UserId,
    [property: JsonPropertyName("provider")] string Provider,
    [property: JsonPropertyName("externalId")] string ExternalId,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artist")] string Artist,
    [property: JsonPropertyName("album")] string? Album,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("progress")] double Progress,
    [property: JsonPropertyName("mode")] string Mode,
    [property: JsonPropertyName("error")] string? Error,
    [property: JsonPropertyName("localTrackId")] string? LocalTrackId,
    [property: JsonPropertyName("createdAt")] string CreatedAt,
    [property: JsonPropertyName("updatedAt")] string UpdatedAt,
    [property: JsonPropertyName("finishedAt")] string? FinishedAt);

public sealed record ImportJobResponseDto(
    [property: JsonPropertyName("job")] ImportJobDto Job);

public sealed record ImportJobsResponseDto(
    [property: JsonPropertyName("jobs")] IReadOnlyList<ImportJobDto> Jobs);

public sealed record ImportTrackRequestDto(
    [property: JsonPropertyName("provider")] string Provider,
    [property: JsonPropertyName("externalId")] string ExternalId,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artist")] string Artist,
    [property: JsonPropertyName("album")] string? Album = null,
    [property: JsonPropertyName("coverUrl")] string? CoverUrl = null,
    [property: JsonPropertyName("allowPreviewFallback")] bool AllowPreviewFallback = false);

public sealed record AdminMemoryDto(
    [property: JsonPropertyName("rssBytes")] long RssBytes,
    [property: JsonPropertyName("heapUsedBytes")] long HeapUsedBytes,
    [property: JsonPropertyName("heapTotalBytes")] long HeapTotalBytes);

public sealed record AdminStorageDto(
    [property: JsonPropertyName("dbBytes")] long DbBytes,
    [property: JsonPropertyName("walBytes")] long WalBytes,
    [property: JsonPropertyName("cacheBytes")] long CacheBytes,
    [property: JsonPropertyName("coverCacheBytes")] long CoverCacheBytes,
    [property: JsonPropertyName("totalAudioBytes")] long TotalAudioBytes);

public sealed record AdminTotalsDto(
    [property: JsonPropertyName("tracks")] int Tracks,
    [property: JsonPropertyName("availableTracks")] int AvailableTracks,
    [property: JsonPropertyName("unavailableTracks")] int UnavailableTracks,
    [property: JsonPropertyName("albums")] int Albums,
    [property: JsonPropertyName("artists")] int Artists,
    [property: JsonPropertyName("playlists")] int Playlists,
    [property: JsonPropertyName("users")] int Users,
    [property: JsonPropertyName("activeSessions")] int ActiveSessions,
    [property: JsonPropertyName("totalPlays")] int TotalPlays,
    [property: JsonPropertyName("likes")] int Likes);

public sealed record AdminFormatStatDto(
    [property: JsonPropertyName("format")] string Format,
    [property: JsonPropertyName("count")] int Count,
    [property: JsonPropertyName("bytes")] long Bytes);

public sealed record AdminScannerSummaryDto(
    [property: JsonPropertyName("activeJob")] ScanJobDto? ActiveJob,
    [property: JsonPropertyName("recentJobs")] IReadOnlyList<ScanJobDto> RecentJobs);

public sealed record AdminAuditLogDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("userId")] string? UserId,
    [property: JsonPropertyName("action")] string Action,
    [property: JsonPropertyName("targetType")] string? TargetType,
    [property: JsonPropertyName("targetId")] string? TargetId,
    [property: JsonPropertyName("details")] string? Details,
    [property: JsonPropertyName("createdAt")] string CreatedAt);

public sealed record AdminOverviewDto(
    [property: JsonPropertyName("uptimeSec")] double UptimeSec,
    [property: JsonPropertyName("nodeVersion")] string NodeVersion,
    [property: JsonPropertyName("memory")] AdminMemoryDto Memory,
    [property: JsonPropertyName("storage")] AdminStorageDto Storage,
    [property: JsonPropertyName("totals")] AdminTotalsDto Totals,
    [property: JsonPropertyName("formats")] IReadOnlyList<AdminFormatStatDto> Formats,
    [property: JsonPropertyName("scanner")] AdminScannerSummaryDto Scanner,
    [property: JsonPropertyName("recentAudit")] IReadOnlyList<AdminAuditLogDto> RecentAudit);

public enum QueueRepeatMode
{
    Off = 0,
    All = 1,
    One = 2,
}
