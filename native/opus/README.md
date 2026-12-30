# opus.wasm

`src/opus/opus.wasm` 是官方 libopus 1.6.1，只多了 `ots3_opus.c` 里的几个导出函数。现成的 JavaScript 版 Opus 都没有带内 FEC 解码或语音补偿模型（deep PLC），所以自己编译。

- 源码：<https://github.com/xiph/opus> 的 `v1.6.1`。模型数据（`dnn/*_data.c`）不在 git 里，在官方发布包里；这里用的是 crates.io 上 `opusic-sys` 0.7.9 附带的那份发布包，其余 `.c` / `.h` 已和 git 标签逐个比对，一致。
- 编译器：`pip install ziglang==0.17.1`（带 clang 和 wasi-libc）。
- `compat/`：Emscripten 4.0.10 的 `system/include/compat/` 里的 `xmmintrin.h`、`emmintrin.h`、`pmmintrin.h`、`tmmintrin.h`、`smmintrin.h`，再加一个只写 `#include <smmintrin.h>` 的 `immintrin.h`。有了它，模型的向量代码能用上 WebAssembly SIMD，快大约 5 倍。

```bash
bash build.sh /path/to/opus-1.6.1 "$PWD/../../src/opus/opus.wasm"
```
