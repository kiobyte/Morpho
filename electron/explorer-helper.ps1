$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes

$csharpSource = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

public static class MorphoExplorerNative {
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
        } catch {}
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
        IntPtr fallback = IntPtr.Zero;
        while ((child = FindWindowEx(fg, child, "ShellTabWindowClass", null)) != IntPtr.Zero) {
            if (fallback == IntPtr.Zero) fallback = child;
            if (IsWindowVisible(child)) return child.ToInt64();
        }
        return fallback.ToInt64();
    }

    public static long GetShellBrowserHwnd(object shellWindow) {
        try {
            var sp = shellWindow as IServiceProviderCom;
            if (sp == null) return 0;
            Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837"); // SID_STopLevelBrowser
            Guid iid = new Guid("000214E2-0000-0000-C000-000000000046"); // IID_IShellBrowser
            object sbObj;
            int hr = sp.QueryService(ref sid, ref iid, out sbObj);
            if (hr != 0 || sbObj == null) return 0;
            var sb = sbObj as IShellBrowserCom;
            if (sb == null) return 0;
            IntPtr tabHwnd;
            if (sb.GetWindow(out tabHwnd) == 0) return tabHwnd.ToInt64();
        } catch {}
        return 0;
    }

    public static int[] GetCursorXY() {
        POINT pt;
        if (GetCursorPos(out pt)) return new int[] { pt.X, pt.Y };
        return new int[] { 0, 0 };
    }

    public static double[] GetFocusedItemRect(uint fgPid) {
        try {
            var focused = AutomationElement.FocusedElement;
            if (focused == null) return null;
            var cur = focused.Current;
            if ((uint)cur.ProcessId != fgPid) return null;
            var ct = cur.ControlType;
            var r = cur.BoundingRectangle;

            if (ct == ControlType.ListItem || ct == ControlType.DataItem || ct == ControlType.TreeItem || ct == ControlType.Edit || ct == ControlType.Text || ct == ControlType.Custom) {
                if (!r.IsEmpty && r.Width > 12 && r.Height > 12 && r.Width < 2800 && r.Height < 380) {
                    return new double[] { r.Left, r.Top, r.Width, r.Height };
                }
            }
        } catch {}
        return null;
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
"@

Add-Type -TypeDefinition $csharpSource -ReferencedAssemblies WindowsBase, UIAutomationClient, UIAutomationTypes
[MorphoExplorerNative]::InitDpi()
$ErrorActionPreference = 'SilentlyContinue'

$shellApp = $null
try { $shellApp = New-Object -ComObject Shell.Application } catch {}

function ConvertTo-JsonLine($obj) {
    return ($obj | ConvertTo-Json -Depth 6 -Compress)
}

function Inspect-Selection {
    $fgHwnd = [MorphoExplorerNative]::GetForegroundHwnd()
    $fgClass = [MorphoExplorerNative]::GetWindowClass($fgHwnd)
    $fgPid = [MorphoExplorerNative]::GetWindowPid($fgHwnd)
    $cursorArr = [MorphoExplorerNative]::GetCursorXY()
    $cursorObj = @{ x = [int]$cursorArr[0]; y = [int]$cursorArr[1] }

    $source = 'none'
    $folderPath = ''
    $files = New-Object System.Collections.Generic.List[string]
    $totalSelected = 0
    $hasFoldersOnly = $false

    try {
        if ($fgClass -eq 'CabinetWClass' -or $fgClass -eq 'ExploreWClass') {
            $source = 'explorer'
            $activeTabHwnd = [MorphoExplorerNative]::GetActiveExplorerTabHwnd($fgHwnd)
            $matchedWin = $null
            $fallbackWin = $null

            foreach ($win in $shellApp.Windows()) {
                try {
                    if ([int64]$win.HWND -eq $fgHwnd) {
                        if ($null -eq $fallbackWin) { $fallbackWin = $win }
                        if ($activeTabHwnd -ne 0) {
                            $tabHwnd = [MorphoExplorerNative]::GetShellBrowserHwnd($win)
                            if ($tabHwnd -eq $activeTabHwnd) {
                                $matchedWin = $win
                                break
                            }
                        } else {
                            $matchedWin = $win
                            break
                        }
                    }
                } catch {}
            }

            if ($null -eq $matchedWin) { $matchedWin = $fallbackWin }

            if ($null -ne $matchedWin -and $null -ne $matchedWin.Document) {
                try { $folderPath = [string]$matchedWin.Document.Folder.Self.Path } catch {}
                try {
                    $sel = $matchedWin.Document.SelectedItems()
                    if ($null -ne $sel) {
                        $totalSelected = [int]$sel.Count
                        foreach ($item in $sel) {
                            $p = [string]$item.Path
                            if ($p -and [System.IO.File]::Exists($p)) {
                                $files.Add($p)
                            }
                        }
                    }
                } catch {}
            }
        } elseif ($fgClass -eq 'Progman' -or $fgClass -eq 'WorkerW') {
            $source = 'desktop'
            $folderPath = [Environment]::GetFolderPath('Desktop')
            try {
                $hwndRef = 0
                $deskWin = $shellApp.Windows().FindWindowSW(0, 0, 8, [ref]$hwndRef, 1)
                if ($null -ne $deskWin -and $null -ne $deskWin.Document) {
                    $sel = $deskWin.Document.SelectedItems()
                    if ($null -ne $sel) {
                        $totalSelected = [int]$sel.Count
                        foreach ($item in $sel) {
                            $p = [string]$item.Path
                            if ($p -and [System.IO.File]::Exists($p)) {
                                $files.Add($p)
                            }
                        }
                    }
                }
            } catch {}
        }
    } catch {}

    if ($totalSelected -gt 0 -and $files.Count -eq 0) {
        $hasFoldersOnly = $true
    }

    $anchorObj = $null
    if ($source -eq 'explorer' -or $source -eq 'desktop') {
        $rect = [MorphoExplorerNative]::GetFocusedItemRect($fgPid)
        if ($null -ne $rect -and $rect.Length -eq 4) {
            $anchorObj = @{
                left   = [double]$rect[0]
                top    = [double]$rect[1]
                width  = [double]$rect[2]
                height = [double]$rect[3]
                source = 'uia'
            }
        }
    }

    return @{
        ok             = $true
        source         = $source
        windowClass    = $fgClass
        folderPath     = $folderPath
        files          = @($files)
        totalSelected  = $totalSelected
        hasFoldersOnly = $hasFoldersOnly
        anchor         = $anchorObj
        cursor         = $cursorObj
    }
}

# Signal ready to Electron parent
[Console]::Out.WriteLine((ConvertTo-JsonLine @{ ready = $true }))
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $trimmed = $line.Trim()
    if (-not $trimmed) { continue }

    try {
        $req = $trimmed | ConvertFrom-Json
        $reqId = $req.id
        $cmd = [string]$req.cmd

        if ($cmd -eq 'inspect') {
            $res = Inspect-Selection
            $res.id = $reqId
            [Console]::Out.WriteLine((ConvertTo-JsonLine $res))
            [Console]::Out.Flush()
        } elseif ($cmd -eq 'keys-state') {
            $vkList = @()
            if ($null -ne $req.vkeys) {
                foreach ($v in $req.vkeys) { $vkList += [int]$v }
            }
            $down = [MorphoExplorerNative]::GetDownVKeys([int[]]$vkList)
            $res = @{
                id       = $reqId
                ok       = $true
                down     = @($down)
                anyDown  = ($down.Length -gt 0)
                allDown  = ($vkList.Length -gt 0 -and $down.Length -eq $vkList.Length)
            }
            [Console]::Out.WriteLine((ConvertTo-JsonLine $res))
            [Console]::Out.Flush()
        } elseif ($cmd -eq 'ping') {
            [Console]::Out.WriteLine((ConvertTo-JsonLine @{ id = $reqId; ok = $true; pong = $true }))
            [Console]::Out.Flush()
        } elseif ($cmd -eq 'exit') {
            break
        } else {
            [Console]::Out.WriteLine((ConvertTo-JsonLine @{ id = $reqId; ok = $false; error = "Unknown cmd: $cmd" }))
            [Console]::Out.Flush()
        }
    } catch {
        [Console]::Out.WriteLine((ConvertTo-JsonLine @{ ok = $false; error = $_.Exception.Message }))
        [Console]::Out.Flush()
    }
}
