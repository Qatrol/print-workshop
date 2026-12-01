# RAW print relay: TCP 9100 -> Windows spooler (WritePrinter, datatype RAW).
# Run it on the machine where the printer is installed over USB.
# Scheduled Task advice: SYSTEM, trigger AtStartup, restart on failure.
param(
    [string]$PrinterName = 'HP LaserJet P2015',
    [int]$Port = 9100,
    [string]$LogFile = 'C:\ProgramData\PrintRelay\relay.log'
)

$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force (Split-Path -Parent $LogFile) | Out-Null

try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawRelay {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOC_INFO_1 { public string pDocName; public string pOutputFile; public string pDatatype; }
  [DllImport("winspool.drv", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool OpenPrinter(string src, out IntPtr h, IntPtr pd);
  [DllImport("winspool.drv", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr h, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOC_INFO_1 di);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, byte[] data, int len, out int written);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);

  public static string Send(string printerName, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printerName, out h, IntPtr.Zero)) return "ERR OpenPrinter=" + Marshal.GetLastWin32Error();
    var di = new DOC_INFO_1(); di.pDocName = "RAW relay"; di.pOutputFile = null; di.pDatatype = "RAW";
    if (!StartDocPrinter(h, 1, di)) { int e = Marshal.GetLastWin32Error(); ClosePrinter(h); return "ERR StartDoc=" + e; }
    if (!StartPagePrinter(h)) { int e = Marshal.GetLastWin32Error(); EndDocPrinter(h); ClosePrinter(h); return "ERR StartPage=" + e; }
    int offset = 0; bool ok = true;
    while (offset < data.Length) {
      int chunk = Math.Min(65536, data.Length - offset);
      byte[] part = new byte[chunk];
      Array.Copy(data, offset, part, 0, chunk);
      int w;
      if (!WritePrinter(h, part, chunk, out w) || w != chunk) { ok = false; break; }
      offset += chunk;
    }
    EndPagePrinter(h); EndDocPrinter(h); ClosePrinter(h);
    return ok ? ("OK " + offset) : ("ERR Write=" + Marshal.GetLastWin32Error());
  }
}
"@
} catch {
    Add-Content -Path $LogFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' FATAL Add-Type: ' + $_.Exception.Message) -ErrorAction SilentlyContinue
    exit 1
}

function Log($msg) {
    $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $msg
    Add-Content -Path $LogFile -Value $line -ErrorAction SilentlyContinue
}

Log "relay starting on port $Port for printer '$PrinterName'"
$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $Port)
try { $listener.Start() } catch { Log "ERR listen: $($_.Exception.Message)"; exit 1 }

while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
        $client.ReceiveTimeout = 60000
        $stream = $client.GetStream()
        $ms = New-Object System.IO.MemoryStream
        $buf = New-Object byte[] 65536
        while ($true) {
            $n = $stream.Read($buf, 0, $buf.Length)
            if ($n -le 0) { break }
            $ms.Write($buf, 0, $n)
        }
        $data = $ms.ToArray()
        $from = $client.Client.RemoteEndPoint.ToString()
        if ($data.Length -gt 0) {
            $res = [RawRelay]::Send($PrinterName, $data)
            Log "job from $from bytes=$($data.Length) -> $res"
        } else {
            Log "empty connection from $from"
        }
    } catch {
        Log "ERR session: $($_.Exception.Message)"
    } finally {
        $client.Close()
    }
}
