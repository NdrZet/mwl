using System.Text.Json;
using Mwl.Core.Api;
using Mwl.Core.Cache;
using Mwl.Core.Models;

namespace Mwl.Core.Sync;

public sealed record OfflineSyncResult(
    bool Succeeded,
    bool IsOffline,
    int ReplayedOps,
    int RemainingOps,
    int SyncedTracks,
    string? ErrorMessage);

public sealed class OfflineSyncService
{
    public const string OpSetLike = "set_like";
    public const string OpRecordPlay = "record_play";
    public const string OpPlaylistUpdate = "playlist_update";
    public const string OpPlaylistDelete = "playlist_delete";
    public const string OpPlaylistReplaceTracks = "playlist_replace_tracks";

    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly SemaphoreSlim _syncLock = new(1, 1);

    public OfflineSyncService(MwlApiClient api, OfflineCacheStore cache)
    {
        _api = api;
        _cache = cache;
    }

    public static bool IsNetworkError(Exception ex) =>
        ex is HttpRequestException
        || ex is TimeoutException
        || (ex is TaskCanceledException && ex.InnerException is TimeoutException or IOException);

    public void QueueLike(string trackId, bool liked)
    {
        _cache.SetLocalLike(trackId, liked);
        _cache.EnqueuePendingOp(OpSetLike, JsonSerializer.Serialize(new SetLikePayload(trackId, liked)));
    }

    public void QueuePlay(string trackId, double listenedSec, DateTimeOffset? playedAt = null)
    {
        if (!double.IsFinite(listenedSec) || listenedSec <= 0) return;
        var timestamp = playedAt?.ToUniversalTime();
        _cache.EnqueuePendingOp(OpRecordPlay, JsonSerializer.Serialize(new RecordPlayPayload(trackId, listenedSec, timestamp)));
    }

    public void QueuePlaylistUpdate(string playlistId, string? name, string? description)
    {
        _cache.UpdateLocalPlaylistMeta(playlistId, name, description);
        _cache.EnqueuePendingOp(OpPlaylistUpdate, JsonSerializer.Serialize(new PlaylistUpdatePayload(playlistId, name, description)));
    }

    public void QueuePlaylistDelete(string playlistId)
    {
        _cache.RemoveLocalPlaylist(playlistId);
        _cache.EnqueuePendingOp(OpPlaylistDelete, JsonSerializer.Serialize(new PlaylistDeletePayload(playlistId)));
    }

    public void QueuePlaylistReplaceTracks(string playlistId, IReadOnlyList<string> trackIds)
    {
        _cache.ReplaceLocalPlaylistTracks(playlistId, trackIds);
        _cache.EnqueuePendingOp(OpPlaylistReplaceTracks, JsonSerializer.Serialize(new PlaylistReplaceTracksPayload(playlistId, trackIds.ToList())));
    }

    public async Task<OfflineSyncResult> SyncNowAsync(bool includeCatalog = true, CancellationToken ct = default)
    {
        if (!await _syncLock.WaitAsync(0, ct).ConfigureAwait(false))
        {
            return new OfflineSyncResult(false, false, 0, _cache.GetPendingOpCount(), 0, null);
        }

        var replayed = 0;
        try
        {
            var (count, offlineDuringReplay) = await ReplayPendingOpsAsync(ct).ConfigureAwait(false);
            replayed = count;
            if (offlineDuringReplay)
            {
                return new OfflineSyncResult(false, true, replayed, _cache.GetPendingOpCount(), 0, null);
            }

            var since = _cache.GetSyncValue("last_sync_at");
            var delta = await _api.SyncAsync(since, ct).ConfigureAwait(false);

            IReadOnlyList<AlbumDto>? albums = null;
            IReadOnlyList<ArtistDto>? artists = null;
            if (includeCatalog)
            {
                albums = await _api.GetAllAlbumsAsync(ct).ConfigureAwait(false);
                artists = await _api.GetAllArtistsAsync(ct).ConfigureAwait(false);
            }

            // Advance last_sync_at only after all catalog fetches succeed so partial failures retry cleanly.
            _cache.ApplySyncDelta(delta);
            if (albums is not null) _cache.UpsertAlbums(albums, replaceAll: true);
            if (artists is not null) _cache.UpsertArtists(artists, replaceAll: true);

            return new OfflineSyncResult(true, false, replayed, _cache.GetPendingOpCount(), delta.Tracks.Count, null);
        }
        catch (Exception ex) when (IsNetworkError(ex) || (ex is OperationCanceledException && !ct.IsCancellationRequested))
        {
            return new OfflineSyncResult(false, true, replayed, _cache.GetPendingOpCount(), 0, ex.Message);
        }
        catch (Exception ex)
        {
            return new OfflineSyncResult(false, false, replayed, _cache.GetPendingOpCount(), 0, ex.Message);
        }
        finally
        {
            _syncLock.Release();
        }
    }

