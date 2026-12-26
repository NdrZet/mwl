using Mwl.Core.Models;

namespace Mwl.Core.Playback;

public sealed record PlaybackQueueSnapshot(
    IReadOnlyList<TrackDto> Queue,
    IReadOnlyList<TrackDto> OriginalOrder,
    int CurrentIndex,
    bool IsShuffleEnabled,
    QueueRepeatMode RepeatMode);

public sealed class PlaybackQueueManager
{
    private sealed record QueueEntry(long EntryId, TrackDto Track);

    private readonly Lock _gate = new();
    private readonly Random _rng;
    private readonly HashSet<string> _autoplayHistoryIds = new(StringComparer.Ordinal);
    private readonly Queue<string> _autoplayHistoryOrder = new();
    private const int MaxAutoplayHistory = 500;
    private long _nextEntryId;
    private List<QueueEntry> _original = [];
    private List<QueueEntry> _active = [];
    private int _currentIndex = -1;
    private bool _shuffle;
    private bool _autoplayEnabled;
    private QueueRepeatMode _repeat = QueueRepeatMode.Off;

    public PlaybackQueueManager(Random? rng = null)
    {
        _rng = rng ?? Random.Shared;
    }

    public IReadOnlyList<TrackDto> Items
    {
        get { lock (_gate) return _active.Select(e => e.Track).ToList(); }
    }

    public int Count
    {
        get { lock (_gate) return _active.Count; }
    }

    public int CurrentIndex
    {
        get { lock (_gate) return _currentIndex; }
    }

    public TrackDto? CurrentTrack
    {
        get
        {
            lock (_gate)
            {
                return CurrentTrackLocked();
            }
        }
    }

    public bool IsShuffleEnabled
    {
        get { lock (_gate) return _shuffle; }
    }

    public QueueRepeatMode RepeatMode
    {
        get { lock (_gate) return _repeat; }
        set { lock (_gate) _repeat = value; }
    }

    public bool AutoplayEnabled
    {
        get { lock (_gate) return _autoplayEnabled; }
        set { lock (_gate) _autoplayEnabled = value; }
    }

    public void SetQueue(IReadOnlyList<TrackDto> tracks, string? startTrackId = null)
    {
        lock (_gate)
        {
            ResetAutoplayHistoryLocked();
            _original = tracks.Select(CreateEntryLocked).ToList();
            if (_original.Count == 0)
            {
                _active = [];
                _currentIndex = -1;
                return;
            }

            if (_shuffle)
            {
                var startIdx = startTrackId is null ? -1 : _original.FindIndex(e => e.Track.Id == startTrackId);
                if (startIdx >= 0)
                {
                    var current = _original[startIdx];
                    var rest = _original.Where((_, i) => i != startIdx).ToList();
                    ShuffleInPlace(rest);
                    _active = [current, .. rest];
                }
                else
                {
                    var rest = _original.ToList();
                    ShuffleInPlace(rest);
                    _active = rest;
                }
                _currentIndex = 0;
            }
            else
            {
                _active = _original.ToList();
                _currentIndex = startTrackId is null
                    ? 0
                    : Math.Max(0, _active.FindIndex(e => e.Track.Id == startTrackId));
            }

            RecordTrackHistoryLocked(CurrentTrackLocked());
        }
    }

    /// <summary>
    /// Selects a track from the supplied queue (replacing the current queue) or from the existing queue.
    /// When <paramref name="queue"/> is null and the track is missing, it is appended for backwards compatibility;
    /// prefer <see cref="SelectTrackAt"/> when targeting a specific duplicate copy or disabling implicit append.
    /// </summary>
    public TrackDto? SelectTrack(TrackDto track, IReadOnlyList<TrackDto>? queue = null) =>
        SelectTrackCore(track, queue, targetIndex: null, appendIfMissing: true);

    /// <summary>
    /// Selects a track by queue index (resolving duplicate track IDs accurately) and optionally controls
    /// whether a missing track should be appended.
    /// </summary>
    public TrackDto? SelectTrackAt(
        TrackDto track,
        int targetIndex,
        IReadOnlyList<TrackDto>? queue = null,
        bool appendIfMissing = false) =>
        SelectTrackCore(track, queue, targetIndex, appendIfMissing);

