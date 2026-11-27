param(
  [string]$OrcaDir = "",
  [switch]$UninstallPlugin
)

$ErrorActionPreference = "Stop"
$scriptPath = Join-Path $PSScriptRoot "scripts\apply-codex-theme.mjs"
$argsList = @($scriptPath, "restore")
if ($OrcaDir) { $argsList += @("--orca-dir", $OrcaDir) }
if ($UninstallPlugin) { $argsList += "--uninstall-plugin" }

& node @argsList
exit $LASTEXITCODE
