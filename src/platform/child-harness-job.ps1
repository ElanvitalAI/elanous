# The supervisor owns the only job handle. OS handle closure on exit/abort kills
# every descendant, including descendants whose immediate parent already exited.
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class CapsuleJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long PerProcessTime, PerJobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Io {
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
  }
  [StructLayout(LayoutKind.Sequential)] struct Extended {
    public Basic Basic;
    public Io Io;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Extended info, uint size);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr handle;
  public static void Enter() {
    handle = CreateJobObjectW(IntPtr.Zero, null);
    if (handle == IntPtr.Zero) throw new Win32Exception();
    var info = new Extended();
    info.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (Win32 ABI)
    if (!SetInformationJobObject(handle, 9, ref info, (uint)Marshal.SizeOf<Extended>()) ||
        !AssignProcessToJobObject(handle, GetCurrentProcess())) {
      int error = Marshal.GetLastWin32Error();
      CloseHandle(handle);
      throw new Win32Exception(error);
    }
    // Do not close the handle here: this process is itself a member of the job.
    // Process exit closes it after preserving the harness exit code.
  }
}
'@
  [CapsuleJob]::Enter()
  # The driver writes UTF-8; [Console]::In would decode it with the PC's console code page (949 on Korean Windows).
  $request = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.UTF8Encoding]::new($false)).ReadToEnd() | ConvertFrom-Json
  $info = [System.Diagnostics.ProcessStartInfo]::new()
  $info.FileName = $request.argv[0]
  $info.WorkingDirectory = $request.cwd
  $info.UseShellExecute = $false
  foreach ($arg in $request.argv | Select-Object -Skip 1) { $info.ArgumentList.Add([string]$arg) }
  $child = [System.Diagnostics.Process]::Start($info)
  $child.WaitForExit()
  exit $child.ExitCode
} catch {
  $message = [Text.Encoding]::UTF8.GetBytes("child-harness Windows Job failed: " + $_.Exception.Message + "`n")
  [Console]::OpenStandardError().Write($message, 0, $message.Length)
  exit 1
}
