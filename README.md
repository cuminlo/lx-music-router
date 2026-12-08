# LX Music Router (`lx-music-router`)

纯客户端、零自建后端的 **LX Music（洛雪音乐）能播优先型多源聚合路由器（`v3.0.1`）**，兼容桌面端（macOS / Windows / Linux）与 Android 移动端。

## 在线导入链接

打开 LX Music → **设置 → 基本设置 → 自定义源管理 → 在线导入**，粘贴以下任一链接：

- **GitHub Raw（更新无延迟，推荐）**：
  `https://raw.githubusercontent.com/CuminLo/lx-music-router/main/dist/lx-music-router.js`
- **jsDelivr CDN（国内加速）**：
  `https://cdn.jsdelivr.net/gh/CuminLo/lx-music-router@main/dist/lx-music-router.js`

## v3.0.1 核心架构（能播优先 · 其次音质）

1. **动态分级 + 小批量并发竞速（`batchSize = 2`, `maxBatches = 5`）**：
   - 将健康源按实时表现分成 Tier，每批仅并发 2 个源——既避开全量并发打爆公益源限流，又比串行遍历快数倍。
   - 单批超时 `2500ms`，整首总预算 `8000ms`。
2. **批内双音质互补 + `500ms` 音质宽限窗（基于 20 曲实测分布定标）**：
   - 期望无损且批内有 `>= 2` 个源时，槽位 0 请求最高音质（如 `flac`），槽位 1 自动请求 `320k/128k` 保底形成互补；若高音质 `TrackMiss`，批内立刻顺手补试 `128k`。
   - 若先回高音质直接 `0ms` 开播；若先回 `128k/320k`，最多多等 `500ms` 宽限窗让同批无损到达（实测覆盖 >85% 无损命中），到点未到立刻开播，斩断长尾卡顿。
3. **10 分钟半衰期 EWMA 动态换防**：
   - 客户端无废流量地记录每次听歌结果（**65% 能播成功率 + 20% 响应速度 + 15% 音质**），10 分钟前的旧记录权重自动减半，早晚高峰上下游波动自动换防。
4. **时长感知防试听 + 假链校验 + 故障精确分流**：
   - 拦截 QQ 音乐 `RS02` 60 秒试听链接、假 200 JSON 报错与损坏 302 重定向；按原曲时长 `interval` 动态计算最低字节下限（`> 70s` 曲目拦截 30s/60s 试听，`<= 70s` 短曲按 `4000 B/s` 下限保底不误杀 11s 纯音乐）。
   - `TrackMiss`（单曲缺失/试听/无此音质）仅跳过当前歌曲，**绝不误熔断或惩罚主力源**；
   - `ProviderFault`（超时/4xx/5xx/限流/假链）按 `(Provider, Platform)` 隔离熔断；全部源均在冷却期时自动触发逃生阀强制探测最早到期源，不出现 `no eligible providers` 死锁。
5. **快速切歌取消 + 5 分钟秒播缓存 + `0ms` 同步启动**：
   - 连切多首歌立刻取消旧歌回退链；5 分钟内重播命中内存缓存 `0ms` 返回；`0ms` 同步完成 `inited` 注册且单文件体积精简至 `~595KB`。

## 如何手动置顶特定音源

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
npm run check                                           # typecheck + test + build + 严格预加载冒烟
npm run debug-track -- kw 228908 flac 04:00             # 单曲路由诊断与 HEAD 校验
npm test                                                # 运行单元测试
npm run typecheck                                       # TypeScript 类型检查
npm run benchmark                                       # 本地实测 5 平台所有启用源并更新 dist/providers.json 与 BENCHMARK.md
npm run build                                           # 生成 dist/lx-music-router.js
```

详见 [GLOSSARY.md](./GLOSSARY.md)、[AGENTS.md](./AGENTS.md)、[docs/adr/](./docs/adr/) 与实测榜单 [BENCHMARK.md](./BENCHMARK.md)。

## 免责声明

本项目仅作为开源路由器与调度框架研究，内置子源脚本均收集自公开社区仓库与用户本地公开脚本，版权与接口服务归原作者及对应音乐平台所有，请勿用于任何商业或批量盗链用途。
