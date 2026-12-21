using System.Runtime.InteropServices;

namespace Mwl.Windows.Services;

public sealed class TrayIconService : IDisposable
{
    private const uint WmAppTrayCallback = 0x8000 + 42;
    private const uint WmLButtonUp = 0x0202;
    private const uint WmLButtonDblClk = 0x0203;
    private const uint WmRButtonUp = 0x0205;
    private const uint WmContextMenu = 0x007B;
    private const uint WmCommand = 0x0111;

    private const uint NimAdd = 0x00000000;
    private const uint NimModify = 0x00000001;
    private const uint NimDelete = 0x00000002;
    private const uint NifMessage = 0x00000001;
    private const uint NifIcon = 0x00000002;
    private const uint NifTip = 0x00000004;

    private const uint ImageIcon = 1;
    private const uint LrLoadFromFile = 0x00000010;
    private const uint MfString = 0x00000000;
    private const uint MfSeparator = 0x00000800;
    private const uint TpmRightButton = 0x0002;
    private const uint TpmReturnCmd = 0x0100;

    private const int CmdOpen = 1001;
    private const int CmdPlayPause = 1002;
    private const int CmdNext = 1003;
    private const int CmdPrev = 1004;
    private const int CmdExit = 1005;

    private readonly string _className = $"MwlTrayWnd_{Guid.NewGuid():N}";
    private readonly WndProcDelegate _wndProc;
    private readonly uint _taskbarCreatedMsg;
    private readonly IntPtr _hwnd;
    private readonly IntPtr _hIcon;
    private readonly bool _ownsIcon;
    private readonly Func<bool> _isPlayingProvider;
    private bool _iconAdded;
    private bool _disposed;

    public event Action? OpenRequested;
    public event Action? PlayPauseRequested;
    public event Action? NextRequested;
    public event Action? PreviousRequested;
    public event Action? ExitRequested;

    public TrayIconService(Func<bool> isPlayingProvider)
    {
        _isPlayingProvider = isPlayingProvider;
        _wndProc = OnWndProc;
        _taskbarCreatedMsg = RegisterWindowMessageW("TaskbarCreated");

        var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "mwl.ico");
        if (File.Exists(iconPath))
        {
            _hIcon = LoadImageW(IntPtr.Zero, iconPath, ImageIcon, 16, 16, LrLoadFromFile);
            _ownsIcon = _hIcon != IntPtr.Zero;
        }
        if (_hIcon == IntPtr.Zero)
        {
            _hIcon = LoadIconW(IntPtr.Zero, new IntPtr(32512)); // IDI_APPLICATION fallback
        }

        var hInstance = GetModuleHandleW(null);
        var wc = new WndClassEx
        {
            cbSize = (uint)Marshal.SizeOf<WndClassEx>(),
            lpfnWndProc = _wndProc,
            hInstance = hInstance,
            lpszClassName = _className,
        };
        RegisterClassExW(ref wc);

