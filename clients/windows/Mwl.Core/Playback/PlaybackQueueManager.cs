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
    private long _nextEntryId;
    private List<QueueEntry> _original = [];
    private List<QueueEntry> _active = [];
    private int _currentIndex = -1;
    private bool _shuffle;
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

    public void SetQueue(IReadOnlyList<TrackDto> tracks, string? startTrackId = null)
    {
        lock (_gate)
        {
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
        }
    }

    public TrackDto? SelectTrack(TrackDto track, IReadOnlyList<TrackDto>? queue = null)
    {
        lock (_gate)
        {
            if (queue is not null)
            {
                _original = queue.Select(CreateEntryLocked).ToList();
                if (!_original.Any(e => e.Track.Id == track.Id))
                {
                    _original.Add(CreateEntryLocked(track));
                }
                if (_shuffle)
                {
                    var targetIdx = _original.FindIndex(e => e.Track.Id == track.Id);
                    var current = _original[targetIdx];
                    var rest = _original.Where((_, i) => i != targetIdx).ToList();
                    ShuffleInPlace(rest);
                    _active = [current, .. rest];
                    _currentIndex = 0;
                }
                else
                {
                    _active = _original.ToList();
                    _currentIndex = _active.FindIndex(e => e.Track.Id == track.Id);
                }
                return CurrentTrackLocked();
            }

            var idx = _active.FindIndex(e => e.Track.Id == track.Id);
            if (idx < 0)
            {
                var entry = CreateEntryLocked(track);
                _original.Add(entry);
                _active.Add(entry);
                idx = _active.Count - 1;
            }
            _currentIndex = idx;
            return CurrentTrackLocked();
        }
    }

    public TrackDto? SelectIndex(int index)
    {
        lock (_gate)
        {
            if (index < 0 || index >= _active.Count) return null;
            _currentIndex = index;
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
                    // Removed the last track while others remain; stop playback instead of jumping backward.
                    _currentIndex = -1;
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
            return _repeat == QueueRepeatMode.All || (!forAutoAdvance && _active.Count > 0)
                ? _active[0].Track
                : null;
        }
    }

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
                return _active[_currentIndex].Track;
            }

            if (_repeat == QueueRepeatMode.All || (!forAutoAdvance && _active.Count > 0))
            {
                _currentIndex = 0;
                return _active[0].Track;
            }

            return null;
        }
    }

    public TrackDto? MovePrevious()
    {
        lock (_gate)
        {
            if (_active.Count == 0) return null;
            _currentIndex = (_currentIndex - 1 + _active.Count) % _active.Count;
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
                var pool = _active
                    .GroupBy(e => e.Track.Id, StringComparer.Ordinal)
                    .ToDictionary(g => g.Key, g => new Queue<QueueEntry>(g), StringComparer.Ordinal);
                _original = snapshot.OriginalOrder
                    .Select(track => pool.TryGetValue(track.Id, out var q) && q.Count > 0
                        ? q.Dequeue()
                        : CreateEntryLocked(track))
                    .ToList();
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
        }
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
