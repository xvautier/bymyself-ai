#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$InputDirectory,
    [string]$OutputDirectory,
    [switch]$Verify
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Check each ancestor before traversing it. Reject placeholders, redirected folders,
# environment substitution in the .wsb and short names that hide overlapping mappings.
function Resolve-BymyselfLocalPath {
    param([string]$Value, [switch]$Directory, [switch]$NewFile)
    if ($Value -notmatch '^[a-z]:\\' -or $Value -match '[/%~\x00-\x1f]' -or $Value.Substring(2).Contains(':')) {
        throw 'Use an absolute path on a local fixed drive.'
    }
    $path = $Value.TrimEnd('\')
    if ($path.Length -le 3 -or [IO.Path]::GetFullPath($path) -ne $path) {
        throw 'Use a canonical path below the drive root.'
    }
    $current = [IO.Path]::GetPathRoot($path)
    if ([IO.DriveInfo]::new($current).DriveType -ne [IO.DriveType]::Fixed) {
        throw 'Network, mapped and removable drives are not supported.'
    }
    foreach ($part in $path.Substring(3).Split('\')) {
        if (!$part -or $part -match '[. ]$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)' -or
            $part -match '^(?:OneDrive(?: - .*)?|Dropbox(?: \(.*\))?|Google Drive|iCloudDrive|iCloud Drive|CloudStorage)$') {
            throw 'Choose a dedicated local folder outside cloud storage.'
        }
        $current = [IO.Path]::Combine($current, $part)
        if ($NewFile -and $current -eq $path) {
            if ([IO.File]::Exists($path) -or [IO.Directory]::Exists($path)) { throw 'Choose a new receipt path.' }
            return $path
        }
        $attributes = [IO.File]::GetAttributes($current)
        # REPARSE_POINT, OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS.
        if (([int]$attributes -band 0x441400) -ne 0) { throw 'Links, junctions and offline files are not supported.' }
    }
    $isFolder = ($attributes -band [IO.FileAttributes]::Directory) -ne 0
    if ($isFolder -ne [bool]$Directory) { throw 'Expected a different local file or folder type.' }
    return $path
}

function Assert-BymyselfLocalTree {
    param([string]$Root)
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push((Resolve-BymyselfLocalPath $Root -Directory))
    while ($pending.Count) {
        foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($pending.Pop())) {
            $attributes = [IO.File]::GetAttributes($entry)
            if (([int]$attributes -band 0x441400) -ne 0) { throw 'A mapped folder contains a link or cloud placeholder.' }
            if ($attributes -band [IO.FileAttributes]::Directory) { $pending.Push($entry) }
        }
    }
}

# The source verifier imports the same local-path checks before it reads any archive.
if ($MyInvocation.InvocationName -eq '.') { return }

if (![Environment]::Is64BitProcess -or $env:OS -ne 'Windows_NT') {
    throw 'Use 64-bit Windows PowerShell with Windows Sandbox already installed.'
}
$sandbox = [IO.Path]::Combine([Environment]::SystemDirectory, 'WindowsSandbox.exe')
if (![IO.File]::Exists($sandbox)) { throw 'Windows Sandbox is unavailable. The vault stays closed.' }
$runtime = Resolve-BymyselfLocalPath ([IO.Path]::Combine($PSScriptRoot, 'runtime')) -Directory
$imports = Resolve-BymyselfLocalPath $InputDirectory -Directory
$exports = Resolve-BymyselfLocalPath $OutputDirectory -Directory
if ([IO.Path]::GetFileName($imports) -ne 'Input' -or [IO.Path]::GetFileName($exports) -ne 'Output') {
    throw 'Choose dedicated folders named Input and Output. Only place approved import files in Input.'
}
$folders = @($runtime, $imports, $exports)
foreach ($folder in $folders) {
    foreach ($other in $folders) {
        if ($folder.StartsWith($other + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Mappings must not overlap.' }
    }
    foreach ($systemFolder in @([Environment]::GetFolderPath('UserProfile'), $env:PUBLIC, $env:SystemRoot)) {
        if ($folder -match '^[a-z]:\\Users\\[^\\]+$' -or
            ($systemFolder -and ($systemFolder + '\').StartsWith($folder + '\', [StringComparison]::OrdinalIgnoreCase))) {
            throw 'A whole Windows profile or system directory cannot be mapped.'
        }
    }
}
if ([IO.Directory]::GetFileSystemEntries($exports).Length -ne 0) { throw 'Output must be empty for each session.' }
Assert-BymyselfLocalTree $runtime
Assert-BymyselfLocalTree $imports
foreach ($file in @('windows-guest.ps1', 'bymyself-runtime.exe', 'resources\app\main.cjs', 'resources\app\offline-boundary.cjs')) {
    if (![IO.File]::Exists([IO.Path]::Combine($runtime, $file))) { throw 'Incomplete Windows package.' }
}
if ($Verify -and ![IO.File]::Exists([IO.Path]::Combine($imports, 'model.gguf'))) {
    throw 'Verification requires local Input\model.gguf.'
}

[xml]$configuration = @'
<Configuration>
  <Networking>Disable</Networking>
  <vGPU>Disable</vGPU>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <PrinterRedirection>Disable</PrinterRedirection>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <ProtectedClient>Enable</ProtectedClient>
  <MemoryInMB>8192</MemoryInMB>
  <MappedFolders>
    <MappedFolder><HostFolder>runtime</HostFolder><SandboxFolder>C:\Bymyself\App</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>input</HostFolder><SandboxFolder>C:\Bymyself\Input</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>output</HostFolder><SandboxFolder>C:\Bymyself\Output</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -File C:\Bymyself\App\windows-guest.ps1</Command>
  </LogonCommand>
</Configuration>
'@
$maps = $configuration.Configuration.MappedFolders.MappedFolder
for ($i = 0; $i -lt $folders.Count; $i++) { $maps[$i].HostFolder = $folders[$i] }
if ($Verify) { $configuration.Configuration.LogonCommand.Command += ' -Verify' }

# Keep the temporary configuration out of all shared folders. Never execute the
# packaged app on the host in the normal launcher.
$wsb = [IO.Path]::Combine($PSScriptRoot, ('session-' + [guid]::NewGuid().ToString('N') + '.wsb'))
$stream = [IO.File]::Open($wsb, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    try { $configuration.Save($stream) } finally { $stream.Dispose() }
    Write-Host 'Starting Windows Sandbox. Save files in C:\Bymyself\Output before closing the sandbox.'
    $client = Start-Process -FilePath $sandbox -ArgumentList ('"' + $wsb + '"') -PassThru
    if ($Verify) {
        $deadline = [DateTime]::UtcNow.AddMinutes(15)
        $report = [IO.Path]::Combine($exports, 'sandbox.json')
        while (![IO.File]::Exists($report)) {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Windows Sandbox verification timed out. Close the guest and check its script policy.' }
            if ($client.HasExited -and $client.ExitCode -ne 0) { throw 'Windows Sandbox could not start.' }
            Start-Sleep -Seconds 1
        }
        Assert-BymyselfLocalTree $exports
        $receipt = [IO.File]::ReadAllText($report) | ConvertFrom-Json
        if ($receipt.windowsSandboxVerified -isnot [bool] -or !$receipt.windowsSandboxVerified -or
            $receipt.offlineFilterVerified -isnot [bool] -or !$receipt.offlineFilterVerified -or
            ![IO.File]::Exists([IO.Path]::Combine($exports, 'verification.json'))) {
            throw 'Sandbox verification failed. Close the guest and inspect the failure.'
        }
        Write-Host 'Guest verification finished. Close Windows Sandbox to discard its temporary state.'
    } else {
        $client.WaitForExit()
        if ($client.ExitCode -ne 0) { throw 'Windows Sandbox did not exit normally.' }
    }
} finally {
    [IO.File]::Delete($wsb)
}
