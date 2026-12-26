namespace Mwl.Core.Playback;

public enum SleepTimerMode
{
    Off = 0,
    Duration = 1,
    EndOfTrack = 2,
}

/// <summary>
/// Pure, thread-safe sleep timer state machine supporting fixed durations and end-of-track stop.
/// </summary>
public sealed class SleepTimerController
{
    private readonly Lock _gate = new();
    private SleepTimerMode _mode = SleepTimerMode.Off;
    private DateTimeOffset? _endsAt;

    public SleepTimerMode Mode
    {
        get { lock (_gate) return _mode; }
    }

    public bool IsActive
    {
        get { lock (_gate) return _mode != SleepTimerMode.Off; }
    }

    public DateTimeOffset? EndsAt
    {
        get { lock (_gate) return _endsAt; }
    }

    public void StartDuration(TimeSpan duration, DateTimeOffset? now = null)
    {
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(duration, TimeSpan.Zero);
        var start = now ?? DateTimeOffset.UtcNow;
        lock (_gate)
        {
            _mode = SleepTimerMode.Duration;
            _endsAt = start + duration;
        }
    }

    public void StartEndOfTrack()
    {
        lock (_gate)
        {
            _mode = SleepTimerMode.EndOfTrack;
            _endsAt = null;
        }
    }

    public void Cancel()
    {
        lock (_gate)
        {
            _mode = SleepTimerMode.Off;
            _endsAt = null;
        }
    }

    public TimeSpan? GetRemaining(DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_mode != SleepTimerMode.Duration || !_endsAt.HasValue)
            {
                return null;
            }

            var remaining = _endsAt.Value - now;
            return remaining > TimeSpan.Zero ? remaining : TimeSpan.Zero;
        }
    }

    public bool ShouldStopOnTick(DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_mode != SleepTimerMode.Duration || !_endsAt.HasValue || now < _endsAt.Value)
            {
                return false;
            }

            _mode = SleepTimerMode.Off;
            _endsAt = null;
            return true;
        }
    }

    public bool ShouldStopOnTrackEnd()
    {
        lock (_gate)
        {
            if (_mode != SleepTimerMode.EndOfTrack)
            {
                return false;
            }

            _mode = SleepTimerMode.Off;
            _endsAt = null;
            return true;
        }
    }
}
