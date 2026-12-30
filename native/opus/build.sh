# Builds src/opus/opus.wasm from the official libopus. $1: its source, with dnn/*_data.c; $2: output.
# compat/ has the SSE headers of Emscripten 4.0.10 (system/include/compat), which
# let the model's vector code run as WebAssembly SIMD.
set -e
S=$1; OUT=$2; HERE=$(cd "$(dirname "$0")" && pwd); O=$(mktemp -d)
mk() { sed -n "/^$2 *=/,/[^\\\\]\$/p" "$S/$1" | grep -oE '[A-Za-z0-9_/]+\.c' | sort -u; }
CORE="$(mk opus_sources.mk OPUS_SOURCES) $(mk opus_sources.mk OPUS_SOURCES_FLOAT) $(mk celt_sources.mk CELT_SOURCES) $(mk silk_sources.mk SILK_SOURCES) $(mk silk_sources.mk SILK_SOURCES_FLOAT)"
MODEL="$(mk lpcnet_sources.mk DEEP_PLC_SOURCES)"
cd "$S"
CC="python3 -m ziglang cc -target wasm32-wasi -O3 -msimd128 -fno-math-errno -DNDEBUG -DOPUS_BUILD -DVAR_ARRAYS -DHAVE_LRINT -DHAVE_LRINTF -DHAVE_STDINT_H -DENABLE_DEEP_PLC -Iinclude -Icelt -Isilk -Isilk/float -Idnn -I."
n=0; one() { n=$((n+1)); $CC "${@:2}" -c "$1" -o "$O/$n.o"; }
for f in $CORE "$HERE/ots3_opus.c"; do one "$f" -DPACKAGE_VERSION='"1.6.1"'; done
for f in $MODEL; do one "$f" -I"$HERE/compat" -Disnanf=__builtin_isnan -D__SSE__ -D__SSE2__ -D__SSE3__ -D__SSSE3__ -D__SSE4_1__ -Wno-unused-command-line-argument; done
EX=""; for f in packet pcm encoder encode encoder_ctl encoder_free decoder decode decoder_ctl decoder_free has_fec; do EX="$EX -Wl,--export=ots3_$f"; done
python3 -m ziglang cc -target wasm32-wasi -mexec-model=reactor -O3 -msimd128 "$O"/*.o -o "$OUT" -lm -Wl,--strip-all -Wl,-z,stack-size=1048576 $EX
rm -r "$O"
