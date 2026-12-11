param(
    [ValidateSet('auto', 'cpu', 'cuda', 'cuda-legacy', 'xpu', 'rocm', 'weights')]
    [string]$Backend = 'auto',
    [string]$ModelRoot = $env:RD_FLOW_HOME,
    [string]$Python
)

$ErrorActionPreference = 'Stop'
$workbench = Split-Path -Parent $PSScriptRoot
$preferredRoot = Split-Path -Parent $workbench

function Test-InferenceSource([string]$Directory) {
    (Test-Path -LiteralPath (Join-Path $Directory 'rdflow\pipeline.py') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $Directory 'rdflow\text.py') -PathType Leaf)
}

function Find-InferenceSource {
    for ($parent = [IO.DirectoryInfo]::new($preferredRoot); $parent; $parent = $parent.Parent) {
        foreach ($candidate in @($parent.FullName, (Join-Path $parent.FullName 'rd-flow-64'))) {
            if (Test-InferenceSource $candidate) { return $candidate }
        }
    }
}

function Install-InferenceSource([string]$Target) {
    $parent = Split-Path -Parent $Target
    $revision = '5ba5abdb5f07f8fe0c5a292c25b36a18a984d85b'
    if (Test-Path -LiteralPath $Target) {
        throw "The folder already exists without the official RD Flow source: $Target. Set RD_FLOW_HOME to a valid source directory or choose a new folder."
    }
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $stage = Join-Path $parent ('.rdflow-setup-' + [guid]::NewGuid().ToString('N'))
    $archive = Join-Path $stage 'rd-flow-64.zip'
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    try {
        Write-Host 'Downloading official RD Flow 64 inference source from GitHub...'
        Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/Retro-Diffusion/rd-flow-64/zip/$revision" -OutFile $archive -TimeoutSec 120
        Expand-Archive -LiteralPath $archive -DestinationPath $stage
        $source = Join-Path $stage "rd-flow-64-$revision"
        if (-not (Test-InferenceSource $source)) { throw 'The downloaded RD Flow source archive is incomplete.' }
        [IO.Directory]::Move($source, $Target)
    } finally {
        $resolvedStage = (Resolve-Path -LiteralPath $stage).Path
        if ([IO.Path]::GetDirectoryName($resolvedStage) -eq (Resolve-Path -LiteralPath $parent).Path) {
            Remove-Item -LiteralPath $resolvedStage -Recurse -Force
        }
    }
}

if (-not $ModelRoot) { $ModelRoot = Find-InferenceSource }
if (-not $ModelRoot) { $ModelRoot = Join-Path $preferredRoot 'rd-flow-64' }
$ModelRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ModelRoot)
if (-not (Test-InferenceSource $ModelRoot)) {
    if ($Backend -eq 'weights') { throw 'Install a CPU or GPU runtime first. This also installs the official inference source.' }
    Install-InferenceSource $ModelRoot
}
Write-Host "Model directory: $ModelRoot"

$plans = @{
    cpu = @{ Folder='.venv'; Index='cpu'; Version='2.14.1' }
    cuda = @{ Folder='.venv-cuda'; Index='cu130'; Version='2.14.1' }
    'cuda-legacy' = @{ Folder='.venv-cuda-legacy'; Index='cu126'; Version='2.14.0' }
    xpu = @{ Folder='.venv-xpu'; Index='xpu'; Version='2.14.1' }
    rocm = @{ Folder='.venv-rocm'; Index=''; Version='' }
}

function Invoke-PythonCommand {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Python command failed with exit code $LASTEXITCODE." }
}

