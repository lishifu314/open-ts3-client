# Third-party notices

This project depends on and links against the following packages at runtime:

## @honeybbq/teamspeak 1.0.0-beta.34

- Project: <https://github.com/HoneyBBQ/teamspeak-js>
- License: MIT
- Copyright: Copyright (c) 2026 BBQ

The SDK implements the TeamSpeak 3/6 voice transport, setup, command, and event layers used by this client. It is installed from npm as a separate dependency and is not vendored into this repository.

```text
MIT License

Copyright (c) 2026 BBQ

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## jsQR 1.4.0

- Project: <https://github.com/cozmo/jsQR>
- License: Apache-2.0, <https://www.apache.org/licenses/LICENSE-2.0>
- Copyright: Copyright 2017 Cosmo Wolfe
- Finds QR codes in the picture of the camera. Its built file is in `gui/vendor/jsqr.js`, unchanged.

## qrcode-generator 2.0.4

- Project: <https://github.com/kazuhikoarase/qrcode-generator>
- License: MIT
- Copyright: Copyright (c) 2009 Kazuhiko Arase
- Draws our own QR codes. Its built file is in `gui/vendor/qrcode.mjs`, unchanged. "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

The text of the MIT license is the same as above.

## ws 8.23.4

- Project: <https://github.com/websockets/ws>
- License: MIT
- Used by the GUI's local browser-audio bridge (loopback WebSocket). Installed from npm; not vendored.

```text
Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>
Copyright (c) 2013 Arnout Kazemier and contributors
Copyright (c) 2016 Luigi Pinca and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## libopus 1.6.1

- Project: <https://opus-codec.org/>, source <https://github.com/xiph/opus>
- License: BSD 3-Clause
- `src/opus/opus.wasm` is built from it with `native/opus/build.sh`. It also contains inline functions from Emscripten's SSE headers (Copyright 2020 The Emscripten Authors, MIT License) and parts of wasi-libc and musl (MIT License, Copyright (c) 2005-2020 Rich Felker, et al.).

```text
Copyright 2001-2023 Xiph.Org, Skype Limited, Octasic,
                    Jean-Marc Valin, Timothy B. Terriberry,
                    CSIRO, Gregory Maxwell, Mark Borgerding,
                    Erik de Castro Lopo, Mozilla, Amazon

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

- Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

- Neither the name of Internet Society, IETF or IETF Trust, nor the
names of specific contributors, may be used to endorse or promote
products derived from this software without specific prior written
permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER
OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Phosphor Icons (@phosphor-icons/core)

- Project: <https://github.com/phosphor-icons/core>
- License: MIT
- `gui/ui/icons.js` holds the outlines of the icons that the interface uses, generated by `scripts/make-icons.mjs`. The snowflake in the app icon (`electron/icon.png`, `electron/tray*.png`, `android/.../ic_launcher_foreground.xml`) is one of them.

```text
MIT License

Copyright (c) 2023 Phosphor Icons

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Inter

- Project: <https://github.com/rsms/inter>
- License: SIL Open Font License 1.1, full text in [`gui/media/inter-LICENSE.txt`](gui/media/inter-LICENSE.txt)
- `gui/media/inter.woff2` is the Latin subset of the variable font, unmodified from the npm package `@fontsource-variable/inter`.

## ZCOOL KuaiLe

- Project: <https://github.com/googlefonts/zcool-kuaile>
- License: SIL Open Font License 1.1, full text in [`scripts/zcool-kuaile-LICENSE.txt`](scripts/zcool-kuaile-LICENSE.txt)
- `scripts/sticker-captions.json` holds the outlines of the few characters that are written on the snowflake stickers, taken from the npm package `@fontsource/zcool-kuaile`. The font itself is not included. The figure on the stickers was drawn for this project.

## Android build only (not part of the npm package)

- **nodejs-mobile 18.20.4** (`libnode.so` + headers): Copyright (c) 2017 Janea Systems, Inc. and Contributors, MIT License; it embeds Node.js and its bundled dependencies (V8, libuv, OpenSSL, ICU, …) under their own licenses. Downloaded by `npm run android:prepare` from the npm package `nodejs-mobile-react-native`; its license file is extracted to `android/libnode/LICENSE-nodejs-mobile.txt`. Not committed to this repository.
- **WebRTC for Android M92** (`libwebrtc.jar`, `libjingle_peerconnection_so.so`): Copyright (c) 2011, The WebRTC project authors, BSD 3-Clause License, with its bundled third-party code under their own licenses (<https://webrtc.org/support/license>). Built by the Jitsi project; downloaded by `npm run android:prepare` from the npm package `react-native-webrtc` 1.92.2 (MIT License, Copyright (c) 2015 Howard Yang), of which nothing else is used. Not committed to this repository.
- **Gradle Wrapper** (`android/gradle/wrapper/gradle-wrapper.jar`, `gradlew`, `gradlew.bat`): Apache License 2.0, Gradle, Inc.

TeamSpeak and the TeamSpeak logo are trademarks of TeamSpeak Systems GmbH. This is an independent client project and is not affiliated with or endorsed by TeamSpeak Systems GmbH. The local test server binaries used during development are not part of this project's source or package.
