using System.Runtime.InteropServices;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Windows.Graphics;
using WinRT.Interop;

namespace Mwl.Windows.Services;

public sealed class SingleInstanceGuard : IDisposable
{
    private const string MutexName = @"Local\MWL.PrivateMusic.SingleInstance";
    private const string EventName = @"Local\MWL.PrivateMusic.Activate";

    private readonly Mutex _mutex;
    private readonly EventWaitHandle _activateEvent;
    private readonly RegisteredWaitHandle? _waitHandle;

    public bool IsPrimaryInstance { get; }

    public SingleInstanceGuard(Action onSecondInstanceActivated, string? profile = null)
    {
        var safeProfile = CredentialManagerTokenStore.NormalizeProfile(profile);
        var mutexName = safeProfile is null ? MutexName : $"{MutexName}.{safeProfile}";
        var eventName = safeProfile is null ? EventName : $"{EventName}.{safeProfile}";
        _mutex = new Mutex(initiallyOwned: true, mutexName, out var createdNew);
        _activateEvent = new EventWaitHandle(initialState: false, EventResetMode.AutoReset, eventName);
        IsPrimaryInstance = createdNew;

        if (createdNew)
        {
            _waitHandle = ThreadPool.RegisterWaitForSingleObject(
                _activateEvent,
                (_, _) => onSecondInstanceActivated(),
                null,
                Timeout.Infinite,
                executeOnlyOnce: false);
        }
    }

    public void SignalPrimaryInstance()
    {
        try { _activateEvent.Set(); } catch { }
    }

    public void Dispose()
    {
        _waitHandle?.Unregister(null);
        _activateEvent.Dispose();
        if (IsPrimaryInstance)
        {
            try { _mutex.ReleaseMutex(); } catch { }
        }
        _mutex.Dispose();
    }
}

public sealed class WindowInterop : IDisposable
{
    private const int GwlWndProc = -4;
    private const uint WmGetMinMaxInfo = 0x0024;
    private const int SwRestore = 9;

    public const int DefaultMinWidth = 960;
    public const int DefaultMinHeight = 600;
    public const int MiniPlayerWidth = 368;
    public const int MiniPlayerHeight = 152;

    private readonly IntPtr _hwnd;
    private readonly AppWindow _appWindow;
    private readonly WndProcDelegate _newWndProc;
    private readonly IntPtr _oldWndProc;
    private RectInt32? _preMiniBounds;
    private bool _preMiniMaximized;
    private bool _disposed;

    public IntPtr Hwnd => _hwnd;
    public AppWindow AppWindow => _appWindow;

