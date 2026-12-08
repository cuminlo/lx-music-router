# LX Music Router (`lx-music-router`)

纯客户端、零自建后端的 **LX Music（洛雪音乐）多源自适应聚合路由器（`v2.0.0`）**，兼容桌面端（macOS / Windows / Linux）与 Android 移动端。

## 在线导入链接

打开 LX Music → **设置 → 基本设置 → 自定义源管理 → 在线导入**，粘贴以下任一链接：

- **GitHub Raw（更新无延迟，推荐）**：
  `https://raw.githubusercontent.com/CuminLo/lx-music-router/main/dist/lx-music-router.js`
- **jsDelivr CDN（国内加速）**：
  `https://cdn.jsdelivr.net/gh/CuminLo/lx-music-router@main/dist/lx-music-router.js`

## v2.0.0 核心架构与特性

1. **故障精准分流（`TrackMiss` vs `ProviderFault`）**：
   - 明确的单曲缺失 / 仅 30 秒试听 / 缺该音质（`TrackMiss`）仅跳过当前歌曲，**绝不误伤熔断主力源**；
   - 仅当出现超时、断网、401/403/404/429/5xx、假 200 JSON 或坏 302 重定向（`ProviderFault`）时，才触发 `(Provider, Platform)` 细粒度熔断（退避 `3m → 6m → 12m → 30m`，到期自动半开回切）。
2. **动态 P90 阶梯对冲 + 运行期自适应调序**：
   - 每个 `(Provider, Platform)` 维护最近 20 次滑动窗口；正常 90% 的请求直接由第 1 名独享，不并发打扰第 2 名；
   - 只有当第 1 名超过 `clamp(P90 × 1.15, 800ms, 2200ms)`（冷启动默认 `1500ms`）仍未返回时，才并发补发第 2 名竞速，谁先通过防假链校验用谁；
   - 运行期样本达标后自动微调非置顶源优先级，适应公益接口早晚高峰波动。
3. **高音质分层剪枝 + 音质优先降级**：
   - 无损 / 320k 等高音质档位仅试当前平台前 3 名健康源，避免全链扫描拖慢开播；仅在兜底 `128k` 档位扫长尾源。
4. **防假链校验 + 快速切歌取消 + 5 分钟秒播缓存**：
   - `HEAD` 优先 + 按需 `GET Range: bytes=0-1` + 3 跳重定向校验，拦截 30s 试听（`< 500KB`）、假 200 JSON 报错与损坏重定向；
   - 连续切歌自动取消旧歌未完成的回退链；5 分钟内同曲重播命中内存缓存 0ms 返回；
   - `0ms` 同步完成客户端 `inited` 注册，彻底隔离单个子源启动波动。
5. **精简瘦身与防海外误杀**：
   - 移除超大体积及严格限流子源（单文件由 1.5MB 精简至约 594KB）；
   - 停用海外 GitHub Actions 自动覆盖线上路由，改为本地实测更新 `dist/providers.json`（支持 `@config_url` 自定义远程清单）。

## 如何手动置顶野草 / 野花

在 [sources/registry.json](./sources/registry.json) 中为指定平台设置 `pin`：

```json
{
  "id": "grass",
  "pin": { "kw": 1 }
}
```

然后本地重新跑一次拨测与打包：

```bash
npm run benchmark && npm run build
```

## 本地开发与验证

```bash
npm install
npm test          # 运行单元测试
npm run typecheck # TypeScript 类型检查
npm run benchmark # 本地实测 5 平台所有启用源并更新 dist/providers.json 与 BENCHMARK.md
npm run build     # 生成 dist/lx-music-router.js
```

详见 [GLOSSARY.md](./GLOSSARY.md)、[docs/adr/](./docs/adr/) 与实测榜单 [BENCHMARK.md](./BENCHMARK.md)。

## 免责声明

本项目仅作为开源路由器与调度框架研究，内置子源脚本均收集自公开社区仓库与用户本地公开脚本，版权与接口服务归原作者及对应音乐平台所有，请勿用于任何商业或批量盗链用途。
