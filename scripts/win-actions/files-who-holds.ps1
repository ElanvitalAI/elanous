$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  if (-not $request -or $request.path -isnot [string] -or [string]::IsNullOrWhiteSpace($request.path)) { throw 'Provide a file path.' }
  $item = Get-Item -LiteralPath $request.path -Force
  if ($item.PSIsContainer) { throw 'Folder inspection is not available yet.' }
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class FileHolders {
  [StructLayout(LayoutKind.Sequential)] struct UniqueProcess { public int pid; public System.Runtime.InteropServices.ComTypes.FILETIME start; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct ProcessInfo {
    public UniqueProcess process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string service;
    public int type; public uint status; public uint session; [MarshalAs(UnmanagedType.Bool)] public bool restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, System.Text.StringBuilder key);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint count, string[] files, uint apps, IntPtr processes, uint services, IntPtr serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] processes, ref uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  public sealed class Holder { public string name; public string title; public DateTime since; public string type; }
  static void Check(int code) { if (code != 0) throw new Win32Exception(code); }
  public static Holder[] Find(string path) {
    uint session; Check(RmStartSession(out session, 0, new System.Text.StringBuilder(33)));
    try {
      Check(RmRegisterResources(session, 1, new string[] { path }, 0, IntPtr.Zero, 0, IntPtr.Zero));
      uint needed, count = 0, reasons = 0;
      int code = RmGetList(session, out needed, ref count, null, ref reasons);
      if (code == 0) return new Holder[0];
      if (code != 234) Check(code);
      {
        count = needed; var rows = new ProcessInfo[count];
        code = RmGetList(session, out needed, ref count, rows, ref reasons);
        Check(code);
        var holders = new List<Holder>();
        for (int i = 0; i < count; i++) {
          var row = rows[i];
          long ticks = ((long)(uint)row.process.start.dwHighDateTime << 32) | (uint)row.process.start.dwLowDateTime;
          var since = DateTime.FromFileTimeUtc(ticks).ToLocalTime();
          string title = null;
          try { using (var p = System.Diagnostics.Process.GetProcessById(row.process.pid)) { if (Math.Abs((p.StartTime - since).TotalSeconds) < 1) title = p.MainWindowTitle; } } catch (Exception) { }
          holders.Add(new Holder { name = row.name, title = String.IsNullOrEmpty(title) ? null : title, since = since, type = row.type == 3 ? "service" : "program" });
        }
        return holders.ToArray();
      }
    } finally { RmEndSession(session); }
  }
}
'@
  $holders = @([FileHolders]::Find($item.FullName))
  $message = if ($holders.Count) { "$($holders[0].name) holds it, since $($holders[0].since.ToString('HH:mm'))" } else { 'No local program was found. Check read-only status and your access rights.' }
  $result = @{ holders = $holders; message = $message; readOnly = [bool]($item.Attributes -band [IO.FileAttributes]::ReadOnly) }
  if ($item.FullName.StartsWith('\\')) {
    $result.remotePossible = $true
    $result.message += ' The holder may be on another computer.'
    if ($item.Name -match '\.(xlsx|xlsm|xls)$' -and -not $item.Name.StartsWith('~$')) {
      $ownerPath = $item.FullName.Substring(0, $item.FullName.Length - $item.Name.Length) + '~$' + $item.Name
      if (Test-Path -LiteralPath $ownerPath) {
        $bytes = @(Get-Content -LiteralPath $ownerPath -AsByteStream -TotalCount 256)
        if ($bytes.Count -lt 2 -or $bytes[0] -eq 0 -or $bytes[0] -ge $bytes.Count) { throw 'The workbook owner file is invalid.' }
        $owner = [Text.Encoding]::Default.GetString([byte[]]$bytes[1..$bytes[0]]).Trim()
        if (-not $owner) { throw 'The workbook owner file is empty.' }
        $result.owner = $owner
        $result.message += " Owner file: $owner."
      }
    }
  }
  @{ ok = $true; result = $result } | ConvertTo-Json -Depth 8 -Compress
} catch {
  @{ ok = $false; error = @{ code = 'who-holds-failed'; message = $_.Exception.Message } } | ConvertTo-Json -Depth 8 -Compress
}
