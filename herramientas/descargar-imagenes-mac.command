#!/bin/bash
# ZAPS · Descarga todas las fotos del catálogo a assets/sneakers/ (Mac y Linux)
# Uso: doble clic (en Mac, la primera vez: clic derecho → Abrir) o en Terminal: bash descargar-imagenes-mac.command

cd "$(dirname "$0")/.." || exit 1
if [ ! -f catalogo.json ]; then
  echo "No encuentro catalogo.json. Deja la carpeta 'herramientas' dentro de la carpeta ZAPS."
  exit 1
fi
mkdir -p assets/sneakers

UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

is_image() {
  [ -f "$1" ] || return 1
  [ $(( $(wc -c < "$1") )) -ge 1000 ] || return 1
  local hex
  hex=$(head -c 12 "$1" | od -An -tx1 | tr -d ' \n')
  case "$hex" in
    ffd8ff*|89504e47*|47494638*) return 0 ;;
    52494646????????57454250*) return 0 ;;
    ????????66747970*) return 0 ;;
  esac
  return 1
}

ok=0; skipped=0; nfail=0; failed=""
# Lee id, imageUrl e imageLocal de cada zapatilla en catalogo.json
while IFS=$'\t' read -r id url local; do
  [ -n "$url" ] && [ -n "$local" ] || continue
  if is_image "$local"; then skipped=$((skipped+1)); continue; fi
  echo "Descargando $id..."
  # Si es una foto de StockX, se prueba también el otro formato de nombre (con y sin "-Product").
  alt=""
  case "$url" in
    *-Product.jpg*) alt="${url/-Product.jpg/.jpg}" ;;
    *images.stockx.com/images/*.jpg*) alt="${url/.jpg/-Product.jpg}" ;;
  esac
  done_ok=0
  for u in "$url" $alt; do
    if curl -fsSL --max-time 40 -A "$UA" -H 'Accept: image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5' -o "$local" "$u" && is_image "$local"; then
      done_ok=1; break
    fi
    rm -f "$local"
  done
  if [ "$done_ok" = 1 ]; then
    ok=$((ok+1))
  else
    nfail=$((nfail+1))
    failed="$failed\n  - $id → guárdala como $local\n      $url"
  fi
done < <(awk -F'"' '
  /"id":/         { id=$4 }
  /"imageUrl":/   { url=$4 }
  /"imageLocal":/ { loc=$4 }
  /^  }/          { print id "\t" url "\t" loc; id=""; url=""; loc="" }
' catalogo.json)

echo
echo "Descargadas: $ok   Ya estaban: $skipped   Fallidas: $nfail"
if [ "$nfail" -gt 0 ]; then
  echo
  echo "Estas no se han podido descargar (la web las bloquea o ya no existen)."
  echo "Abre el enlace y guarda la foto con el nombre indicado:"
  printf "%b\n" "$failed"
fi
echo
echo "Las fotos están en la carpeta assets/sneakers. Súbela a GitHub junto con el resto de archivos."
read -r -p "Pulsa Intro para cerrar..." _
