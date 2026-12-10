param(
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][string]$ResultFile,
    [string]$ReadyFile,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedHash,
    [Parameter(Mandatory)][ValidatePattern('^\d{1,8}\.\d{1,8}\.\d{1,8}$')][string]$ExpectedVersion,
    [Parameter(Mandatory)][int]$ParentId
)

$ErrorActionPreference = 'Stop'
$install = [IO.Path]::GetFullPath($InstallDir)
$installPrefix = $install.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
$exeName = 'RD Flow 64 Workbench.exe'
$exe = Join-Path $install $exeName
$transaction = Join-Path $install ('.rd-workbench-update-' + [guid]::NewGuid().ToString('N'))
$staging = Join-Path $transaction 'new'
$backup = Join-Path $transaction 'previous'
$changed = [Collections.Generic.List[object]]::new()
$createdDirectories = [Collections.Generic.List[string]]::new()
$ownsTransaction = $false
$parentExited = $false
$keepBackup = $false
$lock = $null
$runtimeFiles = @(
    $exeName, 'version', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
    'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'electron_wer.dll', 'ffmpeg.dll',
    'icudtl.dat', 'LICENSE', 'LICENSES.chromium.html', 'resources.pak', 'snapshot_blob.bin',
    'v8_context_snapshot.bin', 'vk_swiftshader_icd.json', 'vk_swiftshader.dll', 'vulkan-1.dll',
    'WORKBENCH-LICENSE.txt', 'THIRD_PARTY_NOTICES.md', 'README.md', 'README.zh-CN.md',
    'Install RD Flow Runtime.cmd', 'scripts/install-runtime.ps1', 'docs/rd-flow-mit.txt', 'docs/windows-runtime.md'
)

function Test-ManagedFile([string]$Name) {
    if ($Name -notmatch '^[a-zA-Z0-9_ .\-/]+$' -or
        ($Name.Split('/') | Where-Object { !$_.Length -or $_ -eq '.' -or $_ -eq '..' -or $_.EndsWith('.') -or $_.EndsWith(' ') })) {
        return $false
    }
    return $Name -in $runtimeFiles -or
        $Name -match '^[a-zA-Z0-9_\-.]+\.(?:dll|pak|dat|bin)$' -or
        $Name -match '^locales/[a-zA-Z0-9-]+\.pak$' -or
        $Name -match '^resources/(app/(src/[^/]+\.(?:[cm]?js|css|html)|backend/[^/]+\.py|updater/apply-update\.ps1|assets/icons/rd-icon\.png|node_modules/lucide/(LICENSE|dist/umd/lucide\.min\.js)|docs/rd-flow-mit\.txt|package\.json|LICENSE|THIRD_PARTY_NOTICES\.md)|default_app\.asar)$'
}

