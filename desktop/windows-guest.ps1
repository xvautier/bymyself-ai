#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Launch')]
param(
    [Parameter(ParameterSetName='Launch')][switch]$Verify,
    [Parameter(ParameterSetName='Check')][switch]$CheckOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$runtime = 'C:\Bymyself\App'
$imports = 'C:\Bymyself\Input'
$exports = 'C:\Bymyself\Output'
$executable = "$runtime\bymyself-runtime.exe"

function Assert-BymyselfGuest {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ($PSScriptRoot -ne $runtime -or ![Environment]::Is64BitProcess -or
        $identity.Name -ne ($env:COMPUTERNAME + '\WDAGUtilityAccount') -or
        [Environment]::GetFolderPath('UserProfile') -ne 'C:\Users\WDAGUtilityAccount') {
        throw 'Launch the host script to enter Windows Sandbox.'
    }
    $machine = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
    if ($machine.Manufacturer -ne 'Microsoft Corporation' -or $machine.Model -ne 'Virtual Machine' -or
        !$machine.HypervisorPresent) { throw 'Expected the Windows Sandbox virtual machine.' }
    if (![IO.File]::Exists($executable) -or ![IO.Directory]::Exists($imports) -or
        ![IO.Directory]::Exists($exports)) { throw 'Missing required sandbox mappings.' }
}

function Assert-BymyselfLoopbackOnly {
    $interfaces = [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
    if (!$interfaces.Length -or @(Get-NetAdapter -ErrorAction Stop).Count) {
        throw 'Expected a guest with networking disabled.'
    }
    foreach ($interface in $interfaces) {
        if ($interface.NetworkInterfaceType -ne [Net.NetworkInformation.NetworkInterfaceType]::Loopback) {
            throw 'Found a non-loopback adapter.'
        }
    }
    foreach ($family in @('IPv4', 'IPv6')) {
        if ($family -eq 'IPv4') {
            $index = [Net.NetworkInformation.NetworkInterface]::LoopbackInterfaceIndex
            $allowed = @('127.0.0.0/8', '127.0.0.1/32', '127.255.255.255/32', '224.0.0.0/4', '255.255.255.255/32')
        } else {
            $index = [Net.NetworkInformation.NetworkInterface]::IPv6LoopbackInterfaceIndex
            $allowed = @('::1/128', 'ff00::/8')
        }
        $ipInterfaces = @(Get-NetIPInterface -AddressFamily $family -ErrorAction Stop)
        $addresses = @(Get-NetIPAddress -AddressFamily $family -ErrorAction Stop)
        $routes = @(Get-NetRoute -AddressFamily $family -PolicyStore ActiveStore -ErrorAction Stop)
        if (!$ipInterfaces.Count -or !$addresses.Count -or !$routes.Count) { throw "Cannot verify $family isolation." }
        foreach ($adapter in $ipInterfaces) {
            if ($adapter.InterfaceIndex -ne $index) { throw "Unexpected $family interface." }
        }
        foreach ($address in $addresses) {
            if ($address.InterfaceIndex -ne $index -or ![Net.IPAddress]::IsLoopback([Net.IPAddress]::Parse($address.IPAddress))) {
                throw "Unexpected $family address."
            }
        }
        foreach ($route in $routes) {
            if ($route.InterfaceIndex -ne $index -or $route.DestinationPrefix -notin $allowed -or
                $route.NextHop -notin @('0.0.0.0', '::', '127.0.0.1', '::1')) { throw "Unexpected $family route." }
        }
    }
}

function Write-BymyselfBoundaryResult {
    param([bool]$Verified)
    $report = [ordered]@{
        windowsSandboxVerified = $Verified
        offlineFilterVerified = $Verified
        windowsBuild = [Environment]::OSVersion.Version.ToString()
    }
    $pending = "$exports\sandbox.pending"
    $stream = [IO.File]::Open($pending, [IO.FileMode]::CreateNew)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Compress))
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
    [IO.File]::Move($pending, "$exports\sandbox.json")
}

$isGuest = $false
try {
    Assert-BymyselfGuest
    $isGuest = $true
    Assert-BymyselfLoopbackOnly
    if ($CheckOnly) {
        if ($env:BYMYSELF_SANDBOX -ne '1' -or $env:BYMYSELF_INPUT_DIRECTORY -ne $imports -or
            $env:BYMYSELF_OUTPUT_DIRECTORY -ne $exports) { throw 'Missing guest launcher context.' }
        [Console]::Out.WriteLine('BYMYSELF_SANDBOX_OK')
        exit 0
    }
    $env:BYMYSELF_SANDBOX = '1'
    $env:BYMYSELF_INPUT_DIRECTORY = $imports
    $env:BYMYSELF_OUTPUT_DIRECTORY = $exports
    $launch = [Diagnostics.ProcessStartInfo]::new($executable)
    $launch.UseShellExecute = $false
    $launch.WorkingDirectory = $runtime
    if ($Verify) {
        $env:BYMYSELF_SMOKE_LOG = "$exports\verification.json"
        $env:BYMYSELF_TEST_NARRATIVE_MODEL = "$imports\model.gguf"
        if (![IO.File]::Exists($env:BYMYSELF_TEST_NARRATIVE_MODEL)) { throw 'Missing local model fixture.' }
        $launch.Arguments = '--verify-local-inference'
        $process = [Diagnostics.Process]::Start($launch)
        if (!$process.WaitForExit(720000) -or $process.ExitCode -ne 0 -or ![IO.File]::Exists($env:BYMYSELF_SMOKE_LOG)) {
            throw 'Packaged Electron verification did not finish successfully.'
        }
        Assert-BymyselfLoopbackOnly
        Write-BymyselfBoundaryResult $true
    } else {
        $process = [Diagnostics.Process]::Start($launch)
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw 'The guest vault closed with an error.' }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    if ($isGuest -and $Verify) { Write-BymyselfBoundaryResult $false }
    exit 1
}
