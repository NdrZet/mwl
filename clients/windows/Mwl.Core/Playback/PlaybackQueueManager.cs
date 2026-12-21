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
    private readonly Lock _gate = new();
    private readonly Random _rng;
    private List<TrackDto> _original = [];
    private List<TrackDto> _active = [];
    private int _currentIndex = -1;
    private bool _shuffle;
    private QueueRepeatMode _repeat = QueueRepeatMode.Off;

    public PlaybackQueueManager(Random? rng = null)
    {
        _rng = rng ?? Random.Shared;
    }

    public IReadOnlyList<TrackDto> Items
    {
        get { lock (_gate) return _active.ToList(); }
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
                return _currentIndex >= 0 && _currentIndex < _active.Count ? _active[_currentIndex] : null;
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
            _original = tracks.ToList();
            if (_original.Count == 0)
            {
                _active = [];
                _currentIndex = -1;
                return;
            }

            if (_shuffle)
            {
                var startIdx = startTrackId is null ? -1 : _original.FindIndex(t => t.Id == startTrackId);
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
                    : Math.Max(0, _active.FindIndex(t => t.Id == startTrackId));
            }
        }
    }

    public TrackDto? SelectTrack(TrackDto track, IReadOnlyList<TrackDto>? queue = null)
    {
        lock (_gate)
        {
            if (queue is not null)
            {
                _original = queue.ToList();
                if (!_original.Any(t => t.Id == track.Id))
                {
                    _original.Add(track);
                }
                if (_shuffle)
                {
                    var targetIdx = _original.FindIndex(t => t.Id == track.Id);
                    var rest = _original.Where((_, i) => i != targetIdx).ToList();
                    ShuffleInPlace(rest);
                    _active = [track, .. rest];
                    _currentIndex = 0;
                }
                else
                {
                    _active = _original.ToList();
                    _currentIndex = _active.FindIndex(t => t.Id == track.Id);
                }
                return CurrentTrackLocked();
            }

            var idx = _active.FindIndex(t => t.Id == track.Id);
            if (idx < 0)
            {
                _original.Add(track);
                _active.Add(track);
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
            return _active[_currentIndex];
        }
    }

    public void SetShuffle(bool enabled)
    {
        lock (_gate)
        {
            if (_shuffle == enabled) return;
            _shuffle = enabled;
            if (_active.Count <= 1) return;

            var current = CurrentTrackLocked();
            if (enabled)
            {
                var rest = current is null
                    ? _active.ToList()
                    : _active.Where((_, i) => i != _currentIndex).ToList();
                ShuffleInPlace(rest);
                _active = current is null ? rest : [current, .. rest];
                _currentIndex = current is null ? -1 : 0;
            }
            else
            {
                _active = _original.ToList();
                _currentIndex = current is null
                    ? -1
                    : Math.Max(0, _active.FindIndex(t => t.Id == current.Id));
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
            if (_active.Count == 0)
            {
                _original = [track];
                _active = [track];
                _currentIndex = 0;
                return;
            }

            var insertAt = Math.Clamp(_currentIndex + 1, 0, _active.Count);
            _active.Insert(insertAt, track);
            if (!_original.Any(t => t.Id == track.Id))
            {
                _original.Add(track);
            }
        }
    }

    public void Enqueue(TrackDto track)
    {
        lock (_gate)
        {
            _active.Add(track);
            _original.Add(track);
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
            var origIdx = _original.FindIndex(t => t.Id == removed.Id);
            if (origIdx >= 0) _original.RemoveAt(origIdx);

            if (_active.Count == 0)
            {
                _currentIndex = -1;
                return true;
            }

            if (index < _currentIndex)
            {
                _currentIndex--;
            }
            else if (index == _currentIndex)
            {
                _currentIndex = Math.Min(_currentIndex, _active.Count - 1);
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
                if (_active[i].Id == updated.Id) _active[i] = updated;
            }
            for (var i = 0; i < _original.Count; i++)
            {
                if (_original[i].Id == updated.Id) _original[i] = updated;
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
            if (nextIdx < _active.Count) return _active[nextIdx];
            return _repeat == QueueRepeatMode.All ? _active[0] : null;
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
                return _active[_currentIndex];
            }

            if (_repeat == QueueRepeatMode.All || (!forAutoAdvance && _active.Count > 0))
            {
                _currentIndex = 0;
                return _active[0];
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
            return _active[_currentIndex];
        }
    }

    public PlaybackQueueSnapshot GetSnapshot()
    {
        lock (_gate)
        {
            return new PlaybackQueueSnapshot(
                _active.ToList(),
                _original.ToList(),
                _currentIndex,
                _shuffle,
                _repeat);
        }
    }

    public void RestoreSnapshot(PlaybackQueueSnapshot snapshot)
    {
        lock (_gate)
        {
            _active = snapshot.Queue.ToList();
            _original = snapshot.OriginalOrder.Count > 0 ? snapshot.OriginalOrder.ToList() : _active.ToList();
            _shuffle = snapshot.IsShuffleEnabled;
            _repeat = snapshot.RepeatMode;
            _currentIndex = _active.Count == 0
                ? -1
                : Math.Clamp(snapshot.CurrentIndex, 0, _active.Count - 1);
        }
    }

    private TrackDto? CurrentTrackLocked() =>
        _currentIndex >= 0 && _currentIndex < _active.Count ? _active[_currentIndex] : null;

    private void ShuffleInPlace(List<TrackDto> list)
    {
        for (var i = list.Count - 1; i > 0; i--)
        {
            var j = _rng.Next(i + 1);
            (list[i], list[j]) = (list[j], list[i]);
        }
    }
}
