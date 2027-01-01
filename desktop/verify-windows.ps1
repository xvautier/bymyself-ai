#requires -Version 5.1
# Run from reviewed source or the offline assembly kit, outside the candidate ZIP.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$Sha256,
    [Parameter(Mandatory)][string]$Model,
    [Parameter(Mandatory)][string]$Output
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitProcess -or
    ![IO.File]::Exists([IO.Path]::Combine([Environment]::SystemDirectory, 'WindowsSandbox.exe'))) {
    throw 'Use 64-bit Windows PowerShell on a machine with Windows Sandbox already installed.'
}
if ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this verification in a non-elevated user session.'
}
. "$PSScriptRoot\windows-sandbox.ps1"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-BymyselfDigest {
    param([IO.Stream]$Stream)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $Stream.Position = 0
        return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

function Expand-BymyselfCandidate {
    param([IO.Stream]$Stream)
    $Stream.Position = 0
    $zip = [IO.Compression.ZipArchive]::new($Stream, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        foreach ($entry in $zip.Entries) {
            $parts = $entry.FullName.Split('/')
            if ($parts.Length -lt 2 -or $parts[0] -cne 'bymyself.ai' -or
                (($entry.ExternalAttributes -shr 16) -band 0xf000) -ne 0x8000) {
                throw 'Unexpected Windows ZIP entry.'
            }
            foreach ($part in $parts) {
                if ($part -notmatch '^[a-z0-9_+.-]+$' -or $part -match '\.$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)') {
                    throw 'Unsafe path in candidate ZIP.'
                }
            }
            $target = [IO.Path]::Combine($stage, $entry.FullName.Replace('/', '\'))
            $parent = [IO.Path]::GetDirectoryName($target)
            [void][IO.Directory]::CreateDirectory($parent)
            while ($parent -ne $stage) {
                [void]$directories.Add($parent)
                $parent = [IO.Path]::GetDirectoryName($parent)
            }
            # Existing targets, including case-insensitive duplicates, must fail.
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
            $ownedFiles.Add($target)
        }
    } finally { $zip.Dispose() }
}

function Test-BymyselfFlag {
    param($Report, [string]$Key)
    if ($Report.$Key -isnot [bool] -or !$Report.$Key) { throw "Missing or failed check: $Key" }
}

$candidate = Resolve-BymyselfLocalPath $Archive
$weights = Resolve-BymyselfLocalPath $Model
$receipt = Resolve-BymyselfLocalPath $Output -NewFile
$local = Resolve-BymyselfLocalPath ([Environment]::GetFolderPath('LocalApplicationData')) -Directory
$stage = [IO.Path]::Combine($local, ('bymyself-qa-' + [guid]::NewGuid().ToString('N')))
$package = "$stage\bymyself.ai"
$runtime = "$package\runtime"
$imports = "$stage\Input"
$exports = "$stage\Output"
$ownedFiles = [Collections.Generic.List[string]]::new()
$directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
if ([IO.Directory]::Exists($stage)) { throw 'Staging directory already exists.' }
[void][IO.Directory]::CreateDirectory($stage)
try {
    foreach ($folder in @($imports, $exports)) {
        [void][IO.Directory]::CreateDirectory($folder)
        [void]$directories.Add($folder)
    }
    $stream = [IO.File]::OpenRead($candidate)
    try {
        $archiveDigest = Get-BymyselfDigest $stream
        if ($archiveDigest -ne $Sha256) { throw 'The candidate archive checksum differs from the reviewed SHA-256.' }
        Expand-BymyselfCandidate $stream
    } finally { $stream.Dispose() }

    foreach ($path in @("$package\windows-sandbox.ps1", "$runtime\windows-guest.ps1")) {
        $reviewed = [IO.Path]::Combine($PSScriptRoot, [IO.Path]::GetFileName($path))
        if ((Get-FileHash -LiteralPath $reviewed -Algorithm SHA256).Hash -ne
            (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash) { throw 'The candidate launcher differs from reviewed source.' }
    }
    $metadata = [IO.File]::ReadAllText("$runtime\resources\app\package.json") | ConvertFrom-Json
    if ($metadata.name -ne 'bymyself-ai' -or $metadata.main -ne 'main.cjs' -or !$metadata.version) {
        throw 'Unexpected application metadata.'
    }
    $stream = [IO.File]::OpenRead($weights)
    try {
        $header = [byte[]]::new(8)
        if ($stream.Length -le (850 * 1024 * 1024) -or $stream.Length -ge (1250 * 1024 * 1024) -or $stream.Read($header, 0, 8) -ne 8 -or
            [BitConverter]::ToString($header) -ne '47-47-55-46-03-00-00-00') { throw 'Expected local Qwen2.5 1.5B Instruct Q4_K_M GGUF v3 weights.' }
        $stream.Position = 0
        $copy = [IO.File]::Open("$imports\model.gguf", [IO.FileMode]::CreateNew)
        $ownedFiles.Add("$imports\model.gguf")
        try {
            $stream.CopyTo($copy)
            $modelDigest = Get-BymyselfDigest $copy
        } finally { $copy.Dispose() }
    } finally { $stream.Dispose() }

    # Only the rejection probe runs outside the guest. Its dedicated status must
    # be returned before Electron creates a profile, opens files or displays a UI.
    $check = [Diagnostics.ProcessStartInfo]::new("$runtime\bymyself-runtime.exe", '--verify-windows-guard')
    $check.WorkingDirectory = $runtime
    $check.UseShellExecute = $false
    $probe = [Diagnostics.Process]::Start($check)
    if (!$probe.WaitForExit(30000) -or $probe.ExitCode -ne 73) { throw 'Direct host launch did not fail closed.' }
    & "$package\windows-sandbox.ps1" -Verify -InputDirectory $imports -OutputDirectory $exports
    Assert-BymyselfLocalTree $exports
    $ownedFiles.Add("$exports\sandbox.json")
    $ownedFiles.Add("$exports\verification.json")
    $boundary = [IO.File]::ReadAllText("$exports\sandbox.json") | ConvertFrom-Json
    $smoke = [IO.File]::ReadAllText("$exports\verification.json") | ConvertFrom-Json
    foreach ($key in @('windowsSandboxVerified', 'offlineFilterVerified')) { Test-BymyselfFlag $boundary $key }
    if ($smoke.platform -cne 'win32' -or $smoke.arch -cne 'x64' -or $smoke.runtimeVersions.electron -cne '45.5.0' -or
        $smoke.packageVersion -cne $metadata.version) {
        throw 'The packaged app did not run on Windows x64 with the pinned Electron runtime.'
    }
    foreach ($key in @('automaticHistoriesVerified', 'localInference', 'liveClassificationVerified', 'inferenceOffByDefault',
        'networkBlocked', 'encryptedExport', 'brandingVerified', 'sampleLibraryVerified', 'libraryProjectVerified',
        'projectBriefVerified', 'projectDiscoveryVerified',
        'continuityHomeVerified', 'conversationalSearchVerified', 'continuityCitationVerified',
        'suggestionReviewVerified', 'reviewedHandoffVerified', 'checkpointReopenVerified', 'projectContinuityVerified',
        'windowsSandboxVerified')) { Test-BymyselfFlag $smoke $key }
    if (($smoke.projectPhasesVerified | ConvertTo-Json -Compress) -ne '[1,2,3,4,5]' -or
        $smoke.processedRecords -ne 121 -or $smoke.liveResultsBeforeCompletion -le 0 -or
        $smoke.liveResultsBeforeCompletion -ge 121 -or $smoke.inputTokens -le 0) {
        throw 'Missing project phase or incremental classification evidence.'
    }
    $summary = [ordered]@{
        archiveSHA256 = $archiveDigest
        modelSHA256 = $modelDigest
        packageVersion = $metadata.version
        directLaunchRejected = $true
        windowsSandboxVerified = $boundary.windowsSandboxVerified
        offlineFilterVerified = $boundary.offlineFilterVerified
        windowsBuild = $boundary.windowsBuild
    }
    foreach ($field in $smoke.PSObject.Properties) {
        if (!$summary.Contains($field.Name)) { $summary[$field.Name] = $field.Value }
    }
    $payload = [Text.Encoding]::UTF8.GetBytes(($summary | ConvertTo-Json -Depth 8))
    $stream = [IO.File]::Open($receipt, [IO.FileMode]::CreateNew)
    try { $stream.Write($payload, 0, $payload.Length) } finally { $stream.Dispose() }
    Write-Host "Verified Windows Sandbox, offline Electron and five project phases. Receipt: $receipt"
} finally {
    # Remove only files we staged and the two expected reports. Leave unknown
    # files, links and any still-mounted directories for explicit review.
    try {
        Assert-BymyselfLocalTree $stage
        foreach ($file in $ownedFiles) { [IO.File]::Delete($file) }
        foreach ($dir in ($directories | Sort-Object Length -Descending)) { [IO.Directory]::Delete($dir, $false) }
        [IO.Directory]::Delete($stage, $false)
    } catch {
        Write-Warning "Close Windows Sandbox and review the remaining verification stage: $stage"
    }
}