    /// <summary>
    /// Selects the Nth occurrence (0-based) of <paramref name="trackId"/> in the active queue without appending.
    /// </summary>
    public TrackDto? SelectOccurrence(string trackId, int occurrenceIndex)
    {
        if (occurrenceIndex < 0) return null;
        lock (_gate)
        {
            var seen = 0;
            for (var i = 0; i < _active.Count; i++)
            {
                if (_active[i].Track.Id == trackId)
                {
                    if (seen == occurrenceIndex)
                    {
                        _currentIndex = i;
                        RecordTrackHistoryLocked(_active[i].Track);
                        return _active[i].Track;
                    }
                    seen++;
                }
            }
            return null;
        }
    }

    private TrackDto? SelectTrackCore(
        TrackDto track,
        IReadOnlyList<TrackDto>? queue,
        int? targetIndex,
        bool appendIfMissing)
    {
        lock (_gate)
        {
            if (queue is not null)
            {
                ResetAutoplayHistoryLocked();
                _original = queue.Select(CreateEntryLocked).ToList();

                var resolvedOrigIdx = ResolveIndexLocked(_original, track.Id, targetIndex);
                if (resolvedOrigIdx < 0)
                {
                    if (!appendIfMissing)
                    {
                        _active = _shuffle ? ShuffleCopy(_original) : _original.ToList();
                        _currentIndex = _active.Count > 0 ? 0 : -1;
                        return null;
                    }
                    _original.Add(CreateEntryLocked(track));
                    resolvedOrigIdx = _original.Count - 1;
                }

                if (_shuffle)
                {
                    var current = _original[resolvedOrigIdx];
                    var rest = _original.Where((_, i) => i != resolvedOrigIdx).ToList();
                    ShuffleInPlace(rest);
                    _active = [current, .. rest];
                    _currentIndex = 0;
                }
                else
                {
                    _active = _original.ToList();
                    _currentIndex = resolvedOrigIdx;
                }

                var selected = CurrentTrackLocked();
                RecordTrackHistoryLocked(selected);
                return selected;
            }

            var idx = ResolveIndexLocked(_active, track.Id, targetIndex);
            if (idx < 0)
            {
                if (!appendIfMissing) return null;
                var entry = CreateEntryLocked(track);
                _original.Add(entry);
                _active.Add(entry);
                idx = _active.Count - 1;
            }

            _currentIndex = idx;
            var currentTrack = CurrentTrackLocked();
            RecordTrackHistoryLocked(currentTrack);
            return currentTrack;
        }
    }

    public TrackDto? SelectIndex(int index)
    {
        lock (_gate)
        {
            if (index < 0 || index >= _active.Count) return null;
            _currentIndex = index;
            RecordTrackHistoryLocked(_active[_currentIndex].Track);
            return _active[_currentIndex].Track;
        }
    }

    public void SetShuffle(bool enabled)
    {
        lock (_gate)
        {
            if (_shuffle == enabled) return;
            _shuffle = enabled;
            if (_active.Count <= 1) return;

            var currentEntry = CurrentEntryLocked();
            if (enabled)
            {
                var rest = currentEntry is null
                    ? _active.ToList()
                    : _active.Where((_, i) => i != _currentIndex).ToList();
                ShuffleInPlace(rest);
                _active = currentEntry is null ? rest : [currentEntry, .. rest];
                _currentIndex = currentEntry is null ? -1 : 0;
            }
            else
            {
                _active = _original.ToList();
                _currentIndex = currentEntry is null
                    ? -1
                    : Math.Max(0, _active.FindIndex(e => e.EntryId == currentEntry.EntryId));
            }
        }
    }

    public QueueRepeatMode CycleRepeat()
    {
        lock (_gate)
        {
            _repeat = _repeat switch
            {
                QueueRepeatMode.Off => QueueRepeatMode.All,
                QueueRepeatMode.All => QueueRepeatMode.One,
                _ => QueueRepeatMode.Off,
            };
            return _repeat;
        }
    }

