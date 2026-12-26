using System.Net.Sockets;
using System.Text.Json;
using Mwl.Core.Api;
using Mwl.Core.Cache;
using Mwl.Core.Models;

namespace Mwl.Core.Sync;

public sealed class SyncConflictEventArgs : EventArgs
{
    public long PendingOpId { get; }
    public string OpType { get; }
    public string PayloadJson { get; }
    public int StatusCode { get; }
    public string ErrorCode { get; }
    public string Message { get; }
    public DateTimeOffset OccurredAtUtc { get; }

    public SyncConflictEventArgs(
        long pendingOpId,
        string opType,
        string payloadJson,
        int statusCode,
        string errorCode,
        string message,
        DateTimeOffset occurredAtUtc)
    {
        PendingOpId = pendingOpId;
        OpType = opType;
        PayloadJson = payloadJson;
        StatusCode = statusCode;
        ErrorCode = errorCode;
        Message = message;
        OccurredAtUtc = occurredAtUtc;
    }
}

public sealed record OfflineSyncResult(
    bool Succeeded,
    bool IsOffline,
    int ReplayedOps,
    int RemainingOps,
    int SyncedTracks,
    string? ErrorMessage,
    IReadOnlyList<SyncConflictEventArgs>? DroppedConflicts = null);

public sealed class OfflineSyncService : IDisposable
{
    public const string OpSetLike = "set_like";
    public const string OpRecordPlay = "record_play";
    public const string OpPlaylistUpdate = "playlist_update";
    public const string OpPlaylistDelete = "playlist_delete";
    public const string OpPlaylistReplaceTracks = "playlist_replace_tracks";

    private static readonly TimeSpan[] TransientBackoffSteps =
    [
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(15),
        TimeSpan.FromSeconds(45),
        TimeSpan.FromSeconds(120),
        TimeSpan.FromSeconds(300),
    ];

    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly SemaphoreSlim _syncLock = new(1, 1);
    private readonly Lock _lifecycleLock = new();
    private bool _disposed;
    private int _activeSyncCount;
    private int _consecutiveTransientFailures;
    private DateTimeOffset _replayRetryAfterUtc = DateTimeOffset.MinValue;

    public event EventHandler<SyncConflictEventArgs>? OperationDropped;

    public OfflineSyncService(MwlApiClient api, OfflineCacheStore cache)
    {
        _api = api;
        _cache = cache;
    }

    public static bool IsNetworkError(Exception ex) =>
        ex is HttpRequestException
        || ex is TimeoutException
        || ex is SocketException
        || (ex is IOException && ex is not (FileNotFoundException or DirectoryNotFoundException or PathTooLongException or DriveNotFoundException))
        || (ex is TaskCanceledException && ex.InnerException is TimeoutException or IOException or SocketException);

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
        if (!TryEnterSync())
        {
            return new OfflineSyncResult(false, false, 0, _cache.GetPendingOpCount(), 0, "Sync service disposed.");
        }

        var lockAcquired = false;
        var replayed = 0;
        List<SyncConflictEventArgs> conflicts = [];
        try
        {
            if (!await _syncLock.WaitAsync(0, ct).ConfigureAwait(false))
            {
                return new OfflineSyncResult(false, false, 0, _cache.GetPendingOpCount(), 0, null);
            }
            lockAcquired = true;

            var now = DateTimeOffset.UtcNow;
            var shouldReplay = now >= GetReplayRetryAfterUtc();
            string? replayWarning = null;
            if (shouldReplay)
            {
                var replay = await ReplayPendingOpsDetailedAsync(ct).ConfigureAwait(false);
                replayed = replay.Replayed;
                conflicts = replay.Conflicts;
                if (replay.StoppedOffline && !replay.TransientServerFailure)
                {
                    return new OfflineSyncResult(false, true, replayed, _cache.GetPendingOpCount(), 0, null, conflicts);
                }
                if (replay.TransientServerFailure)
                {
                    RecordTransientReplayFailure();
                    replayWarning = replay.LastError;
                    // Continue pulling catalog deltas so one transient 408/429/5xx op does not stall sync.
                }
                else
                {
                    ResetTransientReplayBackoff();
                }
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

            // Commit cursor, tracks, likes, playlists, albums, and artists atomically in one transaction.
            _cache.ApplySyncDelta(delta, albums, artists);

            return new OfflineSyncResult(true, false, replayed, _cache.GetPendingOpCount(), delta.Tracks.Count, replayWarning, conflicts);
        }
        catch (Exception ex) when (IsNetworkError(ex) || (ex is OperationCanceledException && !ct.IsCancellationRequested))
        {
            return new OfflineSyncResult(false, true, replayed, _cache.GetPendingOpCount(), 0, ex.Message, conflicts);
        }
        catch (Exception ex)
        {
            return new OfflineSyncResult(false, false, replayed, _cache.GetPendingOpCount(), 0, ex.Message, conflicts);
        }
        finally
        {
            if (lockAcquired) _syncLock.Release();
            ExitSync();
        }
    }

