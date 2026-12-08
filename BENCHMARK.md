# Benchmark Report

Generated at: `2026-12-08T02:52:10.407Z`

## Per-Platform Priority Routes (`first` Order)

| Platform | Priority Chain |
|---|---|
| `kw` | 1. `qingliang` → 2. `juhe` → 3. `yuningxi` → 4. `qdy` → 5. `xinghai` → 6. `flower` → 7. `xinglan` → 8. `freelisten` → 9. `grass` → 10. `jiexiang` → 11. `sixyin` |
| `kg` | 1. `xinghai` → 2. `jiexiang` → 3. `qdy` → 4. `yuningxi` → 5. `qingliang` → 6. `freelisten` → 7. `flower` → 8. `juhe` → 9. `sixyin` → 10. `xinglan` |
| `tx` | 1. `xinglan` → 2. `jiexiang` → 3. `qingliang` → 4. `yuningxi` → 5. `freelisten` → 6. `flower` → 7. `juhe` → 8. `xinghai` → 9. `qdy` → 10. `sixyin` |
| `wy` | 1. `jiexiang` → 2. `xinglan` → 3. `sixyin` → 4. `xinghai` → 5. `freelisten` → 6. `qingliang` → 7. `yuningxi` → 8. `flower` → 9. `juhe` → 10. `qdy` |
| `mg` | 1. `xinghai` → 2. `juhe` → 3. `yuningxi` → 4. `freelisten` → 5. `flower` → 6. `sixyin` → 7. `qdy` → 8. `jiexiang` → 9. `xinglan` |

## Live Probe Matrix

| Provider | kw | kg | tx | wy | mg |
|---|---|---|---|---|---|
| 玉宁熙 Pro (`yuningxi`) | ✅ 2/2 flac (182ms) | ❌ 酷狗接口未获取到有效播放链接 | ❌ QQ音乐接口无可用地址 | ❌ 请求限流：2秒内仅允许4次播放解析请求，请稍后再试 | ❌ 【咪咕】musicInfo内albumId为空，无法调用 |
| 野草 (`grass`) | ❌  | - | - | - | - |
| Free listen (`freelisten`) | ❌ failed | ❌ 30020 | ❌ failed | ✅ 1/2 failed | ❌ failed |
| 野花 (`flower`) | ❌  | ❌  | ❌  | ❌  | ❌  |
| 聚合API接口 (CF) (`juhe`) | ✅ 2/2 flac (310ms) | ❌ get url failed | ❌ empty_url | ❌ get url failed | ✅ 1/2 empty_url |
| 星海音乐源 (`xinghai`) | ❌ relay_probe_err(fetch failed | ✅ 1/2 后端失败: 歌曲不存在 | ❌ QQ 音乐音源部分时段不可用（上游接口收紧），会尽量维持 | ✅ 1/2 GD接口失败: GD接口状态503，未返回音频 | ✅ 1/2 后端失败: 取流失败 |
| 轻量音源 (`qingliang`) | ✅ 2/2 flac (131ms) | ❌ 当前歌曲未找到可播链接：kg-mobile:128k:  | ✅ 1/2 128k (814ms) | ✅ 1/2 当前歌曲未找到可播链接：wwwweb:wy:128k: HTTP 404；wy-yutang:128k: HTTP 500；gd:128k: HTTP 503；wy-qjqq:128k: 备用接口没有音频地址；netease-free: 返回的不是音频；same-song:wwwweb:128k: 没有找到歌名、歌手和版本一致的备用歌曲；same-song:kuwo-direct:128k: 没有找到歌名、歌手和版本一致的备用歌曲；wy-kangqi:128k: 接口超时 | - |
| 六音音源 (`sixyin`) | ❌ failed | ❌ empty_url | ❌ empty_url | ✅ 1/2 failed | ❌ empty_url |
| 全豆要聚合音源 (`qdy`) | ✅ 1/2 http_410 | ❌ non_audio_content_type(appli | ❌ bad_redirect | ❌ http_404 | ❌ http_404 |
| 杰翔聚合音源 (`jiexiang`) | ❌ trial_clip(181KB) | ✅ 1/2 timeout | ✅ 1/2 flac (217ms) | ✅ 1/2 non_audio_content_type(text/html) | ❌ timeout |
| 星澜聚合音源 (`xinglan`) | ❌ trial_clip(181KB) | ❌ timeout | ✅ 1/2 flac (72ms) | ✅ 1/2 timeout | ❌ timeout |
