# Android APK：构建与验收

APK 里运行的是和桌面版**同一套代码**：

```text
┌─────────────── Android App (com.opents3.client) ────────────────┐
│ MainActivity：全屏 WebView ──http/ws://127.0.0.1:38473──┐       │
│   麦克风/扬声器：getUserMedia + AudioWorklet（浏览器音频后端）  │
│                                                          ▼       │
│ NodeRuntime → JNI → libnode.so（nodejs-mobile 18.20.4）          │
│   assets/nodejs-project：GuiController + gui-server + SDK        │
│   @honeybbq/teamspeak（UDP、握手、EAX）、Opus（wasm）、ws        │
│ VoiceService：前台服务（麦克风），锁屏/后台保持语音               │
└──────────────────────────────────────────────────────────────────┘
```

- TS3 协议、加密、Opus、抖动缓冲、混音都在手机上的 Node 里跑，和桌面版完全相同。
- 界面就是 `gui/`，窄屏时自动切换成手机布局（频道/聊天切换、单列表单、全屏设置）。
- Android 上固定使用"浏览器音频"后端：WebView 的 WebRTC 回声消除、降噪、自动增益照常可用；ffmpeg 相关选项会隐藏。

## 1. 准备（在电脑上，项目根目录）

```powershell
cd open-ts3-client
npm install
npm run android:prepare
```

`android:prepare` 会：

1. 第一次运行时用 `npm pack` 下载 `nodejs-mobile-react-native@18.20.4`（约 100 MB，MIT），**只解出** `libnode.so`（默认 arm64-v8a 和 x86_64）和头文件，放到 `android/libnode/`。不会运行这个包的安装脚本。
2. 同样用 `npm pack` 下载 `react-native-webrtc@1.92.2`（约 35 MB），只解出 Google 的 WebRTC 库（`libwebrtc.jar` 和 `libjingle_peerconnection_so.so`），放到 `android/app/libs/` 和 `android/app/src/main/jniLibs/`。手机共享屏幕要用它。
3. 把 `src/`、`gui/`、Android 入口 `android/node/main.mjs` 和生产依赖复制到 `android/app/src/main/assets/nodejs-project/`（约 4.4 MB）。

**每次改了 `src/` 或 `gui/`，构建 APK 之前都要重新运行一次 `npm run android:prepare`。**
如果还要支持老的 32 位手机：`npm run android:prepare -- --abi arm64-v8a,armeabi-v7a,x86_64`。

## 2. 构建 APK

工具链：AGP 9.2.1、Gradle 9.4.1、NDK 28.2.13676358、CMake 3.22.1、compileSdk/targetSdk 36、minSdk 26（Android 8.0）。
这和 React Native 0.89 用的工具链相同。NDK、CMake 和 SDK 平台第一次同步时，Android Studio 会提示或自动下载。

### 方式 A：Android Studio

1. **File → Open**，选择 项目里的 `android` 这个文件夹（不是项目根目录）。
2. 等 Gradle 同步完成。提示安装 NDK、CMake 或 Android SDK Platform 36 时选同意。
   - 如果报 Gradle 与 JDK 版本不兼容：**Settings → Build, Execution, Deployment → Build Tools → Gradle → Gradle JDK** 选 `jbr-21`（Android Studio 自带）或 JDK 17。
   - 如果 Android Studio 提示把 AGP 升级到更新的版本，可以先不升级。
3. **Build → Build App Bundle(s) / APK(s) → Build APK(s)**。
4. 产物：`android\app\build\outputs\apk\debug\app-debug.apk`。

### 方式 B：命令行

```powershell
cd open-ts3-client\android
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
.\gradlew.bat assembleDebug        # 或 assembleRelease（用调试签名，可直接安装）
```

需要先在 Android Studio 里装好 SDK（`local.properties` 由 Android Studio 自动生成；命令行构建时也可以设置环境变量 `ANDROID_HOME`）。

### 安装到手机

- 把 APK 传到手机上点击安装（需要允许"安装未知应用"），或者
- 数据线连接并开启 USB 调试：`adb install -r android\app\build\outputs\apk\debug\app-debug.apk`

体积：默认带 arm64-v8a 和 x86_64 两种 ABI，`libnode.so` 每种约 60 MB（构建时会去掉调试符号），APK 预计几十 MB。只给真机用时可以 `--abi arm64-v8a`，体积小一半。

## 3. 手机上的验收

**手机连电脑上的 TS3 服务器，不能填 `127.0.0.1`**：在手机上，127.0.0.1 指的是手机自己。

1. 电脑和手机连同一个 Wi-Fi。在电脑上运行 `ipconfig`，记下局域网 IPv4 地址（例如 `192.168.1.10`）。
2. 确认 TS3 服务器监听在所有网卡上（3.13.7 默认就是），并在 Windows 防火墙里放行 **UDP 9987**：
   ```powershell
   New-NetFirewallRule -DisplayName "TS3 voice" -Direction Inbound -Protocol UDP -LocalPort 9987 -Action Allow
   ```
