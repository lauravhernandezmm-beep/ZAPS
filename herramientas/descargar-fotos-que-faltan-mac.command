#!/bin/bash
# ZAPS · Descarga las fotos que faltan (y varias opciones de algunas) a la carpeta "fotos-que-faltan".
# Uso: doble clic (en Mac, la primera vez: clic derecho → Abrir → Abrir).
cd "$(dirname "$0")/.." || exit 1
mkdir -p fotos-que-faltan
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
ok=0; fail=0; failed=""
get() {
  local out="fotos-que-faltan/$1_$2.img"
  if curl -fsSL --max-time 40 -A "$UA" -H 'Accept: image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5' -o "$out" "$3" && [ $(( $(wc -c < "$out") )) -ge 1000 ]; then
    ok=$((ok+1)); echo "  ✓ $1 ($2)"
  else
    rm -f "$out"; fail=$((fail+1)); failed="$failed\n  - $1 ($2)"
  fi
}
echo "Descargando fotos..."
get ZAPS024 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/100/300/955/original/599627_01.jpg.jpeg?width=750"
get ZAPS026 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/306/465/original/461782_01.jpg.jpeg?width=750"
get ZAPS031 1 "https://sneakernews.com/wp-content/uploads/2007/12/315122_111_a.jpg"
get ZAPS033 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/062/717/916/original/822640_01.jpg.jpeg?width=750"
get ZAPS034 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/296/650/original/394710_01.jpg.jpeg?width=750"
get ZAPS035 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/011/414/159/original/88609_01.jpg.jpeg?width=750"
get ZAPS038 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/113/148/978/original/12154_01.jpg.jpeg?width=750"
get ZAPS041 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/307/132/original/502822_01.jpg.jpeg?width=750"
get ZAPS042 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/086/271/121/original/1144621_01.jpg.jpeg?width=750"
get ZAPS048 1 "https://www.flightclub.com/media/catalog/product/0/8/080091_01.jpg"
get ZAPS048 2 "https://sneakernews.com/wp-content/uploads/2009/04/tiffany1-570x379.jpg"
get ZAPS048 3 "https://sneakernews.com/wp-content/uploads/2009/04/tiffany2-570x379.jpg"
get ZAPS048 4 "https://sneakernews.com/wp-content/uploads/2009/04/tiffany3-570x379.jpg"
get ZAPS048 5 "https://sneakernews.com/wp-content/uploads/2009/04/tiffany4-570x379.jpg"
get ZAPS049 1 "https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-01.jpg"
get ZAPS049 2 "https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-02.jpg"
get ZAPS049 3 "https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-03.jpg"
get ZAPS049 4 "https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-04.jpg"
get ZAPS049 5 "https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-05.jpg"
get ZAPS049 6 "https://sneakernews.com/wp-content/uploads/2017/02/atmos-nike-air-max-1-elephant-print-official-images-06.jpg"
get ZAPS050 1 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-5.jpg"
get ZAPS050 2 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-1.jpg"
get ZAPS050 3 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-2.jpg"
get ZAPS050 4 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-3.jpg"
get ZAPS050 5 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-4.jpg"
get ZAPS050 6 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-6.jpg"
get ZAPS050 7 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-7.jpg"
get ZAPS050 8 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-8.jpg"
get ZAPS050 9 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-9.jpg"
get ZAPS050 10 "https://sneakernews.com/wp-content/uploads/2022/10/jordan-1-lost-and-found-10.jpg"
get ZAPS051 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/078/084/532/original/64795_01.jpg.jpeg?width=750"
get ZAPS052 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/092/494/718/original/195483_01.jpg.jpeg?width=750"
get ZAPS057 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/079/013/073/original/8609_01.jpg.jpeg?width=750"
get ZAPS062 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/096/977/182/original/147186_01.jpg.jpeg?width=750"
get ZAPS066 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/012/478/271/original/7572_01.jpg.jpeg?width=750"
get ZAPS067 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/111/260/749/original/1635_01.jpg.jpeg?width=750"
get ZAPS069 1 "https://image.goat.com/transform/v1/attachments/product_template_additional_pictures/images/075/779/319/original/705855_01.jpg.jpeg?width=750"
get ZAPS070 1 "https://image.goat.com/transform/v1/attachments/product_template_pictures/images/031/730/788/original/DL408_0490.png.png?width=750"

echo
echo "Descargadas: $ok   Fallidas: $fail"
[ "$fail" -gt 0 ] && printf "No se han podido bajar:%b\n" "$failed"
echo
echo "Listo. Comprime la carpeta 'fotos-que-faltan' (está junto a index.html) en un zip y súbela al chat."
read -r -p "Pulsa Intro para cerrar..." _
