# ZAPS · Descarga las fotos que faltan (y varias opciones de algunas) a la carpeta "fotos-que-faltan".
# Lo ejecuta "descargar-fotos-que-faltan-WINDOWS.bat" con doble clic.
$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13 } catch { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 }
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'fotos-que-faltan'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
$list = @(
  @('ZAPS024', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/100/300/955/original/599627_01.jpg.jpeg?width=750'),
  @('ZAPS026', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/306/465/original/461782_01.jpg.jpeg?width=750'),
  @('ZAPS031', 1, 'https://sneakernews.com/wp-content/uploads/2007/12/315122_111_a.jpg'),
  @('ZAPS033', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/062/717/916/original/822640_01.jpg.jpeg?width=750'),
  @('ZAPS034', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/296/650/original/394710_01.jpg.jpeg?width=750'),
  @('ZAPS035', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/011/414/159/original/88609_01.jpg.jpeg?width=750'),
  @('ZAPS038', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/113/148/978/original/12154_01.jpg.jpeg?width=750'),
  @('ZAPS041', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/307/132/original/502822_01.jpg.jpeg?width=750'),
  @('ZAPS042', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/086/271/121/original/1144621_01.jpg.jpeg?width=750'),
  @('ZAPS048', 1, 'https://www.flightclub.com/media/catalog/product/0/8/080091_01.jpg'),
  @('ZAPS048', 2, 'https://sneakernews.com/wp-content/uploads/2009/04/tiffany1-570x379.jpg'),
  @('ZAPS048', 3, 'https://sneakernews.com/wp-content/uploads/2009/04/tiffany2-570x379.jpg'),
  @('ZAPS048', 4, 'https://sneakernews.com/wp-content/uploads/2009/04/tiffany3-570x379.jpg'),
  @('ZAPS048', 5, 'https://sneakernews.com/wp-content/uploads/2009/04/tiffany4-570x379.jpg'),
  @('ZAPS049', 1, 'https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-01.jpg'),
  @('ZAPS049', 2, 'https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-02.jpg'),
  @('ZAPS049', 3, 'https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-03.jpg'),
  @('ZAPS049', 4, 'https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-04.jpg'),
  @('ZAPS049', 5, 'https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-05.jpg'),
  @('ZAPS049', 6, 'https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-06.jpg'),
  @('ZAPS050', 1, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-5.jpg'),
  @('ZAPS050', 2, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-1.jpg'),
  @('ZAPS050', 3, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-2.jpg'),
  @('ZAPS050', 4, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-3.jpg'),
  @('ZAPS050', 5, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-4.jpg'),
  @('ZAPS050', 6, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-6.jpg'),
  @('ZAPS050', 7, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-7.jpg'),
  @('ZAPS050', 8, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-8.jpg'),
  @('ZAPS050', 9, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-9.jpg'),
  @('ZAPS050', 10, 'https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-10.jpg'),
  @('ZAPS051', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/078/084/532/original/64795_01.jpg.jpeg?width=750'),
  @('ZAPS052', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/092/494/718/original/195483_01.jpg.jpeg?width=750'),
  @('ZAPS057', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/013/073/original/8609_01.jpg.jpeg?width=750'),
  @('ZAPS062', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/096/977/182/original/147186_01.jpg.jpeg?width=750'),
  @('ZAPS066', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/012/478/271/original/7572_01.jpg.jpeg?width=750'),
  @('ZAPS067', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/111/260/749/original/1635_01.jpg.jpeg?width=750'),
  @('ZAPS069', 1, 'https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/075/779/319/original/705855_01.jpg.jpeg?width=750'),
  @('ZAPS070', 1, 'https://image.goat.com/transform/v1/attachments/product_template_pictures/images/031/730/788/original/DL408_0490.png.png?width=750')
)
$ok = 0; $failed = @()
Write-Host 'Descargando fotos...'
foreach ($x in $list) {
  $out = Join-Path $dir ("{0}_{1}.img" -f $x[0], $x[1])
  try {
    Invoke-WebRequest -Uri $x[2] -OutFile $out -UserAgent $ua -UseBasicParsing -TimeoutSec 40
    if ((Get-Item $out).Length -lt 1000) { throw 'vacia' }
    $ok++; Write-Host ("  OK {0} ({1})" -f $x[0], $x[1])
  } catch {
    Remove-Item $out -ErrorAction SilentlyContinue
    $failed += ("{0} ({1})" -f $x[0], $x[1])
  }
}
Write-Host ''
Write-Host ("Descargadas: {0}   Fallidas: {1}" -f $ok, $failed.Count) -ForegroundColor Green
if ($failed.Count) { Write-Host 'No se han podido bajar:' -ForegroundColor Yellow; $failed | ForEach-Object { Write-Host ('  - ' + $_) } }
Write-Host ''
Write-Host "Listo. Comprime la carpeta 'fotos-que-faltan' (esta junto a index.html) en un zip y subela al chat."
