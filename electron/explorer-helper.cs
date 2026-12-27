using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

public static class MutaboExplorerNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string lpszClass, string lpszWindow);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IServiceProviderCom {
        [PreserveSig]
        int QueryService(ref Guid guidService, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppvObject);
    }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellBrowserCom {
        [PreserveSig]
        int GetWindow(out IntPtr phwnd);
    }

    public static void InitDpi() {
        try {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
            SetProcessDpiAwarenessContext(new IntPtr(-4));
        } catch (EntryPointNotFoundException) {
            Console.Error.WriteLine("Per-monitor DPI is unavailable on this Windows version");
        }
    }

    public static long GetForegroundHwnd() {
        return GetForegroundWindow().ToInt64();
    }

    public static string GetWindowClass(long hwndLong) {
        var sb = new StringBuilder(256);
        GetClassName(new IntPtr(hwndLong), sb, sb.Capacity);
        return sb.ToString();
    }

    public static uint GetWindowPid(long hwndLong) {
        uint pid = 0;
        GetWindowThreadProcessId(new IntPtr(hwndLong), out pid);
        return pid;
    }

    public static long GetActiveExplorerTabHwnd(long fgHwndLong) {
        IntPtr fg = new IntPtr(fgHwndLong);
        IntPtr child = IntPtr.Zero;
        long active = 0;
        bool hasTabs = false;
        while ((child = FindWindowEx(fg, child, "ShellTabWindowClass", null)) != IntPtr.Zero) {
            hasTabs = true;
            if (!IsWindowVisible(child)) continue;
            if (active != 0) throw new InvalidOperationException("More than one visible Explorer tab");
            active = child.ToInt64();
        }
        if (hasTabs && active == 0) throw new InvalidOperationException("Explorer tab is changing");
        return active; // Older Explorer versions have no tab windows.
    }

    public static long GetShellBrowserHwnd(object shellWindow) {
        var sp = (IServiceProviderCom)shellWindow;
        Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
        Guid iid = new Guid("000214E2-0000-0000-C000-000000000046");
        object sbObj;
        Marshal.ThrowExceptionForHR(sp.QueryService(ref sid, ref iid, out sbObj));
        IntPtr tabHwnd;
        Marshal.ThrowExceptionForHR(((IShellBrowserCom)sbObj).GetWindow(out tabHwnd));
        if (tabHwnd == IntPtr.Zero) throw new InvalidOperationException("Missing browser HWND");
        return tabHwnd.ToInt64();
    }

    public static int[] GetCursorXY() {
        POINT pt;
        if (GetCursorPos(out pt)) return new int[] { pt.X, pt.Y };
        return new int[] { 0, 0 };
    }

    // The list the focus is in, or else the one that this window has
    private static AutomationElement FindFileList(long hwndLong, uint pid) {
        object pattern;
        var walker = TreeWalker.ControlViewWalker;
        var el = AutomationElement.FocusedElement;
        if (el != null && (uint)el.Current.ProcessId == pid) {
            for (int i = 0; i < 6 && el != null; i++) {
                if (el.TryGetCurrentPattern(SelectionPattern.Pattern, out pattern) && el.Current.ControlType == ControlType.List) return el;
                el = walker.GetParent(el);
            }
        }
        var window = AutomationElement.FromHandle(new IntPtr(hwndLong));
        var found = window.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, "UIItemsView"));
        return found ?? window.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, "SysListView32"));
    }

    // Left, top, width and height of every selected file that is in view, one after the other
    public static double[] GetSelectedRects(long hwndLong, uint pid) {
        var rects = new List<double>();
        var list = FindFileList(hwndLong, pid);
        if (list == null) return rects.ToArray();
        var view = list.Current.BoundingRectangle;
        var selected = new PropertyCondition(SelectionItemPattern.IsSelectedProperty, true);
        var request = new CacheRequest();
        request.Add(AutomationElement.BoundingRectangleProperty);
        using (request.Activate()) {
            var items = list.FindAll(TreeScope.Children, selected);
            // Files that are sorted into groups lie one level deeper
            if (items.Count == 0) items = list.FindAll(TreeScope.Descendants, selected);
            foreach (AutomationElement item in items) {
                var r = item.Cached.BoundingRectangle;
                if (r.IsEmpty) continue;
                r.Intersect(view);
                if (r.IsEmpty || r.Width < 8 || r.Height < 8) continue;
                rects.Add(r.Left); rects.Add(r.Top); rects.Add(r.Width); rects.Add(r.Height);
                if (rects.Count >= 400) break;
            }
        }
        return rects.ToArray();
    }

    // Types a shortcut for the program in front. The keys that change others come first, the one that counts comes last
    public static void TypeKeys(int[] vkeys) {
        const uint KEY_UP = 2;
        var pressed = new Stack<int>();
        for (int i = 0; i < vkeys.Length; i++) {
            bool last = i == vkeys.Length - 1;
            if (!last && (GetAsyncKeyState(vkeys[i]) & 0x8000) != 0) continue; // still held by the user
            keybd_event((byte)vkeys[i], 0, 0, UIntPtr.Zero);
            pressed.Push(vkeys[i]);
        }
        foreach (int vk in pressed) keybd_event((byte)vk, 0, KEY_UP, UIntPtr.Zero);
    }

    public static int[] GetDownVKeys(int[] vkeys) {
        var down = new List<int>();
        if (vkeys == null) return down.ToArray();
        foreach (int vk in vkeys) {
            if ((GetAsyncKeyState(vk) & 0x8000) != 0) {
                down.Add(vk);
            }
        }
        return down.ToArray();
    }
}
