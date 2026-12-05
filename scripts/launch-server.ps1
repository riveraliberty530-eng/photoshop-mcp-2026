$ErrorActionPreference = 'Stop'

$node = $env:PHOTOSHOP_MCP_NODE
if (-not $node) {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($command) { $node = $command.Source }
}
if (-not $node) {
  throw 'Node.js 18 or newer is required. Install Node.js, or set PHOTOSHOP_MCP_NODE to node.exe.'
}

$server = Join-Path (Split-Path $PSScriptRoot -Parent) 'src\server.mjs'
& $node $server @args
exit $LASTEXITCODE
