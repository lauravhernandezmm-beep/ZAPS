# ZAPS · Descarga todas las fotos del catálogo a assets/sneakers/ (Windows)
# Lo ejecuta "descargar-imagenes-WINDOWS.bat" con doble clic. No hace falta abrir este archivo.

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13 } catch { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 }

$root = Split-Path -Parent $PSScriptRoot
$catalogPath = Join-Path $root 'catalogo.json'
if (-not (Test-Path $catalogPath)) {
  Write-Host "No encuentro catalogo.json. Deja la carpeta 'herramientas' dentro de la carpeta ZAPS." -ForegroundColor Red
  exit 1
}
$catalog = Get-Content -Raw -Encoding UTF8 $catalogPath | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path (Join-Path $root 'assets\sneakers') | Out-Null

$ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function Test-IsImage([string]$path) {
  $b = [IO.File]::ReadAllBytes($path)
  if ($b.Length -lt 1000) { return $false }
  $hex = ($b[0..11] | ForEach-Object { $_.ToString('x2') }) -join ''
  return ($hex.StartsWith('ffd8ff') -or $hex.StartsWith('89504e47') -or $hex.StartsWith('47494638') -or
          ($hex.StartsWith('52494646') -and $hex.Substring(16, 8) -eq '57454250') -or $hex.Substring(8, 8) -eq '66747970')
}

$ok = 0; $skipped = 0; $failed = @()
foreach ($s in $catalog) {
  if (-not $s.imageUrl -or -not $s.imageLocal) { continue }
  $out = Join-Path $root ($s.imageLocal -replace '/', '\')
  if ((Test-Path $out) -and (Test-IsImage $out)) { $skipped++; continue }
  Write-Host ("Descargando {0}  {1} {2}..." -f $s.id, $s.brand, $s.model)
  # Si es una foto de StockX, se prueba también el otro formato de nombre (con y sin "-Product").
  $urls = @($s.imageUrl)
  if ($s.imageUrl -match '-Product\.jpg') { $urls += ($s.imageUrl -replace '-Product\.jpg', '.jpg') }
  elseif ($s.imageUrl -match 'images\.stockx\.com/images/[^?]+\.jpg') { $urls += ($s.imageUrl -replace '\.jpg', '-Product.jpg') }
  $done = $false
  foreach ($u in $urls) {
    try {
      Invoke-WebRequest -Uri $u -OutFile $out -UserAgent $ua -UseBasicParsing -TimeoutSec 40
      if (Test-IsImage $out) { $done = $true; break }
    } catch { }
    Remove-Item $out -ErrorAction SilentlyContinue
  }
  if ($done) { $ok++ }
  else { $failed += ("{0}  {1} {2}`n      {3}" -f $s.id, $s.brand, $s.model, $s.imageUrl) }
}

Write-Host ''
Write-Host ("Descargadas: {0}   Ya estaban: {1}   Fallidas: {2}" -f $ok, $skipped, $failed.Count) -ForegroundColor Green
if ($failed.Count) {
  Write-Host ''
  Write-Host 'Estas no se han podido descargar (la web las bloquea o ya no existen).' -ForegroundColor Yellow
  Write-Host 'Abre el enlace, guarda la foto en assets\sneakers con el nombre indicado (p. ej. ZAPS004.webp):' -ForegroundColor Yellow
  $failed | ForEach-Object { Write-Host ("  - " + $_) }
}
Write-Host ''
Write-Host 'Las fotos están en la carpeta assets\sneakers. Súbela a GitHub junto con el resto de archivos.'
