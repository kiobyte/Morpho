// Resident STA helper. Exactly one response per line, over the parent's UTF-8 pipes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

public class Request {
    public int id { get; set; }
    public string cmd { get; set; }
    public int[] vkeys { get; set; }
}

static class ExplorerRequests {
    private static dynamic shell;

    private static object FindWindow(long hwnd, bool desktop) {
        if (shell == null) shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        dynamic windows = shell.Windows();
        if (desktop) {
            object location = 0, root = 0;
            int found;
            return windows.FindWindowSW(ref location, ref root, 8, out found, 1); // SWC_DESKTOP, SWFO_NEEDDISPATCH
        }
        long active = MutaboExplorerNative.GetActiveExplorerTabHwnd(hwnd);
        object fallback = null;
        foreach (dynamic window in windows) {
            try {
                if ((long)window.HWND != hwnd) continue;
                if (fallback == null) fallback = window;
                if (active == 0 || MutaboExplorerNative.GetShellBrowserHwnd((object)window) == active) return window;
            } catch { } // a tab may have closed while enumerating it
        }
        return fallback;
    }

    private static object Inspect(int id) {
        long hwnd = MutaboExplorerNative.GetForegroundHwnd();
        string windowClass = MutaboExplorerNative.GetWindowClass(hwnd);
        uint pid = MutaboExplorerNative.GetWindowPid(hwnd);
        string program = "";
        try {
            using (var process = Process.GetProcessById((int)pid)) program = process.ProcessName;
        } catch { }
        int[] point = MutaboExplorerNative.GetCursorXY();
        bool desktop = windowClass == "Progman" || windowClass == "WorkerW";
        bool explorer = windowClass == "CabinetWClass" || windowClass == "ExploreWClass";
        string folderPath = desktop ? Environment.GetFolderPath(Environment.SpecialFolder.Desktop) : "";
        var files = new List<string>();
        int totalSelected = 0;

        if (desktop || explorer) {
            try {
                dynamic window = FindWindow(hwnd, desktop);
                if (window != null) {
                    dynamic document = window.Document;
                    if (!desktop) {
                        try { folderPath = document.Folder.Self.Path; } catch { }
                    }
                    dynamic selected = document.SelectedItems();
                    totalSelected = selected.Count;
                    foreach (dynamic item in selected) {
                        string file = item.Path;
                        if (File.Exists(file)) files.Add(file);
                    }
                }
            } catch { shell = null; } // Explorer may be restarting
        }

        return new {
            id, ok = true, source = desktop ? "desktop" : explorer ? "explorer" : "none",
            windowClass, program, folderPath, files, totalSelected, hasFoldersOnly = totalSelected > 0 && files.Count == 0,
            rects = files.Count > 0 ? MutaboExplorerNative.GetSelectedRects(hwnd, pid) : new double[0],
            cursor = new { x = point[0], y = point[1] }
        };
    }

    private static object Answer(Request request) {
        int id = request.id;
        int[] keys = request.vkeys ?? new int[0];
        switch (request.cmd) {
            case "inspect":
                return Inspect(id);
            case "keys-state":
                var down = MutaboExplorerNative.GetDownVKeys(keys);
                return new { id, ok = true, down, anyDown = down.Length > 0, allDown = keys.Length > 0 && down.Length == keys.Length };
            case "type":
                MutaboExplorerNative.TypeKeys(keys);
                return new { id, ok = true };
            case "ping":
                return new { id, ok = true, pong = true };
            default:
                return new { id, ok = false, error = "Unknown command" };
        }
    }

    [STAThread]
    static void Main() {
        MutaboExplorerNative.InitDpi();
        var json = new JavaScriptSerializer();
        var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        output.WriteLine(json.Serialize(new { ready = true }));
        string line;
        while ((line = input.ReadLine()) != null) {
            if (String.IsNullOrWhiteSpace(line)) continue;
            Request request = null;
            try {
                request = json.Deserialize<Request>(line);
                if (request.cmd == "exit") break;
                output.WriteLine(json.Serialize(Answer(request)));
            } catch (Exception error) {
                output.WriteLine(json.Serialize(new { id = request == null ? 0 : request.id, ok = false, error = error.Message }));
            }
        }
    }
}
