# Windows side: start Supabase (Docker Desktop), apply schema, ensure S3 bucket.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..").Path
Set-Location "$root\supabase"

$envMap = @{}
Get-Content "$root\.env" | Where-Object { $_ -match '^[A-Za-z_]+=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  $envMap[$k] = $v.Trim()
}
$bucket = if ($envMap['S3_BUCKET']) { $envMap['S3_BUCKET'] } else { 'alpr-snapshots' }

docker compose up -d
if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed' }

Write-Host -NoNewline 'Waiting for database'
$h = ''
for ($i = 0; $i -lt 120; $i++) {
  $h = docker inspect -f '{{.State.Health.Status}}' supabase-db 2>$null
  if ($h -eq 'healthy') { break }
  Write-Host -NoNewline '.'
  Start-Sleep 2
}
Write-Host ''
if ($h -ne 'healthy') { throw 'supabase-db not healthy' }

function Invoke-Psql([string]$sql) {
  $sql | docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q
  if ($LASTEXITCODE -ne 0) { throw 'psql failed' }
}

Write-Host -NoNewline 'Waiting for storage schema'
for ($i = 0; $i -lt 90; $i++) {
  $r = "select to_regclass('storage.buckets') is not null" | docker exec -i supabase-db psql -U postgres -d postgres -tA 2>$null
  if ($r -eq 't') { break }
  Write-Host -NoNewline '.'
  Start-Sleep 2
}
Write-Host ''

Invoke-Psql (Get-Content "$root\pipeline-1\sql\schema.sql" -Raw)
Invoke-Psql "insert into storage.buckets (id,name,public) values ('$bucket','$bucket',false) on conflict (id) do nothing;"
Write-Host '[OK] Supabase ready.'
