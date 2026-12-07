param(
    [ValidateSet('cpu', 'cuda', 'cuda-legacy', 'xpu', 'rocm', 'weights')]
    [string]$Backend,
    [string]$ModelRoot = $env:RD_FLOW_HOME,
    [string]$Python
)

$ErrorActionPreference = 'Stop'
$workbench = Split-Path -Parent $PSScriptRoot
$preferredRoot = Split-Path -Parent $workbench
if (-not $ModelRoot) {
    $ModelRoot = @($preferredRoot, (Join-Path $preferredRoot 'rd-flow-64')) |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ 'rdflow\pipeline.py') } |
        Select-Object -First 1
}
if (-not $ModelRoot -or -not (Test-Path -LiteralPath (Join-Path $ModelRoot 'rdflow\pipeline.py'))) {
    throw 'RD Flow inference source was not found. Put the official rd-flow-64 directory beside the workbench, or set RD_FLOW_HOME to its path.'
}
$ModelRoot = (Resolve-Path -LiteralPath $ModelRoot).Path

if (-not $Backend) {
    Write-Host 'RD Flow 64 - Windows runtime setup'
    Write-Host "Model directory: $ModelRoot"
    Write-Host '1. CPU'
    Write-Host '2. NVIDIA CUDA 13.0 (current NVIDIA GPUs)'
    Write-Host '3. NVIDIA CUDA 12.6 (older NVIDIA GPUs or drivers)'
    Write-Host '4. Intel XPU'
    Write-Host '5. AMD ROCm 7.2.1 (supported Windows 11 GPUs, Python 3.12 x64)'
    Write-Host '6. Download model weights to the shared cache'
    $selection = Read-Host 'Choose 1-6 or press Enter to exit'
    if (-not $selection) { return }
    $Backend = @{ '1'='cpu'; '2'='cuda'; '3'='cuda-legacy'; '4'='xpu'; '5'='rocm'; '6'='weights' }[$selection.Trim()]
    if (-not $Backend) { throw 'Please choose a valid option.' }
}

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
    throw ('Install 64-bit Python ' + ($Versions -join ' or ') + ' and enable the Python Launcher, or pass -Python <path>.')
}

if ($Backend -eq 'weights') {
    $weightPython = @('.venv', '.venv-cuda', '.venv-cuda-legacy', '.venv-xpu', '.venv-rocm') |
        ForEach-Object { Join-Path $ModelRoot "$_\Scripts\python.exe" } |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $weightPython) { throw 'Install a CPU or GPU runtime before downloading model weights.' }
    $runtimeScript = Join-Path $workbench 'backend\runtime_device.py'
    if (-not (Test-Path -LiteralPath $runtimeScript)) {
        $runtimeScript = Join-Path $workbench 'resources\app\backend\runtime_device.py'
    }
    Push-Location -LiteralPath $ModelRoot
    try {
        Invoke-PythonCommand $weightPython @('-B', $runtimeScript, '--weights')
    } finally { Pop-Location }
    return
}

$plan = $plans[$Backend]
$environment = Join-Path $ModelRoot $plan.Folder
$runtimePython = Join-Path $environment 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $runtimePython)) {
    $versions = if ($Backend -eq 'rocm') { @('3.12') } else { @('3.12', '3.13') }
    $basePython = Find-BasePython $versions
    Invoke-PythonCommand $basePython @('-m', 'venv', $environment)
}
if ($Backend -eq 'rocm') {
    Invoke-PythonCommand $runtimePython @('-c', "import sys; assert sys.version_info[:2] == (3, 12), 'ROCm needs Python 3.12 x64.'")
}

$torchFlavorCode = "import importlib.metadata as m
try:
    print(m.version('torch').partition('+')[2])
except m.PackageNotFoundError:
    pass"
$installedFlavor = & $runtimePython -c $torchFlavorCode
$flavor = [string]($installedFlavor | Select-Object -Last 1)
$compatibleTorch = $LASTEXITCODE -eq 0 -and $(switch ($Backend) {
    'cpu' { $flavor -eq 'cpu' }
    'cuda' { $flavor -match '^cu(1[3-9]\d|12[89])$' }
    'cuda-legacy' { $flavor -eq 'cu126' }
    'xpu' { $flavor -eq 'xpu' }
    'rocm' { $flavor.StartsWith('rocm') }
})

if (-not $compatibleTorch) {
    if ($Backend -eq 'rocm') {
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
Write-Host 'Open Settings > Model, then run Detect runtimes. If this is a fresh install, download model weights first.'