function Find-BasePython {
    param([string[]]$Versions)
    $format = "import platform,struct,sys; print('.'.join(map(str,sys.version_info[:2]))+'|'+platform.machine().lower()+'|'+str(struct.calcsize('P'))+'|'+sys.executable)"
    $list = @()
    if ($Python) {
        $list += @{Path = (Resolve-Path -LiteralPath $Python).Path; Flags = @()}
    } else {
        foreach ($version in $Versions) {
            $managed = Join-Path $ModelRoot ".rd-python\$version\python.exe"
            if (Test-Path -LiteralPath $managed) { $list += @{Path=$managed; Flags=@()} }
            foreach ($hive in 'HKCU:', 'HKLM:') {
                $registered = Get-ItemPropertyValue "$hive\Software\Python\PythonCore\$version\InstallPath" -Name ExecutablePath -ErrorAction SilentlyContinue
                if ($registered) { $list += @{Path=$registered; Flags=@()} }
            }
        }
        $launcher = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($launcher) {
            foreach ($version in $Versions) { $list += @{Path = $launcher.Source; Flags = @("-$version")} }
        }
        foreach ($command in (Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue)) {
            if ($command.Source -notmatch '\\WindowsApps\\python\.exe$') {
                $list += @{Path=$command.Source; Flags=@()}
            }
        }
        $oldPython = Join-Path $ModelRoot '.venv\Scripts\python.exe'
        if (Test-Path -LiteralPath $oldPython) { $list += @{Path=$oldPython; Flags=@()} }
    }
    foreach ($candidate in $list) {
        $flags = $candidate.Flags
        try { $info = & $candidate.Path @flags -c $format 2>$null }
        catch { continue }
        if ($LASTEXITCODE -ne 0 -or -not $info) { continue }
        $version, $machine, $pointer, $file = ([string]($info | Select-Object -Last 1)).Split('|', 4)
        if ($Versions -contains $version -and $machine -in @('amd64', 'x86_64') -and $pointer -eq '8') {
            return $file
        }
    }
    if ($Python) { throw ('The specified Python must be 64-bit Python ' + ($Versions -join ' or ') + '.') }
}

function Install-BasePython([string]$Version) {
    $versions = @{ '3.12'='3.12.10'; '3.13'='3.13.17' }
    $release = $versions[$Version]
    $target = Join-Path $ModelRoot ".rd-python\$Version"
    $installer = Join-Path ([IO.Path]::GetTempPath()) ('rd-python-' + [guid]::NewGuid().ToString('N') + '.exe')
    try {
        Write-Host "Downloading official Python $release (Windows x64)..."
        Invoke-WebRequest -UseBasicParsing -Uri "https://www.python.org/ftp/python/$release/python-$release-amd64.exe" -OutFile $installer -TimeoutSec 120
        $signature = Get-AuthenticodeSignature -LiteralPath $installer
        if ($signature.Status -ne 'Valid' -or
            $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=Python Software Foundation(?:,|$)') {
            throw 'The Python installer could not be verified as signed by the Python Software Foundation.'
        }
        $arguments = @('/quiet', 'InstallAllUsers=0', "TargetDir=""$target""", 'Include_pip=1',
            'Include_launcher=0', 'Include_test=0', 'Include_doc=0', 'Include_tcltk=0',
            'PrependPath=0', 'AssociateFiles=0', 'Shortcuts=0')
        $process = Start-Process -FilePath $installer -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
        if ($process.ExitCode -notin @(0, 3010)) { throw "Python setup failed (exit code $($process.ExitCode))." }
        $executable = Join-Path $target 'python.exe'
        if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw "Python setup did not create $executable." }
        return $executable
    } finally {
        if (Test-Path -LiteralPath $installer) { Remove-Item -LiteralPath $installer -Force }
    }
}

$runtimeScript = Join-Path $workbench 'backend\runtime_device.py'
if (-not (Test-Path -LiteralPath $runtimeScript)) {
    $runtimeScript = Join-Path $workbench 'resources\app\backend\runtime_device.py'
}

function Get-RuntimePython([string]$Runtime) {
    Join-Path (Join-Path $ModelRoot $plans[$Runtime].Folder) 'Scripts\python.exe'
}

function Test-Runtime([string]$Runtime) {
    $pythonPath = Get-RuntimePython $Runtime
    if (-not (Test-Path -LiteralPath $pythonPath -PathType Leaf)) { return $false }
    $family = if ($Runtime -eq 'cuda-legacy') { 'cuda' } else { $Runtime }
    Push-Location -LiteralPath $ModelRoot
    try {
        $result = & $pythonPath -B $runtimeScript $family
        $code = $LASTEXITCODE
        $report = ($result | Select-Object -Last 1) | ConvertFrom-Json
        if ($code -ne 0 -or -not $report.devices) { return $false }
        if ($Runtime -eq 'cpu' -and $report.torch -notmatch '\+cpu$') { return $false }
        foreach ($device in $report.devices) { Write-Host ('  Ready: ' + $device.name) }
        return $true
    } catch { return $false }
    finally { Pop-Location }
}

