param([int]$RootId, [int]$DurationMs, [string]$Track = '')
$ErrorActionPreference = 'Stop'
# Resolve only the process tree of the app started for this scenario.
$processes = Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId
$ids = @($RootId)
do {
    $more = @($processes | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object ProcessId)
    $ids += $more
} while ($more.Count)
$tree = @($processes | Where-Object { $_.ProcessId -in $ids })
$web = @($tree | Where-Object Name -eq 'msedgewebview2.exe' | ForEach-Object ProcessId)
# Count only the three process types created for each synthetic PTY.
$children = @($tree | Where-Object { $_.Name -in 'node.exe','cmd.exe','conhost.exe' } | ForEach-Object ProcessId)
function Measure-Group([int[]]$Members) {
    if (!$Members.Count) { return @(0, 0) }
    $cpu = 0.0
    $bytes = 0.0
    foreach ($process in (Get-Process -Id $Members)) {
        $cpu += $process.TotalProcessorTime.TotalMilliseconds
        $bytes += $process.PrivateMemorySize64
    }
    @($cpu, [math]::Round($bytes / 1MB, 2))
}
$tracked = if ($Track) { @($Track.Split(',') | ForEach-Object { [int]$_ }) } else { @() }
$clock = [Diagnostics.Stopwatch]::StartNew()
$samples = @()
while ($clock.ElapsedMilliseconds -lt $DurationMs) {
    if ($Track) {
        # Some PTYs have already lost their parent. Check their original PIDs too.
        $children = @(Get-Process -Id $tracked -ErrorAction SilentlyContinue |
            Where-Object { $_.ProcessName -in 'node','cmd','conhost' } | ForEach-Object Id)
    }
    $samples += @{ childCount = $children.Count; ms = $clock.ElapsedMilliseconds; app = Measure-Group @($RootId); web = Measure-Group $web; children = Measure-Group $children }
    Start-Sleep -Milliseconds 1000
}
@{ childIds = $children; samples = $samples; processes = @($tree | ForEach-Object Name) } | ConvertTo-Json -Depth 5 -Compress