        _hwnd = CreateWindowExW(0, _className, "MWL Tray Host", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, hInstance, IntPtr.Zero);
        if (_hwnd != IntPtr.Zero)
        {
            AddOrModifyIcon("MWL Music", NimAdd);
        }
    }

    public void UpdateTooltip(string text)
    {
        if (_disposed || _hwnd == IntPtr.Zero) return;
        var clipped = text.Length > 120 ? text[..117] + "..." : text;
        AddOrModifyIcon(clipped, _iconAdded ? NimModify : NimAdd);
    }

    private void AddOrModifyIcon(string tip, uint message)
    {
        var data = new NotifyIconData
        {
            cbSize = (uint)Marshal.SizeOf<NotifyIconData>(),
            hWnd = _hwnd,
            uID = 1,
            uFlags = NifMessage | NifIcon | NifTip,
            uCallbackMessage = WmAppTrayCallback,
            hIcon = _hIcon,
            szTip = tip,
        };
        if (Shell_NotifyIconW(message, ref data))
        {
            _iconAdded = true;
        }
    }

    private void ShowContextMenu()
    {
        var menu = CreatePopupMenu();
        if (menu == IntPtr.Zero) return;

        try
        {
            AppendMenuW(menu, MfString, (UIntPtr)CmdOpen, Loc.Get("TrayOpen"));
            AppendMenuW(menu, MfSeparator, UIntPtr.Zero, null);
            AppendMenuW(menu, MfString, (UIntPtr)CmdPlayPause, _isPlayingProvider() ? Loc.Get("TrayPause") : Loc.Get("TrayPlay"));
            AppendMenuW(menu, MfString, (UIntPtr)CmdPrev, Loc.Get("TrayPrev"));
            AppendMenuW(menu, MfString, (UIntPtr)CmdNext, Loc.Get("TrayNext"));
            AppendMenuW(menu, MfSeparator, UIntPtr.Zero, null);
            AppendMenuW(menu, MfString, (UIntPtr)CmdExit, Loc.Get("TrayExit"));

            GetCursorPos(out var pt);
            SetForegroundWindow(_hwnd);
            var cmd = TrackPopupMenuEx(menu, TpmRightButton | TpmReturnCmd, pt.X, pt.Y, _hwnd, IntPtr.Zero);
            HandleCommand((int)cmd);
        }
        finally
        {
            DestroyMenu(menu);
        }
    }

    private void HandleCommand(int cmd)
    {
        switch (cmd)
        {
            case CmdOpen: OpenRequested?.Invoke(); break;
            case CmdPlayPause: PlayPauseRequested?.Invoke(); break;
            case CmdNext: NextRequested?.Invoke(); break;
            case CmdPrev: PreviousRequested?.Invoke(); break;
            case CmdExit: ExitRequested?.Invoke(); break;
        }
    }

    private IntPtr OnWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg == _taskbarCreatedMsg && _taskbarCreatedMsg != 0)
        {
            _iconAdded = false;
            AddOrModifyIcon("MWL Music", NimAdd);
            return IntPtr.Zero;
        }

        if (msg == WmAppTrayCallback)
        {
            var mouseEvent = (uint)(lParam.ToInt64() & 0xFFFF);
            if (mouseEvent is WmLButtonDblClk or WmLButtonUp)
            {
                OpenRequested?.Invoke();
            }
            else if (mouseEvent is WmRButtonUp or WmContextMenu)
            {
                ShowContextMenu();
            }
            return IntPtr.Zero;
        }

        if (msg == WmCommand)
        {
            HandleCommand((int)(wParam.ToInt64() & 0xFFFF));
            return IntPtr.Zero;
        }

        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        if (_iconAdded && _hwnd != IntPtr.Zero)
        {
            var data = new NotifyIconData
            {
                cbSize = (uint)Marshal.SizeOf<NotifyIconData>(),
                hWnd = _hwnd,
                uID = 1,
            };
            Shell_NotifyIconW(NimDelete, ref data);
            _iconAdded = false;
        }

        if (_hwnd != IntPtr.Zero)
        {
            DestroyWindow(_hwnd);
        }
        UnregisterClassW(_className, GetModuleHandleW(null));
        if (_ownsIcon && _hIcon != IntPtr.Zero)
        {
            DestroyIcon(_hIcon);
        }
    }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct PointStruct
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WndClassEx
    {
        public uint cbSize;
        public uint style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string? lpszMenuName;
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NotifyIconData
    {
        public uint cbSize;
        public IntPtr hWnd;
        public uint uID;
        public uint uFlags;
        public uint uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szTip;
        public uint dwState;
        public uint dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string szInfo;
        public uint uTimeoutOrVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string szInfoTitle;
        public uint dwInfoFlags;
        public Guid guidItem;
        public IntPtr hBalloonIcon;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Shell_NotifyIconW(uint dwMessage, ref NotifyIconData lpData);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessageW(string lpString);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern ushort RegisterClassExW(ref WndClassEx lpwcx);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool UnregisterClassW(string lpClassName, IntPtr hInstance);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateWindowExW(uint exStyle, string className, string windowName, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);

    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr DefWindowProcW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadImageW(IntPtr hInst, string name, uint type, int cx, int cy, uint fuLoad);

    [DllImport("user32.dll")]
    private static extern IntPtr LoadIconW(IntPtr hInstance, IntPtr lpIconName);

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll")]
    private static extern IntPtr CreatePopupMenu();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool AppendMenuW(IntPtr hMenu, uint uFlags, UIntPtr uIDNewItem, string? lpNewItem);

    [DllImport("user32.dll")]
    private static extern uint TrackPopupMenuEx(IntPtr hMenu, uint fuFlags, int x, int y, IntPtr hwnd, IntPtr lptpm);

    [DllImport("user32.dll")]
    private static extern bool DestroyMenu(IntPtr hMenu);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out PointStruct lpPoint);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandleW(string? lpModuleName);
}
