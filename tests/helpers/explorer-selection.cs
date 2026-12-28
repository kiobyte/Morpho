using System;
using System.Runtime.InteropServices;

static class TestTabs {
    static object Match(long active, params long[] tabs) {
        return ExplorerSelection.Match(tabs, 10, active, t => 10, t => (long)t);
    }

    static void Reject(Action test) {
        try { test(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("Accepted an ambiguous or stale selection");
    }

    // Use actual Windows window handles, child enumeration and visibility. No access to the user's Explorer windows.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WindowClass {
        public uint style;
        public IntPtr procedure;
        public int classExtra, windowExtra;
        public IntPtr instance, icon, cursor, background, menu;
        public string name;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)]
    static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern ushort RegisterClass(ref WindowClass info);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowEx(uint extended, string name, string title, uint style,
        int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);

    static IntPtr Create(string name, IntPtr parent, uint style, IntPtr module) {
        IntPtr window = CreateWindowEx(0x08000080, name, "", style, -100, -100, 1, 1,
            parent, IntPtr.Zero, module, IntPtr.Zero);
        if (window == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        return window;
    }

    static void CheckNativeWindows() {
        IntPtr module = GetModuleHandle(null);
        IntPtr parent = Create("STATIC", IntPtr.Zero, 0x90000000, module); // visible, non-activating popup
        try {
            WindowClass tabClass = new WindowClass {
                instance = module, name = "ShellTabWindowClass",
                procedure = GetProcAddress(GetModuleHandle("user32.dll"), "DefWindowProcW")
            };
            if (tabClass.procedure == IntPtr.Zero || RegisterClass(ref tabClass) == 0) throw new System.ComponentModel.Win32Exception();
            Func<long> active = () => MutaboExplorerNative.GetActiveExplorerTabHwnd(parent.ToInt64());
            if (active() != 0) throw new Exception("Unexpected tab in an empty window");
            IntPtr first = Create(tabClass.name, parent, 0x50000000, module);
            IntPtr second = Create(tabClass.name, parent, 0x40000000, module);
            long a = first.ToInt64(), b = second.ToInt64();
            if ((long)Match(active(), b, a) != a) throw new Exception("Picked a hidden tab");
            ShowWindow(first, 0);
            Reject(() => active());
            ShowWindow(second, 4);
            if ((long)Match(active(), a, b) != b) throw new Exception("Did not follow a tab switch");
            Reject(() => Match(active(), a));
            ShowWindow(first, 4);
            Reject(() => active());
            ShowWindow(first, 0);
            Reject(() => ExplorerSelection.Read(() => active() == b, () => {
                if (!DestroyWindow(second)) throw new System.ComponentModel.Win32Exception();
                ShowWindow(first, 4);
                return "selection from the closed tab";
            }, () => {}));
        } finally {
            if (!DestroyWindow(parent)) throw new System.ComponentModel.Win32Exception();
        }
    }

    static void Main() {
        CheckNativeWindows();
        if ((long)Match(2, 1, 2) != 2 || (long)Match(0, 1) != 1) throw new Exception("Wrong tab");
        Reject(() => Match(3, 1, 2));
        Reject(() => Match(0, 1, 2));
        Reject(() => Match(1, 1, 1));
        int attempts = 0;
        bool live = true;
        Reject(() => ExplorerSelection.Read(() => live, () => { live = false; return "stale"; }, () => {}));
        int good = ExplorerSelection.Read(() => true, () => {
            if (++attempts == 1) throw new COMException();
            return 42;
        }, () => {});
        if (good != 42 || attempts != 2) throw new Exception("No fresh snapshot");
        attempts = 0;
        try {
            ExplorerSelection.Read<int>(() => true, () => { attempts++; throw new COMException(); }, () => {});
        } catch (COMException) {
            if (attempts == 2) return;
        }
        throw new Exception("Lost COM error");
    }
}
