# Benchmark Report

Generated at: `2026-12-08T03:13:06.846Z`

## Per-Platform Priority Routes (`first` Order)

| Platform | Priority Chain |
|---|---|
| `kw` | 1. `qingliang` → 2. `qdy` → 3. `flower` → 4. `grass` → 5. `freelisten` → 6. `xinglan` → 7. `xinghai` → 8. `jiexiang` |
| `kg` | 1. `xinghai` → 2. `jiexiang` → 3. `freelisten` → 4. `flower` → 5. `qingliang` → 6. `qdy` → 7. `xinglan` |
| `tx` | 1. `xinglan` → 2. `jiexiang` → 3. `qingliang` → 4. `freelisten` → 5. `flower` → 6. `xinghai` → 7. `qdy` |
| `wy` | 1. `xinglan` → 2. `jiexiang` → 3. `xinghai` → 4. `qingliang` → 5. `freelisten` → 6. `qdy` → 7. `flower` |
| `mg` | 1. `xinghai` → 2. `freelisten` → 3. `flower` → 4. `jiexiang` → 5. `qdy` → 6. `xinglan` |

## Live Probe Matrix

| Provider | kw | kg | tx | wy | mg |
|---|---|---|---|---|---|
| 野草 (`grass`) | ❌  | - | - | - | - |
| Free listen (`freelisten`) | ❌ failed | ❌ 30020 | ❌ failed | ✅ 1/2 failed | ❌ failed |
| 野花 (`flower`) | ❌  | ❌  | ❌  | ❌  | ❌  |
| 星海音乐源 (`xinghai`) | ❌ relay_probe_err(fetch failed | ✅ 1/2 后端失败: 歌曲不存在 | ❌ QQ 音乐音源部分时段不可用（上游接口收紧），会尽量维持 | ✅ 1/2 GD接口失败: GD接口状态503，未返回音频 | ✅ 1/2 后端失败: 取流失败 |
| 轻量音源 (`qingliang`) | ✅ 2/2 flac (140ms) | ❌ 当前歌曲未找到可播链接：kg-mobile:128k:  | ✅ 1/2 128k (1172ms) | ✅ 1/2 timeout | - |
| 杰翔聚合音源 (`jiexiang`) | ❌ trial_clip(181KB) | ✅ 1/2 timeout | ✅ 1/2 flac (266ms) | ✅ 1/2 non_audio_content_type(text/html) | ❌ timeout |
| 全豆要聚合音源 (`qdy`) | ✅ 1/2 http_410 | ❌ non_audio_content_type(appli | ❌ relay_probe_err(probe_timeou | ✅ 1/2 http_404 | ❌ http_404 |
| 星澜聚合音源 (`xinglan`) | ❌ trial_clip(181KB) | ❌ timeout | ✅ 1/2 flac (113ms) | ✅ 1/2 timeout | ❌ timeout |
