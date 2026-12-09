# AGENTS.md — lx-music-router

## 导航指针
- **领域术语**：`GLOSSARY.md`（新增或修改概念时同步更新）
- **架构决策**：`docs/adr/`（不可逆权衡或反直觉设计写入新 ADR）
- **宿主兼容契约**：`docs/host-contracts.md`（修改 `virtual-lx.ts`、`verifier.ts` 或排查桌面端/移动端 QuickJS 兼容问题前必读）
- **验收门禁**：任何提交前执行 `npm run check`（typecheck + check:quickjs + unit tests + build + 严格预加载冒烟）
- **单曲排障**：`npm run debug-track -- <platform> <songId> [quality] [interval] [hash]`；客户端内开 DevTools Console 过滤 `[lx-router]`

## LX Music 宿主隐性契约
1. **零阻塞 `inited`**：Desktop `user-api-preload.js` 在 `lx.send('inited')` 之前捕获任意 `unhandledrejection` 即锁死脚本；入口必须同步发 `inited`，子源仅允许后台异步挂载。
2. **`lx.request` 与探测**：桌面端底层 `needle` 默认不跟随 302 且将响应体 `.toString()` 读入内存；`verifier.ts` 必须 `HEAD` 优先、按需补 `GET Range: bytes=0-1` 并手动追踪跳转，拦截假 200 JSON、坏 302 与 QQ `RS02` 60s 试听。
3. **混淆子源打包**：`sources/vendors/*.js` 含非严格模式与非常量赋值，必须由 `scripts/build.ts` 以非严格函数闭包拼接，禁止让 `esbuild` 解析子源 AST，产物引擎区禁止 `eval` / `new Function`。
4. **本地调试数据**：LX Desktop 数据位于 `~/Library/Application Support/lx-music-desktop/LxDatas/`；`user_api.json` 脚本前缀为 `gz_` + base64 + zlib，`lx.data.db` 的 `songId` 映射到自定义源须补齐 `songmid`。读取大二进制文件（如 `app.asar`）用 Python 字节切片，不用 `rg -a`。

## 协作节奏
- 调研与设计讨论和代码落地严格分阶段：先出实测数据与方案并获用户确认，再创建文件或修改业务逻辑。

## Agent skills
### Issue tracker
Issue 记在本地 markdown：`.scratch/<feature-slug>/spec.md` 与 `.scratch/<feature-slug>/issues/NN-<slug>.md`；建单、读单、拆票、查阻塞前读 `docs/agents/issue-tracker.md`。

### Triage labels
默认五标签 `needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`，记在 issue 文件的 `Status:` 行；`/triage` 分流前读 `docs/agents/triage-labels.md`。

### Domain docs
单上下文（`GLOSSARY.md` + `docs/adr/`，见上方导航指针）；探索代码库前读 `docs/agents/domain.md`。