function Test-FrontendSupport {
    $launcherDirectory = if (Test-Path -LiteralPath (Join-Path $workbench 'RD Flow 64 Launcher.exe') -PathType Leaf) {
        $workbench
    } else { Join-Path $workbench 'desktop' }
    $launcher = Join-Path $launcherDirectory 'RD Flow 64 Launcher.exe'
    if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
        Write-Warning 'Frontend launchers were not found. Build the Windows package again to include Electron, WebView2, WebUI and the combined launcher.'
        return
    }
    $reportPath = Join-Path $env:LOCALAPPDATA 'RD Flow Workbench\frontend-support.json'
    Write-Host 'Checking Electron, WebView2 and the default browser against this Windows installation...'
    try {
        $probe = Start-Process -FilePath $launcher -ArgumentList @('--test-frontends', ('"' + $reportPath + '"')) `
            -WorkingDirectory $launcherDirectory -WindowStyle Hidden -Wait -PassThru
        if ($probe.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $reportPath -PathType Leaf)) {
            Write-Warning 'The frontend compatibility check did not produce a report.'
            return
        }
        $report = Get-Content -LiteralPath $reportPath -Raw | ConvertFrom-Json
        foreach ($name in 'electron', 'webview2', 'webui') {
            $item = $report.modes.$name
            $state = if ($item.supported) { 'Available' } else { 'Unavailable' }
            Write-Host ('  ' + $name + ': ' + $state + ' — ' + $item.message)
        }
    } catch { Write-Warning ('Frontend compatibility check failed: ' + $_.Exception.Message) }
}

function Find-GpuFamilies {
    try { $adapters = Get-CimInstance -ClassName Win32_VideoController -ErrorAction Stop }
    catch { Write-Warning 'Windows could not enumerate the display adapters. Continuing with CPU.'; return }
    if ($adapters | Where-Object { $_.PNPDeviceID -match 'VEN_10DE' }) { 'cuda' }
    if ($adapters | Where-Object { $_.PNPDeviceID -match 'VEN_1002' -and $_.Name -match 'Radeon' }) {
        $build = Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuild -ErrorAction SilentlyContinue
        if ([int]$build -ge 22000) { 'rocm' }
    }
    if ($adapters | Where-Object { $_.PNPDeviceID -match 'VEN_8086' -and $_.Name -match '\bArc\b|\bIntel(?:\(R\))? Graphics\b' }) { 'xpu' }
}

function Install-Runtime([string]$Runtime) {
    $plan = $plans[$Runtime]
    $environment = Join-Path $ModelRoot $plan.Folder
    $runtimePython = Join-Path $environment 'Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $runtimePython)) {
        $versions = if ($Runtime -eq 'rocm') { @('3.12') } else { @('3.13', '3.12') }
        $basePython = Find-BasePython $versions
        if (-not $basePython) { $basePython = Install-BasePython $versions[0] }
        Write-Host "Creating the $Runtime environment..."
        Invoke-PythonCommand $basePython @('-m', 'venv', $environment)
    }
    if ($Runtime -eq 'rocm') {
        Invoke-PythonCommand $runtimePython @('-c', "import sys; assert sys.version_info[:2] == (3, 12), 'ROCm needs Python 3.12 x64.'")
    }

    $torchFlavorCode = "import importlib.metadata as m
    try:
        print(m.version('torch').partition('+')[2])
    except m.PackageNotFoundError:
        pass"
    $installedFlavor = & $runtimePython -c $torchFlavorCode
    $flavor = [string]($installedFlavor | Select-Object -Last 1)
    $compatibleTorch = $LASTEXITCODE -eq 0 -and $(switch ($Runtime) {
        'cpu' { $flavor -eq 'cpu' }
        'cuda' { $flavor -match '^cu(1[3-9]\d|12[89])$' }
        'cuda-legacy' { $flavor -eq 'cu126' }
        'xpu' { $flavor -eq 'xpu' }
        'rocm' { $flavor.StartsWith('rocm') }
    })

    if (-not $compatibleTorch) {
        if ($Runtime -eq 'rocm') {
            $amd = 'https://repo.radeon.com/rocm/windows/rocm-rel-7.2.1/'
            $packages = @(
                'rocm_sdk_core-7.2.1-py3-none-win_amd64.whl'
                'rocm_sdk_devel-7.2.1-py3-none-win_amd64.whl'
                'rocm_sdk_libraries_custom-7.2.1-py3-none-win_amd64.whl'
                'rocm-7.2.1.tar.gz'
            ) | ForEach-Object { $amd + $_ }
            Invoke-PythonCommand $runtimePython (@('-m', 'pip', 'install', '--no-cache-dir') + $packages)
            Invoke-PythonCommand $runtimePython @('-m', 'pip', 'install', '--force-reinstall', '--no-cache-dir',
                ($amd + 'torch-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl'))
        } else {
            Invoke-PythonCommand $runtimePython @('-m', 'pip', 'install', '--force-reinstall',
                ('torch==' + $plan.Version + '+' + $plan.Index), '--index-url',
                ('https://download.pytorch.org/whl/' + $plan.Index))
        }
    } else {
        Write-Host "Keeping existing torch build: $flavor"
    }
    Invoke-PythonCommand $runtimePython @('-m', 'pip', 'install', 'transformers>=4.57,<6',
        'huggingface_hub>=0.25', 'safetensors>=0.4', 'numpy', 'pillow')
    Write-Host "Runtime installed at $environment"

}

function Save-ModelWeights([string]$Executable) {
    Write-Host 'Downloading or checking the shared RD Flow model and text encoder (about 6.8 GB on first install)...'
    $env:HF_HOME = Join-Path $ModelRoot '.hf-cache'
    $env:HF_ENDPOINT = 'https://huggingface.co'
    $env:HF_HUB_OFFLINE = '0'
    $env:HF_HUB_DISABLE_IMPLICIT_TOKEN = '1'
    Push-Location -LiteralPath $ModelRoot
    try { Invoke-PythonCommand $Executable @('-B', $runtimeScript, '--weights') }
    finally { Pop-Location }
}

if ($Backend -eq 'weights') {
    foreach ($candidate in 'cpu', 'cuda', 'cuda-legacy', 'xpu', 'rocm') {
        $pythonPath = Get-RuntimePython $candidate
        if (Test-Path -LiteralPath $pythonPath -PathType Leaf) { Save-ModelWeights $pythonPath; Test-FrontendSupport; return }
    }
    throw 'Install a CPU or GPU runtime before downloading model weights.'
}

if ($Backend -ne 'auto') {
    Install-Runtime $Backend
    if (-not (Test-Runtime $Backend)) { throw "The $Backend environment could not pass the runtime check." }
    Test-FrontendSupport
    return
}

Write-Host 'Setting up the CPU runtime and detecting available GPUs...'
if (-not (Test-Runtime 'cpu')) {
    Install-Runtime 'cpu'
    if (-not (Test-Runtime 'cpu')) { throw 'The CPU environment could not pass the runtime check.' }
}

$verifiedGpus = @()
foreach ($family in (Find-GpuFamilies)) {
    $candidates = if ($family -eq 'cuda') { @('cuda', 'cuda-legacy') } else { @($family) }
    $ready = $candidates | Where-Object { Test-Runtime $_ } | Select-Object -First 1
    if (-not $ready) {
        foreach ($candidate in $candidates) {
            try {
                Write-Host "Setting up $candidate..."
                Install-Runtime $candidate
                if (Test-Runtime $candidate) { $ready = $candidate; break }
                Write-Warning "The $candidate environment did not pass the device check. Check the graphics driver."
            } catch { Write-Warning "Could not set up $candidate. $($_.Exception.Message)" }
        }
    }
    if ($ready) { $verifiedGpus += $ready }
}

Test-FrontendSupport
Save-ModelWeights (Get-RuntimePython 'cpu')
$available = (@('cpu') + $verifiedGpus) -join ', '
Write-Host "Setup complete. Verified runtimes: $available."
Write-Host 'Open RD Flow Workbench and switch runtimes under Settings > Model.'
