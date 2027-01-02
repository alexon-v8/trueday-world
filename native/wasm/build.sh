#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="$ROOT_DIR/native/wasm/trueday_kernel.cpp"
OUT_DIR="$ROOT_DIR/client/public/wasm"
OUT="$OUT_DIR/trueday_kernel.wasm"

mkdir -p "$OUT_DIR"

if command -v emcc >/dev/null 2>&1; then
  echo "[build:wasm] Using Emscripten (emcc)..."
  emcc "$SRC" \
    -O3 -std=c++17 -fno-exceptions -fno-rtti \
    -s STANDALONE_WASM=1 \
    -s ALLOW_MEMORY_GROWTH=1 \
    -s EXPORTED_FUNCTIONS='["_get_arena_base","_get_arena_size","_kernel_sample_elevation","_kernel_sample_terrain_out","_build_terrain_patch","_step_entity_smoothing","_generate_noise_rgba"]' \
    --no-entry \
    -o "$OUT"
elif command -v clang++ >/dev/null 2>&1 && (command -v wasm-ld >/dev/null 2>&1 || command -v lld >/dev/null 2>&1); then
  echo "[build:wasm] Using freestanding clang++ --target=wasm32 + wasm-ld..."
  # Note: omit -fno-builtin so __builtin_sqrtf / __builtin_floorf lower to native WASM f32.sqrt / f32.floor with zero imports.
  clang++ --target=wasm32 -O3 -std=c++17 -fno-exceptions -fno-rtti -nostdlib \
    -Wl,--no-entry \
    -Wl,--export=get_arena_base \
    -Wl,--export=get_arena_size \
    -Wl,--export=kernel_sample_elevation \
    -Wl,--export=kernel_sample_terrain_out \
    -Wl,--export=build_terrain_patch \
    -Wl,--export=step_entity_smoothing \
    -Wl,--export=generate_noise_rgba \
    -Wl,--initial-memory=2097152 \
    -Wl,--max-memory=8388608 \
    -o "$OUT" \
    "$SRC"
else
  echo "[build:wasm] ERROR: Neither emcc nor (clang++ + wasm-ld) is installed." >&2
  echo "  Install either:" >&2
  echo "    - Ubuntu/Debian: sudo apt-get install -y clang lld" >&2
  echo "    - Or Emscripten SDK: https://emscripten.org/docs/getting_started/downloads.html" >&2
  exit 1
fi

SIZE=$(wc -c < "$OUT")
echo "[build:wasm] Built $OUT (${SIZE} bytes)"

# Verify zero runtime imports via Node WebAssembly API (if node is available)
if command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs");
    const bytes = fs.readFileSync(process.argv[1]);
    const mod = new WebAssembly.Module(bytes);
    const imports = WebAssembly.Module.imports(mod);
    const exports = WebAssembly.Module.exports(mod).map(e => e.name);
    console.log("[build:wasm] Imports:", imports.length, imports);
    console.log("[build:wasm] Exports:", exports.join(", "));
    if (imports.length > 0) {
      console.error("[build:wasm] FAIL: expected 0 imports!");
      process.exit(1);
    }
    if (bytes.length >= 65536) {
      console.error("[build:wasm] FAIL: binary exceeds 64 KB limit!");
      process.exit(1);
    }
  ' "$OUT"
fi
