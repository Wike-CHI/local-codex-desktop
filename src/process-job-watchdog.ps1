param([Parameter(Mandatory=$true)][int]$OwnerPid,[Parameter(Mandatory=$true)][string]$Nonce)
$ErrorActionPreference = 'Stop'
try {
  $self = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$OwnerPid"
  if (!$self -or !$owner -or $self.ParentProcessId -ne $OwnerPid -or $owner.CreationDate -gt $self.CreationDate) { throw 'owner identity mismatch' }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AgentJob {
 [StructLayout(LayoutKind.Sequential)] struct Basic {
  public long PerProcessUserTimeLimit,PerJobUserTimeLimit;
  public uint LimitFlags;
  public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize;
  public uint ActiveProcessLimit;
  public UIntPtr Affinity;
  public uint PriorityClass,SchedulingClass;
 }
 [StructLayout(LayoutKind.Sequential)] struct IoCounters {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {
  public Basic BasicLimitInformation;public IoCounters IoInfo;
  public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed;
 }
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a,string n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h,int c,IntPtr p,uint n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint a,bool i,int pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr p,out long creation,out long exit,out long kernel,out long user);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool CloseHandle(IntPtr h);
 public static IntPtr Job,Owner;
 public static void Attach(int pid,long expectedCreation){
  Job=CreateJobObject(IntPtr.Zero,null);if(Job==IntPtr.Zero)throw new System.ComponentModel.Win32Exception();
  var info=new Extended();info.BasicLimitInformation.LimitFlags=0x2000;
  int n=Marshal.SizeOf(typeof(Extended));IntPtr p=Marshal.AllocHGlobal(n);
  try {Marshal.StructureToPtr(info,p,false);if(!SetInformationJobObject(Job,9,p,(uint)n))throw new System.ComponentModel.Win32Exception();}
  finally {Marshal.FreeHGlobal(p);}
  Owner=OpenProcess(0x00100000|0x0100|0x0001|0x1000,false,pid);if(Owner==IntPtr.Zero)throw new System.ComponentModel.Win32Exception();
  long creation,exit,kernel,user;if(!GetProcessTimes(Owner,out creation,out exit,out kernel,out user))throw new System.ComponentModel.Win32Exception();
  if(Math.Abs(creation-expectedCreation)>10)throw new InvalidOperationException("owner process changed");
  if(WaitForSingleObject(Owner,0)!=258)throw new InvalidOperationException("owner process is no longer running");
  if(!AssignProcessToJobObject(Job,Owner))throw new System.ComponentModel.Win32Exception();
 }
}
'@
  [AgentJob]::Attach($OwnerPid,$owner.CreationDate.ToFileTimeUtc())
  [Console]::Out.WriteLine("READY $Nonce");[Console]::Out.Flush()
  $wait = [AgentJob]::WaitForSingleObject([AgentJob]::Owner, [uint32]::MaxValue)
  if ($wait -ne 0) { throw "owner wait failed ($wait)" }
} catch {
  [Console]::Error.WriteLine("process isolation unavailable: $($_.Exception.Message)")
  exit 1
} finally {
  if ([AgentJob]::Owner -ne [IntPtr]::Zero) { [void][AgentJob]::CloseHandle([AgentJob]::Owner) }
  if ([AgentJob]::Job -ne [IntPtr]::Zero) { [void][AgentJob]::CloseHandle([AgentJob]::Job) }
}
