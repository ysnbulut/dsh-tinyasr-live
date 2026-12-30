# Среда выполнения TinyASR

Официальные неизменённые WebAssembly-сборки из [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr), коммит **`39021c5372df3d311c9968583c60331e03ab097b`**, каталог `web/`. Сборка содержит C API распознавания (`tinyasr_*`) и определения языка (`tinylid_*`); TinyASR сообщает версию API **10**.

| Файл | Назначение | Размер, байт | SHA-256 |
|---|---|---:|---|
| `tinyasr-relaxed.wasm` | SIMD + relaxed SIMD, используется при поддержке Node.js | ~881 000 | `02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d` |
| `tinyasr.wasm` | Запасная сборка только с SIMD128 | ~886 000 | `feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7` |

Точные размеры печатает `node scripts/verify-assets.mjs`. `lib/worker.js` проверяет `WebAssembly.validate()` для relaxed-сборки и при необходимости переключается на запасную. Исходный код и лицензия GPL-3.0-or-later доступны в репозитории TinyASR; копия лицензии — `../LICENSE.tinyasr`.