    public void PlayNext(TrackDto track)
    {
        lock (_gate)
        {
            var entry = CreateEntryLocked(track);
            if (_active.Count == 0)
            {
                _original = [entry];
                _active = [entry];
                _currentIndex = 0;
                return;
            }

            var insertAt = Math.Clamp(_currentIndex + 1, 0, _active.Count);
            _active.Insert(insertAt, entry);
            if (!_shuffle)
            {
                _original = _active.ToList();
            }
            else
            {
                _original.Add(entry);
            }
        }
    }

    public void Enqueue(TrackDto track)
    {
        lock (_gate)
        {
            var entry = CreateEntryLocked(track);
            _active.Add(entry);
            _original.Add(entry);
            if (_currentIndex < 0) _currentIndex = 0;
        }
    }

    public bool RemoveAt(int index)
    {
        lock (_gate)
        {
            if (index < 0 || index >= _active.Count) return false;
            var removed = _active[index];
            _active.RemoveAt(index);
            var origIdx = _original.FindIndex(e => e.EntryId == removed.EntryId);
            if (origIdx >= 0) _original.RemoveAt(origIdx);

            if (_active.Count == 0)
            {
                _currentIndex = -1;
                return true;
            }

            if (index < _currentIndex)
            {
                _currentIndex--;
                return false;
            }

            if (index == _currentIndex)
            {
                if (index >= _active.Count)
                {
                    // Wrap to the start when Repeat All is active; otherwise stop playback.
                    _currentIndex = _repeat == QueueRepeatMode.All ? 0 : -1;
                }
                else
                {
                    RecordTrackHistoryLocked(_active[_currentIndex].Track);
                }
                return true;
            }
            return false;
        }
    }

    public void Move(int fromIndex, int toIndex)
    {
        lock (_gate)
        {
            if (fromIndex < 0 || fromIndex >= _active.Count) return;
            toIndex = Math.Clamp(toIndex, 0, _active.Count - 1);
            if (fromIndex == toIndex) return;

            var item = _active[fromIndex];
            _active.RemoveAt(fromIndex);
            _active.Insert(toIndex, item);

            if (!_shuffle)
            {
                _original = _active.ToList();
            }

            if (_currentIndex == fromIndex)
            {
                _currentIndex = toIndex;
            }
            else if (fromIndex < _currentIndex && toIndex >= _currentIndex)
            {
                _currentIndex--;
            }
            else if (fromIndex > _currentIndex && toIndex <= _currentIndex)
            {
                _currentIndex++;
            }
        }
    }

    public void Clear()
    {
        lock (_gate)
        {
            _active.Clear();
            _original.Clear();
            _currentIndex = -1;
            ResetAutoplayHistoryLocked();
        }
    }

    /// <summary>
    /// Returns true when autoplay is enabled, repeat mode is Off, and remaining queued tracks after the
    /// current index are at or below <paramref name="remainingThreshold"/>.
    /// </summary>
    public bool ShouldFetchAutoplay(int remainingThreshold = 2)
    {
        lock (_gate)
        {
            if (!_autoplayEnabled || _repeat != QueueRepeatMode.Off || _active.Count == 0 || _currentIndex < 0)
            {
                return false;
            }

            var remaining = (_active.Count - 1) - _currentIndex;
            return remaining <= Math.Max(0, remainingThreshold);
        }
    }

    /// <summary>
    /// Appends autoplay recommendations while deduplicating against the active queue, session history,
    /// and duplicate items inside <paramref name="tracks"/>. Returns the number of tracks appended.
    /// </summary>
    public int AppendAutoplayTracks(IEnumerable<TrackDto> tracks)
    {
        lock (_gate)
        {
            var seen = new HashSet<string>(_autoplayHistoryIds, StringComparer.Ordinal);
            foreach (var entry in _active)
            {
                if (!string.IsNullOrWhiteSpace(entry.Track.Id)) seen.Add(entry.Track.Id);
                if (!string.IsNullOrWhiteSpace(entry.Track.LocalTrackId)) seen.Add(entry.Track.LocalTrackId);
            }

            var appended = 0;
            foreach (var raw in tracks)
            {
                var track = raw.Normalize();
                if (string.IsNullOrWhiteSpace(track.Id)) continue;
                if (seen.Contains(track.Id)) continue;
                if (!string.IsNullOrWhiteSpace(track.LocalTrackId) && seen.Contains(track.LocalTrackId)) continue;

                seen.Add(track.Id);
                if (!string.IsNullOrWhiteSpace(track.LocalTrackId)) seen.Add(track.LocalTrackId);

                var entry = CreateEntryLocked(track);
                _active.Add(entry);
                _original.Add(entry);
                RecordTrackHistoryLocked(track);
                appended++;
            }

            if (appended > 0 && _currentIndex < 0)
            {
                _currentIndex = 0;
            }

            return appended;
        }
    }