3. 打开 App，允许麦克风和通知。服务器地址填 `192.168.1.10:9987`，填好昵称后连接。
4. 电脑上开一个桌面客户端连同一台服务器，然后逐项检查：
   - [ ] 能互相看到对方，加入同一频道
   - [ ] 互发文字
   - [ ] 双向语音（手机外放时注意回声消除的效果）
   - [ ] 锁屏或切到后台后语音不断
   - [ ] 通知栏"退出"：电脑端应立即看到手机离开，而不是等超时
   - [ ] 公网服务器（用域名）也能连上
   - [ ] 两根手指捏和双击都不会放大页面；设置 → 外观 → 界面大小 调到 120%，页面整体变大，左右不出界，横过来也正常
   - [ ] 切到后台后让别人发私聊、戳一下、在频道里 @ 你：弹出通知，点一下打开那段聊天
   - [ ] 聊天里按住一条消息出菜单，往左拉是回复；按住头像是 @；表情按钮打开面板，返回键先关面板
   - [ ] 表情面板“我的”里点加号，能从相册一次选几张
   - [ ] TeamSpeak 6 服务器：电脑上共享屏幕，手机上看，点全屏会横过来，返回键退出全屏
   - [ ] 手机上共享屏幕：语音页右上角的按钮，同意系统的询问，切到别的软件，电脑上能看到；把手机横过来画面跟着变；通知里点“停止共享”会停

### 调试

- `adb logcat -s OTS3 OTS3-NODE OTS3-WEB`：分别是 Java 层、Node 后端的输出、网页控制台。
- 调试版 APK 可以在电脑 Chrome 打开 `chrome://inspect`，直接调试手机上的界面。
- 启动失败时界面会直接显示真实原因：出错的步骤、错误和调用栈，以及运行环境（Node 版本、有没有 ICU/Intl/WebAssembly）。可以选中文字，或者点"复制错误信息"发给我；"退出应用"会结束进程，下次打开重新启动 Node。
- 手机上 Node 的完整输出保存在应用私有目录的 `files/node-log.txt`（超过 512 KB 从头写），同时也在 logcat 的 `OTS3-NODE` 标签里。
- 看到"无法加载 Node 运行时"并且提示内存页大小时，见下面的已知限制第 1 条。

## 4. 已验证 / 未验证

本轮在云端实际做过的：

- SDK 在 **Node 18.20.4**（与 nodejs-mobile 同版本）上的加密输出和 Node 22 **逐字节一致**：身份公钥、TS3/TS6 两种 UID、EAX、CMAC、Ed25519 共享密钥、ECDH→整包加密、RSA puzzle；ECDSA 签名两个版本互相验证都通过。Node 18.20.4 本身就有 SDK 用到的 `AbortSignal.any` 和 `Symbol.dispose`。
- Node 18 上：单元测试全过，`gui-smoke` 11/11，回环语音冒烟每个方向 50/50 帧，**后端跑在 Node 18 上的真实 Chromium 音频端到端 15/15**。
- `android:prepare` 真实下载并解出 libnode（Node 18.20.4，arm64-v8a 和 x86_64），资源目录用 Node 18 模拟手机方式启动，服务正常响应。
- JNI 启动器用真实的 `node.h`/V8 头文件通过 clang 语法检查；Java 源码通过语法解析；XML 资源格式正确；手机尺寸界面截图检查过，没有横向溢出。

**没有做到的**（云端没有 Android SDK、Gradle、NDK，也没有真机）：

- Gradle 构建本身：AGP/NDK 下载、CMake 链接 `libnode.so`、APK 打包。
- 真机运行：WebView 麦克风授权、AudioWorklet 在 Android WebView 里的表现、前台服务、锁屏语音、连接真实服务器。

请按第 2、3 节构建并验收，把出错信息发给我。

## 5. 已知限制

1. **16 KB 内存页设备**：nodejs-mobile 18.20.4 预编译的 `libnode.so` 按 4 KB 对齐。在使用 16 KB 内存页的设备上（Android 15 以后的少数新机型）可能无法加载，Android 16 对此提供兼容模式。目前绝大多数手机使用 4 KB 内存页。
2. **没有 ICU**：nodejs-mobile 的 `libnode.so` 编译时关掉了 ICU（`--with-intl=none`），所以手机上的 Node 没有 `Intl`，`normalize()` 什么都不做，带 `\p{…}` 的 Unicode 属性正则在加载模块时直接报语法错误。`npm run android:prepare` 会把依赖里已知的 `\p{Cc}`、`\p{Cs}` 改写成等价的码点范围；遇到别的属性正则会直接失败并列出文件，避免装到手机上才出错。界面跑在 WebView 里，WebView 有完整的 ICU，不受影响。
3. **Node 版本**：手机上是 Node 18.20.4，SDK 声明要求 Node ≥ 22.12。上面的兼容性验证全部通过，但 SDK 以后升级可能用到 Node 18 没有的 API，升级 SDK 后需要重新验证。
4. **输出设备**：Android WebView 不支持 `setSinkId`，扬声器、听筒、蓝牙耳机的路由由系统决定，界面里不显示扬声器选择。
5. **共享手机屏幕**：WebView 抓不到屏幕，所以画面和给每个人的连接都在 App 里（`ScreenShare.java`、`ScreenSource.java`，编码器在 `org/webrtc/PhoneEncoderFactory.java`），页面（`gui/ui/phone-share.js`）只负责指挥和传消息。没有手机里的声音。锁屏或在状态栏里停止时，共享会结束，这是系统规定。
6. **后台运行**：已经用前台服务、唤醒锁和 Wi-Fi 低延迟锁保持运行。部分厂商系统（MIUI、ColorOS 等）的省电策略仍可能杀掉后台应用，需要在系统设置里允许"后台运行"或"自启动"。
7. **Node 只能启动一次**：nodejs-mobile 在同一个进程里不能重启 Node。所以通知栏"退出"会结束整个进程，再次打开 App 时重新启动。
8. **发布签名**：release 构建使用调试签名，只适合自己安装。要上架或分发，需要换成自己的 keystore。