    public async Task<(int Replayed, bool StoppedOffline)> ReplayPendingOpsAsync(CancellationToken ct = default)
    {
        var result = await ReplayPendingOpsDetailedAsync(ct).ConfigureAwait(false);
        return (result.Replayed, result.StoppedOffline);
    }

    private async Task<(int Replayed, bool StoppedOffline, bool TransientServerFailure, string? LastError, List<SyncConflictEventArgs> Conflicts)> ReplayPendingOpsDetailedAsync(CancellationToken ct)
    {
        var ops = _cache.GetPendingOps();
        var replayed = 0;
        var conflicts = new List<SyncConflictEventArgs>();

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
                // Drop permanently invalid or deleted-target mutations so the queue never deadlocks,
                // while emitting a conflict event so the host can surface or log it.
                _cache.DeletePendingOp(op.Id);
                var conflict = new SyncConflictEventArgs(
                    op.Id,
                    op.OpType,
                    op.PayloadJson,
                    ex.StatusCode,
                    ex.ErrorCode,
                    ex.Message,
                    DateTimeOffset.UtcNow);
                conflicts.Add(conflict);
                OperationDropped?.Invoke(this, conflict);
            }
            catch (MwlApiException ex) when (ex.StatusCode is 408 or 429 or >= 500)
            {
                return (replayed, true, true, ex.Message, conflicts);
            }
            catch (Exception ex) when (IsNetworkError(ex) || (ex is OperationCanceledException && !ct.IsCancellationRequested))
            {
                return (replayed, true, false, ex.Message, conflicts);
            }
        }

        return (replayed, false, false, null, conflicts);
    }

    private DateTimeOffset GetReplayRetryAfterUtc()
    {
        lock (_lifecycleLock) return _replayRetryAfterUtc;
    }

    private void RecordTransientReplayFailure()
    {
        lock (_lifecycleLock)
        {
            var idx = Math.Min(_consecutiveTransientFailures, TransientBackoffSteps.Length - 1);
            _replayRetryAfterUtc = DateTimeOffset.UtcNow + TransientBackoffSteps[idx];
            _consecutiveTransientFailures = Math.Min(_consecutiveTransientFailures + 1, TransientBackoffSteps.Length);
        }
    }

    private void ResetTransientReplayBackoff()
    {
        lock (_lifecycleLock)
        {
            _consecutiveTransientFailures = 0;
            _replayRetryAfterUtc = DateTimeOffset.MinValue;
        }
    }

    private bool TryEnterSync()
    {
        lock (_lifecycleLock)
        {
            if (_disposed) return false;
            _activeSyncCount++;
            return true;
        }
    }

    private void ExitSync()
    {
        var shouldDispose = false;
        lock (_lifecycleLock)
        {
            _activeSyncCount--;
            if (_disposed && _activeSyncCount == 0)
            {
                shouldDispose = true;
            }
        }
        if (shouldDispose) _syncLock.Dispose();
    }

    public void Dispose()
    {
        var shouldDispose = false;
        lock (_lifecycleLock)
        {
            if (_disposed) return;
            _disposed = true;
            shouldDispose = _activeSyncCount == 0;
        }
        if (shouldDispose) _syncLock.Dispose();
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