    public void SyncTrackMetadata(TrackDto updated)
    {
        lock (_gate)
        {
            for (var i = 0; i < _active.Count; i++)
            {
                if (_active[i].Track.Id == updated.Id) _active[i] = _active[i] with { Track = updated };
            }
            for (var i = 0; i < _original.Count; i++)
            {
                if (_original[i].Track.Id == updated.Id) _original[i] = _original[i] with { Track = updated };
            }
        }
    }

    /// <summary>
    /// Returns the next track that would play without mutating state.
    /// Returns null at the end of the queue unless <see cref="RepeatMode"/> is <see cref="QueueRepeatMode.All"/>.
    /// </summary>
    public TrackDto? PeekNext(bool forAutoAdvance = false)
    {
        lock (_gate)
        {
            if (_active.Count == 0) return null;
            if (forAutoAdvance && _repeat == QueueRepeatMode.One)
            {
                return CurrentTrackLocked();
            }

            var nextIdx = _currentIndex + 1;
            if (nextIdx < _active.Count) return _active[nextIdx].Track;
            return _repeat == QueueRepeatMode.All ? _active[0].Track : null;
        }
    }

    /// <summary>
    /// Advances to the next track honoring <see cref="RepeatMode"/>.
    /// When <see cref="RepeatMode"/> is <see cref="QueueRepeatMode.Off"/> (or manual skip on <see cref="QueueRepeatMode.One"/>)
    /// and playback is at the end of the queue, returns null without wrapping.
    /// </summary>
    public TrackDto? MoveNext(bool forAutoAdvance = false)
    {
        lock (_gate)
        {
            if (_active.Count == 0) return null;
            if (forAutoAdvance && _repeat == QueueRepeatMode.One)
            {
                return CurrentTrackLocked();
            }

            var nextIdx = _currentIndex + 1;
            if (nextIdx < _active.Count)
            {
                _currentIndex = nextIdx;
                RecordTrackHistoryLocked(_active[_currentIndex].Track);
                return _active[_currentIndex].Track;
            }

            if (_repeat == QueueRepeatMode.All)
            {
                _currentIndex = 0;
                RecordTrackHistoryLocked(_active[0].Track);
                return _active[0].Track;
            }

            return null;
        }
    }

    /// <summary>
    /// Moves to the previous track. At index 0, wraps to the end only when <see cref="RepeatMode"/> is
    /// <see cref="QueueRepeatMode.All"/>; otherwise stays on index 0 as a restart signal.
    /// </summary>
    public TrackDto? MovePrevious() => MovePrevious(out _);

    /// <summary>
    /// Moves to the previous track and sets <paramref name="restartedCurrent"/> to true when
    /// index 0 is returned as a restart signal because <see cref="RepeatMode"/> is not <see cref="QueueRepeatMode.All"/>.
    /// </summary>
    public TrackDto? MovePrevious(out bool restartedCurrent)
    {
        lock (_gate)
        {
            restartedCurrent = false;
            if (_active.Count == 0) return null;

            if (_currentIndex <= 0)
            {
                if (_repeat == QueueRepeatMode.All)
                {
                    _currentIndex = _active.Count - 1;
                    RecordTrackHistoryLocked(_active[_currentIndex].Track);
                    return _active[_currentIndex].Track;
                }

                _currentIndex = 0;
                restartedCurrent = true;
                RecordTrackHistoryLocked(_active[0].Track);
                return _active[0].Track;
            }

            _currentIndex--;
            RecordTrackHistoryLocked(_active[_currentIndex].Track);
            return _active[_currentIndex].Track;
        }
    }

