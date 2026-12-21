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

    public SingleInstanceGuard(Action onSecondInstanceActivated)
    {
        _mutex = new Mutex(initiallyOwned: true, MutexName, out var createdNew);
        _activateEvent = new EventWaitHandle(initialState: false, EventResetMode.AutoReset, EventName);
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

    private readonly IntPtr _hwnd;
    private readonly AppWindow _appWindow;
    private readonly WndProcDelegate _newWndProc;
    private readonly IntPtr _oldWndProc;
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
            var width = Math.Max(DefaultMinWidth, settings.WindowWidth);
            var height = Math.Max(DefaultMinHeight, settings.WindowHeight);

            if (settings.WindowX.HasValue && settings.WindowY.HasValue)
            {
                var pt = new PointInt32(settings.WindowX.Value, settings.WindowY.Value);
                var area = DisplayArea.GetFromPoint(pt, DisplayAreaFallback.Primary);
                var work = area.WorkArea;

                width = Math.Min(width, work.Width);
                height = Math.Min(height, work.Height);
                var x = Math.Clamp(pt.X, work.X, Math.Max(work.X, work.X + work.Width - 200));
                var y = Math.Clamp(pt.Y, work.Y, Math.Max(work.Y, work.Y + work.Height - 120));
                _appWindow.MoveAndResize(new RectInt32(x, y, width, height));
            }
            else
            {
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

    public void SaveBounds(AppSettingsData settings)
    {
        try
        {
            if (_appWindow.Presenter.Kind != AppWindowPresenterKind.Overlapped) return;
            var maximized = _appWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Maximized };
            settings.WindowMaximized = maximized;
            if (!maximized)
            {
                settings.WindowX = _appWindow.Position.X;
                settings.WindowY = _appWindow.Position.Y;
                settings.WindowWidth = Math.Max(DefaultMinWidth, _appWindow.Size.Width);
                settings.WindowHeight = Math.Max(DefaultMinHeight, _appWindow.Size.Height);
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
            var dpi = GetDpiForWindow(hWnd);
            var scale = dpi > 0 ? dpi / 96.0 : 1.0;
            var mmi = Marshal.PtrToStructure<MinMaxInfo>(lParam);
            mmi.ptMinTrackSize.X = (int)Math.Ceiling(DefaultMinWidth * scale);
            mmi.ptMinTrackSize.Y = (int)Math.Ceiling(DefaultMinHeight * scale);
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

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct PointStruct
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public PointStruct ptReserved;
        public PointStruct ptMaxSize;
        public PointStruct ptMaxPosition;
        public PointStruct ptMinTrackSize;
        public PointStruct ptMaxTrackSize;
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
    private static extern bool SetForegroundWindow(IntPtr hWnd);
}
