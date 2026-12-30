# 发布新版本

推送到 `main` 之后，GitHub 会先跑测试。`package.json` 里的版本号如果还没发过，就接着打包手机版和电脑版，建一个 Release；客户端会提示大家有新版本。流程在 [`.github/workflows/release.yml`](../.github/workflows/release.yml)。

## 每次发布

1. 改版本号：`package.json`、`package-lock.json`（两处）、`android/app/build.gradle` 的 `versionName`，还有 `versionCode` 加 1。
2. 在 `CHANGELOG.md` 最上面写这一版更新了什么，标题要和版本号一样，例如 `## 0.6.2`。
3. 提交，推送。大约 10 分钟后在仓库的 **Releases** 里能看到；进度在 **Actions** 里看。

没改版本号的推送只跑测试，不发布。

## 只做一次：存签名密钥

安卓只允许用同一把密钥签名的新版覆盖旧版。以前的安装包是用打包那台电脑的调试密钥签的，把它存成仓库的密钥，自动打的包才能直接覆盖。

1. 在那台电脑的 PowerShell 里运行，它会把密钥变成一段文字放进剪贴板：

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\.android\debug.keystore")) | Set-Clipboard
   ```

2. 打开仓库的 **Settings → Secrets and variables → Actions → New repository secret**，Name 填 `ANDROID_KEYSTORE`，Secret 里粘贴，保存。

密钥只有打包时用得到，别人看不到，也不会出现在日志里。没存之前，自动发布会在“签名密钥”这一步停下。

自己另建仓库发布时，也可以用别的密钥：`keytool -genkeypair -keystore my.keystore -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000`，再同样存进去。