    public PlaybackQueueSnapshot GetSnapshot()
    {
        lock (_gate)
        {
            return new PlaybackQueueSnapshot(
                _active.Select(e => e.Track).ToList(),
                _original.Select(e => e.Track).ToList(),
                _currentIndex,
                _shuffle,
                _repeat);
        }
    }

    public void RestoreSnapshot(PlaybackQueueSnapshot snapshot)
    {
        lock (_gate)
        {
            _active = snapshot.Queue.Select(CreateEntryLocked).ToList();
            if (snapshot.OriginalOrder.Count > 0)
            {
                // Keep _original strictly matched 1:1 with _active entries (preserving duplicate occurrences)
                // so removed tracks never reappear when unshuffling.
                var pool = _active
                    .GroupBy(e => e.Track.Id, StringComparer.Ordinal)
                    .ToDictionary(g => g.Key, g => new Queue<QueueEntry>(g), StringComparer.Ordinal);
                var matched = new List<QueueEntry>(_active.Count);
                var matchedIds = new HashSet<long>();
                foreach (var track in snapshot.OriginalOrder)
                {
                    if (pool.TryGetValue(track.Id, out var q) && q.Count > 0)
                    {
                        var entry = q.Dequeue();
                        matched.Add(entry);
                        matchedIds.Add(entry.EntryId);
                    }
                }
                foreach (var entry in _active)
                {
                    if (!matchedIds.Contains(entry.EntryId))
                    {
                        matched.Add(entry);
                    }
                }
                _original = matched;
            }
            else
            {
                _original = _active.ToList();
            }

            _shuffle = snapshot.IsShuffleEnabled;
            _repeat = snapshot.RepeatMode;
            _currentIndex = _active.Count == 0
                ? -1
                : snapshot.CurrentIndex < 0
                    ? -1
                    : Math.Clamp(snapshot.CurrentIndex, 0, _active.Count - 1);

            ResetAutoplayHistoryLocked();
            RecordTrackHistoryLocked(CurrentTrackLocked());
        }
    }

    private static int ResolveIndexLocked(List<QueueEntry> list, string trackId, int? targetIndex)
    {
        if (targetIndex.HasValue
            && targetIndex.Value >= 0
            && targetIndex.Value < list.Count
            && list[targetIndex.Value].Track.Id == trackId)
        {
            return targetIndex.Value;
        }
        return list.FindIndex(e => e.Track.Id == trackId);
    }

    private List<QueueEntry> ShuffleCopy(List<QueueEntry> source)
    {
        var copy = source.ToList();
        ShuffleInPlace(copy);
        return copy;
    }

    private void RecordTrackHistoryLocked(TrackDto? track)
    {
        if (track is null) return;
        RecordHistoryIdLocked(track.Id);
        RecordHistoryIdLocked(track.LocalTrackId);
    }

    private void RecordHistoryIdLocked(string? id)
    {
        if (string.IsNullOrWhiteSpace(id)) return;
        if (!_autoplayHistoryIds.Add(id)) return;
        _autoplayHistoryOrder.Enqueue(id);
        while (_autoplayHistoryOrder.Count > MaxAutoplayHistory)
        {
            var oldest = _autoplayHistoryOrder.Dequeue();
            _autoplayHistoryIds.Remove(oldest);
        }
    }

    private void ResetAutoplayHistoryLocked()
    {
        _autoplayHistoryIds.Clear();
        _autoplayHistoryOrder.Clear();
    }

    private QueueEntry CreateEntryLocked(TrackDto track) => new(++_nextEntryId, track);

    private QueueEntry? CurrentEntryLocked() =>
        _currentIndex >= 0 && _currentIndex < _active.Count ? _active[_currentIndex] : null;

    private TrackDto? CurrentTrackLocked() => CurrentEntryLocked()?.Track;

    private void ShuffleInPlace(List<QueueEntry> list)
    {
        for (var i = list.Count - 1; i > 0; i--)
        {
            var j = _rng.Next(i + 1);
            (list[i], list[j]) = (list[j], list[i]);
        }
    }
}
