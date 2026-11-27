param(
  [string]$OrcaDir = "",
  [switch]$SkipPlugin
)

$ErrorActionPreference = "Stop"
$scriptPath = Join-Path $PSScriptRoot "scripts\apply-codex-theme.mjs"
$argsList = @($scriptPath, "apply")
if ($OrcaDir) { $argsList += @("--orca-dir", $OrcaDir) }
if ($SkipPlugin) { $argsList += "--skip-plugin" }

& node @argsList
exit $LASTEXITCODE
