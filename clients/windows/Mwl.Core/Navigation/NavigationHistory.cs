namespace Mwl.Core.Navigation;

/// <summary>
/// Thread-safe bounded browser-style back/forward navigation stack.
/// </summary>
public sealed class NavigationHistory<T>
{
    private readonly Lock _gate = new();
    private readonly IEqualityComparer<T> _comparer;
    private readonly int _maxEntries;
    private readonly List<T> _entries = [];
    private int _currentIndex = -1;

    public NavigationHistory(int maxEntries = 100, IEqualityComparer<T>? comparer = null)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maxEntries, 1);
        _maxEntries = maxEntries;
        _comparer = comparer ?? EqualityComparer<T>.Default;
    }

    public bool CanGoBack
    {
        get { lock (_gate) return _currentIndex > 0; }
    }

    public bool CanGoForward
    {
        get { lock (_gate) return _currentIndex >= 0 && _currentIndex < _entries.Count - 1; }
    }

    public bool HasCurrent
    {
        get { lock (_gate) return _currentIndex >= 0 && _currentIndex < _entries.Count; }
    }

    public T? Current
    {
        get
        {
            lock (_gate)
            {
                return _currentIndex >= 0 && _currentIndex < _entries.Count
                    ? _entries[_currentIndex]
                    : default;
            }
        }
    }

    public int Count
    {
        get { lock (_gate) return _entries.Count; }
    }

    public int CurrentIndex
    {
        get { lock (_gate) return _currentIndex; }
    }

    public IReadOnlyList<T> Entries
    {
        get { lock (_gate) return _entries.ToList(); }
    }

    public void Push(T entry)
    {
        lock (_gate)
        {
            if (_currentIndex >= 0 && _currentIndex < _entries.Count
                && _comparer.Equals(_entries[_currentIndex], entry))
            {
                return;
            }

            if (_currentIndex < _entries.Count - 1)
            {
                _entries.RemoveRange(_currentIndex + 1, _entries.Count - _currentIndex - 1);
            }

            _entries.Add(entry);
            _currentIndex = _entries.Count - 1;

            if (_entries.Count > _maxEntries)
            {
                var overflow = _entries.Count - _maxEntries;
                _entries.RemoveRange(0, overflow);
                _currentIndex = Math.Max(0, _currentIndex - overflow);
            }
        }
    }

    public bool TryGoBack(out T? entry)
    {
        lock (_gate)
        {
            if (_currentIndex <= 0)
            {
                entry = default;
                return false;
            }

            _currentIndex--;
            entry = _entries[_currentIndex];
            return true;
        }
    }

    public T? GoBack() => TryGoBack(out var entry) ? entry : default;

    public bool TryGoForward(out T? entry)
    {
        lock (_gate)
        {
            if (_currentIndex < 0 || _currentIndex >= _entries.Count - 1)
            {
                entry = default;
                return false;
            }

            _currentIndex++;
            entry = _entries[_currentIndex];
            return true;
        }
    }

    public T? GoForward() => TryGoForward(out var entry) ? entry : default;

    public void Clear()
    {
        lock (_gate)
        {
            _entries.Clear();
            _currentIndex = -1;
        }
    }
}