function Assert-SafeInstallPath([string]$Target) {
    $full = [IO.Path]::GetFullPath($Target)
    if (!$full.StartsWith($installPrefix, [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid update destination." }
    for ($cursor = $full; $cursor -ne $install; $cursor = [IO.Path]::GetDirectoryName($cursor)) {
        $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "An update path points outside the installation."
        }
    }
}

function New-InstallDirectory([string]$Directory) {
    if ([IO.Directory]::Exists($Directory)) { return }
    New-InstallDirectory ([IO.Path]::GetDirectoryName($Directory))
    [IO.Directory]::CreateDirectory($Directory) | Out-Null
    $createdDirectories.Add($Directory)
}

function Write-Result([bool]$Failed, [string]$Detail) {
    $json = @{ failed = $Failed; detail = $Detail } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($ResultFile, $json, [Text.UTF8Encoding]::new($false))
}

try {
    $lock = [IO.File]::Open((Join-Path ([IO.Path]::GetDirectoryName($ResultFile)) 'apply.lock'),
        [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    if ($ReadyFile) { [IO.File]::WriteAllText($ReadyFile, 'ready') }
    if (Get-Process -Id $ParentId -ErrorAction SilentlyContinue) {
        try { Wait-Process -Id $ParentId -Timeout 45 }
        catch { if (Get-Process -Id $ParentId -ErrorAction SilentlyContinue) { throw } }
    }
    $parentExited = $true
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'The installed Workbench executable is missing.' }
    if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ine $ExpectedHash) {
        throw 'The update archive SHA-256 did not match.'
    }
    Assert-SafeInstallPath $transaction
    [IO.Directory]::CreateDirectory($staging) | Out-Null
    $ownsTransaction = $true
    $entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        foreach ($entry in $zip.Entries) {
            if (!$entry.Name) { continue }
            $name = $entry.FullName.Replace('\', '/')
            if ($name.StartsWith('./', [StringComparison]::Ordinal)) { $name = $name.Substring(2) }
            if (!(Test-ManagedFile $name)) { continue }
            if (!$entries.Add($name)) { throw 'The update contains duplicate files.' }
            Assert-SafeInstallPath (Join-Path $install $name)
            $target = Join-Path $staging $name
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
            $inputStream = $entry.Open()
            try {
                $outputStream = [IO.File]::Open($target, [IO.FileMode]::CreateNew)
                try { $inputStream.CopyTo($outputStream) }
                finally { $outputStream.Dispose() }
            } finally { $inputStream.Dispose() }
        }
    } finally { $zip.Dispose() }

    foreach ($required in @($exeName, 'resources/app/package.json', 'resources/app/src/main.cjs', 'resources/app/updater/apply-update.ps1')) {
        if (!$entries.Contains($required)) { throw "The update is missing a required program file: $required" }
    }
    $manifestPath = 'resources/app/package.json'
    $manifest = Get-Content -LiteralPath (Join-Path $staging $manifestPath) -Raw | ConvertFrom-Json
    if ($manifest.name -ne 'rd-flow-workbench' -or $manifest.version -ne $ExpectedVersion -or $manifest.main -ne 'src/main.cjs') {
        throw 'The update package identity or version did not match.'
    }
    $previous = Get-Content -LiteralPath (Join-Path $install $manifestPath) -Raw | ConvertFrom-Json
    if ([version]$manifest.version -le [version]$previous.version) { throw 'The update is no longer newer than the installed version.' }
    # Keep the application-data location of the original local portable builds.
    if ($previous.name -eq $manifest.name -and $previous.productName -eq 'RD Flow 64') {
        $manifest.productName = $previous.productName
        [IO.File]::WriteAllText((Join-Path $staging $manifestPath), ($manifest | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
    }

    $order = @($entries | Where-Object { $_ -ne $exeName -and $_ -ne $manifestPath }) + @($manifestPath, $exeName)
    foreach ($name in $order) {
        $destination = Join-Path $install $name
        $incoming = Join-Path $staging $name
        $original = Join-Path $backup $name
        Assert-SafeInstallPath $destination
        New-InstallDirectory ([IO.Path]::GetDirectoryName($destination))
        if ([IO.File]::Exists($destination)) {
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($original)) | Out-Null
            $changed.Add(@{ target = $destination; backup = $original })
            [IO.File]::Replace($incoming, $destination, $original, $true)
        } else {
            [IO.File]::Move($incoming, $destination)
            $changed.Add(@{ target = $destination; backup = $null })
        }
    }
    Write-Result $false ''
    Start-Process -FilePath $exe -WorkingDirectory $install
} catch {
    $failure = $_.Exception.Message
    for ($index = $changed.Count - 1; $index -ge 0; $index--) {
        $file = $changed[$index]
        try {
            if (!$file.backup) { [IO.File]::Delete($file.target) }
            elseif ([IO.File]::Exists($file.backup)) {
                if ([IO.File]::Exists($file.target)) {
                    [IO.File]::Replace($file.backup, $file.target, ($file.backup + '.replaced'), $true)
                } else {
                    [IO.File]::Move($file.backup, $file.target)
                }
            }
        } catch { $keepBackup = $true }
    }
    for ($index = $createdDirectories.Count - 1; $index -ge 0; $index--) {
        try { [IO.Directory]::Delete($createdDirectories[$index], $false) }
        catch { }
    }
    if ($keepBackup) { $failure += ' Backup directory: ' + $backup }
    try { Write-Result $true $failure } catch { }
    if ($parentExited -and !$keepBackup -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
        Start-Process -FilePath $exe -WorkingDirectory $install
    }
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
    if ($ownsTransaction -and !$keepBackup) {
        Assert-SafeInstallPath $transaction
        Remove-Item -LiteralPath $transaction -Recurse -Force -ErrorAction SilentlyContinue
    }
}