    public WindowInterop(Window window)
    {
        _hwnd = WindowNative.GetWindowHandle(window);
        var windowId = Win32Interop.GetWindowIdFromWindow(_hwnd);
        _appWindow = AppWindow.GetFromWindowId(windowId);

        _newWndProc = SubclassWndProc;
        var newPtr = Marshal.GetFunctionPointerForDelegate(_newWndProc);
        _oldWndProc = SetWindowLongPtr(_hwnd, GwlWndProc, newPtr);

        var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "mwl.ico");
        if (File.Exists(iconPath))
        {
            try { _appWindow.SetIcon(iconPath); } catch { }
        }
    }

    public void RestoreBounds(AppSettingsData settings)
    {
        try
        {
            if (settings.WindowX.HasValue && settings.WindowY.HasValue)
            {
                var pt = new PointInt32(settings.WindowX.Value, settings.WindowY.Value);
                var monitor = MonitorFromPoint(pt, MonitorDefaultToNull);
                DisplayArea area;
                double scale;
                if (monitor != IntPtr.Zero)
                {
                    area = DisplayArea.GetFromPoint(pt, DisplayAreaFallback.Primary);
                    scale = GetScaleForMonitor(monitor);
                }
                else
                {
                    // Saved point is off-screen (e.g., monitor disconnected); fall back to primary monitor.
                    area = DisplayArea.Primary;
                    scale = GetScaleForWindow();
                    pt = new PointInt32(area.WorkArea.X + 40, area.WorkArea.Y + 40);
                }

                var work = area.WorkArea;
                var width = (int)Math.Ceiling(Math.Max(DefaultMinWidth, settings.WindowWidth) * scale);
                var height = (int)Math.Ceiling(Math.Max(DefaultMinHeight, settings.WindowHeight) * scale);
                var minW = Math.Min((int)Math.Ceiling(DefaultMinWidth * scale), work.Width);
                var minH = Math.Min((int)Math.Ceiling(DefaultMinHeight * scale), work.Height);
                width = Math.Clamp(width, minW, work.Width);
                height = Math.Clamp(height, minH, work.Height);

                var marginX = (int)Math.Ceiling(200 * scale);
                var marginY = (int)Math.Ceiling(120 * scale);
                var x = Math.Clamp(pt.X, work.X, Math.Max(work.X, work.X + work.Width - Math.Min(width, marginX)));
                var y = Math.Clamp(pt.Y, work.Y, Math.Max(work.Y, work.Y + work.Height - Math.Min(height, marginY)));
                _appWindow.MoveAndResize(new RectInt32(x, y, width, height));
            }
            else
            {
                var scale = GetScaleForWindow();
                var area = DisplayArea.GetFromWindowId(_appWindow.Id, DisplayAreaFallback.Primary);
                var work = area.WorkArea;
                var width = Math.Clamp((int)Math.Ceiling(Math.Max(DefaultMinWidth, settings.WindowWidth) * scale), Math.Min((int)Math.Ceiling(DefaultMinWidth * scale), work.Width), work.Width);
                var height = Math.Clamp((int)Math.Ceiling(Math.Max(DefaultMinHeight, settings.WindowHeight) * scale), Math.Min((int)Math.Ceiling(DefaultMinHeight * scale), work.Height), work.Height);
                _appWindow.Resize(new SizeInt32(width, height));
            }

            if (settings.WindowMaximized && _appWindow.Presenter is OverlappedPresenter presenter)
            {
                presenter.Maximize();
            }
        }
        catch
        {
            // Keep default window size if display metrics are unavailable.
        }
    }

    public bool IsFullScreen => _appWindow.Presenter.Kind == AppWindowPresenterKind.FullScreen;
    public bool IsCompactOverlay => _appWindow.Presenter.Kind == AppWindowPresenterKind.CompactOverlay;

    public bool ToggleFullScreen() => SetFullScreen(!IsFullScreen);

    public bool SetFullScreen(bool enable)
    {
        try
        {
            _appWindow.SetPresenter(enable ? AppWindowPresenterKind.FullScreen : AppWindowPresenterKind.Overlapped);
        }
        catch
        {
            // Ignore if presenter transition is unsupported.
        }
        return IsFullScreen;
    }

    public bool SetCompactOverlay(bool enable)
    {
        try
        {
            if (enable && !IsCompactOverlay)
            {
                if (_appWindow.Presenter is OverlappedPresenter op)
                {
                    _preMiniMaximized = op.State == OverlappedPresenterState.Maximized;
                    if (!_preMiniMaximized)
                    {
                        _preMiniBounds = new RectInt32(
                            _appWindow.Position.X,
                            _appWindow.Position.Y,
                            _appWindow.Size.Width,
                            _appWindow.Size.Height);
                    }
                }
                var presenter = CompactOverlayPresenter.Create();
                presenter.InitialSize = CompactOverlaySize.Small;
                _appWindow.SetPresenter(presenter);

                var scale = GetScaleForWindow();
                var area = DisplayArea.GetFromWindowId(_appWindow.Id, DisplayAreaFallback.Primary);
                var work = area.WorkArea;
                var w = (int)Math.Ceiling(MiniPlayerWidth * scale);
                var h = (int)Math.Ceiling(MiniPlayerHeight * scale);
                var pad = (int)Math.Ceiling(20 * scale);
                var x = Math.Max(work.X, work.X + work.Width - w - pad);
                var y = Math.Max(work.Y, work.Y + work.Height - h - pad);
                _appWindow.MoveAndResize(new RectInt32(x, y, w, h));
            }
            else if (!enable && IsCompactOverlay)
            {
                _appWindow.SetPresenter(AppWindowPresenterKind.Overlapped);
                if (_preMiniBounds is { } rect)
                {
                    _appWindow.MoveAndResize(rect);
                }
                if (_preMiniMaximized && _appWindow.Presenter is OverlappedPresenter op)
                {
                    op.Maximize();
                }
                _preMiniBounds = null;
                _preMiniMaximized = false;
            }
        }
        catch
        {
            // Ignore if CompactOverlay is unsupported on this OS configuration.
        }
        return IsCompactOverlay;
    }

    public void SaveBounds(AppSettingsData settings)
    {
        try
        {
            if (_appWindow.Presenter is not OverlappedPresenter presenter) return;
            if (presenter.State == OverlappedPresenterState.Minimized) return;
            var maximized = presenter.State == OverlappedPresenterState.Maximized;
            settings.WindowMaximized = maximized;
            if (!maximized)
            {
                var scale = GetScaleForWindow();
                settings.WindowX = _appWindow.Position.X;
                settings.WindowY = _appWindow.Position.Y;
                settings.WindowWidth = Math.Max(DefaultMinWidth, (int)Math.Round(_appWindow.Size.Width / scale));
                settings.WindowHeight = Math.Max(DefaultMinHeight, (int)Math.Round(_appWindow.Size.Height / scale));
            }
        }
        catch
        {
            // Ignore during shutdown races.
        }
    }

    public void ShowAndFocus()
    {
        _appWindow.Show();
        if (IsIconic(_hwnd))
        {
            ShowWindow(_hwnd, SwRestore);
        }
        SetForegroundWindow(_hwnd);
    }

    public void HideToTray()
    {
        _appWindow.Hide();
    }

    private IntPtr SubclassWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg == WmGetMinMaxInfo && lParam != IntPtr.Zero)
        {
            CallWindowProc(_oldWndProc, hWnd, msg, wParam, lParam);
            var scale = GetScaleForWindow();
            var targetMinW = IsCompactOverlay ? MiniPlayerWidth : DefaultMinWidth;
            var targetMinH = IsCompactOverlay ? MiniPlayerHeight : DefaultMinHeight;
            var minW = (int)Math.Ceiling(targetMinW * scale);
            var minH = (int)Math.Ceiling(targetMinH * scale);
            var monitor = MonitorFromWindow(hWnd, MonitorDefaultToNearest);
            if (monitor != IntPtr.Zero)
            {
                var mi = new MonitorInfo { cbSize = (uint)Marshal.SizeOf<MonitorInfo>() };
                if (GetMonitorInfoW(monitor, ref mi))
                {
                    var workW = mi.rcWork.Right - mi.rcWork.Left;
                    var workH = mi.rcWork.Bottom - mi.rcWork.Top;
                    if (workW > 0) minW = Math.Min(minW, workW);
                    if (workH > 0) minH = Math.Min(minH, workH);
                }
            }
            var mmi = Marshal.PtrToStructure<MinMaxInfo>(lParam);
            mmi.ptMinTrackSize.X = minW;
            mmi.ptMinTrackSize.Y = minH;
            Marshal.StructureToPtr(mmi, lParam, fDeleteOld: false);
            return IntPtr.Zero;
        }
        return CallWindowProc(_oldWndProc, hWnd, msg, wParam, lParam);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_oldWndProc != IntPtr.Zero)
        {
            SetWindowLongPtr(_hwnd, GwlWndProc, _oldWndProc);
        }
    }

    private double GetScaleForWindow()
    {
        var dpi = GetDpiForWindow(_hwnd);
        return dpi > 0 ? dpi / 96.0 : 1.0;
    }

    private double GetScaleForMonitor(IntPtr monitor)
    {
        try
        {
            if (monitor != IntPtr.Zero && GetDpiForMonitor(monitor, MdtEffectiveDpi, out var dpiX, out _) == 0 && dpiX > 0)
            {
                return dpiX / 96.0;
            }
        }
        catch
        {
            // Fall back to window DPI on older OS builds.
        }
        return GetScaleForWindow();
    }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct PointStruct { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public PointStruct ptReserved;
        public PointStruct ptMaxSize;
        public PointStruct ptMaxPosition;
        public PointStruct ptMinTrackSize;
        public PointStruct ptMaxTrackSize;
    }

    private const uint MonitorDefaultToNull = 0;
    private const uint MonitorDefaultToNearest = 2;
    private const int MdtEffectiveDpi = 0;

    [StructLayout(LayoutKind.Sequential)]
    private struct RectStruct { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public uint cbSize;
        public RectStruct rcMonitor;
        public RectStruct rcWork;
        public uint dwFlags;
    }

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", EntryPoint = "CallWindowProcW")]
    private static extern IntPtr CallWindowProc(IntPtr lpPrevWndFunc, IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromPoint(PointInt32 pt, uint dwFlags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MonitorInfo lpmi);

    [DllImport("shcore.dll")]
    private static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);
}
