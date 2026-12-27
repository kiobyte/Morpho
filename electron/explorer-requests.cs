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

    private static long shortcutWindow;
    private static uint shortcutPid;

    private static IEnumerable<object> Enumerate(object collection) {
        dynamic windows = collection;
        int count = windows.Count;
        for (int index = 0; index < count; index++) yield return windows.Item(index);
        if (count != (int)windows.Count) throw new InvalidOperationException("Explorer windows changed");
    }

    private static object FindWindow(long hwnd, bool desktop, long active) {
        if (shell == null) shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        dynamic windows = shell.Windows();
        if (desktop) {
            object location = 0, root = 0;
            int found;
            return windows.FindWindowSW(ref location, ref root, 8, out found, 1); // SWC_DESKTOP, SWFO_NEEDDISPATCH
        }
        return ExplorerSelection.Match(Enumerate((object)windows), hwnd, active,
            window => (long)((dynamic)window).HWND, MutaboExplorerNative.GetShellBrowserHwnd);
    }

    private static object Inspect(int id) {
        shortcutWindow = 0;
        long hwnd = MutaboExplorerNative.GetForegroundHwnd();
        string windowClass = MutaboExplorerNative.GetWindowClass(hwnd);
        uint pid = MutaboExplorerNative.GetWindowPid(hwnd);
        string program = "";
        if (pid != 0) {
            using (var process = Process.GetProcessById((int)pid)) program = process.ProcessName;
        }
        int[] point = MutaboExplorerNative.GetCursorXY();
        bool desktop = windowClass == "Progman" || windowClass == "WorkerW";
        bool explorer = windowClass == "CabinetWClass" || windowClass == "ExploreWClass";
        if (!desktop && !explorer) {
            shortcutWindow = hwnd;
            shortcutPid = pid;
            return new {
                id, ok = true, source = "none", windowClass, program, folderPath = "", files = new string[0],
                totalSelected = 0, hasFoldersOnly = false, rects = new double[0], cursor = new { x = point[0], y = point[1] }
            };
        }
        long tab = desktop ? 0 : MutaboExplorerNative.GetActiveExplorerTabHwnd(hwnd);
        return ExplorerSelection.Read<object>(
            () => hwnd == MutaboExplorerNative.GetForegroundHwnd() && pid == MutaboExplorerNative.GetWindowPid(hwnd) &&
                  (desktop || tab == MutaboExplorerNative.GetActiveExplorerTabHwnd(hwnd)),
            () => {
                dynamic window = FindWindow(hwnd, desktop, tab);
                if (window == null) throw new InvalidOperationException("Explorer is unavailable");
                dynamic document = window.Document;
                string folder = desktop ? Environment.GetFolderPath(Environment.SpecialFolder.Desktop) : (string)document.Folder.Self.Path;
                dynamic selected = document.SelectedItems();
                int count = selected.Count;
                int seen = 0;
                var files = new List<string>();
                foreach (dynamic item in selected) {
                    seen++;
                    if ((bool)item.IsFolder && !File.Exists((string)item.Path)) continue;
                    string file = item.Path;
                    if (!File.Exists(file)) throw new IOException("Selected file is unavailable");
                    files.Add(file);
                }
                if (seen != count || (int)selected.Count != count) throw new InvalidOperationException("Incomplete selection");
                return new {
                    id, ok = true, source = desktop ? "desktop" : "explorer", windowClass, program, folderPath = folder,
                    files, totalSelected = count, hasFoldersOnly = count > 0 && files.Count == 0,
                    rects = files.Count > 0 ? MutaboExplorerNative.GetSelectedRects(hwnd, pid) : new double[0],
                    cursor = new { x = point[0], y = point[1] }
                };
            }, () => { shell = null; });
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
                long expected = shortcutWindow;
                shortcutWindow = 0;
                if (expected == 0 || expected != MutaboExplorerNative.GetForegroundHwnd() ||
                    shortcutPid != MutaboExplorerNative.GetWindowPid(expected))
                    throw new InvalidOperationException("The foreground application changed");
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