    public async Task<(int Replayed, bool StoppedOffline)> ReplayPendingOpsAsync(CancellationToken ct = default)
    {
        var ops = _cache.GetPendingOps();
        var replayed = 0;

        foreach (var op in ops)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                await ExecuteOpAsync(op, ct).ConfigureAwait(false);
                _cache.DeletePendingOp(op.Id);
                replayed++;
            }
            catch (MwlApiException ex) when (ex.StatusCode is >= 400 and < 500 and not 401 and not 408 and not 429)
            {
                // Drop permanently invalid or deleted-target mutations so the queue never deadlocks.
                _cache.DeletePendingOp(op.Id);
            }
            catch (Exception ex) when (IsNetworkError(ex) || (ex is OperationCanceledException && !ct.IsCancellationRequested) || ex is MwlApiException { StatusCode: 408 or 429 or >= 500 })
            {
                return (replayed, true);
            }
        }

        return (replayed, false);
    }

    private async Task ExecuteOpAsync(PendingOpEntry op, CancellationToken ct)
    {
        switch (op.OpType)
        {
            case OpSetLike:
                var like = JsonSerializer.Deserialize<SetLikePayload>(op.PayloadJson);
                if (like is not null) await _api.SetLikeAsync(like.TrackId, like.Liked, ct).ConfigureAwait(false);
                break;

            case OpRecordPlay:
                var play = JsonSerializer.Deserialize<RecordPlayPayload>(op.PayloadJson);
                if (play is not null) await _api.RecordPlayAsync(play.TrackId, play.ListenedSec, ct, play.PlayedAt).ConfigureAwait(false);
                break;

            case OpPlaylistUpdate:
                var upd = JsonSerializer.Deserialize<PlaylistUpdatePayload>(op.PayloadJson);
                if (upd is not null) await _api.UpdatePlaylistAsync(upd.PlaylistId, upd.Name, upd.Description, ct).ConfigureAwait(false);
                break;

            case OpPlaylistDelete:
                var del = JsonSerializer.Deserialize<PlaylistDeletePayload>(op.PayloadJson);
                if (del is not null) await _api.DeletePlaylistAsync(del.PlaylistId, ct).ConfigureAwait(false);
                break;

            case OpPlaylistReplaceTracks:
                var rep = JsonSerializer.Deserialize<PlaylistReplaceTracksPayload>(op.PayloadJson);
                if (rep is not null) await _api.ReplacePlaylistTracksAsync(rep.PlaylistId, rep.TrackIds, ct).ConfigureAwait(false);
                break;
        }
    }

    private sealed record SetLikePayload(string TrackId, bool Liked);
    private sealed record RecordPlayPayload(string TrackId, double ListenedSec, DateTimeOffset? PlayedAt = null);
    private sealed record PlaylistUpdatePayload(string PlaylistId, string? Name, string? Description);
    private sealed record PlaylistDeletePayload(string PlaylistId);
    private sealed record PlaylistReplaceTracksPayload(string PlaylistId, List<string> TrackIds);
}
