# LX Music 宿主兼容契约（Desktop & Mobile）

修改 `src/core/virtual-lx.ts`、`src/core/verifier.ts` 或排查桌面端 / 移动端兼容问题时，对照以下实测契约。

## Desktop（Electron / Node）

- **启动守卫**：`user-api-preload.js` 在 `lx.send('inited')` 之前捕获任意 `unhandledrejection` 即锁死脚本。入口必须同步发 `inited`，子源仅允许后台异步挂载。
- **网络层**：底层 `needle` 默认不跟随 302 且将响应体 `.toString()` 读入内存；探活必须 `HEAD` 优先、按需补 `GET Range: bytes=0-1` 并手动追踪跳转。
- **本地数据**：`~/Library/Application Support/lx-music-desktop/LxDatas/`；`user_api.json` 脚本前缀为 `gz_` + base64 + zlib，`lx.data.db` 的 `songId` 映射到自定义源须补齐 `songmid`。

## Mobile（Android QuickJS · `cn.toside.music.mobile`）

- **极简全局环境**：`assets/script/user-api-preload.js` 仅注入 `setTimeout` 与 `clearTimeout`，**不提供** `setInterval`、`clearInterval`、`URL`、`URLSearchParams`、`Buffer`、`TextEncoder`、`TextDecoder`、`atob`、`btoa`、`fetch`、`process`。引擎代码引用这些全局前必须使用 `typeof X !== 'undefined'` 守卫（由 `npm run check:quickjs` 强制校验）。
- **沙箱锁定**：预加载脚本末尾冻结 `globalThis`，并将 `eval` 与 `Function` 构造器替换为抛错代理；引擎产物禁止包含动态代码执行。
- **网络与序列化上限**：`lx.request` 底层桥接至 React Native `fetch`（默认跟随重定向，`timeout` 上限 60s）；`nativeCall` 跨桥 JSON 字符串长度限制为 `2,097,152` 字符（2MB），禁止对音频 URL 发无 `Range` 的 `GET`。
- **支持音质范围**：移动端预加载脚本声明支持 `['128k', '320k', 'flac', 'flac24bit']`（不包含 `hires`/`atmos`/`master`）。

## 移动端只读排障与推送

- **查看实时/历史日志（只读）**：
  ```sh
  adb logcat -d | grep -iE 'UserApi|ReactNativeJS|lx-router'
  ```
- **推送构建产物到手机公共下载目录**：
  ```sh
  npm run push-mobile
  ```
  仅向 `/sdcard/Download/lx-music-router.js` 写入测试包，严禁触碰应用私有目录或系统设置。
