# Stage only Python application sources and the pinned runtime dependencies.
[CmdletBinding()]
param([switch]$StageOnly)
$ErrorActionPreference = 'Stop'
$backend = (Resolve-Path (Join-Path $PSScriptRoot '..\backend')).Path
$source = Join-Path $PSScriptRoot '.aws-sam\source'
$app = Join-Path $backend 'app'
$expected = @{}
foreach ($file in Get-ChildItem -LiteralPath $app -File -Recurse -Filter '*.py') {
    $relative = $file.FullName.Substring($backend.Length + 1)
    $expected[(Join-Path $source $relative)] = $file.FullName
}
$expected[(Join-Path $source 'requirements.txt')] = Join-Path $backend 'requirements.txt'
if (Test-Path -LiteralPath $source) {
    foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -Force) {
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (-not $file.PSIsContainer -and -not $expected.ContainsKey($file.FullName))) {
            throw "Unexpected staged file. Review the local .aws-sam/source folder before building."
        }
    }
}
foreach ($entry in $expected.GetEnumerator()) {
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $entry.Key)
    Copy-Item -LiteralPath $entry.Value -Destination $entry.Key
}
Write-Output "Staged $($expected.Count) runtime files."
if ($StageOnly) { return }
Push-Location $PSScriptRoot
try {
    sam validate --lint --template-file template.yaml
    if ($LASTEXITCODE -ne 0) { throw "SAM validation failed" }
    sam build --template-file template.yaml
    if ($LASTEXITCODE -ne 0) { throw "SAM build failed" }
} finally {
    Pop-Location
}
