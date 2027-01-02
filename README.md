# TSnow

TeamSpeak 3 和 6 的第三方安卓客户端，雪花主题界面。项目名还是 open-ts3-client。

**下载**：[最新版本](https://github.com/lishifu314/open-ts3-client/releases/latest)。下 `-android.apk`，Android 8 以上能用。每一版更新了什么见 [更新记录](CHANGELOG.md)。

电脑版停在 [0.8.0](https://github.com/lishifu314/open-ts3-client/releases/tag/v0.8.0)，不再更新，也不再测试；代码还留着，下面写“电脑上”的说的是那一版。

下面是给开发的人看的。

一个**能真正连上 TeamSpeak 3 服务器、并能进行全双工语音对话的开源客户端 CLI**。

它复用了 MIT 许可的纯协议 SDK [`@honeybbq/teamspeak`](https://github.com/HoneyBBQ/teamspeak-js) 处理 TS3 握手、RSA puzzle、UDP 加密、身份、命令和语音事件，并用官方 libopus 1.6.1 编译出的 WebAssembly（[`native/opus`](native/opus)）在 Node.js 进程内完成 Opus 编解码；本项目实现了命令行客户端、身份持久化、频道/用户展示、文字聊天、VAD、麦克风采集、扬声器播放、语音状态同步和可复现测试。

> 当前状态：已在本地 **TeamSpeak 3 Server 3.13.7** 上实测通过：双客户端连接、文字中继、双向完整语音链路（真实 Opus 编解码 + TS3 服务器中继 + 播放队列），以及两个真实 CLI 进程分别使用 ffmpeg 音频输入设备和 ffplay 输出设备的端到端语音传输。

这是非官方的客户端，与 TeamSpeak Systems GmbH 无关；没有使用官方客户端的代码或闭源库。

## 已验证的能力

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 连接真实 TS3 服务器 | 通过 | UDP 9987，本地服务器 3.13.7 |
| 身份生成与持久化 | 通过 | 默认生成安全级别 8 的 TS3 Identity，保存为私有身份文件 |
| 频道 / 客户端展示 | 通过 | 有完整列表权限时请求完整列表；否则回退到连接实时视图 |
| 频道文字消息 | 通过 | `--message` 发送，收到消息时在终端打印 |
| 麦克风采集 | 通过 | ffmpeg 采集为 48 kHz / 单声道 / 16-bit PCM，20 ms 一帧 |
| Opus 编解码 | 通过 | 官方 libopus 1.6.1 编译的 WASM（`src/opus/`），全双工，每客户端独立解码器 |
| 语音发送与接收 | 通过 | `VoiceSession` 发送 Opus 帧、VAD 结束后发空帧、按发言者解码 |
| 扬声器播放 | 通过 | ffplay 通过管道接收 PCM；持续 20 ms 节奏、欠载补静音、500 ms 队列上限 |
| 静音 / 设备状态同步 | 通过 | 输入/输出静音与硬件标记同步到 TS3 服务器 |
| 语音帧回显（旧模式） | 通过 | `--echo-voice` 只回显收到的非空语音帧，不做本地播放 |
| 自动重连 | 默认开启 | 使用 SDK `defaultClientShouldRetry`；`--no-reconnect` 可关闭 |

## 图形界面

手机应用和电脑版（Electron，已停在 0.8.0）用的是同一套页面。它复用同一套 `@honeybbq/teamspeak` SDK 与
`src/gui/*`（controller + 本机 loopback HTTP/SSE 服务），前端是 `gui/` 下的纯静态页面。

```powershell
cd open-ts3-client
npm install        # 含 electron（devDependency）
npm run gui        # 在电脑上打开界面
```

界面功能（电脑和手机是同一套页面）：

- **频道**：频道树、分隔频道、密码和人数限制；创建、编辑、删除、移动频道，建子频道，把一个频道的人都带过去。
- **聊天**：频道聊天和私聊，每个频道、每个人各留最近 500 条，只存在本机（`聊天记录` 里可以关掉或清空）；对方不在线时改发离线留言。引用回复，点引用跳到原来那条；@人 和 @所有人；在聊天里搜索（Ctrl+F），在私聊列表里搜所有私聊。支持 BBCode 和链接；图片直接显示在聊天里，点开能放大；视频点一下就放；手机上从相册选、当场拍，电脑上可以粘贴截图、拖文件进来。
- **撤回、表态、转发**：长按一条消息。前两样和“正在输入”走 TeamSpeak 的插件命令（`src/gui/side-notes.mjs`），只有本程序认得，别的客户端里消息还在，撤回后会说是谁。
- **语音消息**：录一段发进聊天，文件存在频道文件里；聊天里的音乐和语音直接能放（`gui/ui/voice-note.js`）。
- **睡眠定时**：语音面板里，到点自动断开。
- **二维码**：扫一扫进频道、加好友；自己的和频道的二维码能存、能发。见下面一节。
- **表情包**：自带一套 24 个会动的雪花表情；“我的”放自己上传的、从聊天里收藏的图；“服务器”是同一台服务器上所有人共用的，都能往里放。见下面一节。
- **音效板**：点一下，频道里的人都听得到。自带 18 个，也能从自己的音乐或视频里截一段；“服务器”那一份是大家共用的。电脑上可以设快捷键，游戏里按也有效。见下面一节。
- **密语**：按住说、点一下锁定，只有对方听得到。
- **成员**：戳一下、移动、踢出频道、踢出服务器、封禁、投诉、单独调音量、只对我静音、好友、备注、给发言权。
- **头像**：裁剪、旋转、自动压缩到服务器允许的大小；手机上可以直接拍照。
- **权限**：给人加服务器组、换频道组；新建、改名、删除组；112 项常用权限有中文名，其余显示代号；权限密钥、封禁列表、投诉。
- **文件**：频道文件的浏览、上传、下载、改名、删除、文件夹。TeamSpeak 6 服务器把文件放在 S3 存储时也能用。点一个文件先看，不下载（`gui/ui/file-view.js`）：图片、视频、声音、文字在软件里看，别的交给手机上的软件；要留才存。
- **屏幕共享**（要 TeamSpeak 6 服务器）：电脑上共享整个屏幕或一个窗口，手机上共享手机屏幕，两边都能看，见下面一节。
- **提示音和横幅**：有人进出频道、私聊、戳一下、叫你或回复你、闭麦、断线都有声音；没在看的那段聊天来了消息，会从上面弹出来，点一下就打开。切到后台后弹系统通知，还能直接在通知里回复。频道里的消息可以选都提醒，或者只提醒叫你的；也可以点开一个人，关掉他的提醒。见下面一节。
- **打开就进上次的频道**：启动后自动连上次的服务器、回到上次的频道，闭麦、关语音也和上次一样；没网时会自动再试几次。可以关掉。
- **窗口**（电脑）：游戏悬浮窗显示谁在说话，鼠标点得过去；关掉窗口后可以留在托盘里继续语音。
- **手机手势**：左右滑动换页；在聊天里往右滑返回列表，往左滑回复那条消息。长按语音条，可以改它放在哪些页面。
- **更新**：每天去 GitHub 的发布页看两次，有新版本就提示。在 我 → 关于和更新 里可以马上检查、直接下载安装，下载断了会接着下，装之前核对校验和。
- **说话方式**：一直开麦、说话才开、按住才开；没有麦克风时也能进来只听；窗口内的按键，以及电脑上在游戏里也有效的全局闭麦键。
- **身份**：导出和导入。只认本程序和 `@honeybbq/teamspeak` 的格式，不能导入官方客户端的身份文件。

服务器拒绝时，提示里会写明缺哪一项权限。频道图标只保存在本机，别人看不到。

同机开两个实例（用于双客户端验收）：给第二个实例设不同的配置文件与端口，并在连接表单里填不同的
身份文件与昵称：

```powershell
$env:OTS3_CONFIG_FILE="$HOME\.open-ts3-client\gui-b.json"; $env:OTS3_GUI_PORT="38474"; npm run gui
```

无需服务器和声卡的 GUI 后端回归：`npm run gui-smoke`。在真实服务器上把上面的功能逐项试一遍：

```powershell
npm run feature-check                                 # 本地测试服 127.0.0.1:9987
npm run feature-check -- 127.0.0.1 --key 权限密钥      # 连管理功能一起试
```

它用两个临时身份连接，自己建频道和权限组，试完全部删掉。不要拿公共服务器试：两个客户端会连发几十条命令。

### 引用、@人和表情，别的客户端看到什么

TeamSpeak 的消息只有文字，所以这些都写成别的客户端也读得懂的样子：

- 引用是 `> 名字：原话` 加一个空行，后面是回复。官方 TeamSpeak 6 客户端会显示成引用，TeamSpeak 3 里就是这几行字。
- @人 是 `@昵称 `。别人用官方客户端手打也算，一样会提醒。
- 雪花表情是一小段文字，比如 `[雪花 哈哈]`，本程序显示成动画，别的客户端看到这几个字。
- “我的”和“服务器”里的表情是频道文件的链接，官方客户端点开能下载。文件放在默认频道的 `stickers` 文件夹：里面是大家共用的，`stickers/sent` 里是各人发过的，同一张图只传一次。默认频道不让上传时，改放当前频道。

上传的图会缩到 512 像素以内，动图保持原样，最大 2 MB。看过的图片和表情存在本机（最多 160 MB），再看不用重新下载。

### 手机在后台时的消息

- 应用开着时，通知栏里一直有一条，写着在哪个频道、几个人，能直接闭麦（`VoiceService.java`，内容来自 `alerts.mjs` 的 `status()`）。它在，语音和消息就不断；点上面的“退出”才是真的关掉。
- **正在放的歌**单独有一条（`SongControls.java`），锁屏上也能看歌词、切歌。内容来自 `src/gui/now-playing.mjs`：页面睡着时它让 `song-site.mjs` 继续看着，但问得少得多，等这首该放完的时候、机器人改昵称的时候再问，最多 20 秒一次，没放歌时一分钟一次。歌词只在屏幕亮着时换行。耳机按键故意不接：在这里暂停是所有人一起停。
- **桌面小组件**：`Widgets.java` 管内容和按钮，`WidgetArt.java` 画底图和头像，布局在 `res/layout/widget_*.xml`。没有手机也能看样子：`python3 scripts/preview-widgets.py --sheet out.png`，它照着布局文件画，选小组件时的预览图也是它生成的。软件没开时小组件只负责打开软件。
- **聊天里的文件**：`ChatFiles.java`。用别的软件打开时，文件先到缓存里（`cache/opened`，两天后删），由 `OpenedFile.java` 只把这一个文件交给那个软件；存下来的进相册的 TSnow 或 下载/TSnow。安装包只存，不直接打开。
- **从别的软件分享进来**：`ShareIn.java` 收下，`gui/ui/share-in.js` 问要做什么。文件不复制，页面从 `/shared/<编号>` 直接读，按了发送才会发出去。
- 通知走两条路：后台服务（`NoticeFeed.java`）和页面都会交给 `Notices.java`，先到的那份弹出来，同一条不会弹两次。界面被系统收走了也照样有。该不该提醒由 `src/gui/alerts.mjs` 决定，电脑和手机用的是同一份。
- 很多手机默认不让应用弹横幅、过一会儿就停掉后台。我 → 提示音和通知 → “手机允许了吗” 里能看到哪一项没开，点一下就到系统的设置页。小米、OPPO、vivo、华为、荣耀这些还要另外允许“自启动”。
- 同一页最下面的“试一下”会在 8 秒后真的发一条，回来就写着结果：手机收下了、手机没让它出来、手机把后台的软件停了多久，还是根本没收到。`Background.java` 每两秒看一次表，发现表停过就知道软件被停过；它还在后台放一段听不见的声音，很多手机不会停正在放声音的软件，不想要可以关掉“后台防停”。

### 二维码

- 里面是一条普通的 TeamSpeak 链接，`ts3server://地址?port=…&cid=…`，官方客户端也认得。多出来的 `sid`（服务器标识）、`friend`（对方的唯一标识）和名字只有本程序会看。
- 带密码的二维码，谁拿到都能进，所以可以选不带。
- 手机上点别处的 `ts3server://` 链接也会打开本程序；要离开现在的服务器时总会先问。
- 代码：`gui/ui/invite.js` 写和读链接，`gui/ui/scan.js` 是扫一扫和二维码，`gui/scan-worker.js` 在后台找二维码。

### 聊天里的视频

- mp4、mov、m4v、3gp、webm 能直接放，最大 400 MB；手机解不了的格式会提示存下来看。12 MB 以下的会先显示第一帧。
- TeamSpeak 只能从头传文件，所以边放边存到本机（`videos` 文件夹，最多 500 MB，久没看的先删）。拖到还没传到的地方要等一下。关掉播放 20 秒后就停止下载。
- 代码：`src/gui/videos.mjs`。

### 音效板

- 声音混进自己说的话里一起发出去，所以别人用什么客户端都听得到，他们看到的是你在说话。闭着麦也能放；放的那几秒别人会看到你没闭麦。
- 自己加的音效最长 15 秒，存成 Opus，音量自动调到一样大。“我的”在配置文件旁边的 `sounds` 文件夹；“服务器”是默认频道的 `sounds` 文件夹，要有上传文件的权限才能往里放。
- 自带的 18 个声音是 `scripts/make-sounds.mjs` 算出来的，不是从别处录的。
- 代码：`src/gui/sounds.mjs` 管文件和播放，`gui/ui/sounds.js` 是音效板，`gui/ui/sound-cutter.js` 是截取，`electron/sound-keys.mjs` 是快捷键。

### 屏幕共享

- 只有 TeamSpeak 6 服务器有这个功能。连上以后，频道聊天的上边会出现共享按钮；别人在共享时，那里会出现“观看”。
- 画面用 WebRTC 直接从共享的人传给每个看的人，服务器只传连接用的消息。看的人能知道共享的人的 IP 地址，反过来也一样。
- 三档清晰度：流畅 720p30、清晰 1080p30、游戏 1080p60。每多一个人看，上传就多一份；最多 8 个人。
- 两边的网络都比较严格时不能直连（手机流量、校园网、公司网常见），要有一台中转服务器（TURN）。设置 → 屏幕共享 里可以填，共享的人和看的人有一边填了就行。同一页的“检测我的网络”会说这台机器能不能直连。
- 连不上时，看的人和共享的人都会看到原因；第一次没连上会自动再试一次。

有公网 IP 的 Linux 服务器上可以用 [coturn](https://github.com/coturn/coturn) 搭一台中转，把下面的公网 IP 和密码换成自己的：

```bash
docker run -d --name turn --restart unless-stopped --network host coturn/coturn \
  -n --fingerprint --lt-cred-mech --realm=ts --user=ts:换成密码 \
  --external-ip=公网IP --listening-port=3478 --min-port=49160 --max-port=49200 --no-tls --no-dtls
```

防火墙和云服务器的安全组要放行 TCP/UDP 3478 和 UDP 49160–49200。客户端里填 `公网IP:3478`、用户名 `ts` 和密码。中转的画面都走这台服务器的带宽，每个人 2.5–8 Mbps。

- 代码：`src/gui/screen-share.mjs` 收发消息，`gui/ui/share.js` 是画面，`gui/ui/ice.js` 找两边能通的地址，`electron/screen-source.mjs` 列出屏幕和窗口。

### 界面与点歌站

- 冰和雪：面板是冰片，背景取自正在放的封面。设置 → 外观 里可以选冰片或简洁、调冰晶的深浅，用调色板选雪花、背景和按钮的颜色。冰片和冰晶由 `scripts/ice-art.py`、`scripts/crystal-art.py` 算出来，只有明暗没有颜色，切成九块由 `gui/ice.css` 拉伸
- 手指不能缩放页面，大小只由“界面大小”决定。
- 窗口窄于 1060 px 时，右侧的语音面板改为从下面弹出。
- 手机上一次只显示一屏，四个页面并排放在一个会停靠的横向滚动区里（`gui/ui/swipe.js`），由浏览器自己滚；返回键逐层退回，退到频道列表后转到后台，语音不断。
- “点歌”页有两种，在 我 → 点歌站 里选，点歌页右上角的 ⋮ 里也能换：**原生**是自己的界面，见下面一节；**网站**是网站本来的样子。网站那一种显示设置里的点歌站网址（只接受 https，留空则隐藏这一页）。自己打包时可以在项目根目录放一个 `defaults.local.json`，写 `{ "musicUrl": "https://…" }`，装好就带着这个网址；这个文件不进仓库。它不是 iframe：点歌站禁止被内嵌
  （`X-Frame-Options: DENY`），登录 Cookie 又是 `SameSite=Lax`。桌面端由 `electron/music-view.mjs` 用独立的
  `WebContentsView` 显示，安卓由 `MusicPanel.java` 用第二个 WebView 显示；页面只通过 `gui/music-host.js` 告诉外壳位置。
- 点歌站有单独的存储，登录会保留；它没有麦克风权限，也访问不到本机语音接口。切到别的页面时会隐藏，安卓上还会暂停。
- 手机上翻页时，滑动的是点歌页的一张截图（`SitePicture.java`），停稳了才换成真网站（`MusicPanel.java`）：另一个 WebView 跟不上手指，叫醒它也要一会儿。启动几秒后会先在后台把网站打开。点隔得远的标签时直接过去，不经过中间的页（`gui/ui/swipe.js`）。

### 原生点歌页

- 点歌站是 [tsmusicbot](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot)，前面可以有一道口令门，没有也行。`src/gui/song-site.mjs` 替页面去问它：页面自己带不了它的 Cookie，也显示不了它的封面。
- 口令只用来换登录 Cookie（`POST /login`），换到以后存在配置文件里，口令不存。在手机上，网站页登录过的 Cookie 会直接拿来用（`OTS3Shell.musicCookies`）。
- 只在有人看着点歌页时才去问，放歌时每 2.5 秒一次，没放歌时 6 秒一次；切走、锁屏就停。平时只问 `/api/bot` 里的当前这首，换歌、队列长短变了或者过了 20 秒才读整个队列，它有几十 KB。
- 哪一个机器人是自己查出来的：先问 `/api/bot`，不行就从网站的页面里找编号，再不行会让人填。
- 删歌和跳到某一首之前会先看一眼最新的队列，按歌找位置，免得别人刚动过队列就删错。
- **歌单**是点歌站的 `/site/playlists`，所有人共用一份。同名会覆盖，一张最多 200 首，更长的会分成几张。
- **导入**：`src/gui/song-links.mjs` 从分享文字里认出链接，短链接只跟网易云、QQ 音乐、酷狗和 Spotify 自己的跳转。Spotify 的歌机器人放不了，逐首在网易云和 QQ 音乐里找同名、同歌手、长度差不多的那首。很多首一起加时一首一首来，YouTube 的更慢，随时能停。
- **歌词逐字**：点歌站只给每句的时间。每个字的时间由软件自己去取（`src/gui/song-words.mjs`）：先问网易云，没有就让点歌站在酷狗搜到同一首，再按文件编号取酷狗的歌词。只发歌的编号、歌名和时长。别处来的歌词，各句开始的时间对不上就不用。都没有时按字数把一句的时间分给每个字，是估的。歌词快慢和小雪花在 ⋮ 里调。
- **账号**：默认是访客。⋮ → 点歌站账号 里能用机器人网页后台的用户名和密码登录，只留 Cookie，不存密码。管理员能决定访客能做什么。“上一首”和“放队列里的某一首”机器人不给访客，访客点的时候换成“马上放这首，再去掉原来那一条”。
- **AI 点歌**：`src/gui/song-ai.mjs` 把大家的话、正在放的和排着的歌交给点歌站的 `POST /site/ai/chat`，要它只回歌名和歌手，再一首首去搜，搜不到的会标出来。回答是一整段 JSON、流式的，或者就是几行字，都认得。
- 代码：`gui/ui/songs.js` 是页面，`src/gui/song-lyrics.mjs` 读各种格式的歌词。

### GUI 音频（第 2 轮）

- **默认使用"浏览器音频"后端**：麦克风和扬声器由界面里的 `getUserMedia` + AudioWorklet 处理，带 Chromium WebRTC 的回声消除、降噪和自动增益（可在设置里分别开关），支持选择扬声器；PCM 通过本机回环 WebSocket（`/api/audio`，只接受本界面来源）与后端交换。设置里也可以切回"ffmpeg / ffplay"后端（与命令行版相同，带可选滤镜）。
- **音质**：编解码器跟着所在的频道（Opus Voice 单声道，Opus Music 立体声）。码率默认"跟随频道"，用官方 SDK 文档里每一档的码率（Opus Voice 每档 4096、Opus Music 每档 7200 bit/s，如 Music 10 档是 79.2 kbps），但不低于 48 kbps；也可以固定为省流量 24 / 标准 48 / 清晰 64，或 6–96 kbps 自定义。换频道、别人改频道设置都马上生效，不用重开语音。
- **立体声麦克风**：在 Opus Music 频道里，浏览器方式会用两个声道采集。打开回声消除、降噪或自动调大小时，浏览器会把声音处理成单声道，也会削掉高音，所以对着麦克风放音乐时要把这几项关掉。手机和 ffmpeg 方式仍是单声道采集。
- **接收端**：每个发言者一个抖动缓冲（按 seq 排序、去重、迟到丢弃、自适应预缓冲 40–200 ms），多人同时说话时按 20 ms 时隙混音。听起来在放歌的人（5 秒以上几乎没有停顿，比如点歌机器人）缓冲 0.5–2 秒，一次卡顿需要的深度会留五分钟再慢慢收，扛得住网络卡顿；说话的人仍是最多 240 ms。自己半分钟没说话时，听别人说话的缓冲也放宽到最多 0.8 秒。
- **卡顿之后**：网络停顿后一大批包同时到，缓冲最多容下 2 秒，不丢；说话的人按基音周期放快并跳过真正的静音（留 120 ms），放歌的只慢慢追。整个进程卡住时，时钟先让出一轮把收到的包读完再混音，不拿补偿帧去填。
- **混音**（`src/mixdown.mjs`）：按 2.5 ms 一块算增益的限幅器，和超过满幅时整体压低，不削顶，约 0.25 秒恢复。可选“说话时歌变小”（−10 dB）。
- **丢包**：说话时每个包带上一帧的副本（Opus 带内 FEC），丢一个包能从下一个包里恢复；恢复不了的由 Opus 自带的语音模型（deep PLC）补上。音乐没有带内 FEC。
- 设置面板里有实时语音统计：码率、丢失/补偿/迟到/乱序、抖动、缓冲深度、编解码每帧用时、进程卡住的次数等。

## Android APK

`android/` 是 Android Studio 工程：App 里用 nodejs-mobile（Node 18.20.4）跑**同一套** Node 后端（SDK、抖动缓冲、Opus、GUI 服务），WebView 显示同一套界面，窄屏时自动切换成手机布局；音频走 WebView 的麦克风和扬声器，带 WebRTC 回声消除、降噪和自动增益。

播放走 `NativePlayback.java`（AudioTrack，音频优先级线程）：环形缓冲 40–160 ms，断流后加深，平稳一分钟以上再逐步缩回（每断一次，要平稳的时间就更长）。它每秒报一次平均水位，混音时钟据此调快慢（最多 0.4%），两边的时钟差就不会越积越多。来电、耳机断开也在这里处理。

```powershell
npm install
npm run android:prepare      # 下载并解出 libnode，打包后端资源
# 然后用 Android Studio 打开 android/ 文件夹 → Build APK(s)
# 或命令行：cd android; .\gradlew.bat assembleDebug
```

构建步骤、手机验收清单（手机要填电脑的局域网 IP，不能填 127.0.0.1）、调试方法和已知限制见 [`docs/android.md`](docs/android.md)。

## 环境与安装

要求：

- Node.js **>= 22.12**（实测 Node.js 24.19.0）
- npm
- `ffmpeg` 与 `ffplay` 在 `PATH` 中（实测 FFmpeg 9.0.2）
- 可访问的 TeamSpeak 3 服务器；Windows 下使用 dshow 设备名

```powershell
cd open-ts3-client
npm install
npm test
npm start -- --help
```

`npm test` 当前覆盖 **245 个单元测试**：参数解析、身份持久化、终端安全显示、等待/中止、PCM 分帧、VAD、ffmpeg 参数与滤镜链、码率档位、频道的编解码器和音质、Opus 编解码与调优、抖动缓冲（排序/去重/迟到/丢包补偿/延迟突增/回绕/重同步/自适应）、多人混音、浏览器音频桥协议、VoiceSession 的发送/接收/静音/清理逻辑、密语和按住说话、每人音量，以及界面用到的 TS3 功能（对着一个内存里的替身服务器，文件走真实 TCP；替身也能扮成 TeamSpeak 6，带 S3 文件和屏幕共享的消息）。

`npm run bench -- <录音文件> --rates 32,48,64 --out <目录>` 可离线对比各档码率的帧大小、编解码耗时，并导出解码后的音频试听。

## 完整语音快速开始

先列出录音设备（Windows / ffmpeg dshow）：

```powershell
npm start -- --list-audio
```

输出示例（本机）：

```text
平台: win32
录音设备（ffmpeg dshow audio）:
  [0] 麦克风 (2- S21)
  [1] 麦克风阵列 (2- 适用于数字麦克风的英特尔® 智音技术)
  [2] CABLE Output (VB-Audio Virtual Cable)
```

### 全双工语音

```powershell
npm start -- --addr 127.0.0.1:9987 --nickname my-client --voice
```

这会同时启动麦克风采集和扬声器播放。按 `Ctrl+C` 退出时会发送语音结束标记、关闭音频子进程、打印语音统计并断开连接。

### 只听 / 只说

```powershell
# 只接收并播放，不打开麦克风
npm start -- --addr 127.0.0.1:9987 --nickname listener --no-mic

# 只采集并发送，不打开扬声器
npm start -- --addr 127.0.0.1:9987 --nickname talker --no-playback
```

### 指定设备、码率、音量与 VAD

```powershell
npm start -- --addr 127.0.0.1:9987 --nickname my-client --voice `
  --input-device "麦克风 (2- S21)" `
  --vad-threshold 0.005 --quality clear --volume 80
```

- `--vad-threshold 0` 表示不做静音门控，所有麦克风帧都编码发送。
- Windows 上不传 `--input-device` 时，自动选择 dshow 音频设备列表的第一项。
- 默认输出到系统默认播放设备；当前尚未提供扬声器设备选择参数。
- Linux 默认使用 ffmpeg `pulse` 输入，macOS 默认使用 `avfoundation` 输入；可通过 `--input-format` 和 `--input-device` 覆盖。
- `ffmpeg` / `ffplay` 不在 PATH 时，可设置 `FFMPEG_PATH` / `FFPLAY_PATH`。

### 仅回显语音帧

```powershell
npm start -- --addr 127.0.0.1:9987 --nickname echo-bot --echo-voice
```

`--echo-voice` 与 `--voice`、`--no-mic`、`--no-playback` 互斥；它用于协议帧级回显，不是完整语音模式。

### 文字与常用连接命令

```powershell
# 发送一条文字消息并监听 5 秒
npm start -- --addr 127.0.0.1:9987 --nickname my-client `
  --message "hello from open-ts3-client" --listen-ms 5000

# 服务器密码与初始频道
npm start -- --addr ts.example.com:9987 --nickname my-client `
  --server-password "your-server-password" --default-channel "Lobby"
```

## 选项

| 选项 | 说明 |
| --- | --- |
| `--addr <host[:port]>` | 服务器地址，端口默认 9987 |
| `--nickname <name>` | 昵称 |
| `--server-password <password>` | 服务器密码 |
| `--default-channel <name>` | 初始频道名 |
| `--channel-password <password>` | 初始频道密码 |
| `--identity-file <path>` | 身份文件路径，默认 `~/.open-ts3-client/identity.txt` |
| `--no-reconnect` | 关闭断线自动重连 |
| `--connect-timeout-ms <ms>` | 连接超时，默认 15000 |
| `--message <text>` | 连上后向当前频道发文字消息 |
| `--voice` | 启用完整全双工语音 |
| `--no-mic` | 只接收并播放语音（自动启用语音模式） |
| `--no-playback` | 只采集并发送语音（自动启用语音模式） |
| `--input-device <device>` | 录音设备名（Windows 为 dshow 设备名） |
| `--input-format <format>` | 覆盖 ffmpeg 输入格式 |
| `--vad-threshold <0..1>` | VAD 归一化 RMS 门限，默认 `0.005`；`0` 表示始终发送 |
| `--quality <档位>` | 音质档位：`economy`（24 kbps）/ `standard`（48 kbps，默认）/ `clear`（64 kbps） |
| `--bitrate <kbps>` | 自定义 Opus 码率，范围 `6–96`（更高会超过 TeamSpeak 单帧 484 字节上限）；给出时覆盖 `--quality` |
| `--no-highpass` | 关闭 80 Hz 高通滤波（默认开，约 +0 ms） |
| `--no-denoise` | 关闭 afftdn 降噪（默认开，约 +20 ms） |
| `--agc` | 开启 speechnorm 自动增益（默认关，约 +20 ms） |
| `--volume <0..100>` | ffplay 播放音量，默认 `100` |
| `--echo-voice` | 只回显其他客户端的非空、非耳语语音帧 |
| `--list-audio` | 列出录音设备后退出（Windows / ffmpeg dshow） |
| `--listen-ms <ms>` | 监听指定毫秒后退出；默认 `0` 表示持续运行到 Ctrl+C |
| `--verbose` | 在 stderr 输出 SDK 连接日志 |
| `-h`, `--help` | 帮助 |

环境变量：`TEAMSPEAK_ADDR`、`TEAMSPEAK_NICKNAME`、`TEAMSPEAK_SERVER_PASSWORD`、`TEAMSPEAK_DEFAULT_CHANNEL`、`TEAMSPEAK_CHANNEL_PASSWORD`、`TEAMSPEAK_IDENTITY_FILE`、`TEAMSPEAK_IDENTITY`、`FFMPEG_PATH`、`FFPLAY_PATH`。命令行参数优先于环境变量。

## 语音流水线

```text
麦克风
  │  ffmpeg dshow/pulse/avfoundation
  ▼
48 kHz 单声道 s16le PCM
  │  每 20 ms 一帧（960 采样 = 1920 字节）
  ▼
VAD（归一化 RMS，> 0.005 才发送；0 关闭）
  │
  ▼
Opus 编码（VOIP，voice 信号，复杂度 10，受约束 VBR，默认 48 kbps） ──► client.sendVoice(packet, Codec.OpusVoice)
                    （界面里：Opus Music 频道用立体声、AUDIO 模式和 Codec.OpusMusic）
                                              │
                                              ▼
                                      TeamSpeak 3 服务器
                                              │
                                              ▼
client voiceData 事件（过滤本机、空帧、非 Opus、超大包）
  │
  ├─ 每个 (session, clientID, whisper) 独立解码器
  │  空闲 60 秒回收，最多保留 64 路
  ▼
48 kHz 单声道 PCM
  │  500 ms 队列上限，按 20 ms 节奏写入 ffplay（欠载时写静音）
  ▼
扬声器
```

实现细节：

- 麦克风采集：`ffmpeg -f dshow -i audio=<device> -vn -ac 1 -ar 48000 -acodec pcm_s16le -f s16le pipe:1`（Windows），Linux / macOS 使用对应输入格式。
- 发送侧在语音结束后发送一个空 Opus 帧，通知服务器结束本段发言；静音或关闭麦克风时也会发结束标记。
- `VoiceSession` 启动后会向服务器发送 `hasInputHardware`、`hasOutputHardware` 以及输入/输出静音状态，并在重连后恢复；音频后端失败时会把对应硬件标记同步为 `false`。
- 接收侧忽略自己的 `clientID`；支持 `Codec.OpusVoice`（4）与 `Codec.OpusMusic`（5）。
- 播放在输出静音或后端关闭时不会解码；输出静音会清空当前播放队列。
- 语音帧的 TS3 单包上限为 484 字节；解码输入上限 3828 字节；48 kbps 时平均约 114 字节/帧，峰值约 160 字节。
- 接收端（第 2 轮起）：每个发言者一个抖动缓冲，排序/去重/迟到丢弃，空洞用 Opus PLC 补偿，20 ms 时钟混音后再写入播放；不再是"按到达顺序解码、排队播放"。
- CLI 采集默认带 `highpass=f=80,afftdn` 滤镜（约 +20 ms），Windows dshow 使用 40 ms 采集缓冲。

## 本地复现（TS3 3.13.7）

测试使用官方 Windows 版 TeamSpeak 3 Server 3.13.7 作为本地 fixture。服务器二进制**不属于本项目源码**，请从官网下载。

启动本地服务器（首次启动会自动创建数据库和 ServerQuery 管理员；管理员输出只在本机日志中，勿发到公开仓库）：

```powershell
$serverDir = "D:\teamspeak3-server_win64"   # 解压到哪里就写哪里
$env:TS3SERVER_LICENSE = "accept"
$env:TS3SERVER_DB_PLUGIN = "ts3db_sqlite3"
Start-Process -FilePath "$serverDir\ts3server.exe" -WorkingDirectory $serverDir -WindowStyle Hidden
```

确认监听端口：

```powershell
Get-NetUDPEndpoint -LocalPort 9987 | Select-Object LocalAddress,LocalPort,OwningProcess
Get-NetTCPConnection -LocalPort 10011,30033 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess
```

### 1. 单元测试与协议帧冒烟

```powershell
npm test
npm run smoke
```

`npm run smoke` 用两个内存临时身份验证连接、同频道文字中继、3 字节 Opus 静音帧中继与回显；它是协议帧级回归测试，不经过音频设备。

### 2. 完整语音网络链路冒烟

```powershell
npm run voice-smoke
```

`scripts/voice-smoke.mjs` 在两个真实连接上各启动一个完整的 `VoiceSession`（真实 Opus 编解码、VAD、TS3 语音中继、接收解码和播放队列），只把麦克风与播放后端替换为内存设备，因此不依赖也没有使用真实音频硬件。最近一次实测输出：

```text
[voice-smoke] 目标服务器: 127.0.0.1:9987
[voice-smoke] PASS connect alice=5 bob=4 cid=1
[voice-smoke] PASS sessions started: alice=full-duplex, bob=full-duplex
[voice-smoke] PASS alice -> bob: rx=8 frames, PCM=15360 bytes, rms=6126.5
[voice-smoke] PASS bob -> alice: rx=8 frames, PCM=15360 bytes, rms=6126.5
[voice-smoke] PASS alice stats: tx=8 eos=1 rx=8 decoders=1
[voice-smoke] PASS bob stats: tx=8 eos=1 rx=8 decoders=1
[voice-smoke] RESULT: PASS (双向 Opus 编解码 + VAD + 真实 TS3 服务器中继 + 播放队列)
[voice-smoke] PASS cleanup: both clients disconnected
```

完整日志见 [`docs/voice-smoke.log`](docs/voice-smoke.log)。

### 3. 真实 CLI 进程与真实音频设备路径

两个独立的 CLI 进程连接到同一本地服务器：

- 发送端：`--voice --no-playback --input-device "CABLE Output (VB-Audio Virtual Cable)" --vad-threshold 0`，使用真实 ffmpeg dshow 输入设备。
- 接收端：`--voice --no-mic --volume 20`，解码后通过 ffplay 输出到真实系统播放设备。

最近一次实测两个进程都以退出码 0 结束，发送端采集 249 帧并发送 249 帧（8801 字节），接收端收到 250 帧、成功解码 249 帧（478080 字节 PCM）、无解码/发送/播放错误，250 帧中的最后一帧是语音结束空帧。日志见 [`docs/cli-full-voice-sender.log`](docs/cli-full-voice-sender.log) 与 [`docs/cli-full-voice-receiver.log`](docs/cli-full-voice-receiver.log)。

另外，默认麦克风设备（`麦克风 (2- S21)`）与默认 ffplay 输出也通过 3 秒全双工 CLI 启动测试：采集到 74 个 PCM 帧、无音频后端错误；测试时环境安静，VAD 跳过了全部 74 帧，因此没有产生发送帧。

### CLI 回显模式端到端验证（旧模式）

1. 在一个终端启动回显端：

   ```powershell
   npm start -- --addr 127.0.0.1:9987 --nickname echo-bot --echo-voice --listen-ms 7000
   ```

2. 用另一个客户端向同频道发送一帧 Opus 数据并监听 `voiceData`。
3. 实测中，回显端输出：

   ```text
   [voice] 已回显 1 个语音帧（来自客户端 2，本帧 3 字节）
   语音回显统计: 收到 1，回显 1，跳过 0，失败 0，回显字节 3
   已断开。
   ```

日志见 [`docs/cli-echo-smoke.log`](docs/cli-echo-smoke.log)。

> 连续、高频地反复连接同一台 TeamSpeak 服务器可能触发服务器的 flood prevention（错误码 3329）。测试脚本之间留出间隔，或只对本地测试服务器重启清空内存中的限流状态；不要对公网服务器这样做。

## 权限说明：为什么默认游客也能列出频道

默认 TeamSpeak 3 游客通常没有 `b_channel_list` / `b_client_list` 权限，因此调用 `listChannels()` / `listClients()` 会返回 `2568 insufficient client permissions`。本项目不会因此退出，而是：

1. 优先尝试获取完整的频道和客户端列表；
2. 对失败的列表回退到 SDK 已维护的实时 `client.view`（当前频道及其可见客户端）；
3. 在输出中明确提示列表来自实时视图。

相关逻辑在 `src/ts3-client.mjs` 的 `fetchSnapshot()`。如果连接身份拥有完整列表权限，CLI 会展示服务器返回的完整列表。

## 架构

```text
src/cli.mjs            CLI 入口：连接、打印、文字消息、完整语音、回显、信号退出
src/options.mjs        参数 / 环境变量解析与校验
src/identity.mjs       生成 / 读取 / 原子写入 TS3 Identity
src/pace.mjs           放慢发命令的速度，被服务器限流的命令等一会儿再发
src/ts3-client.mjs     SDK 封装：建连、列表回退、消息展示、语音帧回显、等待
src/audio.mjs          ffmpeg 采集（可选滤镜）、ffplay 播放、PCM 分帧、VAD、设备枚举、码率档位
src/jitter.mjs         每发言者抖动缓冲、Opus PLC、多人混音、20 ms 播放时钟
src/mixdown.mjs        混音与限幅
src/opus/              libopus 的 WebAssembly 和调用它的模块
src/channel-codec.mjs  频道的编解码器和音质对应的码率
src/voice-client.mjs   Opus 编解码、VoiceSession、发送/接收调度、统计
src/gui/audio-bridge.mjs  GUI 浏览器音频桥（本机回环 WebSocket）
src/gui/controller.mjs 一个连接的全部状态：快照、私聊、设置、语音
src/gui/ts3-actions.mjs 界面按钮背后的 TS3 操作（POST /api/action/<名字>）
src/gui/ts3-errors.mjs 把服务器错误码换成中文说明
src/gui/chat-store.mjs 私聊和各频道的聊天记录
src/gui/file-store.mjs 频道文件和头像：TS3 的文件端口，或 TS6 的 S3 存储
src/gui/pictures.mjs   聊天里的图片：排队下载，存在本机
src/gui/stickers.mjs   表情包：本机的、服务器共用的
src/gui/screen-share.mjs 屏幕共享的消息（TS6）
src/gui/gui-server.mjs 本机 HTTP / SSE 服务
gui/app.js, gui/ui/    界面：频道、聊天、成员、权限、文件、头像、设置
gui/ui/format.js       引用、@人、表情在消息里的写法
gui/ui/swipe.js        手机上左右滑动换页
src/gui/updates.mjs    去发布页看有没有新版本
.github/workflows/     推送后自动测试、打包、发布，说明在 docs/release.md
electron-builder.yml   电脑版安装包的设置
gui/stickers/          雪花表情，由 scripts/make-stickers.mjs 画出来
gui/overlay.html       游戏悬浮窗的页面
electron/              窗口、点歌站视图、全局闭麦键、悬浮窗、托盘、屏幕来源
gui/browser-audio.js   界面端 getUserMedia / WebAudio / 扬声器选择
gui/audio-worklet.js   界面端采集/播放 AudioWorklet
android/               Android 工程：JNI 启动 nodejs-mobile、WebView、前台服务
android/node/main.mjs  手机上的 Node 入口
scripts/android-prepare.mjs  解出 libnode、打包后端资源
src/index.mjs          供其他 Node 程序复用的导出
scripts/smoke.mjs      双客户端协议帧冒烟
scripts/voice-smoke.mjs 双客户端完整语音链路冒烟
scripts/feature-check.mjs 在真实服务器上逐项试界面用到的功能
scripts/stand-in.mjs   内存里的替身服务器，测试用
scripts/make-icons.mjs 从 @phosphor-icons/core 生成 gui/ui/icons.js
scripts/icon.py        应用图标，T 上积雪和白鼬，矢量
scripts/make-android-art.py 从它生成安卓的图标，还有小组件的冰按钮
scripts/ermine-*.py    白鼬的模型和渲染，要别的姿势在这里改
scripts/preview-widgets.py 不用手机看桌面小组件
scripts/make-stickers.mjs 画雪花表情；要加新的，在这里加一段，再加进 gui/ui/format.js 的 SNOW
test/*.test.mjs        node:test 单元测试
docs/*.log             实测输出
```

## 安全与隐私

- **身份文件就是私钥**：默认保存在 `~/.open-ts3-client/identity.txt`，创建时尽量设置 `0600` 权限（Windows 无 POSIX 权限语义）；不要提交到仓库、发到聊天或放进日志。
- `TEAMSPEAK_IDENTITY` 环境变量优先于身份文件且**不写入磁盘**；适合 CI 或临时测试，但注意环境变量和 shell 历史。
- 本项目不会打印 `Identity.export()` 或服务器密码；`--verbose` 使用 SDK 的 logger，SDK 文档说明不会记录命令内容。
- 服务器返回的昵称、频道名和消息，以及 ffmpeg stderr 摘要，在打印前经过 `safeDisplay()` 去除 ANSI/OSC 转义、控制字符和双向文本控制符。
- 启用 `--voice` 后，麦克风 PCM 会经 Opus 编码发送到所连接的 TeamSpeak 服务器；音频子进程由本机 ffmpeg / ffplay 启动。请只在你有权使用的服务器上测试。

## 已知限制与路线图

- 依赖外部 `ffmpeg` 和 `ffplay`，尚未内置原生音频 I/O；Windows 设备枚举走 dshow，Linux / macOS 默认使用系统默认输入但未做逐设备枚举。
- CLI / ffmpeg 后端只能使用系统默认播放设备，也没有回声消除；GUI 浏览器后端支持选扬声器，并带 Chromium 的 AEC/降噪/AGC（AEC 的实际效果待实机验证）。
- “按住说话”的键只在窗口里有效；游戏里能用的是全局闭麦键和音效板的快捷键。
- 未实现 myTeamSpeak 登录、服务器查询 / SSH / WebQuery 管理、TS3 自带的频道图标和组图标、录音。
- 聊天记录是本机上的明文文件（配置文件旁边的 `chats` 文件夹），看过的图片在 `pictures`，自己的表情在 `stickers`。频道里只有你在的时候说的话，服务器不补发。
- 语音和基本功能在本地 TS3 3.13.7 上实测过，也在真实的 TS6 服务器上用过。TeamSpeak 6 的文件存储和屏幕共享只对着内存里的替身服务器做过完整测试，和官方 TS6 客户端互相看屏幕还没有核对过。引用和表情在官方客户端里的样子是按它的说明写的，也没有对着看过。
- 手机共享屏幕带的是手机里别的软件的声音（安卓 10 以上），有的软件不让录，那就只有画面。横幅、后台、共享声音、直接安装更新、锁屏控制、桌面小组件、分享进来这几样只对着安卓 API 编译过、用替身测过，还没在真手机上跑过。AI 点歌的回答格式是按常见的几种写的，没有对着真的点歌站核对过。中转要自己搭服务器。带电脑声音时，频道里的说话声也可能被录进去。
- 两个人同时放音效，两个都听得到，不会互相打断。音效板只在电脑上的测试环境里核对过，自带的声音是照频谱检查的，没有人耳听过。
- 悬浮窗在独占全屏的游戏上看不到，要用无边框或窗口模式。
- 游客的频道 / 客户端视图可能不包含所有频道的人；这是服务器权限和 TS3 协议可见性决定的行为。
- 路线图：Android 真机验收 → 游戏里也能用的按住说话。

## 许可与第三方

- 本项目：MIT，见 [`LICENSE`](LICENSE)。
- 运行时协议库：[`@honeybbq/teamspeak` 1.0.0-beta.34](https://github.com/HoneyBBQ/teamspeak-js)，MIT，Copyright (c) 2026 BBQ。
- Android 运行时：[nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile) 18.20.4（MIT，含 Node.js 及其依赖的各自许可），由 `npm run android:prepare` 从 npm 包 `nodejs-mobile-react-native` 下载，不随源码分发；Gradle Wrapper（Apache-2.0）。
- 界面图标 [Phosphor Icons](https://github.com/phosphor-icons/core)（MIT），界面字体 [Inter](https://github.com/rsms/inter)（OFL-1.1，只含拉丁字符子集）。
- 运行时 WebSocket 库：[`ws` 8.23.4](https://github.com/websockets/ws)，MIT，用于 GUI 浏览器音频桥（纯 JS，无原生依赖）。
- 运行时编解码库：[libopus](https://opus-codec.org/) 1.6.1（Xiph.Org Foundation 等，BSD 3-Clause），以 WebAssembly 形式放在 `src/opus/opus.wasm`，构建方法见 [`native/opus`](native/opus)。
- 完整声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- TeamSpeak 是 TeamSpeak Systems GmbH 的商标；本项目与该公司无关联，也未获其背书。本地测试服务器二进制不随本项目源码分发。
