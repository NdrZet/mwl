param(
    [string]$Configuration = "Release",
    [string]$Runtime = "win-x64",
    [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$project = Join-Path $scriptRoot "Mwl.Windows\Mwl.Windows.csproj"
$tests = Join-Path $scriptRoot "Mwl.Core.Tests\Mwl.Core.Tests.csproj"

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $OutputDir = Join-Path $scriptRoot "publish\$Runtime"
}

Write-Host "Running unit tests..."
dotnet test $tests -c $Configuration --nologo
if ($LASTEXITCODE -ne 0) {
    throw "Unit tests failed with exit code $LASTEXITCODE"
}

Write-Host "Publishing Mwl.Windows ($Configuration, $Runtime, self-contained) to $OutputDir ..."
dotnet publish $project `
    -c $Configuration `
    -r $Runtime `
    --self-contained true `
    -p:PublishSingleFile=false `
    -p:PublishReadyToRun=false `
    -o $OutputDir `
    --nologo
if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish failed with exit code $LASTEXITCODE"
}

Write-Host "Published successfully: $OutputDir"
