# LX Music Router (`lx-music-router`)

纯客户端、零自建后端的 **LX Music（洛雪音乐）多源聚合路由器**，兼容桌面端（macOS / Windows / Linux）与 Android 移动端。

## 在线导入链接

打开 LX Music → **设置 → 基本设置 → 自定义源管理 → 在线导入**，粘贴以下任一链接：

- **jsDelivr CDN（推荐，国内通常更稳）**：
  `https://cdn.jsdelivr.net/gh/CuminLo/lx-music-router@main/dist/lx-music-router.js`
- **GitHub Raw**：
  `https://raw.githubusercontent.com/CuminLo/lx-music-router/main/dist/lx-music-router.js`

## 核心架构与特性

1. **`first` 优先回切调度**：五大平台（`kw / kg / tx / wy / mg`）各自维护独立的优先级路由链，始终优先尝试排名最高且健康的源。
2. **细粒度 `(Provider, Platform)` 熔断器**：某源仅在单个平台挂掉时（连续失败 2 次或遇到 401/403/404/429/5xx）才熔断该平台，不影响其在其他健康平台的调度；冷却期采用指数退避（3m → 6m → 12m → 上限 30m），到期后在下次播放时被动半开试探，恢复即自动回切。
3. **音质优先横向降级**：请求无损等高音质时，先按优先级试完当前音质所有健康源，全部失败后再逐档降级（`flac24bit -> flac -> 320k -> 128k`），不做跨平台错歌替换。
4. **防 30s 试听与假链校验**：支持 Level 1（URL 合法性 + 试听特征过滤）与 Level 2（`HEAD`/`Range` 字节数校验，拦截 `< 500KB` 试听片段，1.5s 超时放行避免 CDN 误杀）。
5. **零 `eval` 静态封装与远程热更新**：所有第三方子源通过构建期 **Virtual LX Host** 静态闭包隔离打包，产物无 `eval` / `new Function`；启动时异步拉取 `dist/providers.json` 热更新各平台路由排序，并支持通过头部 `@config_url` 指向自定义清单。
6. **多维实测打分模型 + 人工置顶**：综合完整播放成功率（50%）、高音质达成率（25%）、P95 延迟（15%）与历史稳定性（10%）自动排序；可在 `sources/registry.json` 中使用 `pin` 按平台强制置顶特定音源（如野草、野花）。

## 如何手动置顶野草 / 野花

默认路由按实测可用性排序（当前野草/野花后端处于 404 状态时会自动让位给实测可用的高分源，以保证开箱即用）。若野草/野花恢复或你想强制优先它们，编辑 `sources/registry.json` 中的 `pin` 字段：

```json
{
  "id": "grass",
  "pin": { "kw": 1 }
}
```

然后重新运行：

```bash
npm run build
```

## 本地开发与验证

```bash
npm install
npm test          # 运行单元测试
npm run build     # 生成 dist/lx-music-router.js
npm run benchmark # 实测 5 平台所有注册源并更新 dist/providers.json 与 BENCHMARK.md
```

详见 [GLOSSARY.md](./GLOSSARY.md)、[docs/adr/](./docs/adr/) 与实测榜单 [BENCHMARK.md](./BENCHMARK.md)。

## 免责声明

本项目仅作为开源路由器与调度框架研究，内置子源脚本均收集自公开社区仓库与用户本地公开脚本，版权与接口服务归原作者及对应音乐平台所有，请勿用于任何商业或批量盗链用途。
