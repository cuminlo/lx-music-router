# Benchmark Report

Generated at: `2026-12-09T07:51:53.711Z`

## Per-Platform Priority Routes (`first` Order)

| Platform | Priority Chain |
|---|---|
| `kw` | 1. `qingliang` → 2. `qdy` → 3. `freelisten` → 4. `flower` → 5. `xinglan` → 6. `grass` → 7. `xinghai` → 8. `jiexiang` |
| `kg` | 1. `xinghai` → 2. `freelisten` → 3. `qingliang` → 4. `flower` → 5. `qdy` → 6. `xinglan` → 7. `jiexiang` |
| `tx` | 1. `qingliang` → 2. `xinglan` → 3. `jiexiang` → 4. `freelisten` → 5. `flower` → 6. `xinghai` → 7. `qdy` |
| `wy` | 1. `jiexiang` → 2. `xinglan` → 3. `xinghai` → 4. `qingliang` → 5. `freelisten` → 6. `flower` → 7. `qdy` |
| `mg` | 1. `xinghai` → 2. `freelisten` → 3. `flower` → 4. `qdy` → 5. `jiexiang` → 6. `xinglan` |

## Live Probe Matrix

| Provider | kw | kg | tx | wy | mg |
|---|---|---|---|---|---|
| 野草 (`grass`) | ❌  | - | - | - | - |
| Free listen (`freelisten`) | ❌ failed | ❌ 30020 | ❌ failed | ✅ 1/2 failed | ❌ failed |
| 野花 (`flower`) | ❌  | ❌  | ❌  | ❌  | ❌  |
| 轻量音源 (`qingliang`) | ✅ 2/2 flac (138ms) | ❌ 当前歌曲未找到可播链接：kg-mobile:128k:  | ✅ 1/2 128k (993ms) | ✅ 1/2 当前歌曲未找到可播链接：wwwweb:wy:128k: HTTP 404；gd:128k: 接口限流；wy-yutang:128k: HTTP 500；wy-qjqq:128k: 备用接口没有音频地址；netease-free: 返回的不是音频；same-song:wwwweb:128k: 没有找到歌名、歌手和版本一致的备用歌曲；same-song:kuwo-direct:128k: 没有找到歌名、歌手和版本一致的备用歌曲；wy-kangqi:128k: 接口超时 | - |
| 全豆要聚合音源 (`qdy`) | ✅ 2/2 flac (1329ms) | ❌ non_audio_content_type(appli | ❌ bad_redirect | ❌ http_404 | ❌ http_404 |
| 星海音乐源 (`xinghai`) | ❌ relay_probe_err(fetch failed | ✅ 1/2 后端失败: 歌曲不存在 | ❌ QQ 音乐音源部分时段不可用（上游接口收紧），会尽量维持 | ✅ 1/2 GD接口失败: GD接口状态429，未返回音频 | ✅ 1/2 后端失败: 取流失败 |
| 杰翔聚合音源 (`jiexiang`) | ❌ trial_clip(181KB) | ❌ timeout | ✅ 1/2 flac (311ms) | ✅ 1/2 non_audio_content_type(text/html) | ❌ timeout |
| 星澜聚合音源 (`xinglan`) | ❌ trial_clip(181KB) | ❌ timeout | ✅ 1/2 flac (93ms) | ✅ 1/2 timeout | ❌ timeout |
