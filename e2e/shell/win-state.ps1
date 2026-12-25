# e2e/shell/win-state.ps1 — Win32-помощник стендов ОКНА браузера (duopulse-333):
# состояние главного окна по hwnd, свернуть/развернуть/спрятать, «чужое окно на
# переднем плане» (форма PowerShell с циклом сообщений — stand its kill'ает).
# Вывод — только цифры/JSON: кириллица через канал вывода PowerShell не доходит
# (грабля dp242-menu.ps1). Пример:
#   powershell -NoProfile -ExecutionPolicy Bypass -File win-state.ps1 -Cmd find -ProcId 1234 -Title DuoPulse
#   ... -Cmd state -Hwnd 65552   → {"hwnd":..,"iconic":0,"visible":1,"zoomed":0,"fg":1,"fgHwnd":..,"rect":[l,t,r,b]}
#   ... -Cmd min|max|restore|hide -Hwnd 65552
#   ... -Cmd form -Title duopulse-333-bg   (не возвращается — цикл сообщений)
# Find: окно верхнего уровня процесса (ProcId 0 — любой процесс) без владельца,
# заголовок начинается с Title; свернутое находится, спрятанное — нет (IsWindow-
# Visible фильтра нет: EnumWindows отдаёт и скрытые) — hwnd найденного окна
# живёт столько же, сколько окно, стенд пользуется им и после hide.
param(
  [Parameter(Mandatory = $true)][string]$Cmd,
  [uint32]$ProcId = 0,
  [long]$Hwnd = 0,
  [string]$Title = ''
)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DpWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);

  static IntPtr Top(uint pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if ((pid != 0 && p != pid) || GetWindow(h, 4) != IntPtr.Zero) return true; // 4 = GW_OWNER
      StringBuilder sb = new StringBuilder(256); GetWindowText(h, sb, 256);
      if (sb.Length == 0 || !sb.ToString().StartsWith(title)) return true;
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static long Find(uint pid, string title) { return Top(pid, title).ToInt64(); }
  public static string State(long h) {
    IntPtr w = new IntPtr(h);
    RECT r; GetWindowRect(w, out r);
    return String.Format("{{\"hwnd\":{0},\"iconic\":{1},\"visible\":{2},\"zoomed\":{3},\"fg\":{4},\"fgHwnd\":{5},\"rect\":[{6},{7},{8},{9}]}}",
      h, IsIconic(w) ? 1 : 0, IsWindowVisible(w) ? 1 : 0, IsZoomed(w) ? 1 : 0,
      GetForegroundWindow() == w ? 1 : 0, GetForegroundWindow().ToInt64(), r.L, r.T, r.R, r.B);
  }
  public static void Show(long h, int cmd) { ShowWindowAsync(new IntPtr(h), cmd); }
  // как кнопка «свернуть» в заголовке: WM_SYSCOMMAND + SC_MINIMIZE
  public static void Minimize(long h) { PostMessage(new IntPtr(h), 0x0112, new IntPtr(0xF020), IntPtr.Zero); }
}
'@

switch ($Cmd) {
  'find'    { [DpWin]::Find($ProcId, $Title) }
  'state'   { [DpWin]::State($Hwnd) }
  'min'     { [DpWin]::Minimize($Hwnd) }
  'max'     { [DpWin]::Show($Hwnd, 3) }      # SW_MAXIMIZE
  'restore' { [DpWin]::Show($Hwnd, 9) }      # SW_RESTORE
  'hide'    { [DpWin]::Show($Hwnd, 0) }      # SW_HIDE
  'form' {
    Add-Type -AssemblyName System.Windows.Forms
    $f = New-Object System.Windows.Forms.Form
    $f.Text = $Title; $f.Width = 300; $f.Height = 180; $f.StartPosition = 'CenterScreen'
    $f.Show()
    # на передний план из фонового процесса — Alt-трюк (как force_window_active у tao)
    [DpWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [DpWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][DpWin]::SetForegroundWindow($f.Handle)
    [System.Windows.Forms.Application]::Run()
  }
}
