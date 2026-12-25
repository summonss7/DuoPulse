param([int]$ProcId, [string]$Mode, [string]$Keys)
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class M32 {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  // duopulse-331: W-функции обязаны зваться с CharSet.Unicode - иначе StringBuilder
  // маршалится как ANSI и читается младший байт UTF-16 каждого символа
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetMenuItemCount(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetMenuStringW(IntPtr h, uint item, StringBuilder sb, int max, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetSubMenu(IntPtr h, int pos);
  [DllImport("user32.dll")] public static extern uint GetMenuState(IntPtr h, uint item, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
}
"@
$sb = New-Object System.Text.StringBuilder(256)
$found = New-Object System.Collections.ArrayList
$cb = {
  param($h, $lp)
  $pid2 = 0
  [M32]::GetWindowThreadProcessId($h, [ref]$pid2) | Out-Null
  if ($pid2 -eq $ProcId) {
    $sb.Clear() | Out-Null
    [M32]::GetClassNameW($h, $sb, 256) | Out-Null
    if ($sb.ToString() -eq "#32768") { [void]$found.Add($h) }
  }
  return $true
}
[M32]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if ($Mode -eq "items") {
  foreach ($m in $found) {
    $hm = [M32]::GetMenu($m)
    if ($hm -eq [IntPtr]::Zero) { $hm = [M32]::SendMessageW($m, 0x01E1, [IntPtr]::Zero, [IntPtr]::Zero) }
    $cnt = [M32]::GetMenuItemCount($hm)
    Write-Output ("MENU hwnd=" + $m + " hmenu=" + $hm + " items=" + $cnt)
    for ($i = 0; $i -lt $cnt; $i++) {
      $s = New-Object System.Text.StringBuilder(256)
      [M32]::GetMenuStringW($hm, [uint32]$i, $s, 256, 0x400) | Out-Null
      Write-Output ("ITEM: [" + $s.ToString() + "]")
    }
  }
  if ($found.Count -eq 0) { Write-Output "NO-MENU-WINDOW" }
} elseif ($Mode -eq "tree") {
  # duopulse-331: items with check marks and submenus (one level down):
  # MF_BYPOSITION = 0x400, MF_CHECKED = 0x8
  foreach ($m in $found) {
    $hm = [M32]::GetMenu($m)
    if ($hm -eq [IntPtr]::Zero) { $hm = [M32]::SendMessageW($m, 0x01E1, [IntPtr]::Zero, [IntPtr]::Zero) }
    $cnt = [M32]::GetMenuItemCount($hm)
    Write-Output ("MENU hwnd=" + $m + " items=" + $cnt)
    for ($i = 0; $i -lt $cnt; $i++) {
      $s = New-Object System.Text.StringBuilder(256)
      [M32]::GetMenuStringW($hm, [uint32]$i, $s, 256, 0x400) | Out-Null
      $st = [M32]::GetMenuState($hm, [uint32]$i, 0x400)
      $sub = [M32]::GetSubMenu($hm, $i)
      $checked = (($st -band 0x8) -ne 0)
      # text as UTF-16 code points: Cyrillic does not survive the PowerShell
      # output pipe (encoding varies), codes are always ASCII
      $cp = (($s.ToString().ToCharArray() | ForEach-Object { [int]$_ }) -join ",")
      Write-Output ("ITEM: cp=" + $cp + " checked=" + $checked + " sub=" + ($sub -ne [IntPtr]::Zero))
      if ($sub -ne [IntPtr]::Zero) {
        $sc = [M32]::GetMenuItemCount($sub)
        for ($j = 0; $j -lt $sc; $j++) {
          $t = New-Object System.Text.StringBuilder(256)
          [M32]::GetMenuStringW($sub, [uint32]$j, $t, 256, 0x400) | Out-Null
          $st2 = [M32]::GetMenuState($sub, [uint32]$j, 0x400)
          $cp2 = (($t.ToString().ToCharArray() | ForEach-Object { [int]$_ }) -join ",")
          Write-Output ("  SUBITEM: cp=" + $cp2 + " checked=" + (($st2 -band 0x8) -ne 0))
        }
      }
    }
  }
  if ($found.Count -eq 0) { Write-Output "NO-MENU-WINDOW" }
} elseif ($Mode -eq "keys") {
  # duopulse-331: pick an item with REAL keystrokes of the menu window
  # (PostMessage WM_KEYDOWN/KEYUP into its queue - same transport as "close")
  $map = @{ DOWN = 0x28; UP = 0x26; LEFT = 0x25; RIGHT = 0x27; RETURN = 0x0D; ESC = 0x1B }
  foreach ($m in $found) {
    foreach ($k in ($Keys -split ",")) {
      $vk = $map[$k.Trim()]
      if (-not $vk) { continue }
      [M32]::PostMessageW($m, 0x0100, [IntPtr]$vk, [IntPtr]::Zero) | Out-Null
      [M32]::PostMessageW($m, 0x0101, [IntPtr]$vk, [IntPtr]::Zero) | Out-Null
      Start-Sleep -Milliseconds 90
    }
  }
  Write-Output ("posted-keys: " + $Keys + " to " + $found.Count)
} elseif ($Mode -eq "close") {
  foreach ($m in $found) {
    [M32]::PostMessageW($m, 0x0100, [IntPtr]27, [IntPtr]::Zero) | Out-Null
    [M32]::PostMessageW($m, 0x0101, [IntPtr]27, [IntPtr]::Zero) | Out-Null
  }
  Write-Output ("posted-esc: " + $found.Count)
}
