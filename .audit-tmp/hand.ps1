# Reads one command per line: real keys, mouse, selection in Explorer, screenshots.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Hand {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[Hand]::SetProcessDPIAware() | Out-Null
$shell = New-Object -ComObject Shell.Application
function Win { foreach ($w in $shell.Windows()) { try { if ($w.Document.Folder.Self.Path -eq $env:WHEEL_DIR) { return $w } } catch {} } }
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush() }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $a = $line.Trim() -split '\|'
  try {
    $r = 'ok'
    switch ($a[0]) {
      'down'  { [Hand]::keybd_event([byte][int]$a[1], 0, 0, [UIntPtr]::Zero) }
      'up'    { [Hand]::keybd_event([byte][int]$a[1], 0, 2, [UIntPtr]::Zero) }
      'move'  { [Hand]::SetCursorPos([int]$a[1] - 5, [int]$a[2]) | Out-Null; [Hand]::mouse_event(1, 5, 0, 0, [UIntPtr]::Zero) }
      'click' { [Hand]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [Hand]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
      'front' { $w = Win; if (-not $w) { $r = 'no window' } else { $h = [IntPtr][int64]$w.HWND; [Hand]::ShowWindow($h, 9) | Out-Null; [Hand]::MoveWindow($h, [int]$a[1], [int]$a[2], [int]$a[3], [int]$a[4], $true) | Out-Null; [Hand]::keybd_event(18,0,0,[UIntPtr]::Zero); [Hand]::SetForegroundWindow($h) | Out-Null; [Hand]::keybd_event(18,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 150; $s = New-Object Text.StringBuilder 200; [Hand]::GetClassName([Hand]::GetForegroundWindow(), $s, 200) | Out-Null; $r = $s.ToString() } }
      'view'  { $d = (Win).Document; $d.CurrentViewMode = [int]$a[1]; if ($a[2]) { $d.IconSize = [int]$a[2] } }
      'group' { (Win).Document.GroupBy = $a[1] }
      'select' { $d = (Win).Document; $first = $true; foreach ($n in $a[1] -split ',') { $i = $d.Folder.ParseName($n); $d.SelectItem($i, $(if ($first) { 1 + 4 + 8 + 16 } else { 1 })); $first = $false } ; $r = $d.SelectedItems().Count }
      'fg'    { $s = New-Object Text.StringBuilder 200; [Hand]::GetClassName([Hand]::GetForegroundWindow(), $s, 200) | Out-Null; $r = $s.ToString() }
      'shot'  { $b = [Windows.Forms.SystemInformation]::VirtualScreen; $m = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $m.Save($a[1]); $r = "$($b.Width)x$($b.Height)" }
    }
    Say @{ r = $r }
  } catch { Say @{ e = "$_" } }
}
