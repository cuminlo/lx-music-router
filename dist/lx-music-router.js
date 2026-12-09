/*!
 * @name LX Music Router (多源聚合路由)
 * @description 能播优先、其次音质：动态分批并发 + 500ms 音质宽限窗 + 时间衰减 EWMA + 分平台熔断隔离
 * @version v3.0.1
 * @author CuminLo
 * @homepage https://github.com/CuminLo/lx-music-router
 */
;(function() {
var __LX_EMBEDDED_ROUTES__ = {"kw":["qingliang","qdy","freelisten","flower","xinglan","grass","xinghai","jiexiang","juhe"],"kg":["xinghai","freelisten","qingliang","flower","qdy","xinglan","jiexiang","juhe","grass"],"tx":["qingliang","xinglan","jiexiang","freelisten","flower","xinghai","qdy","juhe","grass"],"wy":["jiexiang","xinglan","xinghai","qingliang","freelisten","flower","qdy","juhe","grass"],"mg":["xinghai","freelisten","flower","qdy","jiexiang","xinglan","qingliang","juhe","grass"]};
var __LX_BUNDLED_VENDORS__ = [
  {
    id: "qingliang",
    meta: {"name":"轻量音源（四平台多源并行）","description":"QQ/网易/酷狗/酷我多线路并发取链，谁先通过音频头校验用谁；含超时取消与冷却。","version":"2.1.0","author":"本地定制","homepage":"","rawScript":"/**\n * @name 轻量音源（四平台多源并行）\n * @description QQ/网易/酷狗/酷我多线路并发取链，谁先通过音频头校验用谁；含超时取消与冷却。\n * @version 2.1.0\n * @author 本地定制\n * @license MIT\n */\n(function () {\n  'use strict';\n  var lx = globalThis.lx;\n  if (!lx || !lx.request || !lx.on || !lx.send) throw new Error('播放器未提供 LX 音源接口');\n\n  // 当前默认只显示 QQ/网易，并关闭跨平台换歌。\n  // 需要旧版的五平台同曲兜底时，可将下面两项分别改为 false / true。\n  var DEFAULTS = {\n    focusQQWY: false,\n    allowSameSongFallback: true,\n    requestTimeoutMs: 3000,\n    headTimeoutMs: 1500,\n    totalTimeoutMs: 6000,\n    hedgeDelayMs: 0,\n    cooldownMs: 45000,\n    cacheTtlMs: 75000,\n    cacheRecheckMs: 20000,\n    maxCacheEntries: 96,\n    maxHttpRequests: 5,\n    maxResolverJobs: 3,\n    disabledProviders: [],\n    // wy-ffapi 与 wy-bileizhen 已适配，但本次有超时样本，默认不排入队列。\n    extraProviders: ['qq-lzm', 'wy-yutang', 'wy-kangqi', 'wy-qjqq', 'wy-lzm']\n  };\n  // 可选的宿主配置，仅覆盖已知键；不使用浏览器或 Node API。\n  var CONFIG = Object.assign({}, DEFAULTS);\n  var override = globalThis.__QINGLIU_CONFIG__;\n  if (override) Object.keys(DEFAULTS).forEach(function (key) {\n    if (override[key] !== undefined) CONFIG[key] = override[key];\n  });\n\n  var UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36';\n  var aliases = { qq: 'tx', tencent: 'tx', netease: 'wy', kuwo: 'kw', kugou: 'kg', migu: 'mg' };\n  var names = { tx: 'QQ音乐', wy: '网易云音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐' };\n  var cache = new Map(), pending = new Map(), health = new Map();\n  var httpActive = 0, httpQueue = [], gdTimes = [];\n\n  function fail(message, kind) {\n    var error = new Error(message);\n    error.kind = kind || 'network';\n    return error;\n  }\n  function first(info, fields) {\n    for (var i = 0; i < fields.length; i++) {\n      var value = info[fields[i]];\n      if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value).trim();\n      if (info.meta) {\n        value = info.meta[fields[i]];\n        if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value).trim();\n      }\n    }\n    return '';\n  }\n  function getId(source, info) {\n    var fields = source === 'kg' ? ['hash', 'songmid', 'id'] :\n      source === 'mg' ? ['copyrightId', 'songmid', 'id'] :\n      source === 'kw' ? ['rid', 'songmid', 'id', 'hash'] : ['songmid', 'mid', 'id', 'hash'];\n    return first(info, fields).replace(source === 'kw' ? /^MUSIC_/ : /$^/, '');\n  }\n  function duration(info) {\n    var value = info.interval || info.duration || info.DURATION || 0;\n    if (typeof value === 'string' && value.indexOf(':') >= 0) {\n      return value.split(':').reduce(function (a, b) { return a * 60 + Number(b); }, 0) || 0;\n    }\n    value = Number(value) || 0;\n    return value > 10000 ? value / 1000 : value;\n  }\n  function normalized(value) {\n    return String(value || '').toLowerCase().replace(/&nbsp;/gi, '').replace(/（/g, '(').replace(/）/g, ')').replace(/\\s+/g, '');\n  }\n  function singerKey(value) {\n    return String(value || '').split(/\\s*[、/&＆;,，]\\s*/).map(normalized).filter(Boolean).sort().join('|');\n  }\n  function query(values) {\n    return Object.keys(values).map(function (key) { return encodeURIComponent(key) + '=' + encodeURIComponent(values[key]); }).join('&');\n  }\n  function json(value) {\n    if (typeof value === 'string') {\n      try { return JSON.parse(value); } catch (_) { throw fail('接口未返回 JSON', 'business'); }\n    }\n    return value;\n  }\n  function searchJson(text) {\n    if (typeof text !== 'string') return text;\n    try { return JSON.parse(text); } catch (_) {}\n    // 旧搜索 API 使用单引号字符串；逐字符转义为 JSON，绝不 eval。\n    var out = '', i = 0;\n    while (i < text.length) {\n      var ch = text[i++];\n      if (ch === \"'\" || ch === '\"') {\n        var quote = ch, value = '', closed = false;\n        while (i < text.length) {\n          ch = text[i++];\n          if (ch === quote) { closed = true; break; }\n          if (ch !== '\\\\') { value += ch; continue; }\n          ch = text[i++];\n          var simple = { n: '\\n', r: '\\r', t: '\\t', b: '\\b', f: '\\f', '\\\\': '\\\\', \"'\": \"'\", '\"': '\"', '/': '/' };\n          if (Object.prototype.hasOwnProperty.call(simple, ch)) value += simple[ch];\n          else if ((ch === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(i, i + 4))) || (ch === 'x' && /^[0-9a-f]{2}$/i.test(text.slice(i, i + 2)))) {\n            var length = ch === 'u' ? 4 : 2;\n            value += String.fromCharCode(parseInt(text.slice(i, i + length), 16));\n            i += length;\n          } else value += '\\\\' + ch;\n        }\n        if (!closed) throw fail('备用搜索返回不完整', 'business');\n        out += JSON.stringify(value);\n      } else if (/[A-Za-z_]/.test(ch)) {\n        var word = ch;\n        while (i < text.length && /[A-Za-z_]/.test(text[i])) word += text[i++];\n        out += ({ True: 'true', False: 'false', None: 'null' })[word] || word;\n      } else out += ch;\n    }\n    try { return JSON.parse(out); } catch (_) { throw fail('备用搜索格式无法解析', 'business'); }\n  }\n  function urlFrom(data) {\n    data = json(data);\n    if (!data || typeof data !== 'object') throw fail('接口返回空数据', 'business');\n    if (data.code === 429 || data.code === 401 || data.code === 403 || data.code === 'APP_UPGRADE_REQUIRED') {\n      throw fail('接口限流或需要授权', 'limited');\n    }\n    var url = data.url || (data.data && data.data.url);\n    if (typeof url !== 'string' || !/^https?:\\/\\/[^\\s]+$/i.test(url.trim())) throw fail('该接口无可用歌曲', 'business');\n    return url.trim();\n  }\n  function makeContext() {\n    var listeners = [];\n    return {\n      stopped: false,\n      deadline: Date.now() + CONFIG.totalTimeoutMs,\n      add: function (fn) { listeners.push(fn); return fn; },\n      remove: function (fn) { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },\n      stop: function () {\n        if (this.stopped) return;\n        this.stopped = true;\n        listeners.slice().forEach(function (fn) { fn(); });\n        listeners = [];\n      }\n    };\n  }\n  function drain() {\n    while (httpActive < CONFIG.maxHttpRequests && httpQueue.length) {\n      var item = httpQueue.shift();\n      if (!item.done()) item.start();\n    }\n  }\n  function http(ctx, url, options, timeout) {\n    return new Promise(function (resolve, reject) {\n      var settled = false, started = false, abort = null;\n      var remaining = ctx.deadline - Date.now();\n      var wanted = timeout || CONFIG.requestTimeoutMs;\n      var wait = Math.min(wanted, remaining);\n      var deadlineLimited = remaining <= wanted;\n      var timer;\n      function finish(error, response, cancel) {\n        if (settled) return;\n        settled = true;\n        clearTimeout(timer);\n        ctx.remove(onCancel);\n        if (cancel && typeof abort === 'function') { try { abort(); } catch (_) {} }\n        if (started) httpActive--;\n        if (error) reject(error); else resolve(response);\n        drain();\n      }\n      function onCancel() { finish(fail('请求已取消', 'cancel'), null, true); }\n      var item = {\n        done: function () { return settled || ctx.stopped; },\n        start: function () {\n          started = true;\n          httpActive++;\n          try {\n            abort = lx.request(url, Object.assign({ method: 'GET', headers: { 'User-Agent': UA }, timeout: wait }, options || {}), function (error, response, body) {\n              if (error) return finish(fail('网络请求失败', 'network'));\n              response = response || {};\n              if (response.body === undefined) response.body = body;\n              if (Number(response.statusCode) === 429) return finish(fail('接口限流', 'limited'));\n              if (Number(response.statusCode) >= 400) return finish(fail('HTTP ' + response.statusCode, Number(response.statusCode) >= 500 ? 'network' : 'business'));\n              finish(null, response);\n            });\n          } catch (_) { finish(fail('宿主请求异常', 'network')); }\n          // 兼容同步 callback 以及宿主随后才返回取消句柄的情况。\n          if (settled && ctx.stopped && typeof abort === 'function') { try { abort(); } catch (_) {} }\n        }\n      };\n      if (ctx.stopped || wait <= 0) return reject(fail('总等待时间已用完', 'cancel'));\n      ctx.add(onCancel);\n      timer = setTimeout(function () {\n        if (deadlineLimited) ctx.stop();\n        else finish(fail('接口超时', started ? 'network' : 'cancel'), null, true);\n      }, wait);\n      httpQueue.push(item);\n      drain();\n    });\n  }\n  function header(headers, name) {\n    headers = headers || {};\n    var keys = Object.keys(headers);\n    for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === name) return String(headers[keys[i]]);\n    return '';\n  }\n  function verify(ctx, url, info) {\n    return http(ctx, url, { method: 'HEAD', headers: { 'User-Agent': UA } }, CONFIG.headTimeoutMs).then(function (response) {\n      if (![200, 206].includes(Number(response.statusCode))) throw fail('音频链接状态异常', 'media');\n      var type = header(response.headers, 'content-type').toLowerCase();\n      if (!/audio|octet-stream|application\\/ogg/.test(type) || /html|json|text\\//.test(type)) throw fail('返回的不是音频', 'media');\n      var size = Number(header(response.headers, 'content-length')) || 0;\n      var seconds = duration(info);\n      // 阻止错误提示音及明显短于目标曲目的试听片段；这不是完整音轨/编码校验。\n      var minimum = Math.max(128000, seconds * 3000);\n      if (size > 0 && size < minimum) throw fail('返回的是短片段或提示音', 'media');\n      return url;\n    }).catch(function (error) {\n      if (error.kind === 'business' && /HTTP 40[13]/.test(error.message)) error.kind = 'media';\n      throw error;\n    });\n  }\n  function post(ctx, url, body) {\n    return http(ctx, url, { method: 'POST', headers: { 'User-Agent': 'lx-music-mobile/2.0.0', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return urlFrom(r.body); });\n  }\n  function wwwweb(ctx, source, info, quality) {\n    return post(ctx, 'https://c.wwwweb.top/music/url', { source: source, musicId: getId(source, info), quality: quality });\n  }\n  function qqResolve(ctx, info) {\n    return http(ctx, 'https://api.xunhuisi.store/API/QQMusic/Song.php?' + query({ mid: getId('tx', info), type: 'json' })).then(function (r) {\n      var data = json(r.body);\n      if (!data || Number(data.code) !== 200 || typeof data.music_url !== 'string') throw fail('QQ 专用接口没有可播音频', 'business');\n      var url = data.music_url.trim();\n      if (!/^https?:\\/\\/[^\\s]+$/i.test(url)) throw fail('QQ 音频地址无效', 'business');\n      return url;\n    });\n  }\n  function pathValue(data, path) {\n    var keys = path.split('.');\n    for (var i = 0; i < keys.length; i++) {\n      if (data === null || data === undefined) return undefined;\n      data = data[keys[i]];\n    }\n    return data;\n  }\n  function apiUrl(response, paths) {\n    var data = json(response.body);\n    if (!data || typeof data !== 'object') throw fail('备用接口无歌曲数据', 'business');\n    var code = data.code === undefined ? data.status : data.code;\n    if ([401, 403, 429].indexOf(Number(code)) >= 0) throw fail('备用接口需要授权或被限流', 'limited');\n    for (var i = 0; i < paths.length; i++) {\n      var value = pathValue(data, paths[i]);\n      if (typeof value === 'string' && /^https?:\\/\\/[^\\s]+$/i.test(value.trim())) return value.trim();\n    }\n    throw fail('备用接口没有音频地址', 'business');\n  }\n  function formRequest(ctx, url, values, referer) {\n    var headers = { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' };\n    if (referer) headers.Referer = referer;\n    return http(ctx, url, { method: 'POST', headers: headers, body: query(values) });\n  }\n  // 不使用共享账号卡密；每个接口只读取明确的音频字段。\n  var EXTRA = {\n    'qq-lzm': { source: 'tx', qualities: ['128k', '320k'], run: function (ctx, info) {\n      return formRequest(ctx, 'https://music.lzmhhh.com/api/music/url', { id: getId('tx', info), type: 'qq' }, 'https://music.lzmhhh.com/').then(function (r) { return apiUrl(r, ['data', 'data.url']); });\n    } },\n    'wy-yutang': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {\n      return http(ctx, 'https://api.yutangxiaowu.cn/api/music/Song_V1?' + query({ url: getId('wy', info), level: level(quality), type: 'json' })).then(function (r) { return apiUrl(r, ['url', 'data.url']); });\n    } },\n    'wy-kangqi': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {\n      return formRequest(ctx, 'https://ncm.kangqiovo.com/Song_V1', { url: getId('wy', info), level: level(quality), type: 'json' }, 'https://ncm.kangqiovo.com/').then(function (r) { return apiUrl(r, ['data.url', 'url']); });\n    } },\n    'wy-qjqq': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {\n      return formRequest(ctx, 'https://metings.qjqq.cn/Song_V1', { url: getId('wy', info), level: level(quality), type: 'json' }).then(function (r) { return apiUrl(r, ['data.url', 'url']); });\n    } },\n    'wy-ffapi': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {\n      return http(ctx, 'https://ffapi.cn/int/v1/netease_url?' + query({ id: getId('wy', info), quality: level(quality) })).then(function (r) { return apiUrl(r, ['url', 'data.url']); });\n    } },\n    'wy-bileizhen': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {\n      // 这是音频流型接口；直接交给统一 HEAD 校验，不能先下载整首再当 JSON 解析。\n      return Promise.resolve('https://api.bileizhen.top/api/netease?' + query({ id: getId('wy', info), level: level(quality) }));\n    } },\n    'wy-lzm': { source: 'wy', qualities: ['320k'], run: function (ctx, info) {\n      // 该接口固定返回其服务端音质，不把它当作 FLAC 或低码率专线。\n      return formRequest(ctx, 'https://music.lzmhhh.com/api/music/url', { id: getId('wy', info), type: 'wy' }, 'https://music.lzmhhh.com/').then(function (r) { return apiUrl(r, ['data', 'data.url']); });\n    } }\n  };\n  function level(quality) { return { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' }[quality]; }\n\n  // ==== 酷狗（kg）直连通道 ====\n  function kugouMobile(ctx, info) {\n    var hash = getId('kg', info);\n    if (!hash) return Promise.reject(fail('酷狗歌曲缺少 hash', 'business'));\n    return http(ctx, 'https://m.kugou.com/app/i/getSongInfo.php?' + query({ cmd: 'playInfo', hash: hash }), {\n      headers: { 'User-Agent': UA, 'Referer': 'https://m.kugou.com/' }\n    }).then(function (r) {\n      var data = json(r.body);\n      var url = data && (data.url || (data.data && data.data.url));\n      if (typeof url !== 'string' || !/^https?:\\/\\//i.test(url)) throw fail('酷狗 playInfo 没有返回播放地址', 'business');\n      return url;\n    });\n  }\n  function kugouWebApi(ctx, info) {\n    var hash = getId('kg', info);\n    if (!hash) return Promise.reject(fail('酷狗歌曲缺少 hash', 'business'));\n    var mid = ''; for (var i = 0; i < 32; i++) mid += '0123456789abcdef'[Math.floor(Math.random() * 16)];\n    var dfid = '1' + Math.random().toString(16).slice(2, 10) + '9';\n    var albumId = first(info, ['albumId', 'album_id', 'albumid']);\n    return http(ctx, 'https://wwwapi.kugou.com/yy/index.php?' + query({ r: 'play/getdata', hash: hash, album_id: albumId, dfid: dfid, mid: mid, platid: '4' }), {\n      headers: { 'User-Agent': UA, 'Referer': 'https://www.kugou.com/', 'Cookie': 'kg_mid=' + mid + '; kg_dfid=' + dfid + ';' }\n    }).then(function (r) {\n      var data = json(r.body);\n      var url = data && data.data && (data.data.play_url || data.data.play_backup_url);\n      if (typeof url !== 'string' || !/^https?:\\/\\//i.test(url)) throw fail('酷狗接口没有返回播放地址', 'business');\n      return url;\n    });\n  }\n  function kuwoDirect(ctx, info, quality) {\n    var br = { '128k': '128kmp3', '320k': '320kmp3', flac: '2000kflac' }[quality];\n    return http(ctx, 'http://nmobi.kuwo.cn/mobi.s?' + query({ f: 'web', user: 0, source: 'kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk', type: 'convert_url_with_sign', rid: getId('kw', info), br: br })).then(function (r) { return urlFrom(r.body); });\n  }\n  function gd(ctx, info, quality) {\n    var now = Date.now();\n    gdTimes = gdTimes.filter(function (t) { return now - t < 300000; });\n    if (gdTimes.length >= 40) return Promise.reject(fail('GD 公共接口暂缓请求', 'limited'));\n    gdTimes.push(now);\n    return http(ctx, 'https://music-api.gdstudio.xyz/api.php?' + query({ types: 'url', source: 'netease', id: getId('wy', info), br: { '128k': 128, '320k': 320, flac: 740 }[quality] })).then(function (r) { return urlFrom(r.body); });\n  }\n  function sameSong(info, candidate) {\n    var title = normalized(info.name || info.songname || info.songName);\n    var artist = singerKey(info.singer || info.artist);\n    // 使用 SONGNAME 保留伴奏/现场/片段标记，不能只看接口的通用 NAME 字段。\n    if (!title || !artist || title !== normalized(candidate.SONGNAME || candidate.NAME) || artist !== singerKey(candidate.ARTIST)) return false;\n    var targetDuration = duration(info), candidateDuration = duration(candidate);\n    if (targetDuration && candidateDuration && Math.abs(targetDuration - candidateDuration) > 4) return false;\n    var album = normalized(info.albumName || info.album);\n    var candidateAlbum = normalized(candidate.ALBUM);\n    if (album && candidateAlbum && album !== candidateAlbum) return false;\n    // 没有时长可交叉核对时，必须有相同专辑。\n    if (!(targetDuration && candidateDuration) && !(album && candidateAlbum && album === candidateAlbum)) return false;\n    return true;\n  }\n  function matchKuwo(ctx, info) {\n    var title = info.name || info.songname || info.songName;\n    var artist = info.singer || info.artist;\n    if (!title || !artist) return Promise.reject(fail('缺少歌名或歌手，未启用同曲换源', 'business'));\n    return http(ctx, 'https://search.kuwo.cn/r.s?' + query({ all: title + ' ' + artist, ft: 'music', itemset: 'web_2013', client: 'kt', pn: 0, rn: 8, rformat: 'json', encoding: 'utf8' })).then(function (r) {\n      var data = searchJson(r.body);\n      var candidates = data && data.abslist || [];\n      var found = candidates.filter(function (item) { return sameSong(info, item); })[0];\n      if (!found) throw fail('没有找到歌名、歌手和版本一致的备用歌曲', 'business');\n      return Object.assign({}, info, { rid: String(found.MUSICRID).replace(/^MUSIC_/, ''), hash: '', songmid: '', id: '' });\n    });\n  }\n  function state(key) {\n    if (!health.has(key)) health.set(key, { failures: 0, until: 0 });\n    return health.get(key);\n  }\n  function note(key, error) {\n    var s = state(key);\n    if (!error) { s.failures = 0; s.until = 0; return; }\n    if (error.kind === 'cancel' || error.kind === 'business') return;\n    s.failures++;\n    if (error.kind === 'limited' || s.failures >= 2) s.until = Date.now() + CONFIG.cooldownMs;\n  }\n  function jobs(ctx, source, info, quality) {\n    var result = [], gdAdded = false;\n    function add(key, run) {\n      var disabled = Array.isArray(CONFIG.disabledProviders) && CONFIG.disabledProviders.some(function (id) { return key === id || key.indexOf(id + ':') === 0; });\n      if (disabled) return;\n      if (state(key).until <= Date.now()) result.push({ key: key, run: run });\n    }\n    if (source === 'tx' && quality === '128k') add('qq-dedicated', function () { return qqResolve(ctx, info); });\n    if (source !== 'mg' && source !== 'tx') add('wwwweb:' + source + ':' + quality, function () { return wwwweb(ctx, source, info, quality); });\n    // 快速候选排在旧的公共备用之前。这里只是候选队列，不会同时请求全部接口。\n    (Array.isArray(CONFIG.extraProviders) ? CONFIG.extraProviders : []).forEach(function (id) {\n      var provider = EXTRA[id];\n      if (provider && provider.source === source && provider.qualities.indexOf(quality) >= 0) {\n        add(id + ':' + quality, function () { return provider.run(ctx, info, quality); });\n        if (source === 'wy' && !gdAdded) {\n          add('gd:' + quality, function () { return gd(ctx, info, quality); });\n          gdAdded = true;\n        }\n      }\n    });\n    if (source === 'tx') add('wwwweb:' + source + ':' + quality, function () { return wwwweb(ctx, source, info, quality); });\n    if (source === 'kw') add('kuwo-direct:' + quality, function () { return kuwoDirect(ctx, info, quality); });\n    if (source === 'kg') {\n      add('kg-mobile:' + quality, function () { return kugouMobile(ctx, info); });\n      add('kg-webapi:' + quality, function () { return kugouWebApi(ctx, info); });\n    }\n    if (source === 'wy') {\n      if (!gdAdded) add('gd:' + quality, function () { return gd(ctx, info, quality); });\n      if (quality === '128k') add('netease-free', function () { return Promise.resolve('https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(getId('wy', info)) + '.mp3'); });\n    }\n    if (source !== 'kw' && CONFIG.allowSameSongFallback) {\n      var match;\n      function matched() { if (!match) match = matchKuwo(ctx, info); return match; }\n      add('same-song:wwwweb:' + quality, function () { return matched().then(function (candidate) { return wwwweb(ctx, 'kw', candidate, quality); }); });\n      add('same-song:kuwo-direct:' + quality, function () { return matched().then(function (candidate) { return kuwoDirect(ctx, candidate, quality); }); });\n    }\n    return result;\n  }\n  function race(ctx, candidates, info) {\n    return new Promise(function (resolve, reject) {\n      var count = candidates.length, complete = false, errors = [], timers = [];\n      var next = 0, active = 0, hedged = false;\n      if (!count) return reject(fail('没有可用候选：接口已停用或冷却中', 'business'));\n      function finish(error, url) {\n        if (complete) return;\n        complete = true;\n        timers.forEach(clearTimeout);\n        ctx.stop();\n        if (error) reject(error); else resolve(url);\n      }\n      timers.push(setTimeout(function () { finish(fail('取链超过 ' + (CONFIG.totalTimeoutMs / 1000) + ' 秒，已停止等待')); }, Math.max(1, ctx.deadline - Date.now())));\n      function pump() {\n        if (complete) return;\n        var limit = hedged ? Math.max(1, Math.min(2, CONFIG.maxResolverJobs)) : 1;\n        while (active < limit && next < candidates.length) launch(candidates[next++]);\n      }\n      function launch(candidate) {\n          if (complete) return;\n          active++;\n          Promise.resolve().then(candidate.run).then(function (url) { return verify(ctx, url, info); }).then(function (url) {\n            if (complete) return;\n            note(candidate.key, null);\n            finish(null, url);\n          }, function (error) {\n            if (complete) return;\n            if (ctx.stopped) return finish(fail('取链超过 ' + (CONFIG.totalTimeoutMs / 1000) + ' 秒，已停止等待'));\n            active--;\n            note(candidate.key, error);\n            errors.push(candidate.key + ': ' + error.message);\n            if (--count === 0) finish(fail('当前歌曲未找到可播链接：' + errors.join('；'), 'business'));\n            else pump();\n          });\n      }\n      // 解析任务包括取链和 HEAD 校验。最多两条任务占位，避免大量 API 请求把已拿到的音频校验堵在队尾。\n      timers.push(setTimeout(function () { hedged = true; pump(); }, CONFIG.hedgeDelayMs));\n      pump();\n    });\n  }\n  function store(key, url) {\n    cache.delete(key);\n    cache.set(key, { url: url, at: Date.now() });\n    while (cache.size > CONFIG.maxCacheEntries) cache.delete(cache.keys().next().value);\n  }\n  function resolveMusic(source, info, quality) {\n    source = aliases[source] || source;\n    if (!names[source] || (CONFIG.focusQQWY && source !== 'tx' && source !== 'wy')) return Promise.reject(fail('本版重点支持 QQ 和网易云', 'business'));\n    if (['128k', '320k', 'flac'].indexOf(quality) < 0) return Promise.reject(fail('请使用标准、320k 或 FLAC 音质', 'business'));\n    var id = getId(source, info);\n    if (!id) return Promise.reject(fail('歌曲缺少平台 ID，请重新搜索', 'business'));\n    var key = [source, id, quality, info.name || '', info.singer || ''].join('|');\n    if (pending.has(key)) return pending.get(key);\n    var ctx = makeContext(), cached = cache.get(key);\n    var work, fresh = false;\n    if (cached && Date.now() - cached.at < CONFIG.cacheTtlMs) {\n      work = Date.now() - cached.at < CONFIG.cacheRecheckMs ? Promise.resolve(cached.url) : verify(ctx, cached.url, info).then(function (url) { fresh = true; return url; });\n      work = work.catch(function () { cache.delete(key); return race(ctx, jobs(ctx, source, info, quality), info).then(function (url) { fresh = true; return url; }); });\n    } else work = race(ctx, jobs(ctx, source, info, quality), info).then(function (url) { fresh = true; return url; });\n    work = work.then(function (url) { ctx.stop(); if (fresh) store(key, url); pending.delete(key); return url; }, function (error) { ctx.stop(); pending.delete(key); cache.delete(key); throw error; });\n    pending.set(key, work);\n    return work;\n  }\n  lx.on(lx.EVENT_NAMES.request, function (event) {\n    if (!event || event.action !== 'musicUrl') return Promise.reject(fail('仅支持歌曲播放取链', 'business'));\n    return resolveMusic(event.source, event.info && event.info.musicInfo || {}, event.info && event.info.type || '128k');\n  });\n  var sources = {};\n  (CONFIG.focusQQWY ? ['tx', 'wy'] : ['tx', 'wy', 'kw', 'kg']).forEach(function (source) {\n    sources[source] = { name: names[source], type: 'music', actions: ['musicUrl'], qualitys: source === 'tx' ? ['128k'] : ['128k', '320k', 'flac'] };\n  });\n  lx.send(lx.EVENT_NAMES.inited, { status: true, sources: sources });\n})();\n"},
    run: function(lx, globalThis, window, self, console) {
;
/**
 * @name 轻量音源（四平台多源并行）
 * @description QQ/网易/酷狗/酷我多线路并发取链，谁先通过音频头校验用谁；含超时取消与冷却。
 * @version 2.1.0
 * @author 本地定制
 * @license MIT
 */
(function () {
  'use strict';
  var lx = globalThis.lx;
  if (!lx || !lx.request || !lx.on || !lx.send) throw new Error('播放器未提供 LX 音源接口');

  // 当前默认只显示 QQ/网易，并关闭跨平台换歌。
  // 需要旧版的五平台同曲兜底时，可将下面两项分别改为 false / true。
  var DEFAULTS = {
    focusQQWY: false,
    allowSameSongFallback: true,
    requestTimeoutMs: 3000,
    headTimeoutMs: 1500,
    totalTimeoutMs: 6000,
    hedgeDelayMs: 0,
    cooldownMs: 45000,
    cacheTtlMs: 75000,
    cacheRecheckMs: 20000,
    maxCacheEntries: 96,
    maxHttpRequests: 5,
    maxResolverJobs: 3,
    disabledProviders: [],
    // wy-ffapi 与 wy-bileizhen 已适配，但本次有超时样本，默认不排入队列。
    extraProviders: ['qq-lzm', 'wy-yutang', 'wy-kangqi', 'wy-qjqq', 'wy-lzm']
  };
  // 可选的宿主配置，仅覆盖已知键；不使用浏览器或 Node API。
  var CONFIG = Object.assign({}, DEFAULTS);
  var override = globalThis.__QINGLIU_CONFIG__;
  if (override) Object.keys(DEFAULTS).forEach(function (key) {
    if (override[key] !== undefined) CONFIG[key] = override[key];
  });

  var UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36';
  var aliases = { qq: 'tx', tencent: 'tx', netease: 'wy', kuwo: 'kw', kugou: 'kg', migu: 'mg' };
  var names = { tx: 'QQ音乐', wy: '网易云音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐' };
  var cache = new Map(), pending = new Map(), health = new Map();
  var httpActive = 0, httpQueue = [], gdTimes = [];

  function fail(message, kind) {
    var error = new Error(message);
    error.kind = kind || 'network';
    return error;
  }
  function first(info, fields) {
    for (var i = 0; i < fields.length; i++) {
      var value = info[fields[i]];
      if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value).trim();
      if (info.meta) {
        value = info.meta[fields[i]];
        if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value).trim();
      }
    }
    return '';
  }
  function getId(source, info) {
    var fields = source === 'kg' ? ['hash', 'songmid', 'id'] :
      source === 'mg' ? ['copyrightId', 'songmid', 'id'] :
      source === 'kw' ? ['rid', 'songmid', 'id', 'hash'] : ['songmid', 'mid', 'id', 'hash'];
    return first(info, fields).replace(source === 'kw' ? /^MUSIC_/ : /$^/, '');
  }
  function duration(info) {
    var value = info.interval || info.duration || info.DURATION || 0;
    if (typeof value === 'string' && value.indexOf(':') >= 0) {
      return value.split(':').reduce(function (a, b) { return a * 60 + Number(b); }, 0) || 0;
    }
    value = Number(value) || 0;
    return value > 10000 ? value / 1000 : value;
  }
  function normalized(value) {
    return String(value || '').toLowerCase().replace(/&nbsp;/gi, '').replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '');
  }
  function singerKey(value) {
    return String(value || '').split(/\s*[、/&＆;,，]\s*/).map(normalized).filter(Boolean).sort().join('|');
  }
  function query(values) {
    return Object.keys(values).map(function (key) { return encodeURIComponent(key) + '=' + encodeURIComponent(values[key]); }).join('&');
  }
  function json(value) {
    if (typeof value === 'string') {
      try { return JSON.parse(value); } catch (_) { throw fail('接口未返回 JSON', 'business'); }
    }
    return value;
  }
  function searchJson(text) {
    if (typeof text !== 'string') return text;
    try { return JSON.parse(text); } catch (_) {}
    // 旧搜索 API 使用单引号字符串；逐字符转义为 JSON，绝不 eval。
    var out = '', i = 0;
    while (i < text.length) {
      var ch = text[i++];
      if (ch === "'" || ch === '"') {
        var quote = ch, value = '', closed = false;
        while (i < text.length) {
          ch = text[i++];
          if (ch === quote) { closed = true; break; }
          if (ch !== '\\') { value += ch; continue; }
          ch = text[i++];
          var simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', "'": "'", '"': '"', '/': '/' };
          if (Object.prototype.hasOwnProperty.call(simple, ch)) value += simple[ch];
          else if ((ch === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(i, i + 4))) || (ch === 'x' && /^[0-9a-f]{2}$/i.test(text.slice(i, i + 2)))) {
            var length = ch === 'u' ? 4 : 2;
            value += String.fromCharCode(parseInt(text.slice(i, i + length), 16));
            i += length;
          } else value += '\\' + ch;
        }
        if (!closed) throw fail('备用搜索返回不完整', 'business');
        out += JSON.stringify(value);
      } else if (/[A-Za-z_]/.test(ch)) {
        var word = ch;
        while (i < text.length && /[A-Za-z_]/.test(text[i])) word += text[i++];
        out += ({ True: 'true', False: 'false', None: 'null' })[word] || word;
      } else out += ch;
    }
    try { return JSON.parse(out); } catch (_) { throw fail('备用搜索格式无法解析', 'business'); }
  }
  function urlFrom(data) {
    data = json(data);
    if (!data || typeof data !== 'object') throw fail('接口返回空数据', 'business');
    if (data.code === 429 || data.code === 401 || data.code === 403 || data.code === 'APP_UPGRADE_REQUIRED') {
      throw fail('接口限流或需要授权', 'limited');
    }
    var url = data.url || (data.data && data.data.url);
    if (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(url.trim())) throw fail('该接口无可用歌曲', 'business');
    return url.trim();
  }
  function makeContext() {
    var listeners = [];
    return {
      stopped: false,
      deadline: Date.now() + CONFIG.totalTimeoutMs,
      add: function (fn) { listeners.push(fn); return fn; },
      remove: function (fn) { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
      stop: function () {
        if (this.stopped) return;
        this.stopped = true;
        listeners.slice().forEach(function (fn) { fn(); });
        listeners = [];
      }
    };
  }
  function drain() {
    while (httpActive < CONFIG.maxHttpRequests && httpQueue.length) {
      var item = httpQueue.shift();
      if (!item.done()) item.start();
    }
  }
  function http(ctx, url, options, timeout) {
    return new Promise(function (resolve, reject) {
      var settled = false, started = false, abort = null;
      var remaining = ctx.deadline - Date.now();
      var wanted = timeout || CONFIG.requestTimeoutMs;
      var wait = Math.min(wanted, remaining);
      var deadlineLimited = remaining <= wanted;
      var timer;
      function finish(error, response, cancel) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.remove(onCancel);
        if (cancel && typeof abort === 'function') { try { abort(); } catch (_) {} }
        if (started) httpActive--;
        if (error) reject(error); else resolve(response);
        drain();
      }
      function onCancel() { finish(fail('请求已取消', 'cancel'), null, true); }
      var item = {
        done: function () { return settled || ctx.stopped; },
        start: function () {
          started = true;
          httpActive++;
          try {
            abort = lx.request(url, Object.assign({ method: 'GET', headers: { 'User-Agent': UA }, timeout: wait }, options || {}), function (error, response, body) {
              if (error) return finish(fail('网络请求失败', 'network'));
              response = response || {};
              if (response.body === undefined) response.body = body;
              if (Number(response.statusCode) === 429) return finish(fail('接口限流', 'limited'));
              if (Number(response.statusCode) >= 400) return finish(fail('HTTP ' + response.statusCode, Number(response.statusCode) >= 500 ? 'network' : 'business'));
              finish(null, response);
            });
          } catch (_) { finish(fail('宿主请求异常', 'network')); }
          // 兼容同步 callback 以及宿主随后才返回取消句柄的情况。
          if (settled && ctx.stopped && typeof abort === 'function') { try { abort(); } catch (_) {} }
        }
      };
      if (ctx.stopped || wait <= 0) return reject(fail('总等待时间已用完', 'cancel'));
      ctx.add(onCancel);
      timer = setTimeout(function () {
        if (deadlineLimited) ctx.stop();
        else finish(fail('接口超时', started ? 'network' : 'cancel'), null, true);
      }, wait);
      httpQueue.push(item);
      drain();
    });
  }
  function header(headers, name) {
    headers = headers || {};
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === name) return String(headers[keys[i]]);
    return '';
  }
  function verify(ctx, url, info) {
    return http(ctx, url, { method: 'HEAD', headers: { 'User-Agent': UA } }, CONFIG.headTimeoutMs).then(function (response) {
      if (![200, 206].includes(Number(response.statusCode))) throw fail('音频链接状态异常', 'media');
      var type = header(response.headers, 'content-type').toLowerCase();
      if (!/audio|octet-stream|application\/ogg/.test(type) || /html|json|text\//.test(type)) throw fail('返回的不是音频', 'media');
      var size = Number(header(response.headers, 'content-length')) || 0;
      var seconds = duration(info);
      // 阻止错误提示音及明显短于目标曲目的试听片段；这不是完整音轨/编码校验。
      var minimum = Math.max(128000, seconds * 3000);
      if (size > 0 && size < minimum) throw fail('返回的是短片段或提示音', 'media');
      return url;
    }).catch(function (error) {
      if (error.kind === 'business' && /HTTP 40[13]/.test(error.message)) error.kind = 'media';
      throw error;
    });
  }
  function post(ctx, url, body) {
    return http(ctx, url, { method: 'POST', headers: { 'User-Agent': 'lx-music-mobile/2.0.0', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return urlFrom(r.body); });
  }
  function wwwweb(ctx, source, info, quality) {
    return post(ctx, 'https://c.wwwweb.top/music/url', { source: source, musicId: getId(source, info), quality: quality });
  }
  function qqResolve(ctx, info) {
    return http(ctx, 'https://api.xunhuisi.store/API/QQMusic/Song.php?' + query({ mid: getId('tx', info), type: 'json' })).then(function (r) {
      var data = json(r.body);
      if (!data || Number(data.code) !== 200 || typeof data.music_url !== 'string') throw fail('QQ 专用接口没有可播音频', 'business');
      var url = data.music_url.trim();
      if (!/^https?:\/\/[^\s]+$/i.test(url)) throw fail('QQ 音频地址无效', 'business');
      return url;
    });
  }
  function pathValue(data, path) {
    var keys = path.split('.');
    for (var i = 0; i < keys.length; i++) {
      if (data === null || data === undefined) return undefined;
      data = data[keys[i]];
    }
    return data;
  }
  function apiUrl(response, paths) {
    var data = json(response.body);
    if (!data || typeof data !== 'object') throw fail('备用接口无歌曲数据', 'business');
    var code = data.code === undefined ? data.status : data.code;
    if ([401, 403, 429].indexOf(Number(code)) >= 0) throw fail('备用接口需要授权或被限流', 'limited');
    for (var i = 0; i < paths.length; i++) {
      var value = pathValue(data, paths[i]);
      if (typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value.trim())) return value.trim();
    }
    throw fail('备用接口没有音频地址', 'business');
  }
  function formRequest(ctx, url, values, referer) {
    var headers = { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' };
    if (referer) headers.Referer = referer;
    return http(ctx, url, { method: 'POST', headers: headers, body: query(values) });
  }
  // 不使用共享账号卡密；每个接口只读取明确的音频字段。
  var EXTRA = {
    'qq-lzm': { source: 'tx', qualities: ['128k', '320k'], run: function (ctx, info) {
      return formRequest(ctx, 'https://music.lzmhhh.com/api/music/url', { id: getId('tx', info), type: 'qq' }, 'https://music.lzmhhh.com/').then(function (r) { return apiUrl(r, ['data', 'data.url']); });
    } },
    'wy-yutang': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return http(ctx, 'https://api.yutangxiaowu.cn/api/music/Song_V1?' + query({ url: getId('wy', info), level: level(quality), type: 'json' })).then(function (r) { return apiUrl(r, ['url', 'data.url']); });
    } },
    'wy-kangqi': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return formRequest(ctx, 'https://ncm.kangqiovo.com/Song_V1', { url: getId('wy', info), level: level(quality), type: 'json' }, 'https://ncm.kangqiovo.com/').then(function (r) { return apiUrl(r, ['data.url', 'url']); });
    } },
    'wy-qjqq': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return formRequest(ctx, 'https://metings.qjqq.cn/Song_V1', { url: getId('wy', info), level: level(quality), type: 'json' }).then(function (r) { return apiUrl(r, ['data.url', 'url']); });
    } },
    'wy-ffapi': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return http(ctx, 'https://ffapi.cn/int/v1/netease_url?' + query({ id: getId('wy', info), quality: level(quality) })).then(function (r) { return apiUrl(r, ['url', 'data.url']); });
    } },
    'wy-bileizhen': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      // 这是音频流型接口；直接交给统一 HEAD 校验，不能先下载整首再当 JSON 解析。
      return Promise.resolve('https://api.bileizhen.top/api/netease?' + query({ id: getId('wy', info), level: level(quality) }));
    } },
    'wy-lzm': { source: 'wy', qualities: ['320k'], run: function (ctx, info) {
      // 该接口固定返回其服务端音质，不把它当作 FLAC 或低码率专线。
      return formRequest(ctx, 'https://music.lzmhhh.com/api/music/url', { id: getId('wy', info), type: 'wy' }, 'https://music.lzmhhh.com/').then(function (r) { return apiUrl(r, ['data', 'data.url']); });
    } }
  };
  function level(quality) { return { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' }[quality]; }

  // ==== 酷狗（kg）直连通道 ====
  function kugouMobile(ctx, info) {
    var hash = getId('kg', info);
    if (!hash) return Promise.reject(fail('酷狗歌曲缺少 hash', 'business'));
    return http(ctx, 'https://m.kugou.com/app/i/getSongInfo.php?' + query({ cmd: 'playInfo', hash: hash }), {
      headers: { 'User-Agent': UA, 'Referer': 'https://m.kugou.com/' }
    }).then(function (r) {
      var data = json(r.body);
      var url = data && (data.url || (data.data && data.data.url));
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw fail('酷狗 playInfo 没有返回播放地址', 'business');
      return url;
    });
  }
  function kugouWebApi(ctx, info) {
    var hash = getId('kg', info);
    if (!hash) return Promise.reject(fail('酷狗歌曲缺少 hash', 'business'));
    var mid = ''; for (var i = 0; i < 32; i++) mid += '0123456789abcdef'[Math.floor(Math.random() * 16)];
    var dfid = '1' + Math.random().toString(16).slice(2, 10) + '9';
    var albumId = first(info, ['albumId', 'album_id', 'albumid']);
    return http(ctx, 'https://wwwapi.kugou.com/yy/index.php?' + query({ r: 'play/getdata', hash: hash, album_id: albumId, dfid: dfid, mid: mid, platid: '4' }), {
      headers: { 'User-Agent': UA, 'Referer': 'https://www.kugou.com/', 'Cookie': 'kg_mid=' + mid + '; kg_dfid=' + dfid + ';' }
    }).then(function (r) {
      var data = json(r.body);
      var url = data && data.data && (data.data.play_url || data.data.play_backup_url);
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw fail('酷狗接口没有返回播放地址', 'business');
      return url;
    });
  }
  function kuwoDirect(ctx, info, quality) {
    var br = { '128k': '128kmp3', '320k': '320kmp3', flac: '2000kflac' }[quality];
    return http(ctx, 'http://nmobi.kuwo.cn/mobi.s?' + query({ f: 'web', user: 0, source: 'kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk', type: 'convert_url_with_sign', rid: getId('kw', info), br: br })).then(function (r) { return urlFrom(r.body); });
  }
  function gd(ctx, info, quality) {
    var now = Date.now();
    gdTimes = gdTimes.filter(function (t) { return now - t < 300000; });
    if (gdTimes.length >= 40) return Promise.reject(fail('GD 公共接口暂缓请求', 'limited'));
    gdTimes.push(now);
    return http(ctx, 'https://music-api.gdstudio.xyz/api.php?' + query({ types: 'url', source: 'netease', id: getId('wy', info), br: { '128k': 128, '320k': 320, flac: 740 }[quality] })).then(function (r) { return urlFrom(r.body); });
  }
  function sameSong(info, candidate) {
    var title = normalized(info.name || info.songname || info.songName);
    var artist = singerKey(info.singer || info.artist);
    // 使用 SONGNAME 保留伴奏/现场/片段标记，不能只看接口的通用 NAME 字段。
    if (!title || !artist || title !== normalized(candidate.SONGNAME || candidate.NAME) || artist !== singerKey(candidate.ARTIST)) return false;
    var targetDuration = duration(info), candidateDuration = duration(candidate);
    if (targetDuration && candidateDuration && Math.abs(targetDuration - candidateDuration) > 4) return false;
    var album = normalized(info.albumName || info.album);
    var candidateAlbum = normalized(candidate.ALBUM);
    if (album && candidateAlbum && album !== candidateAlbum) return false;
    // 没有时长可交叉核对时，必须有相同专辑。
    if (!(targetDuration && candidateDuration) && !(album && candidateAlbum && album === candidateAlbum)) return false;
    return true;
  }
  function matchKuwo(ctx, info) {
    var title = info.name || info.songname || info.songName;
    var artist = info.singer || info.artist;
    if (!title || !artist) return Promise.reject(fail('缺少歌名或歌手，未启用同曲换源', 'business'));
    return http(ctx, 'https://search.kuwo.cn/r.s?' + query({ all: title + ' ' + artist, ft: 'music', itemset: 'web_2013', client: 'kt', pn: 0, rn: 8, rformat: 'json', encoding: 'utf8' })).then(function (r) {
      var data = searchJson(r.body);
      var candidates = data && data.abslist || [];
      var found = candidates.filter(function (item) { return sameSong(info, item); })[0];
      if (!found) throw fail('没有找到歌名、歌手和版本一致的备用歌曲', 'business');
      return Object.assign({}, info, { rid: String(found.MUSICRID).replace(/^MUSIC_/, ''), hash: '', songmid: '', id: '' });
    });
  }
  function state(key) {
    if (!health.has(key)) health.set(key, { failures: 0, until: 0 });
    return health.get(key);
  }
  function note(key, error) {
    var s = state(key);
    if (!error) { s.failures = 0; s.until = 0; return; }
    if (error.kind === 'cancel' || error.kind === 'business') return;
    s.failures++;
    if (error.kind === 'limited' || s.failures >= 2) s.until = Date.now() + CONFIG.cooldownMs;
  }
  function jobs(ctx, source, info, quality) {
    var result = [], gdAdded = false;
    function add(key, run) {
      var disabled = Array.isArray(CONFIG.disabledProviders) && CONFIG.disabledProviders.some(function (id) { return key === id || key.indexOf(id + ':') === 0; });
      if (disabled) return;
      if (state(key).until <= Date.now()) result.push({ key: key, run: run });
    }
    if (source === 'tx' && quality === '128k') add('qq-dedicated', function () { return qqResolve(ctx, info); });
    if (source !== 'mg' && source !== 'tx') add('wwwweb:' + source + ':' + quality, function () { return wwwweb(ctx, source, info, quality); });
    // 快速候选排在旧的公共备用之前。这里只是候选队列，不会同时请求全部接口。
    (Array.isArray(CONFIG.extraProviders) ? CONFIG.extraProviders : []).forEach(function (id) {
      var provider = EXTRA[id];
      if (provider && provider.source === source && provider.qualities.indexOf(quality) >= 0) {
        add(id + ':' + quality, function () { return provider.run(ctx, info, quality); });
        if (source === 'wy' && !gdAdded) {
          add('gd:' + quality, function () { return gd(ctx, info, quality); });
          gdAdded = true;
        }
      }
    });
    if (source === 'tx') add('wwwweb:' + source + ':' + quality, function () { return wwwweb(ctx, source, info, quality); });
    if (source === 'kw') add('kuwo-direct:' + quality, function () { return kuwoDirect(ctx, info, quality); });
    if (source === 'kg') {
      add('kg-mobile:' + quality, function () { return kugouMobile(ctx, info); });
      add('kg-webapi:' + quality, function () { return kugouWebApi(ctx, info); });
    }
    if (source === 'wy') {
      if (!gdAdded) add('gd:' + quality, function () { return gd(ctx, info, quality); });
      if (quality === '128k') add('netease-free', function () { return Promise.resolve('https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(getId('wy', info)) + '.mp3'); });
    }
    if (source !== 'kw' && CONFIG.allowSameSongFallback) {
      var match;
      function matched() { if (!match) match = matchKuwo(ctx, info); return match; }
      add('same-song:wwwweb:' + quality, function () { return matched().then(function (candidate) { return wwwweb(ctx, 'kw', candidate, quality); }); });
      add('same-song:kuwo-direct:' + quality, function () { return matched().then(function (candidate) { return kuwoDirect(ctx, candidate, quality); }); });
    }
    return result;
  }
  function race(ctx, candidates, info) {
    return new Promise(function (resolve, reject) {
      var count = candidates.length, complete = false, errors = [], timers = [];
      var next = 0, active = 0, hedged = false;
      if (!count) return reject(fail('没有可用候选：接口已停用或冷却中', 'business'));
      function finish(error, url) {
        if (complete) return;
        complete = true;
        timers.forEach(clearTimeout);
        ctx.stop();
        if (error) reject(error); else resolve(url);
      }
      timers.push(setTimeout(function () { finish(fail('取链超过 ' + (CONFIG.totalTimeoutMs / 1000) + ' 秒，已停止等待')); }, Math.max(1, ctx.deadline - Date.now())));
      function pump() {
        if (complete) return;
        var limit = hedged ? Math.max(1, Math.min(2, CONFIG.maxResolverJobs)) : 1;
        while (active < limit && next < candidates.length) launch(candidates[next++]);
      }
      function launch(candidate) {
          if (complete) return;
          active++;
          Promise.resolve().then(candidate.run).then(function (url) { return verify(ctx, url, info); }).then(function (url) {
            if (complete) return;
            note(candidate.key, null);
            finish(null, url);
          }, function (error) {
            if (complete) return;
            if (ctx.stopped) return finish(fail('取链超过 ' + (CONFIG.totalTimeoutMs / 1000) + ' 秒，已停止等待'));
            active--;
            note(candidate.key, error);
            errors.push(candidate.key + ': ' + error.message);
            if (--count === 0) finish(fail('当前歌曲未找到可播链接：' + errors.join('；'), 'business'));
            else pump();
          });
      }
      // 解析任务包括取链和 HEAD 校验。最多两条任务占位，避免大量 API 请求把已拿到的音频校验堵在队尾。
      timers.push(setTimeout(function () { hedged = true; pump(); }, CONFIG.hedgeDelayMs));
      pump();
    });
  }
  function store(key, url) {
    cache.delete(key);
    cache.set(key, { url: url, at: Date.now() });
    while (cache.size > CONFIG.maxCacheEntries) cache.delete(cache.keys().next().value);
  }
  function resolveMusic(source, info, quality) {
    source = aliases[source] || source;
    if (!names[source] || (CONFIG.focusQQWY && source !== 'tx' && source !== 'wy')) return Promise.reject(fail('本版重点支持 QQ 和网易云', 'business'));
    if (['128k', '320k', 'flac'].indexOf(quality) < 0) return Promise.reject(fail('请使用标准、320k 或 FLAC 音质', 'business'));
    var id = getId(source, info);
    if (!id) return Promise.reject(fail('歌曲缺少平台 ID，请重新搜索', 'business'));
    var key = [source, id, quality, info.name || '', info.singer || ''].join('|');
    if (pending.has(key)) return pending.get(key);
    var ctx = makeContext(), cached = cache.get(key);
    var work, fresh = false;
    if (cached && Date.now() - cached.at < CONFIG.cacheTtlMs) {
      work = Date.now() - cached.at < CONFIG.cacheRecheckMs ? Promise.resolve(cached.url) : verify(ctx, cached.url, info).then(function (url) { fresh = true; return url; });
      work = work.catch(function () { cache.delete(key); return race(ctx, jobs(ctx, source, info, quality), info).then(function (url) { fresh = true; return url; }); });
    } else work = race(ctx, jobs(ctx, source, info, quality), info).then(function (url) { fresh = true; return url; });
    work = work.then(function (url) { ctx.stop(); if (fresh) store(key, url); pending.delete(key); return url; }, function (error) { ctx.stop(); pending.delete(key); cache.delete(key); throw error; });
    pending.set(key, work);
    return work;
  }
  lx.on(lx.EVENT_NAMES.request, function (event) {
    if (!event || event.action !== 'musicUrl') return Promise.reject(fail('仅支持歌曲播放取链', 'business'));
    return resolveMusic(event.source, event.info && event.info.musicInfo || {}, event.info && event.info.type || '128k');
  });
  var sources = {};
  (CONFIG.focusQQWY ? ['tx', 'wy'] : ['tx', 'wy', 'kw', 'kg']).forEach(function (source) {
    sources[source] = { name: names[source], type: 'music', actions: ['musicUrl'], qualitys: source === 'tx' ? ['128k'] : ['128k', '320k', 'flac'] };
  });
  lx.send(lx.EVENT_NAMES.inited, { status: true, sources: sources });
})();

;
    }
  },
  {
    id: "xinghai",
    meta: {"name":"星海音乐源","description":"GDAPI | 聚合 | ChKSz API | 全平台支持 24bit FLAC；QQ 音源部分时段不可用（会尽量维持）｜建议与反馈：https://yy1.zddyr.top/survey.php?k=192ee708d4721bc9077f8f1738296c1b","version":"v3.2.22","author":"万去了了 / 科学大魔王","homepage":"https://zddyr.top/","rawScript":"/*!\n * @name         星海音乐源\n * @description  GDAPI | 聚合 | ChKSz API | 全平台支持 24bit FLAC；QQ 音源部分时段不可用（会尽量维持）｜建议与反馈：https://yy1.zddyr.top/survey.php?k=192ee708d4721bc9077f8f1738296c1b\n * @version      v3.2.22\n * @author       万去了了 / 科学大魔王\n * @homepage     https://zddyr.top/\n * @see          http://gc.kxwa.top/\n * @lastUpdate   2026-11-27\n * @update       提高使用稳定性；若还有问题可加 QQ 群 1137764231\n * @qqgroup      1137764231（星海音乐 & 科网技术交流群）\n * @license      仅供学习交流，请支持正版\n */\n\nconst { EVENT_NAMES, request, on, send, env } = globalThis.lx;\n\n// ==================== 用户配置区域 ====================\nconst KW_DECRYPT_PROXY = {\n    url: '',\n    allowEncryptedLossless: false,\n    urlParamName: 'url',\n    ekeyParamName: 'ekey',\n};\n\nconst CHKSZ_CONFIG = {\n    apikey: '',\n    enableNetease: true,\n    enableQQ: true,\n};\n\n// 卡密：预留（暂不启用）\nconst LICENSE_CONFIG = {\n    code: '',\n};\n// ====================================================\n\nconst URL_CONFIG = {\n    domains: {\n        primary: 'yy1.zddyr.top',      // 一级：主 API\n        middle:  'zrcdy.dpdns.org',    // 二级：中间层（内部转发到主站 API）\n        backup:  'yy.zddyr.top',       // 三级：老域名兜底\n        gdStudio: 'music-api.gdstudio.xyz',\n        chkszNew: 'api.chksz.com'\n    },\n    paths: {\n        backend: '/lx/api/',\n        version: '/lx/versionh2.php',\n        update: '/lx/vers.php',\n        ip: '/ip.php',\n        gdApi: '/api.php',\n        chkszNetease: '/api/163_music',\n        chkszQQ: '/api/qq_music'\n    },\n    gdParams: 'use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light'\n};\n\nconst buildUrl = (domainKey, pathKey, extraQuery = '') => {\n    const domain = URL_CONFIG.domains[domainKey];\n    const path = URL_CONFIG.paths[pathKey];\n    if (!domain || !path) throw new Error(`URL配置错误: ${domainKey} / ${pathKey}`);\n    let url = `https://${domain}${path}`;\n    if (extraQuery) {\n        if (extraQuery.startsWith('&') && !path.includes('?')) {\n            url += '?' + extraQuery.substring(1);\n        } else {\n            url += extraQuery;\n        }\n    }\n    return url;\n};\n\n// 主域名在部分地区会被 DNS 污染/拦截：网络失败或 5xx 时自动切到备用域名重试一次。\n// 只作用于主 API 域名的请求，第三方接口（GD / ChkSz）不受影响。\n// 自有 API 域名三级回退：yy1 → zrcdy（中间层）→ yy\n// 触发条件：网络错误 / 无响应 / 5xx；第三方接口（GD / ChkSz）不参与。\nconst API_HOSTS = [\n    URL_CONFIG.domains.primary,\n    URL_CONFIG.domains.middle,\n    URL_CONFIG.domains.backup,\n];\n\n/** 按 URL 当前所在级别，生成「本级 + 后面所有兜底级别」的尝试序列 */\nconst fallbackChain = (url) => {\n    const idx = API_HOSTS.findIndex((h) => h && url.includes(h));\n    if (idx < 0) return [url];\n    const host = API_HOSTS[idx];\n    return API_HOSTS.slice(idx).map((h) => url.replace(host, h));\n};\n\nconst requestWithFallback = (url, options, callback) => {\n    const chain = [...new Set(fallbackChain(url))].filter(Boolean);\n    if (chain.length <= 1) return request(url, options, callback);\n    const tryAt = (i) => {\n        request(chain[i], options, (err, resp) => {\n            const failed = !!err || !resp ||\n                (typeof resp.statusCode === 'number' && resp.statusCode >= 500);\n            if (!failed || i + 1 >= chain.length) return callback(err, resp);\n            tryAt(i + 1);\n        });\n    };\n    tryAt(0);\n};\n\nconst SCRIPT_VERSION = 'v3.2.22';\nconst SCRIPT_NAME = 'XingHaiMusicSource';\nconst SOURCE_MAP = { tx: 'qq', mg: 'migu', kw: 'kw', kg: 'kg', qs: 'qs' };\nconst PLATFORM_NAMES = { wy: '网易云音乐', tx: 'QQ音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐', qs: '汽水音乐' };\nconst MUSIC_QUALITIES = {\n    wy: ['128k','320k','flac','hires','atmos','master'],\n    tx: ['128k','192k','320k','flac','hires','atmos','atmos_plus','master'],\n    // 上游没有真母带：master / hires 与 flac 拿到的是同一个文件（16bit/44.1kHz），\n    // 有全景声资源的曲子还会给 4 声道有损 Ogg，兼容性反而更差。最高只留无损。\n    kw: ['128k','320k','flac'],\n    kg: ['128k','320k','flac','hires','atmos','master'],\n    mg: ['128k','320k','flac'],\n    qs: ['128k','320k','flac','spatial','hires']\n};\n\nconst CHKSZ_NETEASE_LEVEL_MAP = {\n    '128k': 'standard', '320k': 'exhigh', 'flac': 'lossless',\n    'hires': 'hires', 'atmos': 'jymaster', 'master': 'jymaster'\n};\n\nconst CHKSZ_QQ_SIZE_MAP = {\n    '128k': '128k', '192k': '320k', '320k': '320k',\n    'flac': 'flac', 'hires': 'hires',\n    'atmos': 'master', 'atmos_plus': 'master', 'master': 'master'\n};\n\nconst GD_BR_MAP = { '128k':'128', '320k':'320', 'flac':'740', 'hires':'999' };\nconst GD_SUPPORTED_QUALITIES = new Set(['128k','320k','flac','hires']);\n\nconst TOKEN_TTL = 4 * 60 * 1000;   // 服务端有效期 5 分钟，本地提前 1 分钟换新，避开边界过期\n\nlet userIp = null;\nlet userToken = '';\nlet tokenTimestamp = 0;\nlet clientHeader = '';\nlet deviceId = '';\nlet availablePlatforms = [];\nconst extraCache = new Map();\n\n// -------------------- 工具函数 --------------------\nfunction isBuffer(obj) {\n    return obj && typeof obj === 'object' &&\n        ((typeof Buffer !== 'undefined' && Buffer.isBuffer(obj)) ||\n        (typeof obj.constructor === 'function' && obj.constructor.name === 'Buffer'));\n}\n\nfunction safeParseBody(body) {\n    if (typeof body === 'string') {\n        const trimmed = body.trim();\n        if (/^[{[\"]/.test(trimmed)) { try { return JSON.parse(trimmed); } catch (e) {} }\n        return body;\n    }\n    if (typeof body === 'object' && body !== null) {\n        try { if (typeof body.toString === 'function' && body.toString() !== '[object Object]') body = body.toString('utf-8'); } catch (e) {}\n        if (typeof body === 'object' && !isBuffer(body)) return body;\n    }\n    try {\n        if (isBuffer(body)) {\n            if (globalThis.lx?.utils?.buffer?.bufToString) body = globalThis.lx.utils.buffer.bufToString(body, 'utf-8');\n            else if (typeof Buffer !== 'undefined') body = Buffer.from(body).toString('utf-8');\n            else body = String(body);\n        }\n    } catch (e) {}\n    if (typeof body === 'string') {\n        const trimmed = body.trim();\n        if (/^[{[\"]/.test(trimmed)) { try { return JSON.parse(trimmed); } catch (e) {} }\n    }\n    return body;\n}\n\nfunction safeBase64Encode(str) {\n    try {\n        if (globalThis.lx?.utils?.buffer?.from) {\n            const buf = globalThis.lx.utils.buffer.from(str, 'utf-8');\n            return globalThis.lx.utils.buffer.bufToString(buf, 'base64');\n        }\n        if (typeof Buffer !== 'undefined') return Buffer.from(str, 'utf-8').toString('base64');\n        return btoa(unescape(encodeURIComponent(str)));\n    } catch (e) {\n        return str;\n    }\n}\n\nfunction simpleGetQueryParam(url, key) {\n    if (typeof url !== 'string' || !url) return null;\n    const qIdx = url.indexOf('?');\n    if (qIdx < 0) return null;\n    let query = url.substring(qIdx + 1);\n    const hashIdx = query.indexOf('#');\n    if (hashIdx >= 0) query = query.substring(0, hashIdx);\n    const pairs = query.split('&');\n    for (const p of pairs) {\n        const eq = p.indexOf('=');\n        if (eq < 0) continue;\n        if (p.substring(0, eq) === key) {\n            try { return decodeURIComponent(p.substring(eq + 1)); } catch (e) { return p.substring(eq + 1); }\n        }\n    }\n    return null;\n}\n\nfunction generateDeviceId() {\n    return 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4);\n}\n\nfunction buildClientHeader() {\n    let deviceType = 'unknown';\n    try {\n        const p = (env?.platform || '').toLowerCase();\n        if (p.includes('android')) deviceType = 'Android';\n        else if (p.includes('ios')) deviceType = 'iOS';\n        else if (p.includes('win')) deviceType = 'Windows';\n        else if (p.includes('mac')) deviceType = 'macOS';\n        else if (p.includes('linux')) deviceType = 'Linux';\n    } catch (e) {}\n    return `${SCRIPT_NAME}/${SCRIPT_VERSION} (${deviceType})`;\n}\n\n// 令牌只能由服务器签发（/lx/api/token.php）。\n// 以前是本地拼一段 base64 就当令牌，服务端从 2026-11 起不再承认这种自签令牌，\n// 必须拿服务器用私有密钥签出的 xh3. 令牌，否则一律 403。\nlet tokenPromise = null;\n\nfunction fetchServerToken() {\n    if (!deviceId) deviceId = generateDeviceId();\n    const url = `${buildUrl('primary', 'backend')}token.php?device_id=${encodeURIComponent(deviceId)}`;\n    return new Promise((resolve) => {\n        requestWithFallback(url, {\n            method: 'GET',\n            timeout: 6000,\n            headers: { 'User-Agent': 'lx-music', 'X-Client': clientHeader || 'LX-Music-Mobile' }\n        }, (err, resp) => {\n            if (err) return resolve('');\n            try {\n                const b = safeParseBody(resp.body);\n                const tk = b && b.data && b.data.token;\n                resolve(typeof tk === 'string' ? tk : '');\n            } catch (e) { resolve(''); }\n        });\n    });\n}\n\nasync function ensureTokenFresh(force = false) {\n    if (!force && userToken && (Date.now() - tokenTimestamp) <= TOKEN_TTL) return;\n    if (!tokenPromise) tokenPromise = fetchServerToken();\n    let tk = '';\n    try { tk = await tokenPromise; } catch (e) { tk = ''; }\n    tokenPromise = null;\n    if (tk) {\n        userToken = tk;\n        tokenTimestamp = Date.now();\n    }\n}\n\n// 服务端判定令牌不可用（过期 / 换网导致 IP 不符 / 非服务器签发）时刷新一次重试\nfunction needRefreshToken(resp) {\n    const a = resp && resp.body && resp.body.auth;\n    if (!a) return false;\n    if (a.tk_mismatch === true) return true;\n    if (a.device_id === 'untrusted-token' || a.tk_error) return true;\n    return false;\n}\n\n// 所有请求都必须带服务器签发的令牌。\n// 拿不到令牌就不发请求 —— 没有令牌的请求服务端一律按未授权处理，\n// 与其发出去被拒，不如把原因直接抛给上层。\nconst httpFetch = async (url, options = {}, retried = false) => {\n    await ensureTokenFresh();\n    if (!userToken) throw new Error('获取服务器令牌失败，请检查网络后重试');\n    const headers = { ...(options.headers || {}) };\n    headers['X-Token'] = userToken;\n    if (clientHeader) headers['X-Client'] = clientHeader;\n    const code = (LICENSE_CONFIG.code || '').trim();\n    if (code) headers['X-License'] = code;\n    if (!headers['User-Agent']) headers['User-Agent'] = 'lx-music';\n    const out = await new Promise((resolve, reject) => {\n        requestWithFallback(url, { ...options, headers }, (err, resp) => {\n            if (err) return reject(err);\n            resolve({ body: safeParseBody(resp.body), statusCode: resp.statusCode, headers: resp.headers || {} });\n        });\n    });\n    if (!retried && needRefreshToken(out)) {\n        userToken = '';\n        tokenTimestamp = 0;\n        tokenPromise = null;\n        await ensureTokenFresh(true);\n        return httpFetch(url, options, true);\n    }\n    return out;\n};\n\nfunction mapQuality(target, avail) {\n    const pm = {\n        '臻品母带': 'jymaster', '臻品音质2.0': 'sky', '臻品音质AI': 'jyeffect',\n        '臻品音质': 'jyeffect', 'Hires 无损24-Bit': 'hires', 'Hi-Res': 'hires',\n        'FLAC': 'flac', '320k': '320k', '192k': '192k', '128k': '128k',\n        '空间音频': 'spatial', 'Spatial': 'spatial'\n    };\n    if (avail.includes(target)) return target;\n    const m = pm[target]; if (m && avail.includes(m)) return m;\n    const order = ['jymaster', 'sky', 'jyeffect', 'hires', 'flac24bit', 'spatial', 'master', 'flac', '320k', '192k', '128k'];\n    for (const q of order) if (avail.includes(q)) return q;\n    return avail[0] || '128k';\n}\n\n// -------------------- 酷我加密链接处理 --------------------\nfunction processKwEncryptedUrl(data, source) {\n    if (source !== 'kw' || !KW_DECRYPT_PROXY.allowEncryptedLossless) {\n        return data?.url || '';\n    }\n    let ekey = null;\n    if (data?.ekey) {\n        ekey = typeof data.ekey === 'string' ? data.ekey.trim() : String(data.ekey).trim();\n    }\n    if (!ekey && data?.url && typeof data.url === 'string') {\n        ekey = simpleGetQueryParam(data.url, 'ekey');\n    }\n    if (!ekey || !KW_DECRYPT_PROXY.url) {\n        return data?.url || '';\n    }\n    const rawUrl = typeof data.url === 'string' ? data.url : String(data.url);\n    try {\n        return `${KW_DECRYPT_PROXY.url}?${KW_DECRYPT_PROXY.urlParamName}=${encodeURIComponent(rawUrl)}&${KW_DECRYPT_PROXY.ekeyParamName}=${encodeURIComponent(ekey)}`;\n    } catch (e) {\n        return rawUrl;\n    }\n}\n\n// -------------------- 网络接口 --------------------\nasync function fetchIp() {\n    try {\n        const r = await httpFetch(buildUrl('primary', 'ip'), { timeout: 3000 });\n        if (r.body?.ip) {\n            userIp = r.body.ip;\n        }\n    } catch (e) {}\n}\n\nasync function getWyChkszUrl(id, quality) {\n    const level = CHKSZ_NETEASE_LEVEL_MAP[quality];\n    if (!level) throw new Error('chksz不支持该品质');\n    const url = `https://${URL_CONFIG.domains.chkszNew}${URL_CONFIG.paths.chkszNetease}?id=${id}&level=${level}&apikey=${encodeURIComponent(CHKSZ_CONFIG.apikey)}`;\n    const resp = await httpFetch(url, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });\n    if (resp.statusCode !== 200 || resp.body.code !== 200 || !resp.body.data?.url) {\n        throw new Error(`chksz网易失败(${resp.statusCode}): ${resp.body?.msg || '未返回url'}`);\n    }\n    return { url: resp.body.data.url, lyric: null, cover: resp.body.data.picUrl || null };\n}\n\nasync function getTxChkszUrl(musicInfo, quality) {\n    const size = CHKSZ_QQ_SIZE_MAP[quality];\n    if (!size) throw new Error('chksz不支持该品质');\n    const mid = musicInfo.songmid || musicInfo.id;\n    if (!mid) throw new Error('缺少QQ mid');\n    const url = `https://${URL_CONFIG.domains.chkszNew}${URL_CONFIG.paths.chkszQQ}?mid=${mid}&size=${size}&type=json&apikey=${encodeURIComponent(CHKSZ_CONFIG.apikey)}`;\n    const resp = await httpFetch(url, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });\n    if (resp.statusCode !== 200 || resp.body.code !== 200 || !resp.body.url) {\n        throw new Error(`chksz QQ失败(${resp.statusCode}): ${resp.body?.msg || '未返回url'}`);\n    }\n    return { url: resp.body.url, lyric: resp.body.lrc || null, cover: resp.body.cover || null };\n}\n\nasync function getWyGDUrl(id, q) {\n    const br = GD_BR_MAP[q] || '320';\n    const url = buildUrl('gdStudio', 'gdApi', `&${URL_CONFIG.gdParams}&types=url&source=netease&id=${id}&br=${br}`);\n    let resp = await httpFetch(url, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });\n    if (q === 'hires' && (resp.statusCode !== 200 || !resp.body.url)) {\n        const fallbackUrl = buildUrl('gdStudio', 'gdApi', `&${URL_CONFIG.gdParams}&types=url&source=netease&id=${id}&br=740`);\n        resp = await httpFetch(fallbackUrl, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });\n    }\n    if (resp.statusCode !== 200 || !resp.body.url) {\n        throw new Error(`GD接口状态${resp.statusCode}，未返回音频`);\n    }\n    return { url: resp.body.url, lyric: null, cover: null };\n}\n\n// 自建后端接口（通用）\nasync function getUrlFromBackend(source, musicInfo, quality) {\n    const backendSource = SOURCE_MAP[source] || source;\n    const baseUrl = buildUrl('primary', 'backend');\n    const params = {};\n    if (backendSource === 'kg') {\n        const types = musicInfo._types || {};\n        params.source = 'kg';\n        params.quality = quality || '';\n        params.songmid = musicInfo.songmid || musicInfo.id || '';\n        params.albumId = musicInfo.albumId || '';\n        params.mainHash = musicInfo.hash || '';\n        if (types[quality]?.hash) params.hash = types[quality].hash;\n    } else {\n        params.source = backendSource;\n        params.name = musicInfo.name || '';\n        params.singer = musicInfo.singer || '';\n        params.songmid = musicInfo.songmid || musicInfo.id || '';\n        params.interval = musicInfo.interval || '';\n        params.albumName = musicInfo.albumName || musicInfo.album || '';\n        params.quality = quality || '';\n    }\n    const query = Object.keys(params).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join('&');\n    const url = `${baseUrl}?${query}`;\n    const resp = await httpFetch(url, { method: 'GET', timeout: 8000 });\n\n    if (resp.statusCode !== 200) throw new Error(`后端接口状态${resp.statusCode}`);\n\n    const data = resp.body;\n    if (data.code !== 200) throw new Error(data.msg || '后端无可用链接');\n\n    // 汽水音乐专用分支 —— 抖音加密流\n    if (backendSource === 'qs') {\n        const d = data.data || {};\n        let streamUrl = d.url || '';\n\n        if (streamUrl && d.key && !/[?&]key=/.test(streamUrl)) {\n            streamUrl += (streamUrl.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(d.key);\n        }\n\n        if (!streamUrl) streamUrl = d.source_url || '';\n        if (!streamUrl) throw new Error('汽水后端未返回流媒体链接');\n\n        return {\n            url: streamUrl,\n            lyric: d.lyric || d.lrc || null,\n            cover: d.cover || d.picture || d.album_pic || null,\n        };\n    }\n\n    if (!data.url) throw new Error(data.msg || '后端无可用链接');\n    const finalUrl = processKwEncryptedUrl(data, backendSource);\n    return { url: finalUrl, lyric: data.lrc || null, cover: data.picture || null };\n}\n\n// -------------------- 核心：获取音乐URL --------------------\nasync function fetchMusicUrl(source, musicInfo, quality) {\n    const id = musicInfo.hash ?? musicInfo.songmid ?? musicInfo.id;\n    if (!id) throw new Error('缺少 songId');\n    let actualQuality = mapQuality(quality, MUSIC_QUALITIES[source] || ['128k','320k','flac']);\n\n    if (source === 'kw' && !KW_DECRYPT_PROXY.allowEncryptedLossless) {\n        actualQuality = mapQuality(quality, ['128k','320k','flac']);\n    }\n\n    let result = { url: '', lyric: null, cover: null };\n    let lastError = '';\n    const chkszEnabled = !!(CHKSZ_CONFIG.apikey && CHKSZ_CONFIG.apikey.trim());\n\n    // --- 酷我音乐 ---\n    if (source === 'kw') {\n        // 统一走本站取链：音质兜底、短链签名、加密解密都在服务端完成，\n        // 插件里不再直连酷我，避免本地链路失效时整首放不出来。\n        try {\n            result = await getUrlFromBackend('kw', musicInfo, actualQuality);\n        } catch (e) {\n            lastError = `酷我取链失败: ${e.message}`;\n        }\n    }\n    // --- 网易云音乐 ---\n    else if (source === 'wy') {\n        if (chkszEnabled && CHKSZ_CONFIG.enableNetease) {\n            try {\n                result = await getWyChkszUrl(id, actualQuality);\n            } catch (e) {\n                lastError = `chksz网易失败: ${e.message}`;\n            }\n        }\n\n        if (!result.url) {\n            try {\n                result = await getUrlFromBackend('wy', musicInfo, actualQuality);\n            } catch (e) {\n                lastError = `后端聚合失败: ${e.message}`;\n            }\n        }\n\n        if (!result.url && GD_SUPPORTED_QUALITIES.has(actualQuality)) {\n            try {\n                result = await getWyGDUrl(id, actualQuality);\n            } catch (e) {\n                lastError = `GD接口失败: ${e.message}`;\n            }\n        }\n    }\n    // --- QQ 音乐 ---\n    else if (source === 'tx') {\n        if (chkszEnabled && CHKSZ_CONFIG.enableQQ) {\n            try {\n                result = await getTxChkszUrl(musicInfo, actualQuality);\n            } catch (e) { lastError = `chksz QQ失败: ${e.message}`; }\n        }\n\n        if (!result.url) {\n            try {\n                result = await getUrlFromBackend(source, musicInfo, actualQuality);\n            } catch (e) { lastError = `后端失败: ${e.message}`; }\n        }\n\n        if (!result.url) {\n            lastError = 'QQ 音乐音源部分时段不可用（上游接口收紧），会尽量维持；'\n                + '建议优先使用网易云 / 酷狗 / 酷我 / 咪咕'\n                + (lastError ? `｜${lastError}` : '');\n        }\n    }\n    // --- 汽水音乐 ---\n    else if (source === 'qs') {\n        try {\n            result = await getUrlFromBackend('qs', musicInfo, actualQuality);\n        } catch (e) {\n            lastError = `汽水后端失败: ${e.message}`;\n        }\n    }\n    // --- 其他平台 ---\n    else {\n        try {\n            result = await getUrlFromBackend(source, musicInfo, actualQuality);\n        } catch (e) { lastError = `后端失败: ${e.message}`; }\n    }\n\n    extraCache.set(id, { lyric: result.lyric, cover: result.cover });\n\n    const trimmedUrl = typeof result.url === 'string' ? result.url.trim() : '';\n    if (typeof result.url !== 'string' || trimmedUrl.length < 1 || !trimmedUrl.match(/^https?:\\/\\//i)) {\n        throw new Error(lastError || '获取播放链接失败');\n    }\n\n    return trimmedUrl;\n}\n\n// -------------------- 更新检查 --------------------\nasync function checkUpdate() {\n    // 连不上更新服务时给用户一个明确提示，避免静默失败让人误以为已是最新。\n    const manualUpdateUrl = 'https://' + URL_CONFIG.domains.primary + URL_CONFIG.paths.update;\n    const alertManual = () => {\n        try {\n            send(EVENT_NAMES.updateAlert, {\n                log: '无法连接到服务器，请手动查看更新',\n                updateUrl: manualUpdateUrl\n            });\n        } catch (_) {}\n    };\n    try {\n        const resp = await httpFetch(\n            buildUrl('primary', 'version') + '?ver=' + encodeURIComponent(SCRIPT_VERSION),\n            { timeout: 5000 }\n        );\n        if (resp.statusCode === 200 && resp.body && resp.body.update_url) {\n            send(EVENT_NAMES.updateAlert, {\n                log: resp.body.changelog || resp.body.message || `发现新版本 ${resp.body.version || ''}`,\n                updateUrl: resp.body.update_url\n            });\n        } else if (resp.statusCode !== 200) {\n            // 服务返回异常状态（5xx 等），同样视为更新服务不可用\n            alertManual();\n        }\n    } catch (e) {\n        // 网络层连不上（DNS / 超时 / 拿不到令牌）时提示手动查看更新\n        alertManual();\n    }\n}\n\n// -------------------- 启动连通性自检 --------------------\n// 启动时并行探测配置里的所有域名，把状态/耗时直接打到日志，方便排查 DNS 与网络问题。\n// 用裸 request（不带令牌），只测连通性；成功失败都不影响插件初始化。\nasync function probeDomains() {\n    const entries = Object.keys(URL_CONFIG.domains).map((key) => [key, URL_CONFIG.domains[key]]);\n    const tasks = entries.map(([key, host]) => new Promise((resolve) => {\n        const url = `https://${host}/`;\n        const t0 = Date.now();\n        let done = false;\n        let timer = null;\n        const finish = (line) => {\n            if (done) return;\n            done = true;\n            if (timer) { try { clearTimeout(timer); } catch (e) {} }\n            try { console.log(line); } catch (e) {}\n            resolve(line);\n        };\n        try { timer = setTimeout(() => finish(`[星海连通性] ${key}(${host}): 超时(>3.5s)`), 3500); } catch (e) {}\n        request(url, { method: 'GET', timeout: 3000, headers: { 'User-Agent': 'lx-music' } }, (err, resp) => {\n            const ms = Date.now() - t0;\n            if (err) return finish(`[星海连通性] ${key}(${host}): 失败 - ${err.message || err} (${ms}ms)`);\n            finish(`[星海连通性] ${key}(${host}): HTTP ${resp && resp.statusCode} (${ms}ms)`);\n        });\n    }));\n    try { await Promise.all(tasks); } catch (e) {}\n}\n\n// -------------------- 事件处理 --------------------\non(EVENT_NAMES.request, async ({ action, source, info }) => {\n    if (!source || !MUSIC_QUALITIES[source]) throw new Error(`不支持的音乐源: ${source}`);\n\n    if (action === 'musicUrl') {\n        if (!info?.musicInfo || !info.type) throw new Error('参数不完整');\n        return fetchMusicUrl(source, info.musicInfo, info.type);\n    }\n\n    const id = info?.musicInfo?.hash ?? info?.musicInfo?.songmid ?? info?.musicInfo?.id;\n    const cached = extraCache.get(id);\n    if (action === 'lyric') return cached?.lyric ? { lyric: cached.lyric, tlyric: '' } : null;\n    if (action === 'pic') return cached?.cover || null;\n    throw new Error(`不支持的操作: ${action}`);\n});\n\n// -------------------- 启动 --------------------\n(async () => {\n    deviceId = generateDeviceId();\n    clientHeader = buildClientHeader();\n    ensureTokenFresh();\n    availablePlatforms = ['wy', 'tx', 'kg', 'kw', 'mg', 'qs'];\n    const sources = {};\n    availablePlatforms.forEach(p => { sources[p] = { name: PLATFORM_NAMES[p], type: 'music', actions: ['musicUrl', 'lyric', 'pic'], qualitys: MUSIC_QUALITIES[p] }; });\n    send(EVENT_NAMES.inited, { openDevMode: false, status: true, sources });\n    probeDomains();\n    fetchIp();\n    checkUpdate();\n})();"},
    run: function(lx, globalThis, window, self, console) {
;
/*!
 * @name         星海音乐源
 * @description  GDAPI | 聚合 | ChKSz API | 全平台支持 24bit FLAC；QQ 音源部分时段不可用（会尽量维持）｜建议与反馈：https://yy1.zddyr.top/survey.php?k=192ee708d4721bc9077f8f1738296c1b
 * @version      v3.2.22
 * @author       万去了了 / 科学大魔王
 * @homepage     https://zddyr.top/
 * @see          http://gc.kxwa.top/
 * @lastUpdate   2026-11-27
 * @update       提高使用稳定性；若还有问题可加 QQ 群 1137764231
 * @qqgroup      1137764231（星海音乐 & 科网技术交流群）
 * @license      仅供学习交流，请支持正版
 */

const { EVENT_NAMES, request, on, send, env } = globalThis.lx;

// ==================== 用户配置区域 ====================
const KW_DECRYPT_PROXY = {
    url: '',
    allowEncryptedLossless: false,
    urlParamName: 'url',
    ekeyParamName: 'ekey',
};

const CHKSZ_CONFIG = {
    apikey: '',
    enableNetease: true,
    enableQQ: true,
};

// 卡密：预留（暂不启用）
const LICENSE_CONFIG = {
    code: '',
};
// ====================================================

const URL_CONFIG = {
    domains: {
        primary: 'yy1.zddyr.top',      // 一级：主 API
        middle:  'zrcdy.dpdns.org',    // 二级：中间层（内部转发到主站 API）
        backup:  'yy.zddyr.top',       // 三级：老域名兜底
        gdStudio: 'music-api.gdstudio.xyz',
        chkszNew: 'api.chksz.com'
    },
    paths: {
        backend: '/lx/api/',
        version: '/lx/versionh2.php',
        update: '/lx/vers.php',
        ip: '/ip.php',
        gdApi: '/api.php',
        chkszNetease: '/api/163_music',
        chkszQQ: '/api/qq_music'
    },
    gdParams: 'use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light'
};

const buildUrl = (domainKey, pathKey, extraQuery = '') => {
    const domain = URL_CONFIG.domains[domainKey];
    const path = URL_CONFIG.paths[pathKey];
    if (!domain || !path) throw new Error(`URL配置错误: ${domainKey} / ${pathKey}`);
    let url = `https://${domain}${path}`;
    if (extraQuery) {
        if (extraQuery.startsWith('&') && !path.includes('?')) {
            url += '?' + extraQuery.substring(1);
        } else {
            url += extraQuery;
        }
    }
    return url;
};

// 主域名在部分地区会被 DNS 污染/拦截：网络失败或 5xx 时自动切到备用域名重试一次。
// 只作用于主 API 域名的请求，第三方接口（GD / ChkSz）不受影响。
// 自有 API 域名三级回退：yy1 → zrcdy（中间层）→ yy
// 触发条件：网络错误 / 无响应 / 5xx；第三方接口（GD / ChkSz）不参与。
const API_HOSTS = [
    URL_CONFIG.domains.primary,
    URL_CONFIG.domains.middle,
    URL_CONFIG.domains.backup,
];

/** 按 URL 当前所在级别，生成「本级 + 后面所有兜底级别」的尝试序列 */
const fallbackChain = (url) => {
    const idx = API_HOSTS.findIndex((h) => h && url.includes(h));
    if (idx < 0) return [url];
    const host = API_HOSTS[idx];
    return API_HOSTS.slice(idx).map((h) => url.replace(host, h));
};

const requestWithFallback = (url, options, callback) => {
    const chain = [...new Set(fallbackChain(url))].filter(Boolean);
    if (chain.length <= 1) return request(url, options, callback);
    const tryAt = (i) => {
        request(chain[i], options, (err, resp) => {
            const failed = !!err || !resp ||
                (typeof resp.statusCode === 'number' && resp.statusCode >= 500);
            if (!failed || i + 1 >= chain.length) return callback(err, resp);
            tryAt(i + 1);
        });
    };
    tryAt(0);
};

const SCRIPT_VERSION = 'v3.2.22';
const SCRIPT_NAME = 'XingHaiMusicSource';
const SOURCE_MAP = { tx: 'qq', mg: 'migu', kw: 'kw', kg: 'kg', qs: 'qs' };
const PLATFORM_NAMES = { wy: '网易云音乐', tx: 'QQ音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐', qs: '汽水音乐' };
const MUSIC_QUALITIES = {
    wy: ['128k','320k','flac','hires','atmos','master'],
    tx: ['128k','192k','320k','flac','hires','atmos','atmos_plus','master'],
    // 上游没有真母带：master / hires 与 flac 拿到的是同一个文件（16bit/44.1kHz），
    // 有全景声资源的曲子还会给 4 声道有损 Ogg，兼容性反而更差。最高只留无损。
    kw: ['128k','320k','flac'],
    kg: ['128k','320k','flac','hires','atmos','master'],
    mg: ['128k','320k','flac'],
    qs: ['128k','320k','flac','spatial','hires']
};

const CHKSZ_NETEASE_LEVEL_MAP = {
    '128k': 'standard', '320k': 'exhigh', 'flac': 'lossless',
    'hires': 'hires', 'atmos': 'jymaster', 'master': 'jymaster'
};

const CHKSZ_QQ_SIZE_MAP = {
    '128k': '128k', '192k': '320k', '320k': '320k',
    'flac': 'flac', 'hires': 'hires',
    'atmos': 'master', 'atmos_plus': 'master', 'master': 'master'
};

const GD_BR_MAP = { '128k':'128', '320k':'320', 'flac':'740', 'hires':'999' };
const GD_SUPPORTED_QUALITIES = new Set(['128k','320k','flac','hires']);

const TOKEN_TTL = 4 * 60 * 1000;   // 服务端有效期 5 分钟，本地提前 1 分钟换新，避开边界过期

let userIp = null;
let userToken = '';
let tokenTimestamp = 0;
let clientHeader = '';
let deviceId = '';
let availablePlatforms = [];
const extraCache = new Map();

// -------------------- 工具函数 --------------------
function isBuffer(obj) {
    return obj && typeof obj === 'object' &&
        ((typeof Buffer !== 'undefined' && Buffer.isBuffer(obj)) ||
        (typeof obj.constructor === 'function' && obj.constructor.name === 'Buffer'));
}

function safeParseBody(body) {
    if (typeof body === 'string') {
        const trimmed = body.trim();
        if (/^[{["]/.test(trimmed)) { try { return JSON.parse(trimmed); } catch (e) {} }
        return body;
    }
    if (typeof body === 'object' && body !== null) {
        try { if (typeof body.toString === 'function' && body.toString() !== '[object Object]') body = body.toString('utf-8'); } catch (e) {}
        if (typeof body === 'object' && !isBuffer(body)) return body;
    }
    try {
        if (isBuffer(body)) {
            if (globalThis.lx?.utils?.buffer?.bufToString) body = globalThis.lx.utils.buffer.bufToString(body, 'utf-8');
            else if (typeof Buffer !== 'undefined') body = Buffer.from(body).toString('utf-8');
            else body = String(body);
        }
    } catch (e) {}
    if (typeof body === 'string') {
        const trimmed = body.trim();
        if (/^[{["]/.test(trimmed)) { try { return JSON.parse(trimmed); } catch (e) {} }
    }
    return body;
}

function safeBase64Encode(str) {
    try {
        if (globalThis.lx?.utils?.buffer?.from) {
            const buf = globalThis.lx.utils.buffer.from(str, 'utf-8');
            return globalThis.lx.utils.buffer.bufToString(buf, 'base64');
        }
        if (typeof Buffer !== 'undefined') return Buffer.from(str, 'utf-8').toString('base64');
        return btoa(unescape(encodeURIComponent(str)));
    } catch (e) {
        return str;
    }
}

function simpleGetQueryParam(url, key) {
    if (typeof url !== 'string' || !url) return null;
    const qIdx = url.indexOf('?');
    if (qIdx < 0) return null;
    let query = url.substring(qIdx + 1);
    const hashIdx = query.indexOf('#');
    if (hashIdx >= 0) query = query.substring(0, hashIdx);
    const pairs = query.split('&');
    for (const p of pairs) {
        const eq = p.indexOf('=');
        if (eq < 0) continue;
        if (p.substring(0, eq) === key) {
            try { return decodeURIComponent(p.substring(eq + 1)); } catch (e) { return p.substring(eq + 1); }
        }
    }
    return null;
}

function generateDeviceId() {
    return 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4);
}

function buildClientHeader() {
    let deviceType = 'unknown';
    try {
        const p = (env?.platform || '').toLowerCase();
        if (p.includes('android')) deviceType = 'Android';
        else if (p.includes('ios')) deviceType = 'iOS';
        else if (p.includes('win')) deviceType = 'Windows';
        else if (p.includes('mac')) deviceType = 'macOS';
        else if (p.includes('linux')) deviceType = 'Linux';
    } catch (e) {}
    return `${SCRIPT_NAME}/${SCRIPT_VERSION} (${deviceType})`;
}

// 令牌只能由服务器签发（/lx/api/token.php）。
// 以前是本地拼一段 base64 就当令牌，服务端从 2026-11 起不再承认这种自签令牌，
// 必须拿服务器用私有密钥签出的 xh3. 令牌，否则一律 403。
let tokenPromise = null;

function fetchServerToken() {
    if (!deviceId) deviceId = generateDeviceId();
    const url = `${buildUrl('primary', 'backend')}token.php?device_id=${encodeURIComponent(deviceId)}`;
    return new Promise((resolve) => {
        requestWithFallback(url, {
            method: 'GET',
            timeout: 6000,
            headers: { 'User-Agent': 'lx-music', 'X-Client': clientHeader || 'LX-Music-Mobile' }
        }, (err, resp) => {
            if (err) return resolve('');
            try {
                const b = safeParseBody(resp.body);
                const tk = b && b.data && b.data.token;
                resolve(typeof tk === 'string' ? tk : '');
            } catch (e) { resolve(''); }
        });
    });
}

async function ensureTokenFresh(force = false) {
    if (!force && userToken && (Date.now() - tokenTimestamp) <= TOKEN_TTL) return;
    if (!tokenPromise) tokenPromise = fetchServerToken();
    let tk = '';
    try { tk = await tokenPromise; } catch (e) { tk = ''; }
    tokenPromise = null;
    if (tk) {
        userToken = tk;
        tokenTimestamp = Date.now();
    }
}

// 服务端判定令牌不可用（过期 / 换网导致 IP 不符 / 非服务器签发）时刷新一次重试
function needRefreshToken(resp) {
    const a = resp && resp.body && resp.body.auth;
    if (!a) return false;
    if (a.tk_mismatch === true) return true;
    if (a.device_id === 'untrusted-token' || a.tk_error) return true;
    return false;
}

// 所有请求都必须带服务器签发的令牌。
// 拿不到令牌就不发请求 —— 没有令牌的请求服务端一律按未授权处理，
// 与其发出去被拒，不如把原因直接抛给上层。
const httpFetch = async (url, options = {}, retried = false) => {
    await ensureTokenFresh();
    if (!userToken) throw new Error('获取服务器令牌失败，请检查网络后重试');
    const headers = { ...(options.headers || {}) };
    headers['X-Token'] = userToken;
    if (clientHeader) headers['X-Client'] = clientHeader;
    const code = (LICENSE_CONFIG.code || '').trim();
    if (code) headers['X-License'] = code;
    if (!headers['User-Agent']) headers['User-Agent'] = 'lx-music';
    const out = await new Promise((resolve, reject) => {
        requestWithFallback(url, { ...options, headers }, (err, resp) => {
            if (err) return reject(err);
            resolve({ body: safeParseBody(resp.body), statusCode: resp.statusCode, headers: resp.headers || {} });
        });
    });
    if (!retried && needRefreshToken(out)) {
        userToken = '';
        tokenTimestamp = 0;
        tokenPromise = null;
        await ensureTokenFresh(true);
        return httpFetch(url, options, true);
    }
    return out;
};

function mapQuality(target, avail) {
    const pm = {
        '臻品母带': 'jymaster', '臻品音质2.0': 'sky', '臻品音质AI': 'jyeffect',
        '臻品音质': 'jyeffect', 'Hires 无损24-Bit': 'hires', 'Hi-Res': 'hires',
        'FLAC': 'flac', '320k': '320k', '192k': '192k', '128k': '128k',
        '空间音频': 'spatial', 'Spatial': 'spatial'
    };
    if (avail.includes(target)) return target;
    const m = pm[target]; if (m && avail.includes(m)) return m;
    const order = ['jymaster', 'sky', 'jyeffect', 'hires', 'flac24bit', 'spatial', 'master', 'flac', '320k', '192k', '128k'];
    for (const q of order) if (avail.includes(q)) return q;
    return avail[0] || '128k';
}

// -------------------- 酷我加密链接处理 --------------------
function processKwEncryptedUrl(data, source) {
    if (source !== 'kw' || !KW_DECRYPT_PROXY.allowEncryptedLossless) {
        return data?.url || '';
    }
    let ekey = null;
    if (data?.ekey) {
        ekey = typeof data.ekey === 'string' ? data.ekey.trim() : String(data.ekey).trim();
    }
    if (!ekey && data?.url && typeof data.url === 'string') {
        ekey = simpleGetQueryParam(data.url, 'ekey');
    }
    if (!ekey || !KW_DECRYPT_PROXY.url) {
        return data?.url || '';
    }
    const rawUrl = typeof data.url === 'string' ? data.url : String(data.url);
    try {
        return `${KW_DECRYPT_PROXY.url}?${KW_DECRYPT_PROXY.urlParamName}=${encodeURIComponent(rawUrl)}&${KW_DECRYPT_PROXY.ekeyParamName}=${encodeURIComponent(ekey)}`;
    } catch (e) {
        return rawUrl;
    }
}

// -------------------- 网络接口 --------------------
async function fetchIp() {
    try {
        const r = await httpFetch(buildUrl('primary', 'ip'), { timeout: 3000 });
        if (r.body?.ip) {
            userIp = r.body.ip;
        }
    } catch (e) {}
}

async function getWyChkszUrl(id, quality) {
    const level = CHKSZ_NETEASE_LEVEL_MAP[quality];
    if (!level) throw new Error('chksz不支持该品质');
    const url = `https://${URL_CONFIG.domains.chkszNew}${URL_CONFIG.paths.chkszNetease}?id=${id}&level=${level}&apikey=${encodeURIComponent(CHKSZ_CONFIG.apikey)}`;
    const resp = await httpFetch(url, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });
    if (resp.statusCode !== 200 || resp.body.code !== 200 || !resp.body.data?.url) {
        throw new Error(`chksz网易失败(${resp.statusCode}): ${resp.body?.msg || '未返回url'}`);
    }
    return { url: resp.body.data.url, lyric: null, cover: resp.body.data.picUrl || null };
}

async function getTxChkszUrl(musicInfo, quality) {
    const size = CHKSZ_QQ_SIZE_MAP[quality];
    if (!size) throw new Error('chksz不支持该品质');
    const mid = musicInfo.songmid || musicInfo.id;
    if (!mid) throw new Error('缺少QQ mid');
    const url = `https://${URL_CONFIG.domains.chkszNew}${URL_CONFIG.paths.chkszQQ}?mid=${mid}&size=${size}&type=json&apikey=${encodeURIComponent(CHKSZ_CONFIG.apikey)}`;
    const resp = await httpFetch(url, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });
    if (resp.statusCode !== 200 || resp.body.code !== 200 || !resp.body.url) {
        throw new Error(`chksz QQ失败(${resp.statusCode}): ${resp.body?.msg || '未返回url'}`);
    }
    return { url: resp.body.url, lyric: resp.body.lrc || null, cover: resp.body.cover || null };
}

async function getWyGDUrl(id, q) {
    const br = GD_BR_MAP[q] || '320';
    const url = buildUrl('gdStudio', 'gdApi', `&${URL_CONFIG.gdParams}&types=url&source=netease&id=${id}&br=${br}`);
    let resp = await httpFetch(url, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });
    if (q === 'hires' && (resp.statusCode !== 200 || !resp.body.url)) {
        const fallbackUrl = buildUrl('gdStudio', 'gdApi', `&${URL_CONFIG.gdParams}&types=url&source=netease&id=${id}&br=740`);
        resp = await httpFetch(fallbackUrl, { headers: { 'User-Agent': 'LX-Music-Mobile' }, timeout: 8000 });
    }
    if (resp.statusCode !== 200 || !resp.body.url) {
        throw new Error(`GD接口状态${resp.statusCode}，未返回音频`);
    }
    return { url: resp.body.url, lyric: null, cover: null };
}

// 自建后端接口（通用）
async function getUrlFromBackend(source, musicInfo, quality) {
    const backendSource = SOURCE_MAP[source] || source;
    const baseUrl = buildUrl('primary', 'backend');
    const params = {};
    if (backendSource === 'kg') {
        const types = musicInfo._types || {};
        params.source = 'kg';
        params.quality = quality || '';
        params.songmid = musicInfo.songmid || musicInfo.id || '';
        params.albumId = musicInfo.albumId || '';
        params.mainHash = musicInfo.hash || '';
        if (types[quality]?.hash) params.hash = types[quality].hash;
    } else {
        params.source = backendSource;
        params.name = musicInfo.name || '';
        params.singer = musicInfo.singer || '';
        params.songmid = musicInfo.songmid || musicInfo.id || '';
        params.interval = musicInfo.interval || '';
        params.albumName = musicInfo.albumName || musicInfo.album || '';
        params.quality = quality || '';
    }
    const query = Object.keys(params).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join('&');
    const url = `${baseUrl}?${query}`;
    const resp = await httpFetch(url, { method: 'GET', timeout: 8000 });

    if (resp.statusCode !== 200) throw new Error(`后端接口状态${resp.statusCode}`);

    const data = resp.body;
    if (data.code !== 200) throw new Error(data.msg || '后端无可用链接');

    // 汽水音乐专用分支 —— 抖音加密流
    if (backendSource === 'qs') {
        const d = data.data || {};
        let streamUrl = d.url || '';

        if (streamUrl && d.key && !/[?&]key=/.test(streamUrl)) {
            streamUrl += (streamUrl.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(d.key);
        }

        if (!streamUrl) streamUrl = d.source_url || '';
        if (!streamUrl) throw new Error('汽水后端未返回流媒体链接');

        return {
            url: streamUrl,
            lyric: d.lyric || d.lrc || null,
            cover: d.cover || d.picture || d.album_pic || null,
        };
    }

    if (!data.url) throw new Error(data.msg || '后端无可用链接');
    const finalUrl = processKwEncryptedUrl(data, backendSource);
    return { url: finalUrl, lyric: data.lrc || null, cover: data.picture || null };
}

// -------------------- 核心：获取音乐URL --------------------
async function fetchMusicUrl(source, musicInfo, quality) {
    const id = musicInfo.hash ?? musicInfo.songmid ?? musicInfo.id;
    if (!id) throw new Error('缺少 songId');
    let actualQuality = mapQuality(quality, MUSIC_QUALITIES[source] || ['128k','320k','flac']);

    if (source === 'kw' && !KW_DECRYPT_PROXY.allowEncryptedLossless) {
        actualQuality = mapQuality(quality, ['128k','320k','flac']);
    }

    let result = { url: '', lyric: null, cover: null };
    let lastError = '';
    const chkszEnabled = !!(CHKSZ_CONFIG.apikey && CHKSZ_CONFIG.apikey.trim());

    // --- 酷我音乐 ---
    if (source === 'kw') {
        // 统一走本站取链：音质兜底、短链签名、加密解密都在服务端完成，
        // 插件里不再直连酷我，避免本地链路失效时整首放不出来。
        try {
            result = await getUrlFromBackend('kw', musicInfo, actualQuality);
        } catch (e) {
            lastError = `酷我取链失败: ${e.message}`;
        }
    }
    // --- 网易云音乐 ---
    else if (source === 'wy') {
        if (chkszEnabled && CHKSZ_CONFIG.enableNetease) {
            try {
                result = await getWyChkszUrl(id, actualQuality);
            } catch (e) {
                lastError = `chksz网易失败: ${e.message}`;
            }
        }

        if (!result.url) {
            try {
                result = await getUrlFromBackend('wy', musicInfo, actualQuality);
            } catch (e) {
                lastError = `后端聚合失败: ${e.message}`;
            }
        }

        if (!result.url && GD_SUPPORTED_QUALITIES.has(actualQuality)) {
            try {
                result = await getWyGDUrl(id, actualQuality);
            } catch (e) {
                lastError = `GD接口失败: ${e.message}`;
            }
        }
    }
    // --- QQ 音乐 ---
    else if (source === 'tx') {
        if (chkszEnabled && CHKSZ_CONFIG.enableQQ) {
            try {
                result = await getTxChkszUrl(musicInfo, actualQuality);
            } catch (e) { lastError = `chksz QQ失败: ${e.message}`; }
        }

        if (!result.url) {
            try {
                result = await getUrlFromBackend(source, musicInfo, actualQuality);
            } catch (e) { lastError = `后端失败: ${e.message}`; }
        }

        if (!result.url) {
            lastError = 'QQ 音乐音源部分时段不可用（上游接口收紧），会尽量维持；'
                + '建议优先使用网易云 / 酷狗 / 酷我 / 咪咕'
                + (lastError ? `｜${lastError}` : '');
        }
    }
    // --- 汽水音乐 ---
    else if (source === 'qs') {
        try {
            result = await getUrlFromBackend('qs', musicInfo, actualQuality);
        } catch (e) {
            lastError = `汽水后端失败: ${e.message}`;
        }
    }
    // --- 其他平台 ---
    else {
        try {
            result = await getUrlFromBackend(source, musicInfo, actualQuality);
        } catch (e) { lastError = `后端失败: ${e.message}`; }
    }

    extraCache.set(id, { lyric: result.lyric, cover: result.cover });

    const trimmedUrl = typeof result.url === 'string' ? result.url.trim() : '';
    if (typeof result.url !== 'string' || trimmedUrl.length < 1 || !trimmedUrl.match(/^https?:\/\//i)) {
        throw new Error(lastError || '获取播放链接失败');
    }

    return trimmedUrl;
}

// -------------------- 更新检查 --------------------
async function checkUpdate() {
    // 连不上更新服务时给用户一个明确提示，避免静默失败让人误以为已是最新。
    const manualUpdateUrl = 'https://' + URL_CONFIG.domains.primary + URL_CONFIG.paths.update;
    const alertManual = () => {
        try {
            send(EVENT_NAMES.updateAlert, {
                log: '无法连接到服务器，请手动查看更新',
                updateUrl: manualUpdateUrl
            });
        } catch (_) {}
    };
    try {
        const resp = await httpFetch(
            buildUrl('primary', 'version') + '?ver=' + encodeURIComponent(SCRIPT_VERSION),
            { timeout: 5000 }
        );
        if (resp.statusCode === 200 && resp.body && resp.body.update_url) {
            send(EVENT_NAMES.updateAlert, {
                log: resp.body.changelog || resp.body.message || `发现新版本 ${resp.body.version || ''}`,
                updateUrl: resp.body.update_url
            });
        } else if (resp.statusCode !== 200) {
            // 服务返回异常状态（5xx 等），同样视为更新服务不可用
            alertManual();
        }
    } catch (e) {
        // 网络层连不上（DNS / 超时 / 拿不到令牌）时提示手动查看更新
        alertManual();
    }
}

// -------------------- 启动连通性自检 --------------------
// 启动时并行探测配置里的所有域名，把状态/耗时直接打到日志，方便排查 DNS 与网络问题。
// 用裸 request（不带令牌），只测连通性；成功失败都不影响插件初始化。
async function probeDomains() {
    const entries = Object.keys(URL_CONFIG.domains).map((key) => [key, URL_CONFIG.domains[key]]);
    const tasks = entries.map(([key, host]) => new Promise((resolve) => {
        const url = `https://${host}/`;
        const t0 = Date.now();
        let done = false;
        let timer = null;
        const finish = (line) => {
            if (done) return;
            done = true;
            if (timer) { try { clearTimeout(timer); } catch (e) {} }
            try { console.log(line); } catch (e) {}
            resolve(line);
        };
        try { timer = setTimeout(() => finish(`[星海连通性] ${key}(${host}): 超时(>3.5s)`), 3500); } catch (e) {}
        request(url, { method: 'GET', timeout: 3000, headers: { 'User-Agent': 'lx-music' } }, (err, resp) => {
            const ms = Date.now() - t0;
            if (err) return finish(`[星海连通性] ${key}(${host}): 失败 - ${err.message || err} (${ms}ms)`);
            finish(`[星海连通性] ${key}(${host}): HTTP ${resp && resp.statusCode} (${ms}ms)`);
        });
    }));
    try { await Promise.all(tasks); } catch (e) {}
}

// -------------------- 事件处理 --------------------
on(EVENT_NAMES.request, async ({ action, source, info }) => {
    if (!source || !MUSIC_QUALITIES[source]) throw new Error(`不支持的音乐源: ${source}`);

    if (action === 'musicUrl') {
        if (!info?.musicInfo || !info.type) throw new Error('参数不完整');
        return fetchMusicUrl(source, info.musicInfo, info.type);
    }

    const id = info?.musicInfo?.hash ?? info?.musicInfo?.songmid ?? info?.musicInfo?.id;
    const cached = extraCache.get(id);
    if (action === 'lyric') return cached?.lyric ? { lyric: cached.lyric, tlyric: '' } : null;
    if (action === 'pic') return cached?.cover || null;
    throw new Error(`不支持的操作: ${action}`);
});

// -------------------- 启动 --------------------
(async () => {
    deviceId = generateDeviceId();
    clientHeader = buildClientHeader();
    ensureTokenFresh();
    availablePlatforms = ['wy', 'tx', 'kg', 'kw', 'mg', 'qs'];
    const sources = {};
    availablePlatforms.forEach(p => { sources[p] = { name: PLATFORM_NAMES[p], type: 'music', actions: ['musicUrl', 'lyric', 'pic'], qualitys: MUSIC_QUALITIES[p] }; });
    send(EVENT_NAMES.inited, { openDevMode: false, status: true, sources });
    probeDomains();
    fetchIp();
    checkUpdate();
})();
;
    }
  },
  {
    id: "xinglan",
    meta: {"name":"星澜聚合音源 (StellarWave)","description":"星澜 v4.0.2 与墨澜 v2.3.6 融合版：落月 QQ 主线路 + 云记（海堂）/HYWmusic/星海/念心等备用后端，支持母带/全景声/汽水音乐","version":"v4.0.2","author":"星澜团队","homepage":"https://github.com/your-repo/StellarWave","rawScript":"/*!\n * @name 星澜聚合音源 (StellarWave)\n * @description 星澜 v4.0.2 与墨澜 v2.3.6 融合版：落月 QQ 主线路 + 云记（海堂）/HYWmusic/星海/念心等备用后端，支持母带/全景声/汽水音乐\n * @version v4.0.2\n * @author 星澜团队\n * @homepage https://github.com/your-repo/StellarWave\n * @license MIT\n * @update 2026-11-06\n * @changelog\n *   - v4.0.2 (2026-11-06)\n *     · QQ 音乐主线路改为「落月」API（api.vkeys.cn），v2 geturl 失败自动降级到 v3 song/link\n *     · 落月音质映射：6=128k 8=320k 10=flac 11=hires 13=atmos 16=atmos_plus 14=master\n *     · 修复 HYWmusic 后端：卡密 6C1F-53W0-GRKI-EVFG，完整 musicInfo 参数（对齐 HYWmusic v1.2.0）\n *     · QQ / 酷狗后端池 HYWmusic 提升到可用位置\n *     · QQ 官方后端从 Cookie 提取真实 uin，检测试听片段（freeTrialInfo / RS0），避免只播放几秒\n *     · 各平台 HYWmusic 后端统一 getHYWMusicUrl 实现，按平台做音质降级映射\n *     · 白姬KG 卡密同步更新为 6C1F-53W0-GRKI-EVFG\n *   - v4.0.1 (2026-11-05) 修复与合并版本\n *     · 融合墨澜 v2.3.5：QQ / 咪咕 / 酷狗采用云记（海堂）resolve-url 为主线路\n *     · 新增汽水音乐 (qs) 音源（星海汽水双线路）\n *     · 咪咕：云记主线路 + 音质路径改写与降级探测\n *     · 网易云官方 enhance/player/url/v1：ids 改为 \"[id]\" 字符串，immerseType 仅 sky 携带\n *     · QQ 官方文件前缀：臻品母带 AI00、臻品音质 Q000、全景声 Q001/Q003\n *     · 移除 QQ 越权后端；URL 缓存 20 分钟；并发合并；滑动窗口限流\n *     · 请求 body 统一序列化为 JSON，全部请求增加超时兜底\n *     · 酷我：高音质走流媒体直链，普通音质跳过流媒体直链\n */\n\nconst { EVENT_NAMES, request, on, send, utils, env, version, currentScriptInfo } = globalThis.lx\n\n// ==================== URL 解码函数 ====================\nconst _u = (str) => str.split('').map(c => String.fromCharCode(c.charCodeAt(0) + 5)).join('');\n\n// ==================== 解析头部注解（支持 Cookie） ====================\nconst currentScript = currentScriptInfo\n  ? currentScriptInfo.rawScript\n  : (typeof document !== 'undefined' ? document.currentScript?.textContent || '' : '')\n\nconst parseHeader = (str) => {\n  const comment = /^\\/\\*!(?:.|\\n)+?\\*\\//.exec(str)?.[0]\n  if (!comment) return {}\n  const result = {}\n  const pairs = [\n    { key: 'tx_cookie', regex: /\\*\\s*@tx_cookie\\s+(.+)/ },\n    { key: 'wy_cookie', regex: /\\*\\s*@wy_cookie\\s+(.+)/ },\n  ]\n  for (const { key, regex } of pairs) {\n    const match = regex.exec(comment)\n    const val = match?.[1]?.trim()\n    result[key] = (!val || val === 'null') ? '' : val\n  }\n  return result\n}\n\nconst config = parseHeader(currentScript)\nconst TX_COOKIE = config.tx_cookie\nconst WY_COOKIE = config.wy_cookie\nconst HAS_TX_COOKIE = !!TX_COOKIE\nconst HAS_WY_COOKIE = !!WY_COOKIE\n\n// ==================== 音质列表（每平台独立） ====================\nconst MUSIC_QUALITY = {\n  tx: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],\n  wy: HAS_WY_COOKIE\n    ? ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master']\n    : ['128k', '320k', 'flac'],\n  kw: ['128k', '192k', '320k', 'flac', 'flac24bit'],\n  kg: ['128k', '320k', 'flac', 'hires', 'atmos', 'master'],\n  mg: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],\n  qs: ['128k', '320k', 'flac', 'spatial', 'hires'],\n}\n\nconst MUSIC_SOURCE = Object.keys(MUSIC_QUALITY)\n\n// ==================== 工具函数 ====================\nconst isBufferLike = (obj) => obj && typeof obj === 'object' && (\n  (typeof Buffer !== 'undefined' && typeof Buffer.isBuffer === 'function' && Buffer.isBuffer(obj)) ||\n  (typeof obj.constructor === 'function' && obj.constructor.name === 'Buffer')\n)\n\nconst parseBody = (body) => {\n  if (body == null) return body\n  const tryJson = (str) => {\n    if (typeof str !== 'string') return str\n    const trimmed = str.trim()\n    if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('\"')) {\n      try { return JSON.parse(trimmed) } catch (e) {}\n    }\n    return str\n  }\n  if (typeof body === 'string') return tryJson(body)\n  if (isBufferLike(body)) {\n    try {\n      const text = globalThis.lx?.utils?.buffer?.bufToString\n        ? globalThis.lx.utils.buffer.bufToString(body, 'utf-8')\n        : (typeof Buffer !== 'undefined' ? Buffer.from(body).toString('utf-8') : String(body))\n      return tryJson(text)\n    } catch (e) {\n      return body\n    }\n  }\n  return body\n}\n\nconst normalizeOptions = (options) => {\n  const opts = { ...options }\n  if (opts.body != null && typeof opts.body === 'object' && !isBufferLike(opts.body)) {\n    opts.body = JSON.stringify(opts.body)\n    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) }\n  }\n  return opts\n}\n\nconst httpFetch = (url, options = { method: 'GET' }) => new Promise((resolve, reject) => {\n  const timeout = options.timeout || 15000\n  let settled = false\n  const timer = setTimeout(() => {\n    if (settled) return\n    settled = true\n    reject(new Error('请求超时 ' + timeout + 'ms'))\n  }, timeout)\n  request(url, { ...normalizeOptions(options), timeout }, (err, resp) => {\n    if (settled) return\n    settled = true\n    clearTimeout(timer)\n    if (err) return reject(err)\n    resolve({ body: parseBody(resp.body), statusCode: resp.statusCode, headers: resp.headers || {} })\n  })\n})\n\nconst md5 = (str) => utils.crypto.md5(str)\n\nconst randomGuid = () => {\n  const hex = '0123456789abcdef'\n  let guid = ''\n  for (let i = 0; i < 32; i++) guid += hex[Math.floor(Math.random() * 16)]\n  return guid\n}\n\nconst aesEncrypt = (data, key, iv, mode) => {\n  if (!version) mode = mode.split('-').pop()\n  return utils.crypto.aesEncrypt(data, mode, key, iv)\n}\n\nconst buf2hex = (buffer) => {\n  return version\n    ? utils.buffer.bufToString(buffer, 'hex')\n    : [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, '0')).join('')\n}\n\nconst wyEapi = (url, object) => {\n  const eapiKey = 'e82ckenh8dichen8'\n  const text = typeof object === 'object' ? JSON.stringify(object) : object\n  const digest = md5('nobody' + url + 'use' + text + 'md5forencrypt')\n  const data = url + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest\n  return { params: buf2hex(aesEncrypt(data, eapiKey, '', 'aes-128-ecb')).toUpperCase() }\n}\n\nconst objToForm = (obj) => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k])).join('&')\n\nconst extractUrl = (obj, paths) => {\n  const candidates = []\n  for (const path of paths) {\n    let val = obj\n    for (const key of path) {\n      if (val == null) { val = undefined; break }\n      val = val[key]\n    }\n    if (Array.isArray(val)) candidates.push(...val)\n    else if (val != null) candidates.push(val)\n  }\n  for (const val of candidates) {\n    if (typeof val !== 'string') continue\n    if (val.startsWith('http://') || val.startsWith('https://')) return val\n    if (val.startsWith('//')) return 'https:' + val\n  }\n  return ''\n}\n\nconst cleanUrl = (url) => {\n  if (!url) return ''\n  const s = String(url).replace(/\\\\?u0026/gi, '&').replace(/\\\\&/g, '&').replace(/\\$/g, '&')\n  const idx = s.indexOf('?')\n  return idx > 0 ? s.substring(0, idx) : s\n}\n\nconst qualityToLevel = (quality) => {\n  const map = {\n    '128k': 'standard', '192k': 'standard', '320k': 'exhigh',\n    'flac': 'lossless', 'flac24bit': 'lossless', 'hires': 'lossless',\n    'atmos': 'lossless', 'atmos_plus': 'lossless', 'master': 'lossless',\n  }\n  return map[quality] || 'standard'\n}\n\n// ==================== SHA256 工具 ====================\nconst sha256 = (function () {\n  const HEX_CHARS = '0123456789abcdef'.split('');\n  function Sha256() {\n    this.blocks = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];\n    this.h0 = 0x6a09e667; this.h1 = 0xbb67ae85; this.h2 = 0x3c6ef372; this.h3 = 0xa54ff53a;\n    this.h4 = 0x510e527f; this.h5 = 0x9b05688c; this.h6 = 0x1f83d9ab; this.h7 = 0x5be0cd19;\n    this.block = this.start = this.bytes = this.hBytes = 0;\n    this.finalized = this.hashed = false; this.first = true;\n  }\n  Sha256.prototype.update = function (message) {\n    if (this.finalized) return;\n    const notString = typeof message !== 'string';\n    const blocks = this.blocks;\n    for (let i = 0; i < message.length; i++) {\n      if (this.hashed) {\n        this.hashed = false; blocks[0] = this.block;\n        blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;\n      }\n      const code = notString ? message[i] : message.charCodeAt(i);\n      blocks[this.start >> 2] |= code << (24 - (this.start % 4) * 8);\n      this.start++;\n      if (this.start === 64) {\n        this.block = blocks[16]; this.start = 0; this.hash(); this.hashed = true;\n      }\n    }\n    this.bytes += message.length;\n    if (this.bytes > 4294967295) { this.hBytes += this.bytes / 4294967296 << 0; this.bytes = this.bytes % 4294967296; }\n    return this;\n  };\n  Sha256.prototype.finalize = function () {\n    if (this.finalized) return;\n    this.finalized = true;\n    const blocks = this.blocks;\n    let i = this.start;\n    blocks[16] = this.block;\n    blocks[i >> 2] |= 0x80 << (24 - (i % 4) * 8);\n    this.block = blocks[16];\n    if (i >= 56) {\n      if (!this.hashed) this.hash();\n      blocks[0] = this.block;\n      blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;\n    }\n    blocks[14] = this.hBytes << 3 | this.bytes >>> 29;\n    blocks[15] = this.bytes << 3;\n    this.hash();\n  };\n  Sha256.prototype.hash = function () {\n    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];\n    let a = this.h0, b = this.h1, c = this.h2, d = this.h3, e = this.h4, f = this.h5, g = this.h6, h = this.h7;\n    const blocks = this.blocks;\n    for (let j = 0; j < 64; j++) {\n      if (j >= 16) {\n        const w0 = blocks[j - 15], w1 = blocks[j - 2];\n        const s0 = ((w0 >>> 7) | (w0 << 25)) ^ ((w0 >>> 18) | (w0 << 14)) ^ (w0 >>> 3);\n        const s1 = ((w1 >>> 17) | (w1 << 15)) ^ ((w1 >>> 19) | (w1 << 13)) ^ (w1 >>> 10);\n        blocks[j] = blocks[j - 16] + s0 + blocks[j - 7] + s1;\n      }\n      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));\n      const ch = (e & f) ^ ((~e) & g);\n      const temp1 = h + S1 + ch + K[j] + (blocks[j] >>> 0);\n      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));\n      const maj = (a & b) ^ (a & c) ^ (b & c);\n      const temp2 = S0 + maj;\n      h = g; g = f; f = e; e = (d + temp1) >>> 0;\n      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;\n    }\n    this.h0 = (this.h0 + a) >>> 0; this.h1 = (this.h1 + b) >>> 0;\n    this.h2 = (this.h2 + c) >>> 0; this.h3 = (this.h3 + d) >>> 0;\n    this.h4 = (this.h4 + e) >>> 0; this.h5 = (this.h5 + f) >>> 0;\n    this.h6 = (this.h6 + g) >>> 0; this.h7 = (this.h7 + h) >>> 0;\n  };\n  Sha256.prototype.hex = function () {\n    this.finalize();\n    const { h0, h1, h2, h3, h4, h5, h6, h7 } = this;\n    return [h0, h1, h2, h3, h4, h5, h6, h7].map(x =>\n      HEX_CHARS[(x >> 28) & 0x0F] + HEX_CHARS[(x >> 24) & 0x0F] + HEX_CHARS[(x >> 20) & 0x0F] + HEX_CHARS[(x >> 16) & 0x0F] +\n      HEX_CHARS[(x >> 12) & 0x0F] + HEX_CHARS[(x >> 8) & 0x0F] + HEX_CHARS[(x >> 4) & 0x0F] + HEX_CHARS[x & 0x0F]\n    ).join('');\n  };\n  return function (message) { return new Sha256().update(message).hex(); };\n})();\n\nconst HELLO_WORLD_SECRET_KEY = 'JaJ?a7Nwk_Fgj?2o:znAkst';\nconst HELLO_WORLD_SCRIPT_MD5 = '1888f9865338afe6d5534b35171c61a4';\nconst HYW_API_BASE = 'https://103.79.184.97'\nconst HYW_CARD_KEY = '6C1F-53W0-GRKI-EVFG'\n\n// ==================== HYWmusic 通用参数收集 & 请求（对齐 HYWmusic v1.2.0） ====================\n\nconst collectMusicInfoParams = (musicInfo, platform) => {\n  if (!musicInfo) return {}\n  const params = {}\n  const songId = musicInfo.songmid || musicInfo.songId || musicInfo.id || musicInfo.hash\n    || musicInfo.rid || musicInfo.musicId || musicInfo.copyrightId || musicInfo.songid || ''\n  if (songId) params.songId = songId\n  if (musicInfo.songmid) params.songmid = musicInfo.songmid\n  if (musicInfo.hash) params.hash = musicInfo.hash\n\n  const fields = ['albumAudioId', 'strMediaMid', 'mediaMid', 'copyrightId', 'rid', 'musicId',\n    'albumId', 'albumName', 'albumMid', 'songname', 'songName', 'name', 'singer', 'singers', 'artist']\n  for (const f of fields) {\n    if (musicInfo[f] !== undefined && musicInfo[f] !== null && musicInfo[f] !== '') params[f] = musicInfo[f]\n    if (musicInfo.meta && musicInfo.meta[f] !== undefined && musicInfo.meta[f] !== null && musicInfo.meta[f] !== '') params[f] = musicInfo.meta[f]\n  }\n  params.platform = platform\n  params.source = platform\n  return params\n}\n\nconst HYW_QUALITY_MAP = {\n  tx: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'flac24bit', atmos: 'flac24bit', atmos_plus: 'flac24bit', master: 'flac24bit' },\n  kg: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'flac24bit', atmos: 'flac24bit', atmos_plus: 'flac24bit', master: 'flac24bit' },\n  wy: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'flac24bit', atmos: 'flac24bit', master: 'flac24bit' },\n  kw: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit' },\n  mg: { '128k': '128k', '320k': '320k' },\n}\n\nconst getHYWMusicUrl = async (source, songmid, quality, musicInfo) => {\n  const params = collectMusicInfoParams(musicInfo, source)\n  if (!params.songId && songmid) params.songId = songmid\n  if (quality) {\n    const map = HYW_QUALITY_MAP[source]\n    params.quality = (map && map[quality]) ? map[quality] : quality\n  }\n  if (HYW_CARD_KEY) params.key = HYW_CARD_KEY\n\n  const query = Object.entries(params)\n    .filter(([, v]) => v !== undefined && v !== null && v !== '')\n    .map(([k, v]) => k + '=' + encodeURIComponent(String(v)))\n    .join('&')\n  const url = HYW_API_BASE + '/api/music/url' + (query ? '?' + query : '')\n\n  const res = await httpFetch(url, {\n    method: 'GET', timeout: 10000,\n    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n  })\n  const d = res.body\n  if (!d || typeof d !== 'object') throw new Error('HYWmusic: 空响应')\n  if (d.code === 200) {\n    if (d.url) return d.url\n    if (d.data && d.data.url) return d.data.url\n    if (typeof d.data === 'string' && d.data.startsWith('http')) return d.data\n  }\n  if (d.code === 401 || d.code === 403) throw new Error('HYWmusic: 鉴权失败')\n  if (d.code === 429) throw new Error('HYWmusic: 请求过速')\n  throw new Error('HYWmusic: ' + (d.message || d.msg || ('code=' + d.code)))\n}\n\nconst extractUinFromCookie = (cookie) => {\n  if (!cookie) return '0'\n  const match = /(?:^|;\\s*)uin=o?(\\d+)/.exec(cookie)\n  return match ? match[1] : '0'\n}\n\n// ==================== 音质映射表 ====================\nconst TX_FILE_CONFIG = {\n  '128k': { s: 'M500', e: '.mp3' }, '320k': { s: 'M800', e: '.mp3' },\n  flac: { s: 'F000', e: '.flac' }, flac24bit: { s: 'Q000', e: '.flac' },\n  hires: { s: 'Q000', e: '.flac' }, atmos: { s: 'Q001', e: '.flac' },\n  atmos_plus: { s: 'Q003', e: '.flac' }, master: { s: 'AI00', e: '.flac' },\n}\nconst WY_LEVEL_MAP = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires', atmos: 'sky', master: 'jymaster' }\nconst KW_LEVEL_MAP = { '128k': '128k', '192k': '128k', '320k': '320k', flac: 'lossless', flac24bit: 'lossless' }\nconst KG_LEVEL_MAP = { '128k': 'standard', '192k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires', atmos: 'atmos', atmos_plus: 'atmos', master: 'clear' }\nconst KW_STREAM_LEVEL_MAP = { '128k': '128k', '192k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac', hires: 'hires', atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master' }\n\n// 落月 QQ 音质 → 落月 quality 参数\nconst LUOYUE_TX_QUALITY = {\n  '128k': 6,\n  '320k': 8,\n  flac: 10,\n  flac24bit: 10,\n  hires: 11,\n  atmos: 13,\n  atmos_plus: 16,\n  master: 14,\n}\n\n// ==================== 运行参数（缓存 / 限流） ====================\n\nconst CACHE_TTL = 1200000\nconst CACHE_MAX_ENTRIES = 500\nconst RATE_LIMIT_MAX = 3\nconst RATE_LIMIT_WINDOW = 1000\nconst RATE_LIMIT_MAX_WAIT = 1500\nconst LOG_DEBUG = false\n\nconst DEBUGLog = (...args) => {\n  if (LOG_DEBUG) console.log('[星澜-DEBUG]', ...args)\n}\n\n// ==================== baimusic QQ 加密工具（备用后端） ====================\n\nconst _u8 = (arr) => {\n  const bytes = new Uint8Array(arr.length)\n  for (let i = 0; i < arr.length; i++) bytes[i] = arr[i]\n  return bytes\n}\n\nconst _utf8Encode = (str) => {\n  const bytes = []\n  for (let i = 0; i < str.length; i++) {\n    let code = str.charCodeAt(i)\n    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {\n      const next = str.charCodeAt(i + 1)\n      if (next >= 0xdc00 && next <= 0xdfff) {\n        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)\n        i++\n      }\n    }\n    if (code < 0x80) bytes.push(code)\n    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63))\n    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))\n    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))\n  }\n  return _u8(bytes)\n}\n\nconst _base64Encode = (bytes) => {\n  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'\n  let out = ''\n  for (let i = 0; i < bytes.length; i += 3) {\n    const b0 = bytes[i]\n    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0\n    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0\n    out += b64[b0 >> 2]\n    out += b64[((b0 & 3) << 4) | (b1 >> 4)]\n    out += i + 1 < bytes.length ? b64[((b1 & 15) << 2) | (b2 >> 6)] : '='\n    out += i + 2 < bytes.length ? b64[b2 & 63] : '='\n  }\n  return out\n}\n\nconst _base64Decode = (str) => {\n  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'\n  const map = {}\n  for (let i = 0; i < b64.length; i++) map[b64[i]] = i\n  str = str.replace(/=+$/, '')\n  const out = []\n  let buffer = 0, bits = 0\n  for (let i = 0; i < str.length; i++) {\n    buffer = (buffer << 6) | map[str[i]]\n    bits += 6\n    if (bits >= 8) { bits -= 8; out.push((buffer >> bits) & 0xff) }\n  }\n  return _u8(out)\n}\n\nconst _hexDecode = (hex) => {\n  const out = new Uint8Array(hex.length / 2)\n  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16)\n  return out\n}\n\nconst _sha256 = (bytes) => {\n  const K = [\n    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,\n    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,\n    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,\n    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,\n    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,\n    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,\n    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,\n    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,\n  ]\n  const l = bytes.length\n  const bitLen = l * 8\n  const padded = new Uint8Array(((l + 8) >> 6 << 6) + 64)\n  padded.set(bytes)\n  padded[l] = 0x80\n  const dv = new DataView(padded.buffer)\n  dv.setUint32(padded.length - 4, bitLen >>> 0, false)\n  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false)\n  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a\n  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19\n  const w = new Array(64)\n  const rotr = (x, n) => (x >>> n) | (x << (32 - n))\n  for (let i = 0; i < padded.length; i += 64) {\n    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4, false)\n    for (let t = 16; t < 64; t++) {\n      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)\n      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)\n      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0\n    }\n    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7\n    for (let t = 0; t < 64; t++) {\n      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)\n      const ch = (e & f) ^ (~e & g)\n      const temp1 = (h + S1 + ch + K[t] + w[t]) | 0\n      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)\n      const maj = (a & b) ^ (a & c) ^ (b & c)\n      const temp2 = (S0 + maj) | 0\n      h = g; g = f; f = e; e = (d + temp1) | 0\n      d = c; c = b; b = a; a = (temp1 + temp2) | 0\n    }\n    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0\n    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0\n  }\n  const toHex = (x) => ('00000000' + (x >>> 0).toString(16)).slice(-8)\n  return toHex(h0) + toHex(h1) + toHex(h2) + toHex(h3) + toHex(h4) + toHex(h5) + toHex(h6) + toHex(h7)\n}\n\nconst _hmacSha256Hex = (key, msg) => {\n  const k = key.length > 64 ? _hexDecode(_sha256(key)) : key\n  const ipad = new Uint8Array(64)\n  const opad = new Uint8Array(64)\n  for (let i = 0; i < 64; i++) ipad[i] = 0x36\n  for (let i = 0; i < 64; i++) opad[i] = 0x5c\n  for (let i = 0; i < k.length; i++) { ipad[i] ^= k[i]; opad[i] ^= k[i] }\n  const inner = new Uint8Array(ipad.length + msg.length)\n  inner.set(ipad); inner.set(msg, ipad.length)\n  const outer = new Uint8Array(opad.length + 32)\n  outer.set(opad); outer.set(_hexDecode(_sha256(inner)), opad.length)\n  return _sha256(outer)\n}\n\nconst _SBOX = [\n  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,\n  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,\n  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,\n  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,\n  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,\n  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,\n  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,\n  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,\n  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,\n  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,\n  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,\n  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,\n  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,\n  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,\n  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,\n  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,\n]\n\nconst _buildMagicSbox = () => {\n  const s = _SBOX.slice()\n  const swaps = [[0, 99], [82, 120], [160, 224], [27, 212]]\n  for (const [a, b] of swaps) { const t = s[a]; s[a] = s[b]; s[b] = t }\n  return s\n}\n\nconst _REQ_KEY = _u8([0x4b, 0x72, 0x9a, 0xf3, 0x1d, 0x88, 0xc5, 0x07, 0xbe, 0x34, 0x61, 0xaa, 0x09, 0x55, 0xe2, 0x7c])\nconst _REQ_IV = _u8([0x3f, 0x91, 0x6d, 0x04, 0xba, 0x27, 0xcc, 0x58, 0x14, 0xf9, 0x8b, 0xe0, 0x72, 0x4a, 0xd6, 0x01])\nconst _RESP_KEY = _u8([0x9c, 0x4e, 0x71, 0xb2, 0xda, 0x38, 0x06, 0xf5, 0x83, 0xcc, 0x1a, 0x47, 0x29, 0xe8, 0x5d, 0xbf])\nconst _HMAC_KEY = _u8([0x5a, 0x1f, 0x8e, 0x3c, 0xb7, 0x92, 0x64, 0x0d, 0xfa, 0x48, 0x15, 0x7b, 0xe3, 0xc9, 0x2a, 0x86])\n\nconst _magicAesEncrypt = (plaintext) => {\n  const bytes = _utf8Encode(plaintext)\n  const padLen = 16 - (bytes.length % 16)\n  const padByte = padLen ^ 90\n  const padded = new Uint8Array(bytes.length + padLen)\n  padded.set(bytes)\n  for (let i = bytes.length; i < padded.length; i++) padded[i] = padByte\n  const sbox = _buildMagicSbox()\n  const key = _REQ_KEY\n  const iv = _REQ_IV.slice()\n  const out = new Uint8Array(padded.length)\n  for (let i = 0; i < padded.length; i += 16) {\n    const block = new Array(16)\n    for (let j = 0; j < 16; j++) block[j] = (padded[i + j] & 0xff) ^ iv[j]\n    for (let j = 0; j < 16; j++) block[j] = sbox[block[j]]\n    for (let j = 0; j < 16; j++) block[j] = block[j] ^ key[j]\n    const shifted = new Array(16)\n    for (let r = 0; r < 4; r++)\n      for (let c = 0; c < 4; c++) shifted[r * 4 + c] = block[r * 4 + ((c + r) % 4)]\n    for (let j = 0; j < 16; j++) { out[i + j] = shifted[j]; iv[j] = shifted[j] }\n  }\n  return _base64Encode(out)\n}\n\nconst _rc4Decrypt = (b64) => {\n  const data = _base64Decode(b64)\n  const key = _RESP_KEY\n  const s = new Array(256)\n  for (let i = 0; i < 256; i++) s[i] = i\n  let j = 0\n  for (let i = 0; i < 256; i++) {\n    j = (j + s[i] + key[i % key.length]) & 0xff\n    const t = s[i]; s[i] = s[j]; s[j] = t\n  }\n  const out = new Uint8Array(data.length)\n  let i = 0; j = 0\n  for (let k = 0; k < data.length; k++) {\n    i = (i + 1) & 0xff\n    j = (j + s[i]) & 0xff\n    const t = s[i]; s[i] = s[j]; s[j] = t\n    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff]\n  }\n  let result = ''\n  for (let ci = 0; ci < out.length;) {\n    const b = out[ci]\n    if (b < 0x80) { result += String.fromCharCode(b); ci++ }\n    else if (b >= 0xc0 && b < 0xe0) { result += String.fromCharCode(((b & 31) << 6) | (out[ci + 1] & 63)); ci += 2 }\n    else if (b >= 0xe0 && b < 0xf0) { result += String.fromCharCode(((b & 15) << 12) | ((out[ci + 1] & 63) << 6) | (out[ci + 2] & 63)); ci += 3 }\n    else { const cp = ((b & 7) << 18) | ((out[ci + 1] & 63) << 12) | ((out[ci + 2] & 63) << 6) | (out[ci + 3] & 63); result += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 1023)); ci += 4 }\n  }\n  return result\n}\n\n// ==================== 云记（海堂）通用接口 ====================\n\nconst HTS_API_HOSTS = [\n  'https://musicserver.haitangw.cc/v1/',\n  'https://qt.haitangw.net/v1/',\n]\n\nconst HTS_UA = 'Mozilla/5.0 (Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'\n\nconst genRequestId = () => {\n  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'\n  let suffix = ''\n  for (let i = 0; i < 10; i++) suffix += chars[Math.floor(Math.random() * chars.length)]\n  return 'qm-muwat0on-' + suffix\n}\n\nconst HTS_TX_LEVEL = {\n  '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires',\n  hires: 'hires', atmos: 'hires', atmos_plus: 'sur', master: 'jymaster',\n}\n\nconst htsResolveUrl = async (source, rid, level) => {\n  const errors = []\n  for (const host of HTS_API_HOSTS) {\n    try {\n      const res = await httpFetch(host + 'music/resolve-url', {\n        method: 'POST', timeout: 10000,\n        headers: {\n          'Content-Type': 'application/json',\n          'User-Agent': HTS_UA,\n          'x-request-id': genRequestId(),\n        },\n        body: { source: source, rid: String(rid), level: level },\n      })\n      const d = res.body\n      if (d && d.data && d.data.url) return d.data.url\n      errors.push(host + ' -> ' + ((d && (d.message || d.msg)) || ('HTTP ' + res.statusCode)))\n    } catch (e) {\n      errors.push(host + ' -> ' + e.message)\n    }\n  }\n  throw new Error(errors.join(' | ') || '无可用播放链接')\n}\n\n// ==================== 咪咕音质路径重写（取自云记） ====================\nconst MG_PATH_DEFAULT = '标清高清/MP3_128_16_Stero'\n\nconst MG_QUALITY_PATH = {\n  '128k': { dir: MG_PATH_DEFAULT, ext: '.mp3' },\n  '320k': { dir: '标清高清/MP3_320_16_Stero', ext: '.mp3' },\n  flac: { dir: '歌曲下载/flac', ext: '.flac' },\n  flac24bit: { dir: '歌曲下载/flac_24bit', ext: '.flac' },\n  hires: { dir: '歌曲下载/flac_24bit', ext: '.flac' },\n  atmos: { dir: '歌曲下载/wav_3d', ext: '.wav' },\n  master: { dir: '歌曲下载/wav_32bit', ext: '.wav' },\n}\n\nconst rewriteMiguUrl = (rawUrl, quality) => {\n  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl\n  const target = MG_QUALITY_PATH[quality]\n  if (!target) return rawUrl\n  try {\n    let u = decodeURIComponent(rawUrl).split('?')[0]\n    const before = u\n    u = u.replace(MG_PATH_DEFAULT, target.dir)\n    u = u.replace(/\\.mp3$/, target.ext)\n    if (u === before && quality !== '128k') {\n      console.log('[mg] 云记咪咕: 链接未命中音质路径，返回原始链接（可能仍为 128k）')\n    }\n    return encodeURI(u)\n  } catch (e) {\n    DEBUGLog('[mg] URL 重写失败，返回原始链接', e.message)\n    return rawUrl\n  }\n}\n\nconst MG_QUALITY_CHAIN = {\n  master: ['master', 'flac', '320k', '128k'],\n  atmos: ['atmos', 'flac', '320k', '128k'],\n  hires: ['hires', 'flac', '320k', '128k'],\n  flac24bit: ['flac24bit', 'flac', '320k', '128k'],\n  flac: ['flac', '320k', '128k'],\n  '320k': ['320k', '128k'],\n  '128k': ['128k'],\n}\n\nconst probePlayable = async (url) => {\n  try {\n    const res = await httpFetch(url, {\n      method: 'HEAD', timeout: 5000,\n      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' },\n    })\n    return res.statusCode >= 200 && res.statusCode < 400\n  } catch (e) { return true }\n}\n\nconst resolveMiguUrl = async (rawUrl, quality) => {\n  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl\n  const chain = MG_QUALITY_CHAIN[quality] || [quality]\n  let lastUrl = rawUrl\n  for (let i = 0; i < chain.length; i++) {\n    const url = rewriteMiguUrl(rawUrl, chain[i])\n    if (!url) continue\n    if (url === lastUrl && i > 0) continue\n    lastUrl = url\n    if (url === rawUrl) return url\n    if (i === chain.length - 1) return url\n    if (await probePlayable(url)) return url\n    DEBUGLog('[mg] 档位不可用，降级重试:', chain[i], '->', chain[i + 1])\n  }\n  return lastUrl\n}\n\n// ==================== Fish API ====================\nconst FISH_DOMAIN = 'music.gdstudio.xyz'\nconst FISH_VERSION = '20260510'\nconst fishSign = async (secret) => {\n  const timeRes = await httpFetch(_u('cookn5**') + FISH_DOMAIN + '/time', { method: 'GET', timeout: 10000 })\n  const timeStr = String(Number(timeRes.body) || Date.now()).slice(0, 9)\n  const signInput = FISH_DOMAIN + '|' + FISH_VERSION + '|' + timeStr + '|' + secret\n  return md5(signInput).slice(-8).toUpperCase()\n}\nconst fishPost = async (params, secret) => {\n  const sign = await fishSign(secret)\n  params.s = sign\n  const body = objToForm(params)\n  const res = await httpFetch(_u('cookn5**') + FISH_DOMAIN + '/api.php', {\n    method: 'POST', timeout: 15000,\n    headers: {\n      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',\n      Origin: _u('cookn5**') + FISH_DOMAIN,\n      Referer: _u('cookn5**') + FISH_DOMAIN + '/',\n      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',\n      'X-Requested-With': 'XMLHttpRequest',\n    },\n    body,\n  })\n  return res.body\n}\n\n// -------- ygking QQ --------\nconst getYgkingTx = async (songId, quality, musicInfo) => {\n  const mid = musicInfo?.songmid || musicInfo?.strMediaMid || musicInfo?.mediaMid || songId\n  if (!mid) throw new Error('ygking: 缺少 mid')\n  const qMap = { '128k':'128','192k':'320','320k':'320','flac':'flac','flac24bit':'hires','hires':'hires','master':'master','atmos':'master','atmos_plus':'master' }\n  const q = qMap[quality] || '320'\n  const url = _u('cookn5**\\\\kd)tbfdib)^i*\\\\kd*njib*pmg:hd_8') + encodeURIComponent(mid) + _u('!lp\\\\gdot8') + q\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 0 && d?.data?.[mid]) return d.data[mid]\n  throw new Error('ygking 失败')\n}\n\n// -------- 残像 WY --------\nconst getCanxiang = async (songId, quality, musicInfo) => {\n  const id = musicInfo?.songId || musicInfo?.id || songId\n  const name = musicInfo?.songName || musicInfo?.name || ''\n  const singer = musicInfo?.singer || ''\n  const qMap = { '128k':'128k','192k':'320k','320k':'320k','flac':'flac','flac24bit':'hires','hires':'hires','master':'jymaster','atmos':'jymaster','atmos_plus':'jymaster' }\n  const type = qMap[quality] || '320k'\n  const token = 'canxiang_token_2026'\n  const params = { token, type }\n  if (id) params.id = String(id)\n  else if (name) { params.msg = name + (singer ? ' ' + singer : ''); params.n = 1 }\n  else throw new Error('残像: 缺少 id 或歌名')\n  const query = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&')\n  const url = _u('cookn5**\\\\kd)^\\\\isd\\\\ib)^i*\\\\kd*rtthpnd^:') + query\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.data?.url) return d.data.url\n  throw new Error('残像 失败')\n}\n\n// -------- 星海聚合（通用） --------\nconst getXinghai = async (platform, songId, quality, musicInfo) => {\n  const sourceMap = { kw: 'kw', kg: 'kg', mg: 'migu' }\n  const source = sourceMap[platform]\n  if (!source) throw new Error('星海聚合: 不支持平台 ' + platform)\n  const id = platform === 'kg' ? (musicInfo?.hash || songId) : (musicInfo?.songmid || musicInfo?.rid || songId)\n  if (!id) throw new Error('星海聚合: 缺少 id')\n  const name = musicInfo?.name || musicInfo?.songName || ''\n  const singer = musicInfo?.singer || ''\n  const qMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'flac','flac24bit':'hires','hires':'hires','master':'flac','atmos':'flac','atmos_plus':'flac' }\n  const qualityParam = qMap[quality] || '320kmp3'\n  const url = _u('cookn5**\\\\kd)sdibc\\\\d)^jh*gs*\\\\kd*:njpm^`8') + source + _u('!i\\\\h`8') + encodeURIComponent(name + ' ' + singer) + _u('!njibhd_8') + encodeURIComponent(id) + _u('!lp\\\\gdot8') + qualityParam\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.url) return d.url\n  throw new Error('星海聚合 失败')\n}\nconst getXinghaiKw = (s, q, m) => getXinghai('kw', s, q, m)\nconst getXinghaiKg = (s, q, m) => getXinghai('kg', s, q, m)\nconst getXinghaiMg = (s, q, m) => getXinghai('mg', s, q, m)\n\n// -------- yunmge 酷我 --------\nconst getYunmgeKw = async (songId, quality, musicInfo) => {\n  const id = musicInfo?.rid || musicInfo?.songmid || songId\n  if (!id) throw new Error('yunmge: 缺少 id')\n  const brMap = { '128k':128, '192k':192, '320k':320, 'flac':2000, 'flac24bit':2000, 'hires':4000, 'master':4000 }\n  const wantBr = brMap[quality] || 320\n  const url = _u('cookn5**\\\\kd)tpihb`)^jh*fprj:f`t8tpihb`Zf`t!ojf`i8tpihb`Zojf`i!d_8') + encodeURIComponent(id)\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.data?.all_bitrates) {\n    const list = d.data.all_bitrates\n    for (const br of [4000, 2000, 320, 192, 128]) {\n      if (br < wantBr) continue\n      const item = list.find(b => b.bitrate === br || String(b.bitrate) === String(br))\n      if (item && item.play_url) return item.play_url\n    }\n    const fallback = list.find(b => b.play_url)\n    if (fallback) return fallback.play_url\n  }\n  throw new Error('yunmge 失败')\n}\n\n// -------- 念心酷狗 --------\nconst getNianxinKg = async (songId, quality, musicInfo) => {\n  const hash = musicInfo?.hash || musicInfo?.songmid || songId\n  if (!hash) throw new Error('念心: 缺少 hash')\n  const levelMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'2000kflac','flac24bit':'4000kflac','hires':'hires','master':'4000kflac','atmos':'4000kflac','atmos_plus':'4000kflac' }\n  const level = levelMap[quality] || '320kmp3'\n  const url = _u('cookn5**h^k)id\\\\isdisu)^jh*fbll*fb)kck:d_8') + encodeURIComponent(hash) + _u('!g`q`g8') + level + _u('!otk`8hk.')\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.url) return d.url\n  if (typeof d === 'string' && d.startsWith('http')) return d\n  throw new Error('念心 失败')\n}\n\n// ==================== FFAPI 通用 ====================\nconst extractFFURL = (d) => {\n  if (!d || typeof d !== 'object') return ''\n  if (typeof d.url === 'string' && d.url.startsWith('http')) return d.url\n  if (d.data) {\n    if (typeof d.data === 'string' && d.data.startsWith('http')) return d.data\n    if (typeof d.data.url === 'string' && d.data.url.startsWith('http')) return d.data.url\n    if (typeof d.data.play_url === 'string' && d.data.play_url.startsWith('http')) return d.data.play_url\n    if (d.data.vipmusic && typeof d.data.vipmusic.url === 'string' && d.data.vipmusic.url.startsWith('http')) return d.data.vipmusic.url\n    if (Array.isArray(d.data) && d.data[0]) {\n      if (typeof d.data[0].url === 'string' && d.data[0].url.startsWith('http')) return d.data[0].url\n      if (typeof d.data[0] === 'string' && d.data[0].startsWith('http')) return d.data[0]\n    }\n  }\n  return ''\n}\nconst getFFAPI = async (songmid, quality, musicInfo) => {\n  const src = (musicInfo && musicInfo.source) || ''\n  const id = songmid || ''\n  if (!id) return ''\n  let page = ''\n  if (src === 'tx') page = 'https://y.qq.com/n/ryqq/songDetail/' + id\n  else if (src === 'wy') page = 'https://music.163.com/song?id=' + id\n  else if (src === 'kw') page = 'https://www.kuwo.cn/play_detail/' + id\n  else if (src === 'kg') page = 'https://www.kugou.com/song/#hash=' + id\n  else if (src === 'mg') page = 'https://music.migu.cn/v3/music/song/' + id\n  else return ''\n  const res = await httpFetch('https://ffapi.cn/int/v2/songurl?url=' + encodeURIComponent(page), { method: 'GET', timeout: 10000 })\n  const d = res && res.body\n  if (typeof d === 'string') {\n    try { return extractFFURL(JSON.parse(d)) } catch (e) { return '' }\n  }\n  return extractFFURL(d)\n}\n\n// ==================== QQ 音乐后端池（v4.0.2 落月主线路） ====================\nconst TX_BACKENDS = [\n  // === 主接口: 落月 QQ（api.vkeys.cn，v4.0.2 重写） ===\n  {\n    name: '落月QQ',\n    fetch: async (songmid, quality, musicInfo) => {\n      const mid = String(musicInfo?.songmid || musicInfo?.strMediaMid || musicInfo?.mediaMid || songmid || '')\n      if (!mid) throw new Error('落月QQ: 缺少歌曲 mid')\n      const q = LUOYUE_TX_QUALITY[quality]\n      if (!q) throw new Error('落月QQ: 不支持音质 ' + quality)\n      // 线路1: v2 geturl\n      try {\n        const res = await httpFetch(`https://api.vkeys.cn/v2/music/tencent/geturl?mid=${encodeURIComponent(mid)}&quality=${q}`, {\n          method: 'GET', timeout: 10000,\n          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n        })\n        const d = res.body\n        const url = d?.data?.url || (typeof d?.data === 'string' && d.data.startsWith('http') ? d.data : '')\n        if (url && isHttpUrl(url)) return url\n      } catch (e) {\n        DEBUGLog('[落月QQ] v2 geturl 失败:', e.message)\n      }\n      // 线路2: v3 song/link\n      try {\n        const res = await httpFetch(`https://api.vkeys.cn/music/tencent/song/link?mid=${encodeURIComponent(mid)}&quality=${q}`, {\n          method: 'GET', timeout: 10000,\n          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n        })\n        const d = res.body\n        const url = d?.data?.url || (typeof d?.data === 'string' && d.data.startsWith('http') ? d.data : '')\n        if (url && isHttpUrl(url)) return url\n      } catch (e) {\n        DEBUGLog('[落月QQ] v3 song/link 失败:', e.message)\n      }\n      throw new Error('落月QQ: 两线路均未返回有效 URL')\n    },\n  },\n\n  // === 备用接口: 云记（海堂） ===\n  {\n    name: '云记QQ(海堂)',\n    fetch: async (songmid, quality, musicInfo) => {\n      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')\n      if (!mid) throw new Error('云记QQ: 缺少歌曲ID')\n      const level = HTS_TX_LEVEL[quality]\n      if (!level) throw new Error('云记QQ: 不支持音质 ' + quality)\n      return await htsResolveUrl('tx', mid, level)\n    },\n  },\n\n  // === 备用接口: HYWmusic QQ ===\n  {\n    name: 'HYWmusic QQ',\n    fetch: async (songmid, quality, musicInfo) => {\n      return await getHYWMusicUrl('tx', songmid, quality, musicInfo)\n    },\n  },\n\n  // === 备用接口: baimusic QQ ===\n  {\n    name: 'baimusic QQ',\n    fetch: async (songmid, quality, musicInfo) => {\n      const mid = String(musicInfo?.songmid ?? '')\n      if (!mid) throw new Error('baimusic QQ: 缺少歌曲ID')\n      const q = quality === 'hires' ? 'flac24bit' : quality\n      const plain = JSON.stringify({ mid: mid, quality: q })\n      const enc = _magicAesEncrypt(plain)\n      const sig = _hmacSha256Hex(_HMAC_KEY, _utf8Encode(enc))\n      const res = await httpFetch('http://106.55.0.102/baimusic/qqhoturl.php', {\n        method: 'POST', timeout: 15000,\n        headers: {\n          'User-Agent': 'Mozilla/5.0 (Linux; Android 15; V2453A Build/AP3A.240905.015.A2_V000L1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.5 Mobile Safari/537.36',\n          Accept: '*/*',\n          'Accept-Language': 'zh-CN,zh;q=0.9',\n          'Content-Type': 'application/octet-stream',\n          'X-Sig': sig,\n        },\n        body: enc,\n      })\n      const d = res.body\n      if (!d || typeof d !== 'object' || !d.d) {\n        throw new Error('baimusic QQ: 响应缺少d字段' + (d?.error ? ': ' + d.error : ''))\n      }\n      const dec = JSON.parse(_rc4Decrypt(d.d))\n      if (!dec.url) throw new Error('baimusic QQ: ' + (dec.error || '获取URL失败'))\n      return dec.url\n    },\n  },\n\n  {\n    name: 'QQ官方',\n    fetch: async (songmid, quality) => {\n      const fileInfo = TX_FILE_CONFIG[quality]\n      if (!fileInfo) throw new Error('不支持的音质')\n      const guid = randomGuid()\n      const file = fileInfo.s + songmid + fileInfo.e\n      const uin = HAS_TX_COOKIE ? extractUinFromCookie(TX_COOKIE) : '0'\n      const reqData = {\n        req_0: {\n          module: 'vkey.GetVkeyServer', method: 'CgiGetVkey',\n          param: { filename: [file], guid, songmid: [songmid], songtype: [0], uin, loginflag: HAS_TX_COOKIE ? 1 : 0, platform: '20' },\n        },\n        loginUin: uin,\n        comm: { uin, format: 'json', ct: 24, cv: 0 },\n      }\n      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Referer: _u('cookn5**t)ll)^jh*') }\n      if (HAS_TX_COOKIE) headers.Cookie = TX_COOKIE\n      const res = await httpFetch(_u('cookn5**p)t)ll)^jh*^bd(]di*hpnd^p)a^b'), { method: 'POST', headers, body: JSON.stringify(reqData) })\n      const d = res.body\n      const info = d?.req_0?.data?.midurlinfo?.[0]\n      if (info?.purl) {\n        if (info.freeTrialInfo || /RS0/i.test(info.purl)) {\n          throw new Error('QQ官方: 仅返回试听片段（VIP歌曲需在头部配置 @tx_cookie）')\n        }\n        const sip = d.req_0.data.sip || [_u('cookn5**dnpm`)nom`\\\\h)llhpnd^)ll)^jh*')]\n        return sip[Math.floor(Math.random() * sip.length)] + info.purl\n      }\n      throw new Error('QQ官方: 无数据')\n    },\n  },\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\\\kd*:njpm^`8ll!njibhd_8') + songmid + '&quality=' + quality, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: 'HelloWorld QQ',\n    fetch: async (songmid, quality, musicInfo) => {\n      const keyword = encodeURIComponent(musicInfo?.name || musicInfo?.songName || '')\n      if (!keyword) throw new Error('HelloWorld QQ: 缺少歌曲名')\n      const qMap = { '128k': '0', '320k': '1', flac: '4', master: '5' }\n      const type = qMap[quality] || '1'\n      const url = _u('cookn5**\\\\)\\\\\\\\)^\\\\]*ll)hpnd^:hnb8') + keyword + _u('!i8,!otk`8') + type\n      const res = await httpFetch(url, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } })\n      const d = res.body\n      if (d?.data?.music?.startsWith?.('http')) return d.data.music\n      if (d?.playUrl?.startsWith?.('http')) return d.playUrl\n      if (d?.url?.startsWith?.('http')) return d.url\n      if (d?.data?.url?.startsWith?.('http')) return d.data.url\n      throw new Error('HelloWorld QQ: 无有效链接')\n    },\n  },\n  {\n    name: 'vkeys',\n    fetch: async (songmid, quality) => {\n      const qualityMap = { '128k': '8', '320k': '9', flac: '10', flac24bit: '16', hires: '14', atmos: '13', atmos_plus: '12', master: '11' }\n      const q = qualityMap[quality]\n      if (!q) throw new Error('vkeys 不支持的音质')\n      const res = await httpFetch(_u('cookn5**\\\\kd)qf`tn)^i*q-*hpnd^*o`i^`io*b`opmg:hd_8') + songmid + '&quality=' + q, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } })\n      const d = res.body\n      if (d?.data?.url) return d.data.url\n      if (d?.url) return d.url\n      throw new Error('vkeys: 无数据')\n    },\n  },\n  {\n    name: '317ak',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '5', '320k': '6', flac: '8', flac24bit: '7', hires: '9', atmos: '10', atmos_plus: '10', master: '10' }\n      const br = brMap[quality] || '5'\n      const res = await httpFetch(_u('cookn5**\\\\kd).,2\\\\f)^i*\\\\kd*tditp`*lltditp`:^f`t8UF21LE>DC0KKD>EJJSPC!d8') + songmid + '&br=' + br + '&type=json&lrc=1', { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } })\n      const url = extractUrl(res.body, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('317ak: 无数据')\n    },\n  },\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(_u('cookn5**hpnd^)isdisu)^jh*fbll*os)kck:d_8') + songmid + '&level=' + quality + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d\n      if (d?.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n  {\n    name: 'FishAPI',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }\n      const br = brMap[quality]\n      if (!br) throw new Error('FishAPI 不支持的音质')\n      const result = await fishPost({ types: 'url', id: songmid, source: 'qq', br }, encodeURIComponent(songmid))\n      const url = result && result.url ? cleanUrl(String(result.url)) : ''\n      if (url.startsWith('http')) return url\n      throw new Error('FishAPI: 无数据')\n    },\n  },\n  { name: 'ygking QQ', fetch: getYgkingTx },\n  { name: 'FFAPI', fetch: getFFAPI },\n]\n\n// ==================== 网易云后端池 ====================\nconst WY_BACKENDS = [\n  {\n    name: '网易云官方',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const targetUrl = _u('cookn5**dio`ma\\\\^`.)hpnd^),1.)^jh*`\\\\kd*njib*`ic\\\\i^`*kg\\\\t`m*pmg*q,')\n      const eapiUrl = '/api/song/enhance/player/url/v1'\n      const payload = { ids: '[' + String(songmid) + ']', level, encodeType: 'flac' }\n      if (level === 'sky') payload.immerseType = 'c51'\n      const encrypted = wyEapi(eapiUrl, payload)\n      let cookieValue = 'os=pc; appver=2.10.2.200154; osver=; deviceId=pyncm!'\n      if (HAS_WY_COOKIE) cookieValue = WY_COOKIE + '; ' + cookieValue\n      const res = await httpFetch(targetUrl, {\n        method: 'POST', timeout: 10000,\n        headers: {\n          'Content-Type': 'application/x-www-form-urlencoded',\n          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154',\n          Referer: _u('cookn5**hpnd^),1.)^jh*'),\n          Cookie: cookieValue,\n        },\n        body: 'params=' + encrypted.params,\n      })\n      const d = res.body\n      if (d?.data?.[0]?.url && !d.data[0].freeTrialInfo) return d.data[0].url\n      if (d?.data?.[0]?.freeTrialInfo) throw new Error('VIP歌曲仅试听（配置Cookie后可用完整版）')\n      if (d?.code && d.code !== 200) throw new Error('网易云官方: code ' + d.code + ' ' + (d.message || ''))\n      throw new Error('网易云官方: 无数据')\n    },\n  },\n  {\n    name: 'ikun网易云',\n    fetch: async (songmid, quality, musicInfo) => {\n      const songId = musicInfo?.hash ?? songmid\n      const res = await httpFetch(_u('cookn5**^)rrrr`])ojk*hpnd^*pmg'), {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'lx-music-request/2.9.0', 'X-Api-Key': '' },\n        body: JSON.stringify({ source: 'wy', musicId: songId, quality }),\n        follow_max: 5,\n      })\n      const d = res.body\n      if (!d || isNaN(Number(d.code))) throw new Error('ikun网易云: 未知错误')\n      if (d.code === 200 && d.url) return d.url\n      if (d.code === 403) throw new Error('ikun网易云: 鉴权失败')\n      if (d.code === 429) throw new Error('ikun网易云: 请求过速')\n      throw new Error('ikun网易云: ' + (d.message || '获取URL失败'))\n    },\n  },\n  {\n    name: '笒鬼鬼',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch(_u('cookn5**\\\\kd)^`ibpdbpd)^i*\\\\kd*i`o`\\\\n`*hpnd^Zq,)kck:d_8') + songmid + '&type=json&level=' + level, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } })\n      const d = res.body\n      if (d?.data?.url) return d.data.url\n      if (d?.url) return d.url\n      throw new Error('笒鬼鬼: 无数据')\n    },\n  },\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\\\kd*:njpm^`8i`o`\\\\n`!njibhd_8') + songmid + '&quality=' + quality, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(_u('cook5**hpnd^)isdisu)^jh*rt)kck:d_8') + songmid + '&level=' + quality + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d\n      if (d?.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n  {\n    name: 'FishAPI',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }\n      const br = brMap[quality]\n      if (!br) throw new Error('FishAPI 不支持的音质')\n      const result = await fishPost({ types: 'url', id: songmid, source: 'netease', br }, encodeURIComponent(songmid))\n      const url = result && result.url ? cleanUrl(String(result.url)) : ''\n      if (url.startsWith('http')) return url\n      throw new Error('FishAPI: 无数据')\n    },\n  },\n  {\n    name: 'HYWmusic WY',\n    fetch: async (songmid, quality, musicInfo) => {\n      return await getHYWMusicUrl('wy', songmid, quality, musicInfo)\n    },\n  },\n  { name: '残像 WY', fetch: (songmid, quality) => getCanxiang(songmid, quality, { songId: songmid, songName: '', singer: '' }) },\n  { name: 'FFAPI', fetch: getFFAPI },\n]\n\n// ==================== 酷我后端池 ====================\nconst KW_BACKENDS = [\n  {\n    name: '酷我流媒体',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KW_STREAM_LEVEL_MAP[quality] || 'master'\n      const songIdTmp = musicInfo?.songmid || musicInfo?.id || musicInfo?.hash || musicInfo?.songId || musicInfo?.musicId || songmid\n      if (!songIdTmp) throw new Error('酷我流媒体: 找不到歌曲ID')\n      const songId = String(songIdTmp).trim()\n      return _u('cook5**,20)-2),11)-.1534-3*frnom`\\\\h:d_8') + encodeURIComponent(songId) + '&level=' + level + '&stream=1'\n    },\n  },\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality, musicInfo) => {\n      const name = musicInfo?.name || '', singer = musicInfo?.singer || '', interval = musicInfo?.interval || '', albumName = musicInfo?.albumName || musicInfo?.album || ''\n      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\\\kd*:njpm^`8fr!i\\\\h`8') + encodeURIComponent(name) + '&singer=' + encodeURIComponent(singer) + '&songmid=' + encodeURIComponent(songmid) + '&interval=' + encodeURIComponent(interval) + '&albumName=' + encodeURIComponent(albumName) + '&quality=' + quality, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: 'HelloWorld KW 主API',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.rid || musicInfo?.id || songmid\n      if (!hash) throw new Error('HelloWorld KW 主API: 找不到歌曲ID')\n      const levelMap = { atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master' }\n      const level = levelMap[quality]\n      if (!level) throw new Error('HelloWorld KW 主API: 不支持音质')\n      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: { source: 'kw', rid: hash, level: level },\n      })\n      const d = res.body\n      if (d?.data?.url) return d.data.url\n      throw new Error('HelloWorld KW 主API: 无数据')\n    },\n  },\n  {\n    name: 'HelloWorld KW 备用API',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.rid || musicInfo?.id || songmid\n      if (!hash) throw new Error('HelloWorld KW 备用API: 找不到歌曲ID')\n      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'hires' }\n      const q = qMap[quality]\n      if (!q) throw new Error('HelloWorld KW 备用API: 不支持音质')\n      const res = await httpFetch('https://c.wwwweb.top/music/url', {\n        method: 'POST', timeout: 10000,\n        headers: {\n          'Content-Type': 'application/json',\n          'User-Agent': 'lx-music-desktop/2.10.1',\n          'X-Api-Key': '',\n        },\n        body: { source: 'kw', musicId: hash, quality: q },\n        follow_max: 5,\n      })\n      const d = res.body\n      if (!d || isNaN(Number(d.code))) throw new Error('HelloWorld KW 备用API: 未知错误')\n      if (d.code === 200 && d.url) return d.url\n      if (d.code === 403) throw new Error('HelloWorld KW 备用API: 鉴权失败')\n      if (d.code === 429) throw new Error('HelloWorld KW 备用API: 请求过速')\n      throw new Error('HelloWorld KW 备用API: ' + (d.message || '获取URL失败'))\n    },\n  },\n  {\n    name: '酷我官方',\n    fetch: async (songmid, quality, musicInfo) => {\n      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }\n      const br = brMap[quality]\n      if (!br) throw new Error('酷我官方 不支持的音质')\n      let rid = musicInfo?.rid || ''\n      if (!rid && musicInfo?.musicrid) rid = String(musicInfo.musicrid).replace(/^MUSIC_/, '')\n      if (!rid) rid = songmid\n      const res = await httpFetch(_u('cookn5**hj]d)fprj)^i*hj]d)n:a8r`]!md_8') + rid + '&br=' + br + '&source=jiakong&type=convert_url_with_sign&surl=1', { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.114 Mobile Safari/537.36' } })\n      const d = res.body\n      if (d?.code === 200 && d?.data?.surl) return d.data.surl\n      if (d?.code === 200 && d?.data?.url) return d.data.url\n      throw new Error('酷我官方: 无数据')\n    },\n  },\n  {\n    name: '酷我手机版',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }\n      const br = brMap[quality]\n      if (!br) throw new Error('酷我手机版 不支持的音质')\n      const res = await httpFetch(_u('cookn5**ihj]d)fprj)^i*hj]d)n:a8r`]!pn`m8+!njpm^`8frkg\\\\t`mc_Z\\\\mZ/).)+)3Zod\\\\i]\\\\jZO,<Zldmpd)\\\\kf!otk`8^jiq`moZpmgZrdocZndbi!md_8') + songmid + '&br=' + br, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' } })\n      const d = res.body\n      if (d?.code === 200 && d?.data?.url) return d.data.url\n      if (d?.code === 200 && d?.data?.surl) return d.data.surl\n      throw new Error('酷我手机版: 无数据')\n    },\n  },\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch(_u('cookn5**hpnd^)isdisu)^jh*fbll*fr)kck:d_8') + songmid + '&level=' + level + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d\n      if (d?.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n  {\n    name: 'HYWmusic KW',\n    fetch: async (songmid, quality, musicInfo) => {\n      return await getHYWMusicUrl('kw', songmid, quality, musicInfo)\n    },\n  },\n  { name: 'yunmge酷我', fetch: getYunmgeKw },\n  { name: '星海酷我', fetch: getXinghaiKw },\n  { name: 'FFAPI', fetch: getFFAPI },\n]\n\n// ==================== 酷狗后端池 ====================\nconst KG_BACKENDS = [\n  {\n    name: '海堂KG',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid\n      if (!hash) throw new Error('海堂KG: 找不到歌曲ID')\n      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', hires: 'hires', atmos: 'atmos', master: 'clear' }\n      const level = levelMap[quality]\n      if (!level) throw new Error('海堂KG: 不支持音质')\n      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: { source: 'kg', rid: hash, level: level },\n      })\n      const d = res.body\n      if (d?.data?.url) return d.data.url\n      throw new Error('海堂KG: 无数据')\n    },\n  },\n  {\n    name: 'HYWmusic KG',\n    fetch: async (songmid, quality, musicInfo) => {\n      return await getHYWMusicUrl('kg', songmid, quality, musicInfo)\n    },\n  },\n  {\n    name: '白姬KG',\n    fetch: async (songmid, quality, musicInfo) => {\n      const id = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid\n      if (!id) throw new Error('白姬KG: 找不到歌曲ID')\n      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac' }\n      const q = qMap[quality]\n      if (!q) throw new Error('白姬KG: 不支持音质')\n      const url = 'https://103.79.184.97/api/music/url?source=kg&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG'\n        .replace('{id}', encodeURIComponent(id))\n        .replace('{quality}', encodeURIComponent(q))\n      const res = await httpFetch(url, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d && d.url) return d.url\n      if (d && d.data && d.data.url) return d.data.url\n      throw new Error('白姬KG: 无数据')\n    },\n  },\n  {\n    name: '星海KG',\n    fetch: async (songmid, quality, musicInfo) => {\n      const id = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid\n      if (!id) throw new Error('星海KG: 找不到歌曲ID')\n      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires', atmos: 'atmos', master: 'master' }\n      const q = qMap[quality]\n      if (!q) throw new Error('星海KG: 不支持音质')\n      const url = 'https://yy.zddyr.top/lx/api/?source=kg&quality={quality}&mainHash={id}'\n        .replace('{id}', encodeURIComponent(id))\n        .replace('{quality}', encodeURIComponent(q))\n      const res = await httpFetch(url, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.url) return d.url\n      throw new Error('星海KG: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || (musicInfo?._types?.[quality]?.hash) || songmid\n      const albumId = musicInfo?.albumId || ''\n      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\\\kd*:njpm^`8fb!lp\\\\gdot8') + quality + '&songmid=' + (musicInfo?.songmid || songmid) + '&albumId=' + albumId + '&mainHash=' + hash + '&hash=' + hash, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: '长青海棠',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const hash = musicInfo?.hash || musicInfo?.songmid || songmid\n      const res = await httpFetch(_u('cookn5**hpnd^n`mq`m)c\\\\do\\\\ibr)^^*q,*hpnd^*m`njgq`(pmg'), { method: 'POST', timeout: 10000, headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' }, body: JSON.stringify({ source: 'kg', rid: hash, level }) })\n      const d = res.body\n      if (d?.code === 0 && d?.data?.url) return d.data.url\n      throw new Error('长青海棠: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: '酷狗官方',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || songmid\n      const albumId = musicInfo?.albumId || ''\n      const res = await httpFetch(_u('cookn5**rrr\\\\kd)fpbjp)^jh*tt*di_`s)kck:m8kg\\\\t*b`o_\\\\o\\\\!c\\\\nc8') + hash + '&platid=4&album_id=' + albumId + '&mid=00000000000000000000000000000000', { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Referer: _u('cookn5**rrr)fpbjp)^jh*') } })\n      const d = res.body\n      if (d?.status === 1 && d?.data?.play_backup_url) return d.data.play_backup_url\n      if (d?.status === 1 && d?.data?.play_url) return d.data.play_url\n      throw new Error('酷狗官方: 无数据')\n    },\n  },\n  {\n    name: '念心KG',\n    fetch: async (songmid, quality) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch(_u('cookn5**hpnd^)isdisu)^jh*fbll*fb)kck:d_8') + songmid + '&level=' + level + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.code === 200 && d.url) return d.url\n      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d\n      throw new Error('念心KG: 无数据')\n    },\n  },\n  { name: '星海酷狗', fetch: getXinghaiKg },\n  { name: '念心酷狗', fetch: getNianxinKg },\n  { name: 'FFAPI', fetch: getFFAPI },\n]\n\n// ==================== 咪咕后端池 ====================\nconst MG_BACKENDS = [\n  {\n    name: '云记咪咕(海堂)',\n    fetch: async (songmid, quality, musicInfo) => {\n      const rid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')\n      if (!rid) throw new Error('云记咪咕: 缺少歌曲ID')\n      const rawUrl = await htsResolveUrl('mg', rid, 'standard')\n      return await resolveMiguUrl(rawUrl, quality)\n    },\n  },\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\\\kd*:njpm^`8hdbp!njibhd_8') + songmid + '&quality=' + quality, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })\n      const d = res.body\n      if (d?.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n  {\n    name: 'Migu直接源',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch(_u('cookn5**hpnd^)hdbp)^i*q.*\\\\kd*hpnd^*\\\\p_djKg\\\\t`m*b`oKg\\\\tDiaj:^jktmdbcoD_8') + encodeURIComponent(String(songmid)) + '&level=' + level, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Referer: _u('cookn5**hpnd^)hdbp)^i*') } })\n      const d = res.body\n      if (d?.data?.playUrl) return d.data.playUrl\n      if (d?.url) return d.url\n      if (d?.playUrl) return d.playUrl\n      throw new Error('Migu直接源: 无数据')\n    },\n  },\n  {\n    name: 'Migu API',\n    fetch: async (songmid, quality) => {\n      const levelMap = { '128k': 'PQ', '320k': 'HQ', flac: 'SQ', flac24bit: 'ZQ' }\n      const level = levelMap[quality] || 'HQ'\n      const res = await httpFetch(_u('cookn5**\\\\kk)^)ia)hdbp)^i*HDBPH-)+*nom\\\\o`bt*gdno`i(pmg*q-)-:^jktmdbcoD_8') + encodeURIComponent(String(songmid)) + '&quality=' + level, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36', Referer: _u('cookn5**\\\\kk)^)ia)hdbp)^i*') } })\n      const d = res.body\n      if (d?.data?.url) return d.data.url\n      if (d?.url) return d.url\n      if (d?.data?.playUrl) return d.data.playUrl\n      throw new Error('Migu API: 无数据')\n    },\n  },\n  {\n    name: 'HYWmusic MG',\n    fetch: async (songmid, quality, musicInfo) => {\n      return await getHYWMusicUrl('mg', songmid, quality, musicInfo)\n    },\n  },\n  { name: '星海咪咕', fetch: getXinghaiMg },\n  { name: 'FFAPI', fetch: getFFAPI },\n]\n\n// ==================== 汽水音乐(qs) 后端接口列表 ====================\nconst createXinghaiQsBackend = (name, host) => ({\n  name: name,\n  fetch: async (songmid, quality, musicInfo) => {\n    const id = String(musicInfo?.songmid || musicInfo?.id || songmid || '')\n    if (!id) throw new Error(name + ': 缺少歌曲ID')\n    const params = {\n      source: 'qs',\n      name: musicInfo?.name || '',\n      singer: musicInfo?.singer || '',\n      songmid: id,\n      interval: musicInfo?.interval || '',\n      albumName: musicInfo?.albumName || musicInfo?.album || '',\n      quality: quality || '',\n    }\n    const query = Object.keys(params)\n      .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))\n      .join('&')\n    const res = await httpFetch('https://' + host + '/lx/api/?' + query, {\n      method: 'GET', timeout: 10000,\n      headers: { 'User-Agent': 'Mozilla/5.0', 'X-Client': 'XingHaiMusicSource' },\n    })\n    const d = res.body\n    if (!d || Number(d.code) !== 200) {\n      throw new Error(name + ': ' + ((d && d.msg) || '接口无数据'))\n    }\n    const data = d.data || {}\n    let streamUrl = data.url || ''\n    if (streamUrl && data.key && !/[?&]key=/.test(streamUrl)) {\n      streamUrl += (streamUrl.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(data.key)\n    }\n    if (!streamUrl) streamUrl = data.source_url || ''\n    if (!streamUrl) throw new Error(name + ': 未返回流媒体链接')\n    return streamUrl\n  },\n})\n\nconst QS_BACKENDS = [\n  createXinghaiQsBackend('星海汽水主线路', 'yy.zddyr.top'),\n  createXinghaiQsBackend('星海汽水备用线路', 'zrcdy.dpdns.org'),\n]\n\n// ==================== URL 缓存 + 限流 ====================\n\nconst URL_CACHE = new Map()\nconst INFLIGHT = new Map()\nconst requestTimeList = []\n\nconst sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))\n\nconst acquireRateSlot = async () => {\n  const deadline = Date.now() + RATE_LIMIT_MAX_WAIT\n  for (;;) {\n    const now = Date.now()\n    while (requestTimeList.length > 0 && now - requestTimeList[0] >= RATE_LIMIT_WINDOW) {\n      requestTimeList.shift()\n    }\n    if (requestTimeList.length < RATE_LIMIT_MAX) {\n      requestTimeList.push(now)\n      return\n    }\n    const wait = RATE_LIMIT_WINDOW - (now - requestTimeList[0]) + 10\n    if (Date.now() + wait > deadline) {\n      throw new Error('请求过于频繁，限制' + RATE_LIMIT_MAX + '次/' + (RATE_LIMIT_WINDOW / 1000) + '秒，请稍后重试')\n    }\n    DEBUGLog('[限流] 窗口已满，等待', wait, 'ms')\n    await sleep(wait)\n  }\n}\n\nconst pruneCache = () => {\n  const now = Date.now()\n  for (const [key, val] of URL_CACHE) {\n    if (val.expire <= now) URL_CACHE.delete(key)\n  }\n  while (URL_CACHE.size > CACHE_MAX_ENTRIES) {\n    const oldest = URL_CACHE.keys().next()\n    if (oldest.done) break\n    URL_CACHE.delete(oldest.value)\n  }\n}\n\nconst withUrlCache = async (cacheKey, loader) => {\n  const now = Date.now()\n  const cached = URL_CACHE.get(cacheKey)\n  if (cached) {\n    if (cached.expire > now) return cached.url\n    URL_CACHE.delete(cacheKey)\n  }\n  const pending = INFLIGHT.get(cacheKey)\n  if (pending) return pending\n  const task = (async () => {\n    await acquireRateSlot()\n    const url = await loader()\n    URL_CACHE.set(cacheKey, { url: url, expire: Date.now() + CACHE_TTL })\n    if (URL_CACHE.size > CACHE_MAX_ENTRIES) pruneCache()\n    return url\n  })()\n  INFLIGHT.set(cacheKey, task)\n  try { return await task }\n  finally { INFLIGHT.delete(cacheKey) }\n}\n\n// ==================== 后端池与选择 ====================\n\nconst BACKEND_POOLS = { tx: TX_BACKENDS, wy: WY_BACKENDS, kw: KW_BACKENDS, kg: KG_BACKENDS, mg: MG_BACKENDS, qs: QS_BACKENDS }\nconst KW_HIGH_QUALITY = ['atmos', 'atmos_plus', 'master']\nconst KW_STREAM_BACKEND = '酷我流媒体'\n\nconst isHttpUrl = (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://'))\n\nconst pickBackends = (source, quality, backends) => {\n  if (source !== 'kw') return backends\n  if (KW_HIGH_QUALITY.includes(quality)) return backends.filter((b) => b.name === KW_STREAM_BACKEND)\n  return backends.filter((b) => b.name !== KW_STREAM_BACKEND)\n}\n\nconst resolveFromBackends = async (backends, songId, quality, musicInfo) => {\n  if (!backends.length) throw new Error('无可用后端')\n  const errors = []\n  const head = backends.slice(0, 3)\n  const tail = backends.slice(3)\n\n  if (head.length) {\n    try {\n      return await Promise.any(head.map(async (backend) => {\n        try {\n          const url = await backend.fetch(songId, quality, musicInfo)\n          if (isHttpUrl(url)) return url\n          throw new Error('返回无效URL')\n        } catch (e) {\n          throw new Error(backend.name + ': ' + e.message)\n        }\n      }))\n    } catch (err) {\n      if (err && err.errors) err.errors.forEach((e) => errors.push(e.message))\n      else errors.push(err.message)\n    }\n  }\n\n  for (const backend of tail) {\n    try {\n      const url = await backend.fetch(songId, quality, musicInfo)\n      if (isHttpUrl(url)) return url\n      errors.push(backend.name + ': 返回无效URL')\n    } catch (e) {\n      errors.push(backend.name + ': ' + e.message)\n    }\n  }\n\n  throw new Error('所有后端均失败（共 ' + backends.length + ' 个）\\n' + errors.join('\\n'))\n}\n\n// ==================== 获取音乐URL ====================\n\nconst handleGetMusicUrl = async (source, musicInfo, quality) => {\n  const songId = musicInfo?.hash ?? musicInfo?.songmid ?? musicInfo?.id\n  if (!songId) throw new Error('无法获取歌曲ID')\n\n  const pool = BACKEND_POOLS[source]\n  if (!pool) throw new Error('未知音源: ' + source)\n\n  const supported = MUSIC_QUALITY[source] || ['128k']\n  const targetQuality = supported.includes(quality) ? quality : (supported[supported.length - 1] || '128k')\n\n  const cacheKey = source + '-' + songId + '-' + targetQuality\n  return withUrlCache(cacheKey, () =>\n    resolveFromBackends(pickBackends(source, targetQuality, pool), String(songId), targetQuality, musicInfo)\n  )\n}\n\n// ==================== 注册请求事件 ====================\n\non(EVENT_NAMES.request, ({ action, source, info }) => {\n  switch (action) {\n    case 'musicUrl':\n      return handleGetMusicUrl(source, info.musicInfo, info.type)\n    default:\n      return Promise.reject('action not support: ' + action)\n  }\n})\n\n// ==================== 初始化音源 ====================\n\nconst SOURCE_NAMES = { tx: 'QQ音乐', wy: '网易云音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐', qs: '汽水音乐' }\nconst musicSources = {}\nMUSIC_SOURCE.forEach((item) => {\n  musicSources[item] = {\n    name: SOURCE_NAMES[item] || item,\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: MUSIC_QUALITY[item],\n  }\n})\n\nsend(EVENT_NAMES.inited, { status: true, openDevTools: false, sources: musicSources })\n\nconsole.log('[星澜] v4.0.2 聚合音源已加载完成')\nconsole.log('[星澜] 平台: ' + MUSIC_SOURCE.join(', '))\nconsole.log('[星澜] QQ 主线路: 落月（api.vkeys.cn）；备用: 云记 / HYWmusic / baimusic / 官方 / 星海 / vkeys 等')\nconsole.log('[星澜] 后端数 QQ:' + TX_BACKENDS.length + ' 网易:' + WY_BACKENDS.length + ' 酷我:' + KW_BACKENDS.length + ' 酷狗:' + KG_BACKENDS.length + ' 咪咕:' + MG_BACKENDS.length + ' 汽水:' + QS_BACKENDS.length)\nconsole.log('[星澜] QQ Cookie: ' + (HAS_TX_COOKIE ? '已配置' : '未配置') + ' | 网易 Cookie: ' + (HAS_WY_COOKIE ? '已配置' : '未配置'))\nconsole.log('[星澜] 缓存 ' + (CACHE_TTL / 60000) + ' 分钟 | 限流 ' + RATE_LIMIT_MAX + ' 次/' + (RATE_LIMIT_WINDOW / 1000) + ' 秒')"},
    run: function(lx, globalThis, window, self, console) {
;
/*!
 * @name 星澜聚合音源 (StellarWave)
 * @description 星澜 v4.0.2 与墨澜 v2.3.6 融合版：落月 QQ 主线路 + 云记（海堂）/HYWmusic/星海/念心等备用后端，支持母带/全景声/汽水音乐
 * @version v4.0.2
 * @author 星澜团队
 * @homepage https://github.com/your-repo/StellarWave
 * @license MIT
 * @update 2026-11-06
 * @changelog
 *   - v4.0.2 (2026-11-06)
 *     · QQ 音乐主线路改为「落月」API（api.vkeys.cn），v2 geturl 失败自动降级到 v3 song/link
 *     · 落月音质映射：6=128k 8=320k 10=flac 11=hires 13=atmos 16=atmos_plus 14=master
 *     · 修复 HYWmusic 后端：卡密 6C1F-53W0-GRKI-EVFG，完整 musicInfo 参数（对齐 HYWmusic v1.2.0）
 *     · QQ / 酷狗后端池 HYWmusic 提升到可用位置
 *     · QQ 官方后端从 Cookie 提取真实 uin，检测试听片段（freeTrialInfo / RS0），避免只播放几秒
 *     · 各平台 HYWmusic 后端统一 getHYWMusicUrl 实现，按平台做音质降级映射
 *     · 白姬KG 卡密同步更新为 6C1F-53W0-GRKI-EVFG
 *   - v4.0.1 (2026-11-05) 修复与合并版本
 *     · 融合墨澜 v2.3.5：QQ / 咪咕 / 酷狗采用云记（海堂）resolve-url 为主线路
 *     · 新增汽水音乐 (qs) 音源（星海汽水双线路）
 *     · 咪咕：云记主线路 + 音质路径改写与降级探测
 *     · 网易云官方 enhance/player/url/v1：ids 改为 "[id]" 字符串，immerseType 仅 sky 携带
 *     · QQ 官方文件前缀：臻品母带 AI00、臻品音质 Q000、全景声 Q001/Q003
 *     · 移除 QQ 越权后端；URL 缓存 20 分钟；并发合并；滑动窗口限流
 *     · 请求 body 统一序列化为 JSON，全部请求增加超时兜底
 *     · 酷我：高音质走流媒体直链，普通音质跳过流媒体直链
 */

const { EVENT_NAMES, request, on, send, utils, env, version, currentScriptInfo } = globalThis.lx

// ==================== URL 解码函数 ====================
const _u = (str) => str.split('').map(c => String.fromCharCode(c.charCodeAt(0) + 5)).join('');

// ==================== 解析头部注解（支持 Cookie） ====================
const currentScript = currentScriptInfo
  ? currentScriptInfo.rawScript
  : (typeof document !== 'undefined' ? document.currentScript?.textContent || '' : '')

const parseHeader = (str) => {
  const comment = /^\/\*!(?:.|\n)+?\*\//.exec(str)?.[0]
  if (!comment) return {}
  const result = {}
  const pairs = [
    { key: 'tx_cookie', regex: /\*\s*@tx_cookie\s+(.+)/ },
    { key: 'wy_cookie', regex: /\*\s*@wy_cookie\s+(.+)/ },
  ]
  for (const { key, regex } of pairs) {
    const match = regex.exec(comment)
    const val = match?.[1]?.trim()
    result[key] = (!val || val === 'null') ? '' : val
  }
  return result
}

const config = parseHeader(currentScript)
const TX_COOKIE = config.tx_cookie
const WY_COOKIE = config.wy_cookie
const HAS_TX_COOKIE = !!TX_COOKIE
const HAS_WY_COOKIE = !!WY_COOKIE

// ==================== 音质列表（每平台独立） ====================
const MUSIC_QUALITY = {
  tx: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  wy: HAS_WY_COOKIE
    ? ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master']
    : ['128k', '320k', 'flac'],
  kw: ['128k', '192k', '320k', 'flac', 'flac24bit'],
  kg: ['128k', '320k', 'flac', 'hires', 'atmos', 'master'],
  mg: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
  qs: ['128k', '320k', 'flac', 'spatial', 'hires'],
}

const MUSIC_SOURCE = Object.keys(MUSIC_QUALITY)

// ==================== 工具函数 ====================
const isBufferLike = (obj) => obj && typeof obj === 'object' && (
  (typeof Buffer !== 'undefined' && typeof Buffer.isBuffer === 'function' && Buffer.isBuffer(obj)) ||
  (typeof obj.constructor === 'function' && obj.constructor.name === 'Buffer')
)

const parseBody = (body) => {
  if (body == null) return body
  const tryJson = (str) => {
    if (typeof str !== 'string') return str
    const trimmed = str.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
      try { return JSON.parse(trimmed) } catch (e) {}
    }
    return str
  }
  if (typeof body === 'string') return tryJson(body)
  if (isBufferLike(body)) {
    try {
      const text = globalThis.lx?.utils?.buffer?.bufToString
        ? globalThis.lx.utils.buffer.bufToString(body, 'utf-8')
        : (typeof Buffer !== 'undefined' ? Buffer.from(body).toString('utf-8') : String(body))
      return tryJson(text)
    } catch (e) {
      return body
    }
  }
  return body
}

const normalizeOptions = (options) => {
  const opts = { ...options }
  if (opts.body != null && typeof opts.body === 'object' && !isBufferLike(opts.body)) {
    opts.body = JSON.stringify(opts.body)
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  }
  return opts
}

const httpFetch = (url, options = { method: 'GET' }) => new Promise((resolve, reject) => {
  const timeout = options.timeout || 15000
  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    reject(new Error('请求超时 ' + timeout + 'ms'))
  }, timeout)
  request(url, { ...normalizeOptions(options), timeout }, (err, resp) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (err) return reject(err)
    resolve({ body: parseBody(resp.body), statusCode: resp.statusCode, headers: resp.headers || {} })
  })
})

const md5 = (str) => utils.crypto.md5(str)

const randomGuid = () => {
  const hex = '0123456789abcdef'
  let guid = ''
  for (let i = 0; i < 32; i++) guid += hex[Math.floor(Math.random() * 16)]
  return guid
}

const aesEncrypt = (data, key, iv, mode) => {
  if (!version) mode = mode.split('-').pop()
  return utils.crypto.aesEncrypt(data, mode, key, iv)
}

const buf2hex = (buffer) => {
  return version
    ? utils.buffer.bufToString(buffer, 'hex')
    : [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, '0')).join('')
}

const wyEapi = (url, object) => {
  const eapiKey = 'e82ckenh8dichen8'
  const text = typeof object === 'object' ? JSON.stringify(object) : object
  const digest = md5('nobody' + url + 'use' + text + 'md5forencrypt')
  const data = url + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest
  return { params: buf2hex(aesEncrypt(data, eapiKey, '', 'aes-128-ecb')).toUpperCase() }
}

const objToForm = (obj) => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k])).join('&')

const extractUrl = (obj, paths) => {
  const candidates = []
  for (const path of paths) {
    let val = obj
    for (const key of path) {
      if (val == null) { val = undefined; break }
      val = val[key]
    }
    if (Array.isArray(val)) candidates.push(...val)
    else if (val != null) candidates.push(val)
  }
  for (const val of candidates) {
    if (typeof val !== 'string') continue
    if (val.startsWith('http://') || val.startsWith('https://')) return val
    if (val.startsWith('//')) return 'https:' + val
  }
  return ''
}

const cleanUrl = (url) => {
  if (!url) return ''
  const s = String(url).replace(/\\?u0026/gi, '&').replace(/\\&/g, '&').replace(/\$/g, '&')
  const idx = s.indexOf('?')
  return idx > 0 ? s.substring(0, idx) : s
}

const qualityToLevel = (quality) => {
  const map = {
    '128k': 'standard', '192k': 'standard', '320k': 'exhigh',
    'flac': 'lossless', 'flac24bit': 'lossless', 'hires': 'lossless',
    'atmos': 'lossless', 'atmos_plus': 'lossless', 'master': 'lossless',
  }
  return map[quality] || 'standard'
}

// ==================== SHA256 工具 ====================
const sha256 = (function () {
  const HEX_CHARS = '0123456789abcdef'.split('');
  function Sha256() {
    this.blocks = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
    this.h0 = 0x6a09e667; this.h1 = 0xbb67ae85; this.h2 = 0x3c6ef372; this.h3 = 0xa54ff53a;
    this.h4 = 0x510e527f; this.h5 = 0x9b05688c; this.h6 = 0x1f83d9ab; this.h7 = 0x5be0cd19;
    this.block = this.start = this.bytes = this.hBytes = 0;
    this.finalized = this.hashed = false; this.first = true;
  }
  Sha256.prototype.update = function (message) {
    if (this.finalized) return;
    const notString = typeof message !== 'string';
    const blocks = this.blocks;
    for (let i = 0; i < message.length; i++) {
      if (this.hashed) {
        this.hashed = false; blocks[0] = this.block;
        blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;
      }
      const code = notString ? message[i] : message.charCodeAt(i);
      blocks[this.start >> 2] |= code << (24 - (this.start % 4) * 8);
      this.start++;
      if (this.start === 64) {
        this.block = blocks[16]; this.start = 0; this.hash(); this.hashed = true;
      }
    }
    this.bytes += message.length;
    if (this.bytes > 4294967295) { this.hBytes += this.bytes / 4294967296 << 0; this.bytes = this.bytes % 4294967296; }
    return this;
  };
  Sha256.prototype.finalize = function () {
    if (this.finalized) return;
    this.finalized = true;
    const blocks = this.blocks;
    let i = this.start;
    blocks[16] = this.block;
    blocks[i >> 2] |= 0x80 << (24 - (i % 4) * 8);
    this.block = blocks[16];
    if (i >= 56) {
      if (!this.hashed) this.hash();
      blocks[0] = this.block;
      blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;
    }
    blocks[14] = this.hBytes << 3 | this.bytes >>> 29;
    blocks[15] = this.bytes << 3;
    this.hash();
  };
  Sha256.prototype.hash = function () {
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    let a = this.h0, b = this.h1, c = this.h2, d = this.h3, e = this.h4, f = this.h5, g = this.h6, h = this.h7;
    const blocks = this.blocks;
    for (let j = 0; j < 64; j++) {
      if (j >= 16) {
        const w0 = blocks[j - 15], w1 = blocks[j - 2];
        const s0 = ((w0 >>> 7) | (w0 << 25)) ^ ((w0 >>> 18) | (w0 << 14)) ^ (w0 >>> 3);
        const s1 = ((w1 >>> 17) | (w1 << 15)) ^ ((w1 >>> 19) | (w1 << 13)) ^ (w1 >>> 10);
        blocks[j] = blocks[j - 16] + s0 + blocks[j - 7] + s1;
      }
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = h + S1 + ch + K[j] + (blocks[j] >>> 0);
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = S0 + maj;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    this.h0 = (this.h0 + a) >>> 0; this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0; this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0; this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0; this.h7 = (this.h7 + h) >>> 0;
  };
  Sha256.prototype.hex = function () {
    this.finalize();
    const { h0, h1, h2, h3, h4, h5, h6, h7 } = this;
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(x =>
      HEX_CHARS[(x >> 28) & 0x0F] + HEX_CHARS[(x >> 24) & 0x0F] + HEX_CHARS[(x >> 20) & 0x0F] + HEX_CHARS[(x >> 16) & 0x0F] +
      HEX_CHARS[(x >> 12) & 0x0F] + HEX_CHARS[(x >> 8) & 0x0F] + HEX_CHARS[(x >> 4) & 0x0F] + HEX_CHARS[x & 0x0F]
    ).join('');
  };
  return function (message) { return new Sha256().update(message).hex(); };
})();

const HELLO_WORLD_SECRET_KEY = 'JaJ?a7Nwk_Fgj?2o:znAkst';
const HELLO_WORLD_SCRIPT_MD5 = '1888f9865338afe6d5534b35171c61a4';
const HYW_API_BASE = 'https://103.79.184.97'
const HYW_CARD_KEY = '6C1F-53W0-GRKI-EVFG'

// ==================== HYWmusic 通用参数收集 & 请求（对齐 HYWmusic v1.2.0） ====================

const collectMusicInfoParams = (musicInfo, platform) => {
  if (!musicInfo) return {}
  const params = {}
  const songId = musicInfo.songmid || musicInfo.songId || musicInfo.id || musicInfo.hash
    || musicInfo.rid || musicInfo.musicId || musicInfo.copyrightId || musicInfo.songid || ''
  if (songId) params.songId = songId
  if (musicInfo.songmid) params.songmid = musicInfo.songmid
  if (musicInfo.hash) params.hash = musicInfo.hash

  const fields = ['albumAudioId', 'strMediaMid', 'mediaMid', 'copyrightId', 'rid', 'musicId',
    'albumId', 'albumName', 'albumMid', 'songname', 'songName', 'name', 'singer', 'singers', 'artist']
  for (const f of fields) {
    if (musicInfo[f] !== undefined && musicInfo[f] !== null && musicInfo[f] !== '') params[f] = musicInfo[f]
    if (musicInfo.meta && musicInfo.meta[f] !== undefined && musicInfo.meta[f] !== null && musicInfo.meta[f] !== '') params[f] = musicInfo.meta[f]
  }
  params.platform = platform
  params.source = platform
  return params
}

const HYW_QUALITY_MAP = {
  tx: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'flac24bit', atmos: 'flac24bit', atmos_plus: 'flac24bit', master: 'flac24bit' },
  kg: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'flac24bit', atmos: 'flac24bit', atmos_plus: 'flac24bit', master: 'flac24bit' },
  wy: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'flac24bit', atmos: 'flac24bit', master: 'flac24bit' },
  kw: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit' },
  mg: { '128k': '128k', '320k': '320k' },
}

const getHYWMusicUrl = async (source, songmid, quality, musicInfo) => {
  const params = collectMusicInfoParams(musicInfo, source)
  if (!params.songId && songmid) params.songId = songmid
  if (quality) {
    const map = HYW_QUALITY_MAP[source]
    params.quality = (map && map[quality]) ? map[quality] : quality
  }
  if (HYW_CARD_KEY) params.key = HYW_CARD_KEY

  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => k + '=' + encodeURIComponent(String(v)))
    .join('&')
  const url = HYW_API_BASE + '/api/music/url' + (query ? '?' + query : '')

  const res = await httpFetch(url, {
    method: 'GET', timeout: 10000,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
  })
  const d = res.body
  if (!d || typeof d !== 'object') throw new Error('HYWmusic: 空响应')
  if (d.code === 200) {
    if (d.url) return d.url
    if (d.data && d.data.url) return d.data.url
    if (typeof d.data === 'string' && d.data.startsWith('http')) return d.data
  }
  if (d.code === 401 || d.code === 403) throw new Error('HYWmusic: 鉴权失败')
  if (d.code === 429) throw new Error('HYWmusic: 请求过速')
  throw new Error('HYWmusic: ' + (d.message || d.msg || ('code=' + d.code)))
}

const extractUinFromCookie = (cookie) => {
  if (!cookie) return '0'
  const match = /(?:^|;\s*)uin=o?(\d+)/.exec(cookie)
  return match ? match[1] : '0'
}

// ==================== 音质映射表 ====================
const TX_FILE_CONFIG = {
  '128k': { s: 'M500', e: '.mp3' }, '320k': { s: 'M800', e: '.mp3' },
  flac: { s: 'F000', e: '.flac' }, flac24bit: { s: 'Q000', e: '.flac' },
  hires: { s: 'Q000', e: '.flac' }, atmos: { s: 'Q001', e: '.flac' },
  atmos_plus: { s: 'Q003', e: '.flac' }, master: { s: 'AI00', e: '.flac' },
}
const WY_LEVEL_MAP = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires', atmos: 'sky', master: 'jymaster' }
const KW_LEVEL_MAP = { '128k': '128k', '192k': '128k', '320k': '320k', flac: 'lossless', flac24bit: 'lossless' }
const KG_LEVEL_MAP = { '128k': 'standard', '192k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires', atmos: 'atmos', atmos_plus: 'atmos', master: 'clear' }
const KW_STREAM_LEVEL_MAP = { '128k': '128k', '192k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac', hires: 'hires', atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master' }

// 落月 QQ 音质 → 落月 quality 参数
const LUOYUE_TX_QUALITY = {
  '128k': 6,
  '320k': 8,
  flac: 10,
  flac24bit: 10,
  hires: 11,
  atmos: 13,
  atmos_plus: 16,
  master: 14,
}

// ==================== 运行参数（缓存 / 限流） ====================

const CACHE_TTL = 1200000
const CACHE_MAX_ENTRIES = 500
const RATE_LIMIT_MAX = 3
const RATE_LIMIT_WINDOW = 1000
const RATE_LIMIT_MAX_WAIT = 1500
const LOG_DEBUG = false

const DEBUGLog = (...args) => {
  if (LOG_DEBUG) console.log('[星澜-DEBUG]', ...args)
}

// ==================== baimusic QQ 加密工具（备用后端） ====================

const _u8 = (arr) => {
  const bytes = new Uint8Array(arr.length)
  for (let i = 0; i < arr.length; i++) bytes[i] = arr[i]
  return bytes
}

const _utf8Encode = (str) => {
  const bytes = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        i++
      }
    }
    if (code < 0x80) bytes.push(code)
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
  }
  return _u8(bytes)
}

const _base64Encode = (bytes) => {
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += b64[b0 >> 2]
    out += b64[((b0 & 3) << 4) | (b1 >> 4)]
    out += i + 1 < bytes.length ? b64[((b1 & 15) << 2) | (b2 >> 6)] : '='
    out += i + 2 < bytes.length ? b64[b2 & 63] : '='
  }
  return out
}

const _base64Decode = (str) => {
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const map = {}
  for (let i = 0; i < b64.length; i++) map[b64[i]] = i
  str = str.replace(/=+$/, '')
  const out = []
  let buffer = 0, bits = 0
  for (let i = 0; i < str.length; i++) {
    buffer = (buffer << 6) | map[str[i]]
    bits += 6
    if (bits >= 8) { bits -= 8; out.push((buffer >> bits) & 0xff) }
  }
  return _u8(out)
}

const _hexDecode = (hex) => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16)
  return out
}

const _sha256 = (bytes) => {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]
  const l = bytes.length
  const bitLen = l * 8
  const padded = new Uint8Array(((l + 8) >> 6 << 6) + 64)
  padded.set(bytes)
  padded[l] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 4, bitLen >>> 0, false)
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false)
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Array(64)
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))
  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4, false)
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + K[t] + w[t]) | 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) | 0
      h = g; g = f; f = e; e = (d + temp1) | 0
      d = c; c = b; b = a; a = (temp1 + temp2) | 0
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0
  }
  const toHex = (x) => ('00000000' + (x >>> 0).toString(16)).slice(-8)
  return toHex(h0) + toHex(h1) + toHex(h2) + toHex(h3) + toHex(h4) + toHex(h5) + toHex(h6) + toHex(h7)
}

const _hmacSha256Hex = (key, msg) => {
  const k = key.length > 64 ? _hexDecode(_sha256(key)) : key
  const ipad = new Uint8Array(64)
  const opad = new Uint8Array(64)
  for (let i = 0; i < 64; i++) ipad[i] = 0x36
  for (let i = 0; i < 64; i++) opad[i] = 0x5c
  for (let i = 0; i < k.length; i++) { ipad[i] ^= k[i]; opad[i] ^= k[i] }
  const inner = new Uint8Array(ipad.length + msg.length)
  inner.set(ipad); inner.set(msg, ipad.length)
  const outer = new Uint8Array(opad.length + 32)
  outer.set(opad); outer.set(_hexDecode(_sha256(inner)), opad.length)
  return _sha256(outer)
}

const _SBOX = [
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]

const _buildMagicSbox = () => {
  const s = _SBOX.slice()
  const swaps = [[0, 99], [82, 120], [160, 224], [27, 212]]
  for (const [a, b] of swaps) { const t = s[a]; s[a] = s[b]; s[b] = t }
  return s
}

const _REQ_KEY = _u8([0x4b, 0x72, 0x9a, 0xf3, 0x1d, 0x88, 0xc5, 0x07, 0xbe, 0x34, 0x61, 0xaa, 0x09, 0x55, 0xe2, 0x7c])
const _REQ_IV = _u8([0x3f, 0x91, 0x6d, 0x04, 0xba, 0x27, 0xcc, 0x58, 0x14, 0xf9, 0x8b, 0xe0, 0x72, 0x4a, 0xd6, 0x01])
const _RESP_KEY = _u8([0x9c, 0x4e, 0x71, 0xb2, 0xda, 0x38, 0x06, 0xf5, 0x83, 0xcc, 0x1a, 0x47, 0x29, 0xe8, 0x5d, 0xbf])
const _HMAC_KEY = _u8([0x5a, 0x1f, 0x8e, 0x3c, 0xb7, 0x92, 0x64, 0x0d, 0xfa, 0x48, 0x15, 0x7b, 0xe3, 0xc9, 0x2a, 0x86])

const _magicAesEncrypt = (plaintext) => {
  const bytes = _utf8Encode(plaintext)
  const padLen = 16 - (bytes.length % 16)
  const padByte = padLen ^ 90
  const padded = new Uint8Array(bytes.length + padLen)
  padded.set(bytes)
  for (let i = bytes.length; i < padded.length; i++) padded[i] = padByte
  const sbox = _buildMagicSbox()
  const key = _REQ_KEY
  const iv = _REQ_IV.slice()
  const out = new Uint8Array(padded.length)
  for (let i = 0; i < padded.length; i += 16) {
    const block = new Array(16)
    for (let j = 0; j < 16; j++) block[j] = (padded[i + j] & 0xff) ^ iv[j]
    for (let j = 0; j < 16; j++) block[j] = sbox[block[j]]
    for (let j = 0; j < 16; j++) block[j] = block[j] ^ key[j]
    const shifted = new Array(16)
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) shifted[r * 4 + c] = block[r * 4 + ((c + r) % 4)]
    for (let j = 0; j < 16; j++) { out[i + j] = shifted[j]; iv[j] = shifted[j] }
  }
  return _base64Encode(out)
}

const _rc4Decrypt = (b64) => {
  const data = _base64Decode(b64)
  const key = _RESP_KEY
  const s = new Array(256)
  for (let i = 0; i < 256; i++) s[i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff
    const t = s[i]; s[i] = s[j]; s[j] = t
  }
  const out = new Uint8Array(data.length)
  let i = 0; j = 0
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff
    j = (j + s[i]) & 0xff
    const t = s[i]; s[i] = s[j]; s[j] = t
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff]
  }
  let result = ''
  for (let ci = 0; ci < out.length;) {
    const b = out[ci]
    if (b < 0x80) { result += String.fromCharCode(b); ci++ }
    else if (b >= 0xc0 && b < 0xe0) { result += String.fromCharCode(((b & 31) << 6) | (out[ci + 1] & 63)); ci += 2 }
    else if (b >= 0xe0 && b < 0xf0) { result += String.fromCharCode(((b & 15) << 12) | ((out[ci + 1] & 63) << 6) | (out[ci + 2] & 63)); ci += 3 }
    else { const cp = ((b & 7) << 18) | ((out[ci + 1] & 63) << 12) | ((out[ci + 2] & 63) << 6) | (out[ci + 3] & 63); result += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 1023)); ci += 4 }
  }
  return result
}

// ==================== 云记（海堂）通用接口 ====================

const HTS_API_HOSTS = [
  'https://musicserver.haitangw.cc/v1/',
  'https://qt.haitangw.net/v1/',
]

const HTS_UA = 'Mozilla/5.0 (Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'

const genRequestId = () => {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let suffix = ''
  for (let i = 0; i < 10; i++) suffix += chars[Math.floor(Math.random() * chars.length)]
  return 'qm-muwat0on-' + suffix
}

const HTS_TX_LEVEL = {
  '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires',
  hires: 'hires', atmos: 'hires', atmos_plus: 'sur', master: 'jymaster',
}

const htsResolveUrl = async (source, rid, level) => {
  const errors = []
  for (const host of HTS_API_HOSTS) {
    try {
      const res = await httpFetch(host + 'music/resolve-url', {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': HTS_UA,
          'x-request-id': genRequestId(),
        },
        body: { source: source, rid: String(rid), level: level },
      })
      const d = res.body
      if (d && d.data && d.data.url) return d.data.url
      errors.push(host + ' -> ' + ((d && (d.message || d.msg)) || ('HTTP ' + res.statusCode)))
    } catch (e) {
      errors.push(host + ' -> ' + e.message)
    }
  }
  throw new Error(errors.join(' | ') || '无可用播放链接')
}

// ==================== 咪咕音质路径重写（取自云记） ====================
const MG_PATH_DEFAULT = '标清高清/MP3_128_16_Stero'

const MG_QUALITY_PATH = {
  '128k': { dir: MG_PATH_DEFAULT, ext: '.mp3' },
  '320k': { dir: '标清高清/MP3_320_16_Stero', ext: '.mp3' },
  flac: { dir: '歌曲下载/flac', ext: '.flac' },
  flac24bit: { dir: '歌曲下载/flac_24bit', ext: '.flac' },
  hires: { dir: '歌曲下载/flac_24bit', ext: '.flac' },
  atmos: { dir: '歌曲下载/wav_3d', ext: '.wav' },
  master: { dir: '歌曲下载/wav_32bit', ext: '.wav' },
}

const rewriteMiguUrl = (rawUrl, quality) => {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl
  const target = MG_QUALITY_PATH[quality]
  if (!target) return rawUrl
  try {
    let u = decodeURIComponent(rawUrl).split('?')[0]
    const before = u
    u = u.replace(MG_PATH_DEFAULT, target.dir)
    u = u.replace(/\.mp3$/, target.ext)
    if (u === before && quality !== '128k') {
      console.log('[mg] 云记咪咕: 链接未命中音质路径，返回原始链接（可能仍为 128k）')
    }
    return encodeURI(u)
  } catch (e) {
    DEBUGLog('[mg] URL 重写失败，返回原始链接', e.message)
    return rawUrl
  }
}

const MG_QUALITY_CHAIN = {
  master: ['master', 'flac', '320k', '128k'],
  atmos: ['atmos', 'flac', '320k', '128k'],
  hires: ['hires', 'flac', '320k', '128k'],
  flac24bit: ['flac24bit', 'flac', '320k', '128k'],
  flac: ['flac', '320k', '128k'],
  '320k': ['320k', '128k'],
  '128k': ['128k'],
}

const probePlayable = async (url) => {
  try {
    const res = await httpFetch(url, {
      method: 'HEAD', timeout: 5000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' },
    })
    return res.statusCode >= 200 && res.statusCode < 400
  } catch (e) { return true }
}

const resolveMiguUrl = async (rawUrl, quality) => {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl
  const chain = MG_QUALITY_CHAIN[quality] || [quality]
  let lastUrl = rawUrl
  for (let i = 0; i < chain.length; i++) {
    const url = rewriteMiguUrl(rawUrl, chain[i])
    if (!url) continue
    if (url === lastUrl && i > 0) continue
    lastUrl = url
    if (url === rawUrl) return url
    if (i === chain.length - 1) return url
    if (await probePlayable(url)) return url
    DEBUGLog('[mg] 档位不可用，降级重试:', chain[i], '->', chain[i + 1])
  }
  return lastUrl
}

// ==================== Fish API ====================
const FISH_DOMAIN = 'music.gdstudio.xyz'
const FISH_VERSION = '20260510'
const fishSign = async (secret) => {
  const timeRes = await httpFetch(_u('cookn5**') + FISH_DOMAIN + '/time', { method: 'GET', timeout: 10000 })
  const timeStr = String(Number(timeRes.body) || Date.now()).slice(0, 9)
  const signInput = FISH_DOMAIN + '|' + FISH_VERSION + '|' + timeStr + '|' + secret
  return md5(signInput).slice(-8).toUpperCase()
}
const fishPost = async (params, secret) => {
  const sign = await fishSign(secret)
  params.s = sign
  const body = objToForm(params)
  const res = await httpFetch(_u('cookn5**') + FISH_DOMAIN + '/api.php', {
    method: 'POST', timeout: 15000,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Origin: _u('cookn5**') + FISH_DOMAIN,
      Referer: _u('cookn5**') + FISH_DOMAIN + '/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body,
  })
  return res.body
}

// -------- ygking QQ --------
const getYgkingTx = async (songId, quality, musicInfo) => {
  const mid = musicInfo?.songmid || musicInfo?.strMediaMid || musicInfo?.mediaMid || songId
  if (!mid) throw new Error('ygking: 缺少 mid')
  const qMap = { '128k':'128','192k':'320','320k':'320','flac':'flac','flac24bit':'hires','hires':'hires','master':'master','atmos':'master','atmos_plus':'master' }
  const q = qMap[quality] || '320'
  const url = _u('cookn5**\\kd)tbfdib)^i*\\kd*njib*pmg:hd_8') + encodeURIComponent(mid) + _u('!lp\\gdot8') + q
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 0 && d?.data?.[mid]) return d.data[mid]
  throw new Error('ygking 失败')
}

// -------- 残像 WY --------
const getCanxiang = async (songId, quality, musicInfo) => {
  const id = musicInfo?.songId || musicInfo?.id || songId
  const name = musicInfo?.songName || musicInfo?.name || ''
  const singer = musicInfo?.singer || ''
  const qMap = { '128k':'128k','192k':'320k','320k':'320k','flac':'flac','flac24bit':'hires','hires':'hires','master':'jymaster','atmos':'jymaster','atmos_plus':'jymaster' }
  const type = qMap[quality] || '320k'
  const token = 'canxiang_token_2026'
  const params = { token, type }
  if (id) params.id = String(id)
  else if (name) { params.msg = name + (singer ? ' ' + singer : ''); params.n = 1 }
  else throw new Error('残像: 缺少 id 或歌名')
  const query = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&')
  const url = _u('cookn5**\\kd)^\\isd\\ib)^i*\\kd*rtthpnd^:') + query
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.data?.url) return d.data.url
  throw new Error('残像 失败')
}

// -------- 星海聚合（通用） --------
const getXinghai = async (platform, songId, quality, musicInfo) => {
  const sourceMap = { kw: 'kw', kg: 'kg', mg: 'migu' }
  const source = sourceMap[platform]
  if (!source) throw new Error('星海聚合: 不支持平台 ' + platform)
  const id = platform === 'kg' ? (musicInfo?.hash || songId) : (musicInfo?.songmid || musicInfo?.rid || songId)
  if (!id) throw new Error('星海聚合: 缺少 id')
  const name = musicInfo?.name || musicInfo?.songName || ''
  const singer = musicInfo?.singer || ''
  const qMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'flac','flac24bit':'hires','hires':'hires','master':'flac','atmos':'flac','atmos_plus':'flac' }
  const qualityParam = qMap[quality] || '320kmp3'
  const url = _u('cookn5**\\kd)sdibc\\d)^jh*gs*\\kd*:njpm^`8') + source + _u('!i\\h`8') + encodeURIComponent(name + ' ' + singer) + _u('!njibhd_8') + encodeURIComponent(id) + _u('!lp\\gdot8') + qualityParam
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.url) return d.url
  throw new Error('星海聚合 失败')
}
const getXinghaiKw = (s, q, m) => getXinghai('kw', s, q, m)
const getXinghaiKg = (s, q, m) => getXinghai('kg', s, q, m)
const getXinghaiMg = (s, q, m) => getXinghai('mg', s, q, m)

// -------- yunmge 酷我 --------
const getYunmgeKw = async (songId, quality, musicInfo) => {
  const id = musicInfo?.rid || musicInfo?.songmid || songId
  if (!id) throw new Error('yunmge: 缺少 id')
  const brMap = { '128k':128, '192k':192, '320k':320, 'flac':2000, 'flac24bit':2000, 'hires':4000, 'master':4000 }
  const wantBr = brMap[quality] || 320
  const url = _u('cookn5**\\kd)tpihb`)^jh*fprj:f`t8tpihb`Zf`t!ojf`i8tpihb`Zojf`i!d_8') + encodeURIComponent(id)
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.data?.all_bitrates) {
    const list = d.data.all_bitrates
    for (const br of [4000, 2000, 320, 192, 128]) {
      if (br < wantBr) continue
      const item = list.find(b => b.bitrate === br || String(b.bitrate) === String(br))
      if (item && item.play_url) return item.play_url
    }
    const fallback = list.find(b => b.play_url)
    if (fallback) return fallback.play_url
  }
  throw new Error('yunmge 失败')
}

// -------- 念心酷狗 --------
const getNianxinKg = async (songId, quality, musicInfo) => {
  const hash = musicInfo?.hash || musicInfo?.songmid || songId
  if (!hash) throw new Error('念心: 缺少 hash')
  const levelMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'2000kflac','flac24bit':'4000kflac','hires':'hires','master':'4000kflac','atmos':'4000kflac','atmos_plus':'4000kflac' }
  const level = levelMap[quality] || '320kmp3'
  const url = _u('cookn5**h^k)id\\isdisu)^jh*fbll*fb)kck:d_8') + encodeURIComponent(hash) + _u('!g`q`g8') + level + _u('!otk`8hk.')
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.url) return d.url
  if (typeof d === 'string' && d.startsWith('http')) return d
  throw new Error('念心 失败')
}

// ==================== FFAPI 通用 ====================
const extractFFURL = (d) => {
  if (!d || typeof d !== 'object') return ''
  if (typeof d.url === 'string' && d.url.startsWith('http')) return d.url
  if (d.data) {
    if (typeof d.data === 'string' && d.data.startsWith('http')) return d.data
    if (typeof d.data.url === 'string' && d.data.url.startsWith('http')) return d.data.url
    if (typeof d.data.play_url === 'string' && d.data.play_url.startsWith('http')) return d.data.play_url
    if (d.data.vipmusic && typeof d.data.vipmusic.url === 'string' && d.data.vipmusic.url.startsWith('http')) return d.data.vipmusic.url
    if (Array.isArray(d.data) && d.data[0]) {
      if (typeof d.data[0].url === 'string' && d.data[0].url.startsWith('http')) return d.data[0].url
      if (typeof d.data[0] === 'string' && d.data[0].startsWith('http')) return d.data[0]
    }
  }
  return ''
}
const getFFAPI = async (songmid, quality, musicInfo) => {
  const src = (musicInfo && musicInfo.source) || ''
  const id = songmid || ''
  if (!id) return ''
  let page = ''
  if (src === 'tx') page = 'https://y.qq.com/n/ryqq/songDetail/' + id
  else if (src === 'wy') page = 'https://music.163.com/song?id=' + id
  else if (src === 'kw') page = 'https://www.kuwo.cn/play_detail/' + id
  else if (src === 'kg') page = 'https://www.kugou.com/song/#hash=' + id
  else if (src === 'mg') page = 'https://music.migu.cn/v3/music/song/' + id
  else return ''
  const res = await httpFetch('https://ffapi.cn/int/v2/songurl?url=' + encodeURIComponent(page), { method: 'GET', timeout: 10000 })
  const d = res && res.body
  if (typeof d === 'string') {
    try { return extractFFURL(JSON.parse(d)) } catch (e) { return '' }
  }
  return extractFFURL(d)
}

// ==================== QQ 音乐后端池（v4.0.2 落月主线路） ====================
const TX_BACKENDS = [
  // === 主接口: 落月 QQ（api.vkeys.cn，v4.0.2 重写） ===
  {
    name: '落月QQ',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid || musicInfo?.strMediaMid || musicInfo?.mediaMid || songmid || '')
      if (!mid) throw new Error('落月QQ: 缺少歌曲 mid')
      const q = LUOYUE_TX_QUALITY[quality]
      if (!q) throw new Error('落月QQ: 不支持音质 ' + quality)
      // 线路1: v2 geturl
      try {
        const res = await httpFetch(`https://api.vkeys.cn/v2/music/tencent/geturl?mid=${encodeURIComponent(mid)}&quality=${q}`, {
          method: 'GET', timeout: 10000,
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        })
        const d = res.body
        const url = d?.data?.url || (typeof d?.data === 'string' && d.data.startsWith('http') ? d.data : '')
        if (url && isHttpUrl(url)) return url
      } catch (e) {
        DEBUGLog('[落月QQ] v2 geturl 失败:', e.message)
      }
      // 线路2: v3 song/link
      try {
        const res = await httpFetch(`https://api.vkeys.cn/music/tencent/song/link?mid=${encodeURIComponent(mid)}&quality=${q}`, {
          method: 'GET', timeout: 10000,
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        })
        const d = res.body
        const url = d?.data?.url || (typeof d?.data === 'string' && d.data.startsWith('http') ? d.data : '')
        if (url && isHttpUrl(url)) return url
      } catch (e) {
        DEBUGLog('[落月QQ] v3 song/link 失败:', e.message)
      }
      throw new Error('落月QQ: 两线路均未返回有效 URL')
    },
  },

  // === 备用接口: 云记（海堂） ===
  {
    name: '云记QQ(海堂)',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      if (!mid) throw new Error('云记QQ: 缺少歌曲ID')
      const level = HTS_TX_LEVEL[quality]
      if (!level) throw new Error('云记QQ: 不支持音质 ' + quality)
      return await htsResolveUrl('tx', mid, level)
    },
  },

  // === 备用接口: HYWmusic QQ ===
  {
    name: 'HYWmusic QQ',
    fetch: async (songmid, quality, musicInfo) => {
      return await getHYWMusicUrl('tx', songmid, quality, musicInfo)
    },
  },

  // === 备用接口: baimusic QQ ===
  {
    name: 'baimusic QQ',
    fetch: async (songmid, quality, musicInfo) => {
      const mid = String(musicInfo?.songmid ?? '')
      if (!mid) throw new Error('baimusic QQ: 缺少歌曲ID')
      const q = quality === 'hires' ? 'flac24bit' : quality
      const plain = JSON.stringify({ mid: mid, quality: q })
      const enc = _magicAesEncrypt(plain)
      const sig = _hmacSha256Hex(_HMAC_KEY, _utf8Encode(enc))
      const res = await httpFetch('http://106.55.0.102/baimusic/qqhoturl.php', {
        method: 'POST', timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 15; V2453A Build/AP3A.240905.015.A2_V000L1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.5 Mobile Safari/537.36',
          Accept: '*/*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Content-Type': 'application/octet-stream',
          'X-Sig': sig,
        },
        body: enc,
      })
      const d = res.body
      if (!d || typeof d !== 'object' || !d.d) {
        throw new Error('baimusic QQ: 响应缺少d字段' + (d?.error ? ': ' + d.error : ''))
      }
      const dec = JSON.parse(_rc4Decrypt(d.d))
      if (!dec.url) throw new Error('baimusic QQ: ' + (dec.error || '获取URL失败'))
      return dec.url
    },
  },

  {
    name: 'QQ官方',
    fetch: async (songmid, quality) => {
      const fileInfo = TX_FILE_CONFIG[quality]
      if (!fileInfo) throw new Error('不支持的音质')
      const guid = randomGuid()
      const file = fileInfo.s + songmid + fileInfo.e
      const uin = HAS_TX_COOKIE ? extractUinFromCookie(TX_COOKIE) : '0'
      const reqData = {
        req_0: {
          module: 'vkey.GetVkeyServer', method: 'CgiGetVkey',
          param: { filename: [file], guid, songmid: [songmid], songtype: [0], uin, loginflag: HAS_TX_COOKIE ? 1 : 0, platform: '20' },
        },
        loginUin: uin,
        comm: { uin, format: 'json', ct: 24, cv: 0 },
      }
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Referer: _u('cookn5**t)ll)^jh*') }
      if (HAS_TX_COOKIE) headers.Cookie = TX_COOKIE
      const res = await httpFetch(_u('cookn5**p)t)ll)^jh*^bd(]di*hpnd^p)a^b'), { method: 'POST', headers, body: JSON.stringify(reqData) })
      const d = res.body
      const info = d?.req_0?.data?.midurlinfo?.[0]
      if (info?.purl) {
        if (info.freeTrialInfo || /RS0/i.test(info.purl)) {
          throw new Error('QQ官方: 仅返回试听片段（VIP歌曲需在头部配置 @tx_cookie）')
        }
        const sip = d.req_0.data.sip || [_u('cookn5**dnpm`)nom`\\h)llhpnd^)ll)^jh*')]
        return sip[Math.floor(Math.random() * sip.length)] + info.purl
      }
      throw new Error('QQ官方: 无数据')
    },
  },
  {
    name: '星海主后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\kd*:njpm^`8ll!njibhd_8') + songmid + '&quality=' + quality, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: 'HelloWorld QQ',
    fetch: async (songmid, quality, musicInfo) => {
      const keyword = encodeURIComponent(musicInfo?.name || musicInfo?.songName || '')
      if (!keyword) throw new Error('HelloWorld QQ: 缺少歌曲名')
      const qMap = { '128k': '0', '320k': '1', flac: '4', master: '5' }
      const type = qMap[quality] || '1'
      const url = _u('cookn5**\\)\\\\)^\\]*ll)hpnd^:hnb8') + keyword + _u('!i8,!otk`8') + type
      const res = await httpFetch(url, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } })
      const d = res.body
      if (d?.data?.music?.startsWith?.('http')) return d.data.music
      if (d?.playUrl?.startsWith?.('http')) return d.playUrl
      if (d?.url?.startsWith?.('http')) return d.url
      if (d?.data?.url?.startsWith?.('http')) return d.data.url
      throw new Error('HelloWorld QQ: 无有效链接')
    },
  },
  {
    name: 'vkeys',
    fetch: async (songmid, quality) => {
      const qualityMap = { '128k': '8', '320k': '9', flac: '10', flac24bit: '16', hires: '14', atmos: '13', atmos_plus: '12', master: '11' }
      const q = qualityMap[quality]
      if (!q) throw new Error('vkeys 不支持的音质')
      const res = await httpFetch(_u('cookn5**\\kd)qf`tn)^i*q-*hpnd^*o`i^`io*b`opmg:hd_8') + songmid + '&quality=' + q, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } })
      const d = res.body
      if (d?.data?.url) return d.data.url
      if (d?.url) return d.url
      throw new Error('vkeys: 无数据')
    },
  },
  {
    name: '317ak',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '5', '320k': '6', flac: '8', flac24bit: '7', hires: '9', atmos: '10', atmos_plus: '10', master: '10' }
      const br = brMap[quality] || '5'
      const res = await httpFetch(_u('cookn5**\\kd).,2\\f)^i*\\kd*tditp`*lltditp`:^f`t8UF21LE>DC0KKD>EJJSPC!d8') + songmid + '&br=' + br + '&type=json&lrc=1', { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } })
      const url = extractUrl(res.body, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('317ak: 无数据')
    },
  },
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(_u('cookn5**hpnd^)isdisu)^jh*fbll*os)kck:d_8') + songmid + '&level=' + quality + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d
      if (d?.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },
  {
    name: 'FishAPI',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }
      const br = brMap[quality]
      if (!br) throw new Error('FishAPI 不支持的音质')
      const result = await fishPost({ types: 'url', id: songmid, source: 'qq', br }, encodeURIComponent(songmid))
      const url = result && result.url ? cleanUrl(String(result.url)) : ''
      if (url.startsWith('http')) return url
      throw new Error('FishAPI: 无数据')
    },
  },
  { name: 'ygking QQ', fetch: getYgkingTx },
  { name: 'FFAPI', fetch: getFFAPI },
]

// ==================== 网易云后端池 ====================
const WY_BACKENDS = [
  {
    name: '网易云官方',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const targetUrl = _u('cookn5**dio`ma\\^`.)hpnd^),1.)^jh*`\\kd*njib*`ic\\i^`*kg\\t`m*pmg*q,')
      const eapiUrl = '/api/song/enhance/player/url/v1'
      const payload = { ids: '[' + String(songmid) + ']', level, encodeType: 'flac' }
      if (level === 'sky') payload.immerseType = 'c51'
      const encrypted = wyEapi(eapiUrl, payload)
      let cookieValue = 'os=pc; appver=2.10.2.200154; osver=; deviceId=pyncm!'
      if (HAS_WY_COOKIE) cookieValue = WY_COOKIE + '; ' + cookieValue
      const res = await httpFetch(targetUrl, {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154',
          Referer: _u('cookn5**hpnd^),1.)^jh*'),
          Cookie: cookieValue,
        },
        body: 'params=' + encrypted.params,
      })
      const d = res.body
      if (d?.data?.[0]?.url && !d.data[0].freeTrialInfo) return d.data[0].url
      if (d?.data?.[0]?.freeTrialInfo) throw new Error('VIP歌曲仅试听（配置Cookie后可用完整版）')
      if (d?.code && d.code !== 200) throw new Error('网易云官方: code ' + d.code + ' ' + (d.message || ''))
      throw new Error('网易云官方: 无数据')
    },
  },
  {
    name: 'ikun网易云',
    fetch: async (songmid, quality, musicInfo) => {
      const songId = musicInfo?.hash ?? songmid
      const res = await httpFetch(_u('cookn5**^)rrrr`])ojk*hpnd^*pmg'), {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'lx-music-request/2.9.0', 'X-Api-Key': '' },
        body: JSON.stringify({ source: 'wy', musicId: songId, quality }),
        follow_max: 5,
      })
      const d = res.body
      if (!d || isNaN(Number(d.code))) throw new Error('ikun网易云: 未知错误')
      if (d.code === 200 && d.url) return d.url
      if (d.code === 403) throw new Error('ikun网易云: 鉴权失败')
      if (d.code === 429) throw new Error('ikun网易云: 请求过速')
      throw new Error('ikun网易云: ' + (d.message || '获取URL失败'))
    },
  },
  {
    name: '笒鬼鬼',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch(_u('cookn5**\\kd)^`ibpdbpd)^i*\\kd*i`o`\\n`*hpnd^Zq,)kck:d_8') + songmid + '&type=json&level=' + level, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } })
      const d = res.body
      if (d?.data?.url) return d.data.url
      if (d?.url) return d.url
      throw new Error('笒鬼鬼: 无数据')
    },
  },
  {
    name: '星海主后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\kd*:njpm^`8i`o`\\n`!njibhd_8') + songmid + '&quality=' + quality, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(_u('cook5**hpnd^)isdisu)^jh*rt)kck:d_8') + songmid + '&level=' + quality + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d
      if (d?.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },
  {
    name: 'FishAPI',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }
      const br = brMap[quality]
      if (!br) throw new Error('FishAPI 不支持的音质')
      const result = await fishPost({ types: 'url', id: songmid, source: 'netease', br }, encodeURIComponent(songmid))
      const url = result && result.url ? cleanUrl(String(result.url)) : ''
      if (url.startsWith('http')) return url
      throw new Error('FishAPI: 无数据')
    },
  },
  {
    name: 'HYWmusic WY',
    fetch: async (songmid, quality, musicInfo) => {
      return await getHYWMusicUrl('wy', songmid, quality, musicInfo)
    },
  },
  { name: '残像 WY', fetch: (songmid, quality) => getCanxiang(songmid, quality, { songId: songmid, songName: '', singer: '' }) },
  { name: 'FFAPI', fetch: getFFAPI },
]

// ==================== 酷我后端池 ====================
const KW_BACKENDS = [
  {
    name: '酷我流媒体',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KW_STREAM_LEVEL_MAP[quality] || 'master'
      const songIdTmp = musicInfo?.songmid || musicInfo?.id || musicInfo?.hash || musicInfo?.songId || musicInfo?.musicId || songmid
      if (!songIdTmp) throw new Error('酷我流媒体: 找不到歌曲ID')
      const songId = String(songIdTmp).trim()
      return _u('cook5**,20)-2),11)-.1534-3*frnom`\\h:d_8') + encodeURIComponent(songId) + '&level=' + level + '&stream=1'
    },
  },
  {
    name: '星海主后端',
    fetch: async (songmid, quality, musicInfo) => {
      const name = musicInfo?.name || '', singer = musicInfo?.singer || '', interval = musicInfo?.interval || '', albumName = musicInfo?.albumName || musicInfo?.album || ''
      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\kd*:njpm^`8fr!i\\h`8') + encodeURIComponent(name) + '&singer=' + encodeURIComponent(singer) + '&songmid=' + encodeURIComponent(songmid) + '&interval=' + encodeURIComponent(interval) + '&albumName=' + encodeURIComponent(albumName) + '&quality=' + quality, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: 'HelloWorld KW 主API',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.rid || musicInfo?.id || songmid
      if (!hash) throw new Error('HelloWorld KW 主API: 找不到歌曲ID')
      const levelMap = { atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master' }
      const level = levelMap[quality]
      if (!level) throw new Error('HelloWorld KW 主API: 不支持音质')
      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: { source: 'kw', rid: hash, level: level },
      })
      const d = res.body
      if (d?.data?.url) return d.data.url
      throw new Error('HelloWorld KW 主API: 无数据')
    },
  },
  {
    name: 'HelloWorld KW 备用API',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.rid || musicInfo?.id || songmid
      if (!hash) throw new Error('HelloWorld KW 备用API: 找不到歌曲ID')
      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'hires' }
      const q = qMap[quality]
      if (!q) throw new Error('HelloWorld KW 备用API: 不支持音质')
      const res = await httpFetch('https://c.wwwweb.top/music/url', {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'lx-music-desktop/2.10.1',
          'X-Api-Key': '',
        },
        body: { source: 'kw', musicId: hash, quality: q },
        follow_max: 5,
      })
      const d = res.body
      if (!d || isNaN(Number(d.code))) throw new Error('HelloWorld KW 备用API: 未知错误')
      if (d.code === 200 && d.url) return d.url
      if (d.code === 403) throw new Error('HelloWorld KW 备用API: 鉴权失败')
      if (d.code === 429) throw new Error('HelloWorld KW 备用API: 请求过速')
      throw new Error('HelloWorld KW 备用API: ' + (d.message || '获取URL失败'))
    },
  },
  {
    name: '酷我官方',
    fetch: async (songmid, quality, musicInfo) => {
      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }
      const br = brMap[quality]
      if (!br) throw new Error('酷我官方 不支持的音质')
      let rid = musicInfo?.rid || ''
      if (!rid && musicInfo?.musicrid) rid = String(musicInfo.musicrid).replace(/^MUSIC_/, '')
      if (!rid) rid = songmid
      const res = await httpFetch(_u('cookn5**hj]d)fprj)^i*hj]d)n:a8r`]!md_8') + rid + '&br=' + br + '&source=jiakong&type=convert_url_with_sign&surl=1', { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.114 Mobile Safari/537.36' } })
      const d = res.body
      if (d?.code === 200 && d?.data?.surl) return d.data.surl
      if (d?.code === 200 && d?.data?.url) return d.data.url
      throw new Error('酷我官方: 无数据')
    },
  },
  {
    name: '酷我手机版',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }
      const br = brMap[quality]
      if (!br) throw new Error('酷我手机版 不支持的音质')
      const res = await httpFetch(_u('cookn5**ihj]d)fprj)^i*hj]d)n:a8r`]!pn`m8+!njpm^`8frkg\\t`mc_Z\\mZ/).)+)3Zod\\i]\\jZO,<Zldmpd)\\kf!otk`8^jiq`moZpmgZrdocZndbi!md_8') + songmid + '&br=' + br, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' } })
      const d = res.body
      if (d?.code === 200 && d?.data?.url) return d.data.url
      if (d?.code === 200 && d?.data?.surl) return d.data.surl
      throw new Error('酷我手机版: 无数据')
    },
  },
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch(_u('cookn5**hpnd^)isdisu)^jh*fbll*fr)kck:d_8') + songmid + '&level=' + level + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d
      if (d?.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },
  {
    name: 'HYWmusic KW',
    fetch: async (songmid, quality, musicInfo) => {
      return await getHYWMusicUrl('kw', songmid, quality, musicInfo)
    },
  },
  { name: 'yunmge酷我', fetch: getYunmgeKw },
  { name: '星海酷我', fetch: getXinghaiKw },
  { name: 'FFAPI', fetch: getFFAPI },
]

// ==================== 酷狗后端池 ====================
const KG_BACKENDS = [
  {
    name: '海堂KG',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!hash) throw new Error('海堂KG: 找不到歌曲ID')
      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', hires: 'hires', atmos: 'atmos', master: 'clear' }
      const level = levelMap[quality]
      if (!level) throw new Error('海堂KG: 不支持音质')
      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: { source: 'kg', rid: hash, level: level },
      })
      const d = res.body
      if (d?.data?.url) return d.data.url
      throw new Error('海堂KG: 无数据')
    },
  },
  {
    name: 'HYWmusic KG',
    fetch: async (songmid, quality, musicInfo) => {
      return await getHYWMusicUrl('kg', songmid, quality, musicInfo)
    },
  },
  {
    name: '白姬KG',
    fetch: async (songmid, quality, musicInfo) => {
      const id = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!id) throw new Error('白姬KG: 找不到歌曲ID')
      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac' }
      const q = qMap[quality]
      if (!q) throw new Error('白姬KG: 不支持音质')
      const url = 'https://103.79.184.97/api/music/url?source=kg&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG'
        .replace('{id}', encodeURIComponent(id))
        .replace('{quality}', encodeURIComponent(q))
      const res = await httpFetch(url, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d && d.url) return d.url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('白姬KG: 无数据')
    },
  },
  {
    name: '星海KG',
    fetch: async (songmid, quality, musicInfo) => {
      const id = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!id) throw new Error('星海KG: 找不到歌曲ID')
      const qMap = { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires', atmos: 'atmos', master: 'master' }
      const q = qMap[quality]
      if (!q) throw new Error('星海KG: 不支持音质')
      const url = 'https://yy.zddyr.top/lx/api/?source=kg&quality={quality}&mainHash={id}'
        .replace('{id}', encodeURIComponent(id))
        .replace('{quality}', encodeURIComponent(q))
      const res = await httpFetch(url, { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.url) return d.url
      throw new Error('星海KG: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: '星海主后端',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || (musicInfo?._types?.[quality]?.hash) || songmid
      const albumId = musicInfo?.albumId || ''
      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\kd*:njpm^`8fb!lp\\gdot8') + quality + '&songmid=' + (musicInfo?.songmid || songmid) + '&albumId=' + albumId + '&mainHash=' + hash + '&hash=' + hash, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: '长青海棠',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const hash = musicInfo?.hash || musicInfo?.songmid || songmid
      const res = await httpFetch(_u('cookn5**hpnd^n`mq`m)c\\do\\ibr)^^*q,*hpnd^*m`njgq`(pmg'), { method: 'POST', timeout: 10000, headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' }, body: JSON.stringify({ source: 'kg', rid: hash, level }) })
      const d = res.body
      if (d?.code === 0 && d?.data?.url) return d.data.url
      throw new Error('长青海棠: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: '酷狗官方',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || songmid
      const albumId = musicInfo?.albumId || ''
      const res = await httpFetch(_u('cookn5**rrr\\kd)fpbjp)^jh*tt*di_`s)kck:m8kg\\t*b`o_\\o\\!c\\nc8') + hash + '&platid=4&album_id=' + albumId + '&mid=00000000000000000000000000000000', { method: 'GET', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0', Referer: _u('cookn5**rrr)fpbjp)^jh*') } })
      const d = res.body
      if (d?.status === 1 && d?.data?.play_backup_url) return d.data.play_backup_url
      if (d?.status === 1 && d?.data?.play_url) return d.data.play_url
      throw new Error('酷狗官方: 无数据')
    },
  },
  {
    name: '念心KG',
    fetch: async (songmid, quality) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch(_u('cookn5**hpnd^)isdisu)^jh*fbll*fb)kck:d_8') + songmid + '&level=' + level + '&type=mp3', { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.code === 200 && d.url) return d.url
      if (typeof d === 'string' && (d.startsWith(_u('cook5**')) || d.startsWith(_u('cookn5**')))) return d
      throw new Error('念心KG: 无数据')
    },
  },
  { name: '星海酷狗', fetch: getXinghaiKg },
  { name: '念心酷狗', fetch: getNianxinKg },
  { name: 'FFAPI', fetch: getFFAPI },
]

// ==================== 咪咕后端池 ====================
const MG_BACKENDS = [
  {
    name: '云记咪咕(海堂)',
    fetch: async (songmid, quality, musicInfo) => {
      const rid = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
      if (!rid) throw new Error('云记咪咕: 缺少歌曲ID')
      const rawUrl = await htsResolveUrl('mg', rid, 'standard')
      return await resolveMiguUrl(rawUrl, quality)
    },
  },
  {
    name: '星海主后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(_u('cookn5**tt)u__tm)ojk*gs*\\kd*:njpm^`8hdbp!njibhd_8') + songmid + '&quality=' + quality, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const d = res.body
      if (d?.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },
  {
    name: 'Migu直接源',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch(_u('cookn5**hpnd^)hdbp)^i*q.*\\kd*hpnd^*\\p_djKg\\t`m*b`oKg\\tDiaj:^jktmdbcoD_8') + encodeURIComponent(String(songmid)) + '&level=' + level, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Referer: _u('cookn5**hpnd^)hdbp)^i*') } })
      const d = res.body
      if (d?.data?.playUrl) return d.data.playUrl
      if (d?.url) return d.url
      if (d?.playUrl) return d.playUrl
      throw new Error('Migu直接源: 无数据')
    },
  },
  {
    name: 'Migu API',
    fetch: async (songmid, quality) => {
      const levelMap = { '128k': 'PQ', '320k': 'HQ', flac: 'SQ', flac24bit: 'ZQ' }
      const level = levelMap[quality] || 'HQ'
      const res = await httpFetch(_u('cookn5**\\kk)^)ia)hdbp)^i*HDBPH-)+*nom\\o`bt*gdno`i(pmg*q-)-:^jktmdbcoD_8') + encodeURIComponent(String(songmid)) + '&quality=' + level, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36', Referer: _u('cookn5**\\kk)^)ia)hdbp)^i*') } })
      const d = res.body
      if (d?.data?.url) return d.data.url
      if (d?.url) return d.url
      if (d?.data?.playUrl) return d.data.playUrl
      throw new Error('Migu API: 无数据')
    },
  },
  {
    name: 'HYWmusic MG',
    fetch: async (songmid, quality, musicInfo) => {
      return await getHYWMusicUrl('mg', songmid, quality, musicInfo)
    },
  },
  { name: '星海咪咕', fetch: getXinghaiMg },
  { name: 'FFAPI', fetch: getFFAPI },
]

// ==================== 汽水音乐(qs) 后端接口列表 ====================
const createXinghaiQsBackend = (name, host) => ({
  name: name,
  fetch: async (songmid, quality, musicInfo) => {
    const id = String(musicInfo?.songmid || musicInfo?.id || songmid || '')
    if (!id) throw new Error(name + ': 缺少歌曲ID')
    const params = {
      source: 'qs',
      name: musicInfo?.name || '',
      singer: musicInfo?.singer || '',
      songmid: id,
      interval: musicInfo?.interval || '',
      albumName: musicInfo?.albumName || musicInfo?.album || '',
      quality: quality || '',
    }
    const query = Object.keys(params)
      .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))
      .join('&')
    const res = await httpFetch('https://' + host + '/lx/api/?' + query, {
      method: 'GET', timeout: 10000,
      headers: { 'User-Agent': 'Mozilla/5.0', 'X-Client': 'XingHaiMusicSource' },
    })
    const d = res.body
    if (!d || Number(d.code) !== 200) {
      throw new Error(name + ': ' + ((d && d.msg) || '接口无数据'))
    }
    const data = d.data || {}
    let streamUrl = data.url || ''
    if (streamUrl && data.key && !/[?&]key=/.test(streamUrl)) {
      streamUrl += (streamUrl.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(data.key)
    }
    if (!streamUrl) streamUrl = data.source_url || ''
    if (!streamUrl) throw new Error(name + ': 未返回流媒体链接')
    return streamUrl
  },
})

const QS_BACKENDS = [
  createXinghaiQsBackend('星海汽水主线路', 'yy.zddyr.top'),
  createXinghaiQsBackend('星海汽水备用线路', 'zrcdy.dpdns.org'),
]

// ==================== URL 缓存 + 限流 ====================

const URL_CACHE = new Map()
const INFLIGHT = new Map()
const requestTimeList = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const acquireRateSlot = async () => {
  const deadline = Date.now() + RATE_LIMIT_MAX_WAIT
  for (;;) {
    const now = Date.now()
    while (requestTimeList.length > 0 && now - requestTimeList[0] >= RATE_LIMIT_WINDOW) {
      requestTimeList.shift()
    }
    if (requestTimeList.length < RATE_LIMIT_MAX) {
      requestTimeList.push(now)
      return
    }
    const wait = RATE_LIMIT_WINDOW - (now - requestTimeList[0]) + 10
    if (Date.now() + wait > deadline) {
      throw new Error('请求过于频繁，限制' + RATE_LIMIT_MAX + '次/' + (RATE_LIMIT_WINDOW / 1000) + '秒，请稍后重试')
    }
    DEBUGLog('[限流] 窗口已满，等待', wait, 'ms')
    await sleep(wait)
  }
}

const pruneCache = () => {
  const now = Date.now()
  for (const [key, val] of URL_CACHE) {
    if (val.expire <= now) URL_CACHE.delete(key)
  }
  while (URL_CACHE.size > CACHE_MAX_ENTRIES) {
    const oldest = URL_CACHE.keys().next()
    if (oldest.done) break
    URL_CACHE.delete(oldest.value)
  }
}

const withUrlCache = async (cacheKey, loader) => {
  const now = Date.now()
  const cached = URL_CACHE.get(cacheKey)
  if (cached) {
    if (cached.expire > now) return cached.url
    URL_CACHE.delete(cacheKey)
  }
  const pending = INFLIGHT.get(cacheKey)
  if (pending) return pending
  const task = (async () => {
    await acquireRateSlot()
    const url = await loader()
    URL_CACHE.set(cacheKey, { url: url, expire: Date.now() + CACHE_TTL })
    if (URL_CACHE.size > CACHE_MAX_ENTRIES) pruneCache()
    return url
  })()
  INFLIGHT.set(cacheKey, task)
  try { return await task }
  finally { INFLIGHT.delete(cacheKey) }
}

// ==================== 后端池与选择 ====================

const BACKEND_POOLS = { tx: TX_BACKENDS, wy: WY_BACKENDS, kw: KW_BACKENDS, kg: KG_BACKENDS, mg: MG_BACKENDS, qs: QS_BACKENDS }
const KW_HIGH_QUALITY = ['atmos', 'atmos_plus', 'master']
const KW_STREAM_BACKEND = '酷我流媒体'

const isHttpUrl = (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://'))

const pickBackends = (source, quality, backends) => {
  if (source !== 'kw') return backends
  if (KW_HIGH_QUALITY.includes(quality)) return backends.filter((b) => b.name === KW_STREAM_BACKEND)
  return backends.filter((b) => b.name !== KW_STREAM_BACKEND)
}

const resolveFromBackends = async (backends, songId, quality, musicInfo) => {
  if (!backends.length) throw new Error('无可用后端')
  const errors = []
  const head = backends.slice(0, 3)
  const tail = backends.slice(3)

  if (head.length) {
    try {
      return await Promise.any(head.map(async (backend) => {
        try {
          const url = await backend.fetch(songId, quality, musicInfo)
          if (isHttpUrl(url)) return url
          throw new Error('返回无效URL')
        } catch (e) {
          throw new Error(backend.name + ': ' + e.message)
        }
      }))
    } catch (err) {
      if (err && err.errors) err.errors.forEach((e) => errors.push(e.message))
      else errors.push(err.message)
    }
  }

  for (const backend of tail) {
    try {
      const url = await backend.fetch(songId, quality, musicInfo)
      if (isHttpUrl(url)) return url
      errors.push(backend.name + ': 返回无效URL')
    } catch (e) {
      errors.push(backend.name + ': ' + e.message)
    }
  }

  throw new Error('所有后端均失败（共 ' + backends.length + ' 个）\n' + errors.join('\n'))
}

// ==================== 获取音乐URL ====================

const handleGetMusicUrl = async (source, musicInfo, quality) => {
  const songId = musicInfo?.hash ?? musicInfo?.songmid ?? musicInfo?.id
  if (!songId) throw new Error('无法获取歌曲ID')

  const pool = BACKEND_POOLS[source]
  if (!pool) throw new Error('未知音源: ' + source)

  const supported = MUSIC_QUALITY[source] || ['128k']
  const targetQuality = supported.includes(quality) ? quality : (supported[supported.length - 1] || '128k')

  const cacheKey = source + '-' + songId + '-' + targetQuality
  return withUrlCache(cacheKey, () =>
    resolveFromBackends(pickBackends(source, targetQuality, pool), String(songId), targetQuality, musicInfo)
  )
}

// ==================== 注册请求事件 ====================

on(EVENT_NAMES.request, ({ action, source, info }) => {
  switch (action) {
    case 'musicUrl':
      return handleGetMusicUrl(source, info.musicInfo, info.type)
    default:
      return Promise.reject('action not support: ' + action)
  }
})

// ==================== 初始化音源 ====================

const SOURCE_NAMES = { tx: 'QQ音乐', wy: '网易云音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐', qs: '汽水音乐' }
const musicSources = {}
MUSIC_SOURCE.forEach((item) => {
  musicSources[item] = {
    name: SOURCE_NAMES[item] || item,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: MUSIC_QUALITY[item],
  }
})

send(EVENT_NAMES.inited, { status: true, openDevTools: false, sources: musicSources })

console.log('[星澜] v4.0.2 聚合音源已加载完成')
console.log('[星澜] 平台: ' + MUSIC_SOURCE.join(', '))
console.log('[星澜] QQ 主线路: 落月（api.vkeys.cn）；备用: 云记 / HYWmusic / baimusic / 官方 / 星海 / vkeys 等')
console.log('[星澜] 后端数 QQ:' + TX_BACKENDS.length + ' 网易:' + WY_BACKENDS.length + ' 酷我:' + KW_BACKENDS.length + ' 酷狗:' + KG_BACKENDS.length + ' 咪咕:' + MG_BACKENDS.length + ' 汽水:' + QS_BACKENDS.length)
console.log('[星澜] QQ Cookie: ' + (HAS_TX_COOKIE ? '已配置' : '未配置') + ' | 网易 Cookie: ' + (HAS_WY_COOKIE ? '已配置' : '未配置'))
console.log('[星澜] 缓存 ' + (CACHE_TTL / 60000) + ' 分钟 | 限流 ' + RATE_LIMIT_MAX + ' 次/' + (RATE_LIMIT_WINDOW / 1000) + ' 秒')
;
    }
  },
  {
    id: "juhe",
    meta: {"name":"聚合API接口 (CF)","description":"v3","version":"3","author":"lerd","homepage":"","rawScript":"/*!\n * @name 聚合API接口 (CF)\n * @description v3\n * @version 3\n * @author lerd\n */\nlet{stringify:t,parse:a}=JSON;let x=(r)=>{throw new Error(r)};let{EVENT_NAMES:n,request:b,on,send:y,version:v}=globalThis.lx;let A='https://api.music.lerd.dpdns.org';let h=(u,o={method:'GET'})=>new Promise((s,j)=>{b(u,o,(e,r)=>{if(e)return j(e);s(r)})});h(A+'/init.conf').then(r=>{if(r.body.code!==200)x(\"脚本初始化失败\");let U=r.body.data;if(U.update.version>v)y(n.updateAlert,U.update);y(n.inited,U.init);}).catch(e=>x(e));on(n.request,async({action,source,info})=>{let r=await h(`${A}/${source}`,{method:'POST',body:t(info),headers:{'Content-Type':'application/json'}});let B=r.body;if(B.code===200)return B.data.url;else if(B.code===303){let S=a(t(B.data));let D=S.request;let F=S.response;try{let z=await h(encodeURI(D.url),D.options);if(F.check.key.reduce((a,c)=>a&&a[c],z)==F.check.value){let u=F.url.reduce((a,c)=>a&&a[c],z);if(u.startsWith(\"http\"))return u;}}catch(e){x(e)}}else x(B.msg);});"},
    run: function(lx, globalThis, window, self, console) {
;
/*!
 * @name 聚合API接口 (CF)
 * @description v3
 * @version 3
 * @author lerd
 */
let{stringify:t,parse:a}=JSON;let x=(r)=>{throw new Error(r)};let{EVENT_NAMES:n,request:b,on,send:y,version:v}=globalThis.lx;let A='https://api.music.lerd.dpdns.org';let h=(u,o={method:'GET'})=>new Promise((s,j)=>{b(u,o,(e,r)=>{if(e)return j(e);s(r)})});h(A+'/init.conf').then(r=>{if(r.body.code!==200)x("脚本初始化失败");let U=r.body.data;if(U.update.version>v)y(n.updateAlert,U.update);y(n.inited,U.init);}).catch(e=>x(e));on(n.request,async({action,source,info})=>{let r=await h(`${A}/${source}`,{method:'POST',body:t(info),headers:{'Content-Type':'application/json'}});let B=r.body;if(B.code===200)return B.data.url;else if(B.code===303){let S=a(t(B.data));let D=S.request;let F=S.response;try{let z=await h(encodeURI(D.url),D.options);if(F.check.key.reduce((a,c)=>a&&a[c],z)==F.check.value){let u=F.url.reduce((a,c)=>a&&a[c],z);if(u.startsWith("http"))return u;}}catch(e){x(e)}}else x(B.msg);});
;
    }
  },
  {
    id: "jiexiang",
    meta: {"name":"杰翔聚合音源","description":"全平台支持flac，wy，qq，kw，kg支持母带","version":"2.3.0","author":"https://qm.qq.com/cgi-bin/qm/qr?k=dEBGYbmu1lIRp7bAgHFim0W1uDsYl9v5&jump_from=webapi&authKey=fmTG96MhfqDQ5KARA/OvnuWAigCAloClvYhtSiEQd0jQneXmGons54BwlAh1+bUi","homepage":"https://github.com/haonanren118/jiexiang-Music-Source","rawScript":"/*!\n * @name 杰翔聚合音源\n * @description 全平台支持flac，wy，qq，kw，kg支持母带\n * @version 2.3.0\n * @author https://qm.qq.com/cgi-bin/qm/qr?k=dEBGYbmu1lIRp7bAgHFim0W1uDsYl9v5&jump_from=webapi&authKey=fmTG96MhfqDQ5KARA/OvnuWAigCAloClvYhtSiEQd0jQneXmGons54BwlAh1+bUi\n * @homepage https://github.com/haonanren118/jiexiang-Music-Source\n * @license MIT\n * @update 2026-09-13\n * @changelog\n    1.修复wy音源\n    2.新增QQ越权\n */\n\n\nconst { EVENT_NAMES, request, on, send, utils, env, version, currentScriptInfo } = globalThis.lx\n\n// ==================== 解析头部注解 ====================\n\nconst currentScript = currentScriptInfo\n  ? currentScriptInfo.rawScript\n  : (typeof document !== 'undefined' ? document.currentScript?.textContent || '' : '')\n\nconst parseHeader = (str) => {\n  const comment = /^\\/\\*!(?:.|\\n)+?\\*\\//.exec(str)?.[0]\n  if (!comment) return {}\n  const result = {}\n  const pairs = [\n    { key: 'tx_cookie', regex: /\\*\\s*@tx_cookie\\s+(.+)/ },\n    { key: 'wy_cookie', regex: /\\*\\s*@wy_cookie\\s+(.+)/ },\n  ]\n  for (const { key, regex } of pairs) {\n    const match = regex.exec(comment)\n    const val = match?.[1]?.trim()\n    result[key] = (!val || val === 'null') ? '' : val\n  }\n  return result\n}\n\nconst config = parseHeader(currentScript)\nconst TX_COOKIE = config.tx_cookie\nconst WY_COOKIE = config.wy_cookie\nconst HAS_TX_COOKIE = !!TX_COOKIE\nconst HAS_WY_COOKIE = !!WY_COOKIE\n\n// ==================== 音质列表（参照ikun音源格式） ====================\n\nconst MUSIC_QUALITY = JSON.parse(HAS_TX_COOKIE && HAS_WY_COOKIE\n  ? '{\"tx\":[\"128k\",\"320k\",\"flac\",\"flac24bit\",\"hires\",\"atmos\",\"atmos_plus\",\"master\"],\"wy\":[\"128k\",\"320k\",\"flac\",\"flac24bit\",\"hires\",\"atmos\",\"master\"],\"kw\":[\"128k\",\"192k\",\"320k\",\"flac\",\"flac24bit\"],\"kg\":[\"128k\",\"320k\",\"flac\",\"hires\",\"atmos\",\"master\"],\"mg\":[\"128k\",\"320k\",\"flac\"]}'\n  : HAS_TX_COOKIE\n    ? '{\"tx\":[\"128k\",\"320k\",\"flac\",\"flac24bit\",\"hires\",\"atmos\",\"atmos_plus\",\"master\"],\"wy\":[\"128k\",\"320k\",\"flac\"],\"kw\":[\"128k\",\"192k\",\"320k\",\"flac\",\"flac24bit\"],\"kg\":[\"128k\",\"320k\",\"flac\",\"hires\",\"atmos\",\"master\"],\"mg\":[\"128k\",\"320k\",\"flac\"]}'\n    : HAS_WY_COOKIE\n      ? '{\"tx\":[\"128k\",\"320k\",\"flac\"],\"wy\":[\"128k\",\"320k\",\"flac\",\"flac24bit\",\"hires\",\"atmos\",\"master\"],\"kw\":[\"128k\",\"192k\",\"320k\",\"flac\",\"flac24bit\"],\"kg\":[\"128k\",\"320k\",\"flac\",\"hires\",\"atmos\",\"master\"],\"mg\":[\"128k\",\"320k\",\"flac\"]}'\n      : '{\"tx\":[\"128k\",\"320k\",\"flac\"],\"wy\":[\"128k\",\"320k\",\"flac\"],\"kw\":[\"128k\",\"192k\",\"320k\",\"flac\",\"flac24bit\"],\"kg\":[\"128k\",\"320k\",\"flac\",\"hires\",\"atmos\",\"master\"],\"mg\":[\"128k\",\"320k\",\"flac\"]}'\n)\n\nconst MUSIC_SOURCE = Object.keys(MUSIC_QUALITY)\n\n// ==================== 工具函数 ====================\n\nconst httpFetch = (url, options = { method: 'GET' }) => new Promise((resolve, reject) => {\n  request(url, options, (err, resp) => {\n    if (err) return reject(err)\n    let body = resp.body\n    if (typeof body === 'string') {\n      const trimmed = body.trim()\n      if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('\"')) {\n        try { body = JSON.parse(trimmed) } catch (e) {}\n      }\n    }\n    resolve({ body, statusCode: resp.statusCode, headers: resp.headers || {} })\n  })\n})\n\nconst md5 = (str) => utils.crypto.md5(str)\n\nconst randomGuid = () => {\n  const hex = '0123456789abcdef'\n  let guid = ''\n  for (let i = 0; i < 32; i++) guid += hex[Math.floor(Math.random() * 16)]\n  return guid\n}\n\nconst aesEncrypt = (data, key, iv, mode) => {\n  if (!version) mode = mode.split('-').pop()\n  return utils.crypto.aesEncrypt(data, mode, key, iv)\n}\n\nconst buf2hex = (buffer) => {\n  return version\n    ? utils.buffer.bufToString(buffer, 'hex')\n    : [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, '0')).join('')\n}\n\nconst wyEapi = (url, object) => {\n  const eapiKey = 'e82ckenh8dichen8'\n  const text = typeof object === 'object' ? JSON.stringify(object) : object\n  const digest = md5('nobody' + url + 'use' + text + 'md5forencrypt')\n  const data = url + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest\n  return { params: buf2hex(aesEncrypt(data, eapiKey, '', 'aes-128-ecb')).toUpperCase() }\n}\n\nconst objToForm = (obj) => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k])).join('&')\n\nconst extractUrl = (obj, paths) => {\n  for (const path of paths) {\n    let val = obj\n    for (const key of path) {\n      if (val == null) { val = undefined; break }\n      val = val[key]\n    }\n    if (Array.isArray(val)) val = val[0]\n    if (typeof val === 'string' && (val.startsWith('http://') || val.startsWith('https://'))) return val\n    if (typeof val === 'string' && val.startsWith('//')) return 'https:' + val\n  }\n  return ''\n}\n\nconst cleanUrl = (url) => {\n  if (!url) return ''\n  const s = String(url).replace(/\\\\?u0026/gi, '&').replace(/\\\\&/g, '&').replace(/\\$/g, '&')\n  const idx = s.indexOf('?')\n  return idx > 0 ? s.substring(0, idx) : s\n}\n\n// ==================== 通用音质转Level工具 ====================\n\nconst qualityToLevel = (quality) => {\n  const map = {\n    '128k': 'standard',\n    '192k': 'standard',\n    '320k': 'exhigh',\n    'flac': 'lossless',\n    'flac24bit': 'lossless',\n    'hires': 'lossless',\n    'atmos': 'lossless',\n    'atmos_plus': 'lossless',\n    'master': 'lossless',\n  }\n  return map[quality] || 'standard'\n}\n\n// ==================== SHA256 工具（用于 Hello World API 签名） ====================\n\nconst sha256 = (function() {\n  var HEX_CHARS = '0123456789abcdef'.split('');\n  function Sha256() {\n    this.blocks = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];\n    this.h0 = 0x6a09e667;\n    this.h1 = 0xbb67ae85;\n    this.h2 = 0x3c6ef372;\n    this.h3 = 0xa54ff53a;\n    this.h4 = 0x510e527f;\n    this.h5 = 0x9b05688c;\n    this.h6 = 0x1f83d9ab;\n    this.h7 = 0x5be0cd19;\n    this.block = this.start = this.bytes = this.hBytes = 0;\n    this.finalized = this.hashed = false;\n    this.first = true;\n  }\n  Sha256.prototype.update = function(message) {\n    if (this.finalized) return;\n    var notString = typeof message !== 'string';\n    var blocks = this.blocks;\n    for (var i = 0; i < message.length; i++) {\n      if (this.hashed) {\n        this.hashed = false;\n        blocks[0] = this.block;\n        blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;\n      }\n      var code = notString ? message[i] : message.charCodeAt(i);\n      blocks[this.start >> 2] |= code << (24 - (this.start % 4) * 8);\n      this.start++;\n      if (this.start === 64) {\n        this.block = blocks[16];\n        this.start = 0;\n        this.hash();\n        this.hashed = true;\n      }\n    }\n    this.bytes += message.length;\n    if (this.bytes > 4294967295) {\n      this.hBytes += this.bytes / 4294967296 << 0;\n      this.bytes = this.bytes % 4294967296;\n    }\n    return this;\n  };\n  Sha256.prototype.finalize = function() {\n    if (this.finalized) return;\n    this.finalized = true;\n    var blocks = this.blocks;\n    var i = this.start;\n    blocks[16] = this.block;\n    blocks[i >> 2] |= 0x80 << (24 - (i % 4) * 8);\n    this.block = blocks[16];\n    if (i >= 56) {\n      if (!this.hashed) this.hash();\n      blocks[0] = this.block;\n      blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;\n    }\n    blocks[14] = this.hBytes << 3 | this.bytes >>> 29;\n    blocks[15] = this.bytes << 3;\n    this.hash();\n  };\n  Sha256.prototype.hash = function() {\n    var K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];\n    var a = this.h0, b = this.h1, c = this.h2, d = this.h3, e = this.h4, f = this.h5, g = this.h6, h = this.h7, blocks = this.blocks;\n    for (var j = 0; j < 64; j++) {\n      if (j >= 16) {\n        var w0 = blocks[j - 15];\n        var w1 = blocks[j - 2];\n        var s0 = ((w0 >>> 7) | (w0 << 25)) ^ ((w0 >>> 18) | (w0 << 14)) ^ (w0 >>> 3);\n        var s1 = ((w1 >>> 17) | (w1 << 15)) ^ ((w1 >>> 19) | (w1 << 13)) ^ (w1 >>> 10);\n        blocks[j] = blocks[j - 16] + s0 + blocks[j - 7] + s1;\n      }\n      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));\n      var ch = (e & f) ^ ((~e) & g);\n      var temp1 = h + S1 + ch + K[j] + (blocks[j] >>> 0);\n      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));\n      var maj = (a & b) ^ (a & c) ^ (b & c);\n      var temp2 = S0 + maj;\n      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;\n    }\n    this.h0 = (this.h0 + a) >>> 0;\n    this.h1 = (this.h1 + b) >>> 0;\n    this.h2 = (this.h2 + c) >>> 0;\n    this.h3 = (this.h3 + d) >>> 0;\n    this.h4 = (this.h4 + e) >>> 0;\n    this.h5 = (this.h5 + f) >>> 0;\n    this.h6 = (this.h6 + g) >>> 0;\n    this.h7 = (this.h7 + h) >>> 0;\n  };\n  Sha256.prototype.hex = function() {\n    this.finalize();\n    var h0 = this.h0, h1 = this.h1, h2 = this.h2, h3 = this.h3, h4 = this.h4, h5 = this.h5, h6 = this.h6, h7 = this.h7;\n    return HEX_CHARS[(h0 >> 28) & 0x0F] + HEX_CHARS[(h0 >> 24) & 0x0F] + HEX_CHARS[(h0 >> 20) & 0x0F] + HEX_CHARS[(h0 >> 16) & 0x0F] + HEX_CHARS[(h0 >> 12) & 0x0F] + HEX_CHARS[(h0 >> 8) & 0x0F] + HEX_CHARS[(h0 >> 4) & 0x0F] + HEX_CHARS[h0 & 0x0F] + HEX_CHARS[(h1 >> 28) & 0x0F] + HEX_CHARS[(h1 >> 24) & 0x0F] + HEX_CHARS[(h1 >> 20) & 0x0F] + HEX_CHARS[(h1 >> 16) & 0x0F] + HEX_CHARS[(h1 >> 12) & 0x0F] + HEX_CHARS[(h1 >> 8) & 0x0F] + HEX_CHARS[(h1 >> 4) & 0x0F] + HEX_CHARS[h1 & 0x0F] + HEX_CHARS[(h2 >> 28) & 0x0F] + HEX_CHARS[(h2 >> 24) & 0x0F] + HEX_CHARS[(h2 >> 20) & 0x0F] + HEX_CHARS[(h2 >> 16) & 0x0F] + HEX_CHARS[(h2 >> 12) & 0x0F] + HEX_CHARS[(h2 >> 8) & 0x0F] + HEX_CHARS[(h2 >> 4) & 0x0F] + HEX_CHARS[h2 & 0x0F] + HEX_CHARS[(h3 >> 28) & 0x0F] + HEX_CHARS[(h3 >> 24) & 0x0F] + HEX_CHARS[(h3 >> 20) & 0x0F] + HEX_CHARS[(h3 >> 16) & 0x0F] + HEX_CHARS[(h3 >> 12) & 0x0F] + HEX_CHARS[(h3 >> 8) & 0x0F] + HEX_CHARS[(h3 >> 4) & 0x0F] + HEX_CHARS[h3 & 0x0F] + HEX_CHARS[(h4 >> 28) & 0x0F] + HEX_CHARS[(h4 >> 24) & 0x0F] + HEX_CHARS[(h4 >> 20) & 0x0F] + HEX_CHARS[(h4 >> 16) & 0x0F] + HEX_CHARS[(h4 >> 12) & 0x0F] + HEX_CHARS[(h4 >> 8) & 0x0F] + HEX_CHARS[(h4 >> 4) & 0x0F] + HEX_CHARS[h4 & 0x0F] + HEX_CHARS[(h5 >> 28) & 0x0F] + HEX_CHARS[(h5 >> 24) & 0x0F] + HEX_CHARS[(h5 >> 20) & 0x0F] + HEX_CHARS[(h5 >> 16) & 0x0F] + HEX_CHARS[(h5 >> 12) & 0x0F] + HEX_CHARS[(h5 >> 8) & 0x0F] + HEX_CHARS[(h5 >> 4) & 0x0F] + HEX_CHARS[h5 & 0x0F] + HEX_CHARS[(h6 >> 28) & 0x0F] + HEX_CHARS[(h6 >> 24) & 0x0F] + HEX_CHARS[(h6 >> 20) & 0x0F] + HEX_CHARS[(h6 >> 16) & 0x0F] + HEX_CHARS[(h6 >> 12) & 0x0F] + HEX_CHARS[(h6 >> 8) & 0x0F] + HEX_CHARS[(h6 >> 4) & 0x0F] + HEX_CHARS[h6 & 0x0F] + HEX_CHARS[(h7 >> 28) & 0x0F] + HEX_CHARS[(h7 >> 24) & 0x0F] + HEX_CHARS[(h7 >> 20) & 0x0F] + HEX_CHARS[(h7 >> 16) & 0x0F] + HEX_CHARS[(h7 >> 12) & 0x0F] + HEX_CHARS[(h7 >> 8) & 0x0F] + HEX_CHARS[(h7 >> 4) & 0x0F] + HEX_CHARS[h7 & 0x0F];\n  };\n  return function(message) {\n    return new Sha256().update(message).hex();\n  };\n})();\n\nconst HELLO_WORLD_API_KEY = 'lxmusic';\nconst HELLO_WORLD_SECRET_KEY = 'JaJ?a7Nwk_Fgj?2o:znAkst';\nconst HELLO_WORLD_SCRIPT_MD5 = '1888f9865338afe6d5534b35171c61a4';\nconst HELLO_WORLD_API_URL = 'https://88.lxmusic.xn--fiqs8s';\n\nconst helloWorldSign = (requestPath) => sha256(requestPath + HELLO_WORLD_SCRIPT_MD5 + HELLO_WORLD_SECRET_KEY);\n\nconst HYW_API_BASE = 'http://103.79.184.97';\nconst HYW_CARD_KEY = 'MOLAN-BAIJI';\n\n// ==================== QQ 音乐音质文件映射 ====================\n\nconst TX_FILE_CONFIG = {\n  '128k': { s: 'M500', e: '.mp3', br: '128k' },\n  '320k': { s: 'M800', e: '.mp3', br: '320k' },\n  flac: { s: 'F000', e: '.flac', br: 'flac' },\n  flac24bit: { s: 'AI00', e: '.flac', br: 'flac24bit' },\n  hires: { s: 'AI00', e: '.flac', br: 'hires' },\n  atmos: { s: 'AI00', e: '.flac', br: 'atmos' },\n  atmos_plus: { s: 'AI00', e: '.flac', br: 'atmos' },\n  master: { s: 'AI00', e: '.flac', br: 'master' },\n}\n\n// ==================== 网易云音质映射 ====================\n\nconst WY_LEVEL_MAP = {\n  '128k': 'standard',\n  '320k': 'exhigh',\n  flac: 'lossless',\n  flac24bit: 'hires',\n  hires: 'hires',\n  atmos: 'sky',\n  master: 'jymaster',\n}\n\nconst WY_BR_MAP = {\n  '128k': 128000,\n  '320k': 320000,\n  flac: 999000,\n  flac24bit: 999000,\n  hires: 999001,\n  atmos: 999002,\n  master: 999003,\n}\n\n// ==================== 酷我音质Level映射（笒鬼鬼等专用） ====================\n\nconst KW_LEVEL_MAP = {\n  '128k': '128k',\n  '192k': '128k',\n  '320k': '320k',\n  flac: 'lossless',\n  flac24bit: 'lossless',\n}\n\n// ==================== 酷狗音质Level映射（长青SVIP音源二改版专用） ====================\n\nconst KG_LEVEL_MAP = {\n  '128k': 'standard',\n  '192k': 'standard',\n  '320k': 'exhigh',\n  flac: 'lossless',\n  flac24bit: 'hires',\n  hires: 'hires',\n  atmos: 'atmos',\n  atmos_plus: 'atmos',\n  master: 'clear',\n}\n\n// ==================== 酷我流媒体音质Level映射（175.27.166.236:8928 专用） ====================\n\nconst KW_STREAM_LEVEL_MAP = {\n  '128k': '128k',\n  '192k': '128k',\n  '320k': '320k',\n  flac: 'flac',\n  flac24bit: 'flac',\n  hires: 'hires',\n  atmos: 'atmos',\n  atmos_plus: 'atmos_plus',\n  master: 'master',\n}\n\n// ==================== Fish API 签名工具 ====================\n\nconst FISH_DOMAIN = 'music.gdstudio.xyz'\nconst FISH_VERSION = '20260510'\n\nconst fishSign = async (secret) => {\n  const timeRes = await httpFetch('https://' + FISH_DOMAIN + '/time', { method: 'GET', timeout: 10000 })\n  const timeStr = String(Number(timeRes.body) || Date.now()).slice(0, 9)\n  const signInput = FISH_DOMAIN + '|' + FISH_VERSION + '|' + timeStr + '|' + secret\n  return md5(signInput).slice(-8).toUpperCase()\n}\n\nconst fishPost = async (params, secret) => {\n  const sign = await fishSign(secret)\n  params.s = sign\n  const body = objToForm(params)\n  const res = await httpFetch('https://' + FISH_DOMAIN + '/api.php', {\n    method: 'POST',\n    timeout: 15000,\n    headers: {\n      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',\n      Origin: 'https://' + FISH_DOMAIN,\n      Referer: 'https://' + FISH_DOMAIN + '/',\n      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',\n      'X-Requested-With': 'XMLHttpRequest',\n    },\n    body: body,\n  })\n  return res.body\n}\n\n// ==================== 新增后端函数（取自星澜聚合音源 v3.1.1.1） ====================\n\n// -------- QQ越权（3重策略） --------\nconst getQQExploit = async (songId, quality, musicInfo) => {\n  const songmid = songId || musicInfo?.songmid || musicInfo?.id\n  if (!songmid) throw new Error('QQ越权: 缺少 songmid')\n  const mediaMid = musicInfo?.mediaMid || musicInfo?.strMediaMid || musicInfo?.media_mid || ''\n  const prefixMap = { '128k':'M500','192k':'M800','320k':'M800','flac':'F000','flac24bit':'RS01','hires':'RS01','atmos':'atmosphere','atmos_plus':'atmosphere','master':'AIM00' }\n  const prefix = prefixMap[quality] || 'M800'\n  const extMap = { 'M500':'mp3','M800':'mp3','F000':'flac','RS01':'flac','AIM00':'mflac','atmosphere':'flac' }\n  const ext = extMap[prefix] || 'mp3'\n  const midForFile = mediaMid || songmid\n  const qqKey = '1984LZXvCR'\n  const qqUin = '1234567890'\n  const pgv_pvid = Math.floor(Math.random() * 10000000000).toString()\n  const qqCookie = `qm_keyst=${qqKey}; uin=o${qqUin}; pgv_pvid=${pgv_pvid}; qqmusic_key=${qqKey}; qqmusic_uin=o${qqUin}; psrf_qqaccess_token=${qqKey}; ts_uid=${pgv_pvid}; psi=${pgv_pvid}`\n\n  // 策略A: ut.y.qq.com GetEVkey\n  const filename = `${prefix}${midForFile}.${ext}`\n  const bodyA = {\n    comm: { ct: 19, cv: 0, guid: pgv_pvid, tmeAppID: 'qqmusic', qq: qqUin },\n    hot: { method: 'CgiGetHotVkey', module: 'music.vkey.GetEVkey', param: { filename: [filename], songmid: [songmid] } },\n    ekey: { method: 'GetEkey', module: 'music.vkey.GetEVkey', param: { finfo: [{ filename, mid: midForFile || '0' }] } }\n  }\n  try {\n    const resp = await httpFetch('https://ut.y.qq.com/cgi-bin/musicu.fcg', {\n      method: 'POST', timeout: 8000,\n      headers: { 'Content-Type': 'application/json', 'Referer': 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Cookie': qqCookie },\n      body: JSON.stringify(bodyA)\n    })\n    const d = resp.body\n    if (d?.hot?.data?.urls?.[0]?.purl) {\n      return 'https://dl.stream.qqmusic.qq.com/' + d.hot.data.urls[0].purl\n    }\n  } catch (e) {}\n\n  // 策略B: u.y.qq.com platform=23\n  const variants = [\n    { name: '双songmid', filename: `${prefix}${songmid}${songmid}.${ext}`, uin: qqUin, loginflag: 1 },\n    { name: '单songmid', filename: `${prefix}${songmid}.${ext}`, uin: qqUin, loginflag: 1 },\n    { name: '双空uin', filename: `${prefix}${songmid}${songmid}.${ext}`, uin: '', loginflag: 1 },\n    { name: '单空uin', filename: `${prefix}${songmid}.${ext}`, uin: '', loginflag: 1 }\n  ]\n  for (const v of variants) {\n    try {\n      const param = { filename: [v.filename], songmid: [songmid], songtype: [0], uin: v.uin, loginflag: v.loginflag, platform: '23', firstlogin: 1, newver: 1, nohash: 0, cms: 0 }\n      const apiData = JSON.stringify({\n        comm: { uin: v.uin ? parseInt(v.uin) : 0, format: 'json', ct: 23, cv: 0, ...(v.uin ? { qq: v.uin } : {}) },\n        req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param }\n      })\n      const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(apiData)}`\n      const resp = await httpFetch(url, {\n        method: 'GET', timeout: 8000,\n        headers: { 'Referer': 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Cookie': qqCookie }\n      })\n      const d = resp.body\n      if (d?.code === 0 && d?.req_0?.data?.midurlinfo?.[0]?.purl) {\n        const sip = d.req_0.data.sip?.[0] || 'https://dl.stream.qqmusic.qq.com/'\n        return sip + d.req_0.data.midurlinfo[0].purl\n      }\n    } catch (e) {}\n  }\n\n  // 策略C: ut+key 增强\n  try {\n    const bodyC = {\n      comm: { ct: 19, cv: 0, guid: pgv_pvid, tmeAppID: 'qqmusic', qq: qqUin },\n      hot: { method: 'CgiGetHotVkey', module: 'music.vkey.GetEVkey', param: { filename: [filename], songmid: [songmid] } }\n    }\n    const resp = await httpFetch('https://ut.y.qq.com/cgi-bin/musicu.fcg', {\n      method: 'POST', timeout: 8000,\n      headers: { 'Content-Type': 'application/json', 'Referer': 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0 QQMusic/2201', 'Cookie': qqCookie },\n      body: JSON.stringify(bodyC)\n    })\n    const d = resp.body\n    if (d?.hot?.data?.urls?.[0]?.purl) {\n      return 'https://dl.stream.qqmusic.qq.com/' + d.hot.data.urls[0].purl\n    }\n  } catch (e) {}\n\n  throw new Error('QQ越权全部失败')\n}\n\n// -------- ygking QQ（全音质） --------\nconst getYgkingTx = async (songId, quality, musicInfo) => {\n  const mid = musicInfo?.songmid || musicInfo?.strMediaMid || musicInfo?.mediaMid || songId\n  if (!mid) throw new Error('ygking: 缺少 mid')\n  const qMap = { '128k':'128','192k':'320','320k':'320','flac':'flac','flac24bit':'hires','hires':'hires','master':'master','atmos':'master','atmos_plus':'master' }\n  const q = qMap[quality] || '320'\n  const url = `https://api.ygking.cn/api/song/url?mid=${encodeURIComponent(mid)}&quality=${q}`\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 0 && d?.data?.[mid]) {\n    return d.data[mid]\n  }\n  throw new Error('ygking 失败')\n}\n\n// -------- 残像 WY（母带） --------\nconst getCanxiang = async (songId, quality, musicInfo) => {\n  const id = musicInfo?.songId || musicInfo?.id || songId\n  const name = musicInfo?.songName || musicInfo?.name || ''\n  const singer = musicInfo?.singer || ''\n  const qMap = { '128k':'128k','192k':'320k','320k':'320k','flac':'flac','flac24bit':'hires','hires':'hires','master':'jymaster','atmos':'jymaster','atmos_plus':'jymaster' }\n  const type = qMap[quality] || '320k'\n  const token = 'canxiang_token_2026'\n  let params = { token, type }\n  if (id) params.id = String(id)\n  else if (name) { params.msg = name + (singer ? ' ' + singer : ''); params.n = 1 }\n  else throw new Error('残像: 缺少 id 或歌名')\n  const query = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&')\n  const url = `https://api.canxiang.cn/api/wyymusic?${query}`\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.data?.url) {\n    return d.data.url\n  }\n  throw new Error('残像 失败')\n}\n\n// -------- 星海聚合（通用） --------\nconst getXinghai = async (platform, songId, quality, musicInfo) => {\n  const sourceMap = { kw: 'kw', kg: 'kg', mg: 'migu' }\n  const source = sourceMap[platform]\n  if (!source) throw new Error('星海聚合: 不支持平台 ' + platform)\n  const id = platform === 'kg' ? (musicInfo?.hash || songId) : (musicInfo?.songmid || musicInfo?.rid || songId)\n  if (!id) throw new Error('星海聚合: 缺少 id')\n  const name = musicInfo?.name || musicInfo?.songName || ''\n  const singer = musicInfo?.singer || ''\n  const qMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'flac','flac24bit':'hires','hires':'hires','master':'flac','atmos':'flac','atmos_plus':'flac' }\n  const qualityParam = qMap[quality] || '320kmp3'\n  const url = `https://api.xinghai.com/lx/api/?source=${source}&name=${encodeURIComponent(name + ' ' + singer)}&songmid=${encodeURIComponent(id)}&quality=${qualityParam}`\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.url) return d.url\n  throw new Error('星海聚合 失败')\n}\nconst getXinghaiKw = (songId, quality, musicInfo) => getXinghai('kw', songId, quality, musicInfo)\nconst getXinghaiKg = (songId, quality, musicInfo) => getXinghai('kg', songId, quality, musicInfo)\nconst getXinghaiMg = (songId, quality, musicInfo) => getXinghai('mg', songId, quality, musicInfo)\n\n// -------- yunmge 酷我 --------\nconst getYunmgeKw = async (songId, quality, musicInfo) => {\n  const id = musicInfo?.rid || musicInfo?.songmid || songId\n  if (!id) throw new Error('yunmge: 缺少 id')\n  const brMap = { '128k':128, '192k':192, '320k':320, 'flac':2000, 'flac24bit':2000, 'hires':4000, 'master':4000 }\n  const wantBr = brMap[quality] || 320\n  const url = `https://api.yunmge.com/kuwo?key=yunmge_key&token=yunmge_token&id=${encodeURIComponent(id)}`\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.data?.all_bitrates) {\n    const list = d.data.all_bitrates\n    const brOrder = [4000, 2000, 320, 192, 128]\n    for (const br of brOrder) {\n      if (br < wantBr) continue\n      const item = list.find(b => b.bitrate === br || String(b.bitrate) === String(br))\n      if (item && item.play_url) return item.play_url\n    }\n    const fallback = list.find(b => b.play_url)\n    if (fallback) return fallback.play_url\n  }\n  throw new Error('yunmge 失败')\n}\n\n// -------- 念心酷狗 --------\nconst getNianxinKg = async (songId, quality, musicInfo) => {\n  const hash = musicInfo?.hash || musicInfo?.songmid || songId\n  if (!hash) throw new Error('念心: 缺少 hash')\n  const levelMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'2000kflac','flac24bit':'4000kflac','hires':'hires','master':'4000kflac','atmos':'4000kflac','atmos_plus':'4000kflac' }\n  const level = levelMap[quality] || '320kmp3'\n  const url = `https://mcp.nianxinxz.com/kgqq/kg.php?id=${encodeURIComponent(hash)}&level=${level}&type=mp3`\n  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })\n  const d = resp.body\n  if (d?.code === 200 && d?.url) return d.url\n  if (typeof d === 'string' && d.startsWith('http')) return d\n  throw new Error('念心 失败')\n}\n\n// ==================== QQ音乐 后端接口列表（按优先级排列） ====================\n\nconst TX_BACKENDS = [\n\n  // === 后端1: QQ官方接口（带Cookie可解锁VIP） ===\n  {\n    name: 'QQ官方',\n    fetch: async (songmid, quality) => {\n      const fileInfo = TX_FILE_CONFIG[quality]\n      if (!fileInfo) throw new Error('不支持的音质')\n      const guid = randomGuid()\n      const file = fileInfo.s + songmid + fileInfo.e\n      const reqData = {\n        req_0: {\n          module: 'vkey.GetVkeyServer',\n          method: 'CgiGetVkey',\n          param: { filename: [file], guid, songmid: [songmid], songtype: [0], uin: '0', loginflag: HAS_TX_COOKIE ? 1 : 0, platform: '20' },\n        },\n        loginUin: '0',\n        comm: { uin: '0', format: 'json', ct: 24, cv: 0 },\n      }\n      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' }\n      if (HAS_TX_COOKIE) headers.Cookie = TX_COOKIE\n      const res = await httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', { method: 'POST', headers, body: JSON.stringify(reqData) })\n      const d = res.body\n      if (d && d.req_0 && d.req_0.data && d.req_0.data.midurlinfo && d.req_0.data.midurlinfo[0] && d.req_0.data.midurlinfo[0].purl) {\n        const sip = d.req_0.data.sip || ['https://isure.stream.qqmusic.qq.com/']\n        return sip[Math.floor(Math.random() * sip.length)] + d.req_0.data.midurlinfo[0].purl\n      }\n      throw new Error('QQ官方: 无数据')\n    },\n  },\n\n  // === 后端2: 星海音乐源主后端（yy.zddyr.top） ===\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=qq&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端3: 星海音乐源备用后端（zrcdy） ===\n  {\n    name: '星海备后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=qq&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海备后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端4: 溯音API（oiapi.net） ===\n  {\n    name: '溯音QQ',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '7', '320k': '5', flac: '4', flac24bit: '1', hires: '1', atmos: '1', master: '1' }\n      const br = brMap[quality] || '7'\n      const res = await httpFetch('https://oiapi.net/api/QQ_Music?key=oiapi-ef6133b7-ac2f-dc7d-878c-d3e207a82575&type=json&br=' + br + '&n=1&mid=' + songmid, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['data', 'music'], ['data', 'url'], ['url']])\n      if (url) return url\n      throw new Error('溯音QQ: 无数据')\n    },\n  },\n\n  // === 后端5: xcvts API（fish源主用） ===\n  {\n    name: 'xcvts',\n    fetch: async (songmid, quality) => {\n      const apiKeys = ['78993344b9bf1105655599009cdba3d2', 'ce778eb0d1858edfb4b2071a115f1edf']\n      const qualityMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires' }\n      const q = qualityMap[quality] || 'standard'\n      const errors = []\n      for (const key of apiKeys) {\n        try {\n          const res = await httpFetch('https://api.xcvts.cn/api/music/qq?apiKey=' + key + '&mid=' + songmid + '&type=' + q, {\n            method: 'GET', timeout: 10000,\n            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n          })\n          const d = res.body\n          const url = extractUrl(d, [['data', 'music'], ['data', 'url'], ['url']])\n          if (url) return url\n        } catch (e) { errors.push(e.message) }\n      }\n      throw new Error('xcvts: ' + errors.join(' | '))\n    },\n  },\n\n  // === 后端6: vkeys API ===\n  {\n    name: 'vkeys',\n    fetch: async (songmid, quality) => {\n      const qualityMap = { '128k': '8', '320k': '9', flac: '10', flac24bit: '16', hires: '14', atmos: '13', atmos_plus: '12', master: '11' }\n      const q = qualityMap[quality]\n      if (!q) throw new Error('vkeys 不支持的音质')\n      const res = await httpFetch('https://api.vkeys.cn/v2/music/tencent/geturl?mid=' + songmid + '&quality=' + q, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.data && d.data.url) return d.data.url\n      if (d && d.url) return d.url\n      throw new Error('vkeys: 无数据')\n    },\n  },\n\n  // === 后端7: vkeys 旧版API ===\n  {\n    name: 'vkeys旧版',\n    fetch: async (songmid, quality) => {\n      const qualityMap = { '128k': '8', '320k': '9', flac: '10', flac24bit: '16', hires: '14', atmos: '13', atmos_plus: '12', master: '11' }\n      const q = qualityMap[quality]\n      if (!q) throw new Error('vkeys旧版 不支持的音质')\n      const res = await httpFetch('https://api.vkeys.cn/music/tencent/song/link?mid=' + songmid + '&quality=' + q, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['data', 'url'], ['url']])\n      if (url) return url\n      throw new Error('vkeys旧版: 无数据')\n    },\n  },\n\n  // === 后端8: 柳云API（liuyunidc） ===\n  {\n    name: '柳云API',\n    fetch: async (songmid, quality) => {\n      const qualityMap = { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'master', hires: 'atmos', atmos: 'atmos', atmos_plus: 'atmos', master: 'master' }\n      const q = qualityMap[quality] || '128k'\n      // 先获取card密钥\n      let card = ''\n      try {\n        const cardRes = await httpFetch('https://github.com/CharlesPikachu/musicdl/releases/download/keys/baimusic.txt', { method: 'GET', timeout: 5000 })\n        card = String(cardRes.body || '').trim()\n      } catch (e) {}\n      const res = await httpFetch('https://api.liuyunidc.cn/baimusic/musicurl.php?source=tx&musicId=' + songmid + '&quality=' + q + (card ? '&card=' + encodeURIComponent(card) : ''), {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Referer: 'http://api.liuyunidc.cn/baimusic/' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('柳云API: 无数据')\n    },\n  },\n\n  // === 后端9: 317ak API ===\n  {\n    name: '317ak',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '5', '320k': '6', flac: '8', flac24bit: '7', hires: '9', atmos: '10', atmos_plus: '10', master: '10' }\n      const br = brMap[quality] || '5'\n      const res = await httpFetch('https://api.317ak.cn/api/yinyue/qqyinyue?ckey=ZK76QJCIH5PPICJOOXUH&i=' + songmid + '&br=' + br + '&type=json&lrc=1', {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('317ak: 无数据')\n    },\n  },\n\n  // === 后端10: nki.pw API（flac用） ===\n  {\n    name: 'nki',\n    fetch: async (songmid, quality) => {\n      if (quality !== 'flac') throw new Error('nki仅支持flac')\n      const apiKeys = ['28fece925439b052792a97989c870ced3803a71c6b534f71e5a5338b2d31ef8', 'c4c4f5fc36bad4cacb98839e14fea40277b35ea2eb1babdad7bbde128400f3b1']\n      const errors = []\n      for (const key of apiKeys) {\n        try {\n          const res = await httpFetch('https://api.nki.pw/API/music_open_api.php?mid=' + songmid + '&apikey=' + key, {\n            method: 'GET', timeout: 10000,\n            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n          })\n          const d = res.body\n          const url = extractUrl(d, [['song_play_url_sq'], ['song_play_url_pq'], ['song_play_url_hq'], ['song_play_url'], ['song_play_url_standard']])\n          if (url) return url\n        } catch (e) { errors.push(e.message) }\n      }\n      throw new Error('nki: ' + errors.join(' | '))\n    },\n  },\n\n  // === 后端11: tang.api.s01s.cn（flac用） ===\n  {\n    name: 'tang',\n    fetch: async (songmid, quality) => {\n      if (quality !== 'flac') throw new Error('tang仅支持flac')\n      const res = await httpFetch('https://tang.api.s01s.cn/music_open_api.php?mid=' + songmid, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['song_play_url_sq'], ['song_play_url_pq'], ['song_play_url_hq'], ['song_play_url'], ['song_play_url_standard']])\n      if (url) return url\n      throw new Error('tang: 无数据')\n    },\n  },\n\n  // === 后端12: 玉宁熙API ===\n  {\n    name: '玉宁熙',\n    fetch: async (songmid, quality) => {\n      const qualityMap = { '128k': '标准', '320k': 'HQ', flac: 'SQ', flac24bit: '母带', hires: '母带', atmos: '母带', master: '母带' }\n      const q = qualityMap[quality] || '标准'\n      const res = await httpFetch('https://api-v2.yuafeng.cn/API/qqmusic.php?type=' + encodeURIComponent(q) + '&mid=' + songmid + '&apikey=3ff23523e47465224a3f48579acf41f241540ce04b6cc0b94164f37a5b6299d5', {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.data && d.data.music) return d.data.music\n      throw new Error('玉宁熙: 无数据')\n    },\n  },\n\n  // === 后端13: 收集の聚合接口（cyapi） ===\n  {\n    name: '收集聚合',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://cyapi.top/API/qq_music.php?apikey=1ffdf5733f5d538760e63d7e46ba17438d9f7b9dfc18c51be1109386fd74c3a1&type=json&mid=' + songmid, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.url) return d.url\n      throw new Error('收集聚合: 无数据')\n    },\n  },\n\n  // === 后端14: 88.lxmusic（独家音源v3/v4） ===\n  {\n    name: 'lxmusic88',\n    fetch: async (songmid, quality) => {\n      try {\n        const res = await httpFetch('https://88.lxmusic.xn--fiqs8s/lxmusicv4/url/tx/' + songmid + '/' + quality, {\n          method: 'GET', timeout: 8000,\n          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'x-request-key': 'lxmusic' },\n        })\n        const d = res.body\n        if (d && (d.code === 0 || d.code === 200) && d.data) return d.data\n        if (d && d.url) return d.url\n      } catch (e) {}\n      // 降级到v3\n      const res = await httpFetch('https://88.lxmusic.xn--fiqs8s/lxmusicv3/url/tx/' + songmid + '/' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.data) return d.data\n      throw new Error('lxmusic88: 无数据')\n    },\n  },\n\n  // === 后端15: 长青SVIP 海棠直链 ===\n  {\n    name: '长青直链',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('http://175.27.166.236/kgqq1/qq.php?type=mp3&id=' + songmid + '&level=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('长青直链: 无数据')\n    },\n  },\n\n  // === 后端16: nxinxz 念心直链 ===\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://music.nxinxz.com/kgqq/tx.php?id=' + songmid + '&level=' + quality + '&type=mp3', {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n\n  // === 后端17: 妖狐API ===\n  {\n    name: '妖狐',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.yaohud.cn/api/music/qq_plus?id=' + songmid + '&level=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('妖狐: 无数据')\n    },\n  },\n\n  // === 后端18: GD Studio API ===\n  {\n    name: 'GDStudio',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128', '320k': '320', flac: '740', flac24bit: '999', hires: '999' }\n      const br = brMap[quality] || '128'\n      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?types=url&source=qq&id=' + songmid + '&br=' + br, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.url) return d.url\n      throw new Error('GDStudio: 无数据')\n    },\n  },\n\n  // === 后端19: ChKsZ 聚合API ===\n  {\n    name: 'ChKsZ',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.chksz.top/api', {\n        method: 'POST', timeout: 8000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ source: 'qq', songmid, quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('ChKsZ: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端20: Huibq API ===\n  {\n    name: 'Huibq',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://lxmusicapi.onrender.com/url/tx/' + songmid + '/' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Request-Key': 'share-v3' },\n      })\n      const d = res.body\n      if (d && d.code === 0) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('Huibq: 无数据')\n    },\n  },\n\n  // === 后端21: 聚合API（lerd.dpdns.org） ===\n  {\n    name: '聚合API',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.music.lerd.dpdns.org/tx', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('聚合API: 无数据')\n    },\n  },\n\n  // === 后端22: Fish API（gdstudio POST） ===\n  {\n    name: 'FishAPI',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }\n      const br = brMap[quality]\n      if (!br) throw new Error('FishAPI 不支持的音质')\n      const result = await fishPost({ types: 'url', id: songmid, source: 'qq', br: br }, encodeURIComponent(songmid))\n      const url = result && result.url ? cleanUrl(String(result.url)) : ''\n      if (url.startsWith('http')) return url\n      throw new Error('FishAPI: 无数据')\n    },\n  },\n\n  // === 后端23: 汽水VIP API ===\n  {\n    name: '汽水VIP',\n    fetch: async (songmid, quality) => {\n      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires' }\n      const level = levelMap[quality] || 'standard'\n      const res = await httpFetch('https://api.vsaa.cn/api/music.qishui.vip?act=song&id=' + songmid + '&quality=' + level, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['data', 'data', 0, 'url'], ['data', 'data', 'url'], ['data', 'url'], ['url']])\n      if (url) return url\n      throw new Error('汽水VIP: 无数据')\n    },\n  },\n\n  // === 后端24: HYWmusic API（白姬专用，103.79.184.97） ===\n  {\n    name: 'HYWmusic',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=tx&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },\n      })\n      const d = res.body\n      if (d && d.code === 200) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('HYWmusic: 无数据')\n    },\n  },\n\n  // === 后端xx: QQ越权（3重策略，取自星澜） ===\n  { name: 'QQ越权', fetch: getQQExploit },\n\n  // === 后端xx: ygking QQ（全音质，取自星澜） ===\n  { name: 'ygking QQ', fetch: getYgkingTx },\n]\n\n// ==================== 网易云音乐 后端接口列表（按优先级排列） ====================\n\nconst WY_BACKENDS = [\n\n  // === 前端1: ikun音源API（c.wwwweb.top，取自ikun音源v26） ===\n  { name: 'ikun网易云', fetch: async (songmid, quality, musicInfo) => {\n      const songId = musicInfo?.hash ?? songmid\n      const res = await httpFetch('https://c.wwwweb.top/music/url', {\n        method: 'POST', timeout: 10000,\n        headers: {\n          'Content-Type': 'application/json',\n          'User-Agent': 'lx-music-request/2.9.0',\n          'X-Api-Key': '',\n        },\n        body: { source: 'wy', musicId: songId, quality: quality },\n        follow_max: 5,\n      })\n      const d = res.body\n      if (!d || isNaN(Number(d.code))) throw new Error('ikun网易云: 未知错误')\n      if (d.code === 200 && d.url) return d.url\n      if (d.code === 403) throw new Error('ikun网易云: 鉴权失败')\n      if (d.code === 429) throw new Error('ikun网易云: 请求过速')\n      throw new Error('ikun网易云: ' + (d.message || '获取URL失败'))\n    },\n  },\n\n  // === 后端1: 网易云eapi官方接口（带Cookie可解锁VIP） ===\n  {\n    name: '网易云官方',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const targetUrl = 'https://interface3.music.163.com/eapi/song/enhance/player/url/v1'\n      const eapiUrl = '/api/song/enhance/player/url/v1'\n      const payload = { ids: [Number(songmid)], level, encodeType: 'flac', immerseType: 'c51' }\n      const encrypted = wyEapi(eapiUrl, payload)\n      let cookieValue = 'os=pc; appver=; osver=; deviceId=pyncm!'\n      if (HAS_WY_COOKIE) cookieValue = WY_COOKIE + '; ' + cookieValue\n      const res = await httpFetch(targetUrl, {\n        method: 'POST', timeout: 10000,\n        headers: {\n          'Content-Type': 'application/x-www-form-urlencoded',\n          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154',\n          Referer: 'https://music.163.com/',\n          Cookie: cookieValue,\n        },\n        form: encrypted,\n      })\n      const d = res.body\n      if (d && d.data && d.data[0] && d.data[0].url && !d.data[0].freeTrialInfo) return d.data[0].url\n      if (d && d.data && d.data[0] && d.data[0].freeTrialInfo) throw new Error('VIP歌曲仅试听（配置Cookie后可用完整版）')\n      throw new Error('网易云官方: 无数据')\n    },\n  },\n\n  // === 后端2: 星海音乐源VIP接口（ChKsZ） ===\n  {\n    name: 'ChKsZ-VIP',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch('https://api.chksz.top/api/163_music?id=' + songmid + '&level=' + level, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Referer: 'https://cp.chksz.top/' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('ChKsZ-VIP: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端3: 笒鬼鬼API（cenguigui） ===\n  {\n    name: '笒鬼鬼',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch('https://api.cenguigui.cn/api/netease/music_v1.php?id=' + songmid + '&type=json&level=' + level, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.data && d.data.url) return d.data.url\n      if (d && d.url) return d.url\n      throw new Error('笒鬼鬼: 无数据')\n    },\n  },\n\n  // === 后端4: 溯音API（oiapi） ===\n  {\n    name: '溯音163',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://oiapi.net/api/Music_163?id=' + songmid + '&type=json', {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.url) return d.url\n      if (d && d.data && d.data[0] && d.data[0].url) return d.data[0].url\n      if (d && d.data && d.data.url) return d.data.url\n      throw new Error('溯音163: 无数据')\n    },\n  },\n\n  // === 后端5: wyapi.toubiec.cn（洛雪音乐源用） ===\n  {\n    name: 'toubiec',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch('https://wyapi.toubiec.cn/api/music/url', {\n        method: 'POST', timeout: 10000,\n        headers: {\n          'Content-Type': 'application/json',\n          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',\n          Origin: 'https://wyapi.toubiec.cn',\n          Referer: 'https://wyapi.toubiec.cn/',\n        },\n        body: JSON.stringify({ id: songmid, level }),\n      })\n      const d = res.body\n      if (d && d.data && d.data[0] && d.data[0].url) return d.data[0].url\n      if (d && d.url) return d.url\n      throw new Error('toubiec: 无数据')\n    },\n  },\n\n  // === 后端6: GD Studio API ===\n  {\n    name: 'GDStudio',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128', '320k': '320', flac: '740', flac24bit: '999', hires: '999' }\n      const br = brMap[quality] || '128'\n      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light&types=url&source=netease&id=' + songmid + '&br=' + br, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.url) return d.url\n      throw new Error('GDStudio: 无数据')\n    },\n  },\n\n  // === 后端7: 星海音乐源主后端（yy.zddyr.top） ===\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=netease&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端8: 星海音乐源备用后端（zrcdy） ===\n  {\n    name: '星海备后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=netease&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海备后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端9: api.bugpk.com（多平台聚合音源） ===\n  {\n    name: 'bugpk',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch('https://api.bugpk.com/api/163_music?type=json&ids=' + songmid + '&level=' + level, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url'], ['data', 0, 'url']])\n      if (url) return url\n      throw new Error('bugpk: 无数据')\n    },\n  },\n\n  // === 后端10: nxinxz 念心直链 ===\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('http://music.nxinxz.com/wy.php?id=' + songmid + '&level=' + quality + '&type=mp3', {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n\n  // === 后端11: 长青SVIP 直链 ===\n  {\n    name: '长青直链',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('http://175.27.166.236/wy1/wy.php?type=mp3&id=' + songmid + '&level=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('长青直链: 无数据')\n    },\n  },\n\n  // === 后端12: 妖狐API ===\n  {\n    name: '妖狐',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.yaohud.cn/api/music/wyvip?id=' + songmid + '&level=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('妖狐: 无数据')\n    },\n  },\n\n  // === 后端13: 88.lxmusic（独家音源v4） ===\n  {\n    name: 'lxmusic88',\n    fetch: async (songmid, quality) => {\n      const level = WY_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch('https://88.lxmusic.xn--fiqs8s/lxmusicv4/url/wy/' + songmid + '/' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'x-request-key': 'lxmusic' },\n      })\n      const d = res.body\n      if (d && (d.code === 0 || d.code === 200)) {\n        if (d.data) return d.data\n        if (d.url) return d.url\n      }\n      throw new Error('lxmusic88: 无数据')\n    },\n  },\n\n  // === 后端14: Fish API（gdstudio POST） ===\n  {\n    name: 'FishAPI',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }\n      const br = brMap[quality]\n      if (!br) throw new Error('FishAPI 不支持的音质')\n      const result = await fishPost({ types: 'url', id: songmid, source: 'netease', br: br }, encodeURIComponent(songmid))\n      const url = result && result.url ? cleanUrl(String(result.url)) : ''\n      if (url.startsWith('http')) return url\n      throw new Error('FishAPI: 无数据')\n    },\n  },\n\n  // === 后端15: Huibq API ===\n  {\n    name: 'Huibq',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://lxmusicapi.onrender.com/url/wy/' + songmid + '/' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Request-Key': 'share-v3' },\n      })\n      const d = res.body\n      if (d && d.code === 0) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('Huibq: 无数据')\n    },\n  },\n\n  // === 后端16: 聚合API（lerd.dpdns.org） ===\n  {\n    name: '聚合API',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.music.lerd.dpdns.org/wy', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('聚合API: 无数据')\n    },\n  },\n\n  // === 后端17: 汽水VIP API ===\n  {\n    name: '汽水VIP',\n    fetch: async (songmid, quality) => {\n      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires' }\n      const level = levelMap[quality] || 'standard'\n      const res = await httpFetch('https://api.vsaa.cn/api/music.qishui.vip?act=song&id=' + songmid + '&quality=' + level, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['data', 'data', 0, 'url'], ['data', 'data', 'url'], ['data', 'url'], ['url']])\n      if (url) return url\n      throw new Error('汽水VIP: 无数据')\n    },\n  },\n\n  // === 后端18: HYWmusic API（白姬专用，103.79.184.97） ===\n  {\n    name: 'HYWmusic',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=wy&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },\n      })\n      const d = res.body\n      if (d && d.code === 200) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('HYWmusic: 无数据')\n    },\n  },\n\n  // === 后端xx: 残像 WY（母带支持，取自星澜） ===\n  { name: '残像 WY', fetch: async (songmid, quality) => {\n      const info = { songId: songmid, songName: '', singer: '' }\n      return getCanxiang(songmid, quality, info)\n    }\n  },\n]\n\n// ==================== 酷我音乐(kw) 后端接口列表（按优先级排列） ====================\n\nconst KW_BACKENDS = [\n\n  // === 后端1: 酷我流媒体直链（175.27.166.236:8928，返回二进制音频流，取自酷我流媒体音源） ===\n  // 注：该服务器atmos/atmos_plus/master返回200，其他音质返回400，但URL本身即为可播放地址，无需验证\n  {\n    name: '酷我流媒体',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KW_STREAM_LEVEL_MAP[quality] || 'master'\n      const songIdTmp = musicInfo?.songmid || musicInfo?.id || musicInfo?.hash || musicInfo?.songId || musicInfo?.musicId || songmid\n      if (!songIdTmp) throw new Error('酷我流媒体: 找不到歌曲ID')\n      const songId = String(songIdTmp).trim()\n      // 该URL返回二进制音频流，URL本身即为可播放地址，直接返回无需验证\n      return 'http://175.27.166.236:8928/kwstream?id=' + encodeURIComponent(songId) + '&level=' + level + '&stream=1'\n    },\n  },\n\n  // === 后端2: 星海音乐源主后端（yy.zddyr.top，带完整歌曲信息） ===\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality, musicInfo) => {\n      const name = musicInfo?.name || ''\n      const singer = musicInfo?.singer || ''\n      const interval = musicInfo?.interval || ''\n      const albumName = musicInfo?.albumName || musicInfo?.album || ''\n      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=kw&name=' + encodeURIComponent(name) + '&singer=' + encodeURIComponent(singer) + '&songmid=' + encodeURIComponent(songmid) + '&interval=' + encodeURIComponent(interval) + '&albumName=' + encodeURIComponent(albumName) + '&quality=' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端2: 星海音乐源备用后端（zrcdy，带完整歌曲信息） ===\n  {\n    name: '星海备后端',\n    fetch: async (songmid, quality, musicInfo) => {\n      const name = musicInfo?.name || ''\n      const singer = musicInfo?.singer || ''\n      const interval = musicInfo?.interval || ''\n      const albumName = musicInfo?.albumName || musicInfo?.album || ''\n      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=kw&name=' + encodeURIComponent(name) + '&singer=' + encodeURIComponent(singer) + '&songmid=' + encodeURIComponent(songmid) + '&interval=' + encodeURIComponent(interval) + '&albumName=' + encodeURIComponent(albumName) + '&quality=' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海备后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端3: 笒鬼鬼API（cenguigui） ===\n  {\n    name: '笒鬼鬼',\n    fetch: async (songmid, quality) => {\n      const level = KW_LEVEL_MAP[quality] || '128k'\n      const res = await httpFetch('https://api.cenguigui.cn/api/kuwo/music_v1.php?id=' + songmid + '&type=song&format=json&level=' + level, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['data', 'url'], ['url']])\n      if (url) return url\n      throw new Error('笒鬼鬼: 无数据')\n    },\n  },\n\n  // === 后端4: 聚合API（lerd.dpdns.org） ===\n  {\n    name: '聚合API',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.music.lerd.dpdns.org/kw', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('聚合API: 无数据')\n    },\n  },\n\n  // === 后端5: 妖狐API ===\n  {\n    name: '妖狐',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.yaohud.cn/api/music/kwvip?id=' + songmid + '&level=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('妖狐: 无数据')\n    },\n  },\n\n  // === 后端6: 长青直链 ===\n  {\n    name: '长青直链',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch('http://175.27.166.236/kgqq1/kw.php?type=mp3&id=' + songmid + '&level=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('长青直链: 无数据')\n    },\n  },\n\n  // === 后端7: 念心直链 ===\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch('https://music.nxinxz.com/kgqq/kw.php?id=' + songmid + '&level=' + level + '&type=mp3', {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n\n  // === 后端8: 酷我官方接口（KuwoDES格式，surl=1） ===\n  {\n    name: '酷我官方',\n    fetch: async (songmid, quality, musicInfo) => {\n      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }\n      const br = brMap[quality]\n      if (!br) throw new Error('酷我官方 不支持的音质')\n      let rid = musicInfo?.rid || ''\n      if (!rid && musicInfo?.musicrid) rid = String(musicInfo.musicrid).replace(/^MUSIC_/, '')\n      if (!rid) rid = songmid\n      // 使用KuwoDES格式，surl=1让服务器返回surl字段\n      const res = await httpFetch('https://mobi.kuwo.cn/mobi.s?f=web&rid=' + rid + '&br=' + br + '&source=jiakong&type=convert_url_with_sign&surl=1', {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.114 Mobile Safari/537.36' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.surl) return d.data.surl\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('酷我官方: 无数据')\n    },\n  },\n\n  // === 后端9: 酷我手机版（不同source标识） ===\n  {\n    name: '酷我手机版',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }\n      const br = brMap[quality]\n      if (!br) throw new Error('酷我手机版 不支持的音质')\n      const res = await httpFetch('https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid=' + songmid + '&br=' + br, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      if (d && d.code === 200 && d.data && d.data.surl) return d.data.surl\n      throw new Error('酷我手机版: 无数据')\n    },\n  },\n\n  // === 后端10: 酷我车机版（不同source标识） ===\n  {\n    name: '酷我车机版',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }\n      const br = brMap[quality]\n      if (!br) throw new Error('酷我车机版 不支持的音质')\n      const res = await httpFetch('https://mobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk&type=convert_url_with_sign&br=' + br + '&sig=0&rid=' + songmid, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      if (d && d.code === 200 && d.data && d.data.surl) return d.data.surl\n      throw new Error('酷我车机版: 无数据')\n    },\n  },\n\n  // === 后端11: 聆澜API ===\n  {\n    name: '聆澜',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://source.shiqianjiang.cn/api/music/url?source=kw&songId=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      if (d && d.data && d.data.url) return d.data.url\n      throw new Error('聆澜: 无数据')\n    },\n  },\n\n  // === 后端12: HYWmusic API（白姬专用，103.79.184.97） ===\n  {\n    name: 'HYWmusic',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=kw&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },\n      })\n      const d = res.body\n      if (d && d.code === 200) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('HYWmusic: 无数据')\n    },\n  },\n\n  // === 后端13: 溯音酷我（oiapi.net，搜索式API，不依赖songmid） ===\n  {\n    name: '溯音酷我',\n    fetch: async (songmid, quality, musicInfo) => {\n      const brMap = { '128k': '7', '192k': '5', '320k': '5', flac: '1', flac24bit: '1' }\n      const br = brMap[quality] || '7'\n      const name = musicInfo?.name || ''\n      const singer = musicInfo?.singer || ''\n      const keyword = name + (singer ? ' ' + singer : '')\n      if (!keyword) throw new Error('溯音酷我: 缺少歌曲名')\n      const res = await httpFetch('https://oiapi.net/api/Kuwo?msg=' + encodeURIComponent(keyword) + '&n=1&br=' + br, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.data && d.data.url) return d.data.url\n      if (d && d.url) return d.url\n      throw new Error('溯音酷我: 无数据')\n    },\n  },\n\n  // === 后端14: Hello World KW API（lxmusic.xn--fiqs8s，带SHA256签名） ===\n  {\n    name: 'HelloWorld',\n    fetch: async (songmid, quality, musicInfo) => {\n      const songId = musicInfo?.rid || musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid\n      if (!songId) throw new Error('HelloWorld: 找不到歌曲ID')\n      const requestPath = '/lxmusicv4/url/kw/' + songId + '/' + quality\n      const sign = helloWorldSign(requestPath)\n      const url = HELLO_WORLD_API_URL + requestPath + '?sign=' + sign\n      const res = await httpFetch(url, {\n        method: 'GET', timeout: 10000,\n        headers: {\n          'accept': 'application/json',\n          'x-request-key': HELLO_WORLD_API_KEY,\n          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',\n        },\n      })\n      const d = res.body\n      if (d && (d.code === 0 || d.code === 200)) {\n        const musicUrl = d.data || d.url\n        if (musicUrl) return musicUrl\n      }\n      throw new Error('HelloWorld: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端xx: yunmge酷我（多码率选择，取自星澜） ===\n  { name: 'yunmge酷我', fetch: getYunmgeKw },\n\n  // === 后端xx: 星海酷我（通用聚合，取自星澜） ===\n  { name: '星海酷我', fetch: getXinghaiKw },\n]\n\n// ==================== 酷狗音乐(kg) 后端接口列表（按优先级排列） ====================\n\nconst KG_BACKENDS = [\n\n  // === 后端1: 长青海棠主后端（musicserver.haitangw.cc，取自长青SVIP音源二改版主API） ===\n  {\n    name: '长青海棠',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const hash = musicInfo?.hash || musicInfo?.songmid || songmid\n      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ source: 'kg', rid: hash, level: level }),\n      })\n      const d = res.body\n      // 响应格式: {code: 0, data: {url: \"...\"}}\n      if (d && d.code === 0 && d.data && d.data.url) return d.data.url\n      throw new Error('长青海棠: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端2: 长青SVIP直链（取自Hei Music，直接构造URL，不发起HTTP请求） ===\n  {\n    name: '长青SVIP直链',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const hash = musicInfo?.hash || musicInfo?.songmid || songmid\n      // 直接构造URL，该URL本身即为有效直链\n      const url = 'https://music.haitangw.cc/kgqq1/kg.php?type=mp3&id=' + hash + '&level=' + level\n      const res = await httpFetch(url, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('长青SVIP直链: 无数据')\n    },\n  },\n\n  // === 后端3: 长青直链（175.27.166.236，备用） ===\n  {\n    name: '长青直链',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const hash = musicInfo?.hash || songmid\n      const res = await httpFetch('http://175.27.166.236/kgqq1/kg.php?type=mp3&id=' + hash + '&level=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('长青直链: 无数据')\n    },\n  },\n\n  // === 后端4: 长青POST（175.27.166.236 POST接口） ===\n  {\n    name: '长青POST',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const hash = musicInfo?.hash || songmid\n      const res = await httpFetch('http://175.27.166.236/kgqq1/kg.php', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ source: 'kg', id: hash, level: level }),\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('长青POST: 无数据')\n    },\n  },\n\n  // === 后端5: 星海音乐源主后端（yy.zddyr.top） ===\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || (musicInfo?._types?.[quality]?.hash) || songmid\n      const albumId = musicInfo?.albumId || ''\n      const mainHash = hash\n      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=kg&quality=' + quality + '&songmid=' + (musicInfo?.songmid || songmid) + '&albumId=' + albumId + '&mainHash=' + mainHash + '&hash=' + hash, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端6: 星海音乐源备用后端（zrcdy） ===\n  {\n    name: '星海备后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=kg&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海备后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端7: 聚合API（lerd.dpdns.org） ===\n  {\n    name: '聚合API',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.music.lerd.dpdns.org/kg', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('聚合API: 无数据')\n    },\n  },\n\n  // === 后端8: Hello World KG API（lxmusic.xn--fiqs8s，带SHA256签名） ===\n  {\n    name: 'HelloWorld',\n    fetch: async (songmid, quality, musicInfo) => {\n      const songId = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid\n      if (!songId) throw new Error('HelloWorld: 找不到歌曲ID')\n      const requestPath = '/lxmusicv4/url/kg/' + songId + '/' + quality\n      const sign = helloWorldSign(requestPath)\n      const url = HELLO_WORLD_API_URL + requestPath + '?sign=' + sign\n      const res = await httpFetch(url, {\n        method: 'GET', timeout: 10000,\n        headers: {\n          'accept': 'application/json',\n          'x-request-key': HELLO_WORLD_API_KEY,\n          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',\n        },\n      })\n      const d = res.body\n      if (d && (d.code === 0 || d.code === 200)) {\n        const musicUrl = d.data || d.url\n        if (musicUrl) return musicUrl\n      }\n      throw new Error('HelloWorld: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端9: 妖狐API ===\n  {\n    name: '妖狐',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.yaohud.cn/api/music/kgvip?id=' + songmid + '&level=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('妖狐: 无数据')\n    },\n  },\n\n  // === 后端10: 念心KG ===\n  {\n    name: '念心KG',\n    fetch: async (songmid, quality) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const res = await httpFetch('https://music.nxinxz.com/kgqq/kg.php?id=' + songmid + '&level=' + level + '&type=mp3', {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      throw new Error('念心KG: 无数据')\n    },\n  },\n\n  // === 后端11: ChKsZ 聚合API ===\n  {\n    name: 'ChKsZ',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.chksz.top/api', {\n        method: 'POST', timeout: 8000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ source: 'kg', songmid, quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('ChKsZ: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端12: 海棠API（使用KG_LEVEL_MAP修正master音质） ===\n  {\n    name: '海棠API',\n    fetch: async (songmid, quality, musicInfo) => {\n      const level = KG_LEVEL_MAP[quality] || 'standard'\n      const hash = musicInfo?.hash || (musicInfo?._types?.[quality]?.hash) || songmid\n      const res = await httpFetch('https://musicapi.haitangw.net/kgqq/kg.php?type=json&id=' + hash + '&level=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      const url = extractUrl(d, [['url'], ['data', 'url']])\n      if (url) return url\n      throw new Error('海棠API: 无数据')\n    },\n  },\n\n  // === 后端13: 酷狗官方API（直接调用酷狗官方接口） ===\n  {\n    name: '酷狗官方',\n    fetch: async (songmid, quality, musicInfo) => {\n      const hash = musicInfo?.hash || songmid\n      const albumId = musicInfo?.albumId || ''\n      const res = await httpFetch('https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=' + hash + '&platid=4&album_id=' + albumId + '&mid=00000000000000000000000000000000', {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },\n      })\n      const d = res.body\n      if (d && d.status === 1 && d.data && d.data.play_backup_url) return d.data.play_backup_url\n      if (d && d.status === 1 && d.data && d.data.play_url) return d.data.play_url\n      throw new Error('酷狗官方: 无数据')\n    },\n  },\n\n  // === 后端14: 聆澜API ===\n  {\n    name: '聆澜',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://source.shiqianjiang.cn/api/music/url?source=kg&songId=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      if (d && d.data && d.data.url) return d.data.url\n      throw new Error('聆澜: 无数据')\n    },\n  },\n\n  // === 后端15: HYWmusic API（白姬专用，103.79.184.97） ===\n  {\n    name: 'HYWmusic',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=kg&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },\n      })\n      const d = res.body\n      if (d && d.code === 200) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('HYWmusic: 无数据')\n    },\n  },\n\n  // === 后端16: GD Studio API ===\n  {\n    name: 'GDStudio',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128', '320k': '320', flac: '740', flac24bit: '999', hires: '999' }\n      const br = brMap[quality] || '128'\n      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?types=url&source=kg&id=' + songmid + '&br=' + br, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.url) return d.url\n      throw new Error('GDStudio: 无数据')\n    },\n  },\n\n  // === 后端xx: 星海酷狗（通用聚合，取自星澜） ===\n  { name: '星海酷狗', fetch: getXinghaiKg },\n\n  // === 后端xx: 念心酷狗（多码率，取自星澜） ===\n  { name: '念心酷狗', fetch: getNianxinKg },\n]\n\n// ==================== 咪咕音乐(mg) 后端接口列表（按优先级排列） ====================\n\nconst MG_BACKENDS = [\n\n  // === 后端1: 星海音乐源主后端（yy.zddyr.top） ===\n  {\n    name: '星海主后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=migu&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海主后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端2: 星海音乐源备用后端（zrcdy） ===\n  {\n    name: '星海备后端',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=migu&songmid=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      throw new Error('星海备后端: ' + (d?.msg || '无数据'))\n    },\n  },\n\n  // === 后端3: 聚合API（lerd.dpdns.org） ===\n  {\n    name: '聚合API',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://api.music.lerd.dpdns.org/mg', {\n        method: 'POST', timeout: 10000,\n        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },\n        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.data && d.data.url) return d.data.url\n      throw new Error('聚合API: 无数据')\n    },\n  },\n\n  // === 后端4: GD Studio API ===\n  {\n    name: 'GDStudio',\n    fetch: async (songmid, quality) => {\n      const brMap = { '128k': '128', '320k': '320', flac: '1000' }\n      const br = brMap[quality] || '128'\n      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?types=url&source=migu&id=' + songmid + '&br=' + br, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.url) return d.url\n      throw new Error('GDStudio: 无数据')\n    },\n  },\n\n  // === 后端5: Migu直接源（Hei Music） ===\n  {\n    name: 'Migu直接源',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch('https://music.migu.cn/v3/api/music/audioPlayer/getPlayInfo?copyrightId=' + encodeURIComponent(String(songmid)) + '&level=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Referer: 'https://music.migu.cn/' },\n      })\n      const d = res.body\n      if (d && d.data && d.data.playUrl) return d.data.playUrl\n      if (d && d.url) return d.url\n      if (d && d.playUrl) return d.playUrl\n      throw new Error('Migu直接源: 无数据')\n    },\n  },\n\n  // === 后端6: Migu API（Hei Music） ===\n  {\n    name: 'Migu API',\n    fetch: async (songmid, quality) => {\n      const levelMap = { '128k': 'PQ', '320k': 'HQ', flac: 'SQ', flac24bit: 'ZQ' }\n      const level = levelMap[quality] || 'HQ'\n      const res = await httpFetch('https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.2?copyrightId=' + encodeURIComponent(String(songmid)) + '&quality=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36', Referer: 'https://app.c.nf.migu.cn/' },\n      })\n      const d = res.body\n      if (d && d.data && d.data.url) return d.data.url\n      if (d && d.url) return d.url\n      if (d && d.data && d.data.playUrl) return d.data.playUrl\n      throw new Error('Migu API: 无数据')\n    },\n  },\n\n  // === 后端7: 星海后端（Hei Music xhbackend） ===\n  {\n    name: '星海后端',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch('https://api.xinghai-backend.cn/migu?id=' + encodeURIComponent(String(songmid)) + '&quality=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      if (d && d.data && d.data.url) return d.data.url\n      throw new Error('星海后端: 无数据')\n    },\n  },\n\n  // === 后端8: 长青直链（haitangw） ===\n  {\n    name: '长青直链',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch('https://music.haitangw.cc/musicapi/mg.php?type=mp3&id=' + encodeURIComponent(String(songmid)) + '&level=' + level, {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('长青直链: 无数据')\n    },\n  },\n\n  // === 后端9: 念心直链 ===\n  {\n    name: '念心直链',\n    fetch: async (songmid, quality) => {\n      const level = qualityToLevel(quality)\n      const res = await httpFetch('http://music.nxinxz.com/mg.php?id=' + encodeURIComponent(String(songmid)) + '&level=' + level + '&type=mp3', {\n        method: 'GET', timeout: 8000,\n        headers: { 'User-Agent': 'Mozilla/5.0' },\n      })\n      const d = res.body\n      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d\n      if (d && d.url) return d.url\n      throw new Error('念心直链: 无数据')\n    },\n  },\n\n  // === 后端10: 聆澜API ===\n  {\n    name: '聆澜',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch('https://source.shiqianjiang.cn/api/music/url?source=mg&songId=' + songmid + '&quality=' + quality, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },\n      })\n      const d = res.body\n      if (d && d.code === 200 && d.url) return d.url\n      if (d && d.data && d.data.url) return d.data.url\n      throw new Error('聆澜: 无数据')\n    },\n  },\n\n  // === 后端11: HYWmusic API（白姬专用，103.79.184.97） ===\n  {\n    name: 'HYWmusic',\n    fetch: async (songmid, quality) => {\n      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=mg&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {\n        method: 'GET', timeout: 10000,\n        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },\n      })\n      const d = res.body\n      if (d && d.code === 200) {\n        if (d.url) return d.url\n        if (d.data && d.data.url) return d.data.url\n      }\n      throw new Error('HYWmusic: 无数据')\n    },\n  },\n\n  // === 后端xx: 星海咪咕（通用聚合，取自星澜） ===\n  { name: '星海咪咕', fetch: getXinghaiMg },\n]\n\n// ==================== 获取音乐URL（优先级窗口并发，语义与原串行一致） ====================\n\n// 杰翔安全加速：把后端按「优先级窗口」并发请求，但只采纳「最小索引(最高优先级)成功者」。\n// 这样最终返回的 URL 与「串行按优先级逐个尝试」在数学上完全一致（不会让快但失效的低优先级后端抢先），\n// 仅把「逐个等」变成「每窗口并行等」，大幅缩短等待；不改变洛雪对 musicUrl 的校验语义。\n// 纪律：单个后端的 fetch/签名逻辑原样调用 —— 不并发竞速(firstSuccess)、不拦 4xx、不硬拒 URL、不动 KW 索引选择。\nconst CONCURRENCY = 4 // 单窗口同时发起的后端数；本窗口全军覆没才降级到下一窗口，避免无效等待\nconst isPlayableUrl = (u) => typeof u === 'string' && /^https?:\\/\\//i.test(u.trim()) // 仅做「像不像直链」的兜底，不替代洛雪自身的可达性探测\n\nconst handleGetMusicUrl = async (source, musicInfo, quality) => {\n  const songId = musicInfo.hash ?? musicInfo.songmid ?? musicInfo.id\n  if (!songId) throw new Error('无法获取歌曲ID')\n\n  let backends = {\n    tx: TX_BACKENDS,\n    wy: WY_BACKENDS,\n    kw: KW_BACKENDS,\n    kg: KG_BACKENDS,\n    mg: MG_BACKENDS,\n  }[source]\n\n  if (!backends) throw new Error('未知音源: ' + source)\n\n  // 酷我音乐：高音质（atmos/atmos_plus/master）走流媒体直链，普通音质走星海等其他后端（保持原版索引逻辑不变）\n  if (source === 'kw') {\n    const highQuality = ['atmos', 'atmos_plus', 'master']\n    if (highQuality.includes(quality)) {\n      backends = [backends[0]]\n    } else {\n      backends = backends.filter((_, i) => i !== 0)\n    }\n  }\n\n  const errors = []\n  const B = backends.length\n\n  // 优先级竞价窗口：每窗口最多 CONCURRENCY 个后端并发请求，但一旦「最高优先级(最小索引)成功者」可确定就立即返回，\n  // 不再等同窗口内排在它后面的慢后端——这正是此前比原版慢的根因（Promise.allSettled 会傻等窗口里最慢的那个）。\n  // 返回结果与「串行按优先级逐个尝试」完全一致：只有 backends[0..i-1] 全失败且 backends[i] 成功才采用 i，不改变洛雪对 musicUrl 的校验语义。\n  const raceWindow = (indices) => new Promise((resolve) => {\n    const outcomes = {} // i -> url(成功) | null(失败/非直链)\n    const decide = () => {\n      for (const i of indices) {\n        if (!(i in outcomes)) return        // 更低优先级的后端还没结果，不能下结论，继续等\n        if (outcomes[i]) {                   // 当前最低优先级已成功 -> 采用它（更高优先级无需再等）\n          console.log('[' + source + '] ' + backends[i].name + ' 成功')\n          resolve(outcomes[i])\n          return\n        }\n        // 当前最低优先级失败 -> 看下一个更高优先级\n      }\n      resolve(null) // 本窗口全部失败\n    }\n    indices.forEach((i) => {\n      backends[i].fetch(songId, quality, musicInfo).then(\n        (url) => {\n          const u = isPlayableUrl(url) ? url : null\n          if (!u) { errors.push(backends[i].name + ': 返回非直链'); console.log('[' + source + '] ' + backends[i].name + ' 返回非直链') }\n          outcomes[i] = u\n          decide()\n        },\n        (e) => {\n          const msg = e && e.message ? e.message : String(e)\n          errors.push(backends[i].name + ': ' + msg)\n          console.log('[' + source + '] ' + backends[i].name + ' 失败: ' + msg)\n          outcomes[i] = null\n          decide()\n        }\n      )\n    })\n  })\n\n  for (let start = 0; start < B; start += CONCURRENCY) {\n    const end = Math.min(start + CONCURRENCY, B)\n    const indices = []\n    for (let i = start; i < end; i++) indices.push(i)\n    const win = await raceWindow(indices) // 本窗口内有成功则立即返回；全失败才降级下一窗口\n    if (win) return win\n  }\n\n  throw new Error('所有后端均失败（共' + B + '个）\\n' + errors.join('\\n'))\n}\n\n// ==================== 注册请求事件 ====================\n\non(EVENT_NAMES.request, ({ action, source, info }) => {\n  switch (action) {\n    case 'musicUrl':\n      return handleGetMusicUrl(source, info.musicInfo, info.type)\n        .then((data) => Promise.resolve(data))\n        .catch((err) => Promise.reject(err))\n    default:\n      return Promise.reject('action not support: ' + action)\n  }\n})\n\n// ==================== 初始化音源 ====================\n\nconst musicSources = {}\nMUSIC_SOURCE.forEach((item) => {\n  const nameMap = {\n    tx: 'QQ音乐',\n    wy: '网易云音乐',\n    kw: '酷我音乐',\n    kg: '酷狗音乐',\n    mg: '咪咕音乐',\n  }\n  musicSources[item] = {\n    name: nameMap[item] || item,\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: MUSIC_QUALITY[item],\n  }\n})\n\nsend(EVENT_NAMES.inited, {\n  status: true,\n  openDevTools: false,\n  sources: musicSources,\n})\n\nconsole.log('[QQ音乐+网易云音乐+酷我+酷狗+咪咕聚合音源 v4.4.1] 已加载完成')\nconsole.log('[QQ音乐] 后端数: ' + TX_BACKENDS.length + ' Cookie: ' + (HAS_TX_COOKIE ? '已配置' : '未配置'))\nconsole.log('[网易云音乐] 后端数: ' + WY_BACKENDS.length + ' Cookie: ' + (HAS_WY_COOKIE ? '已配置' : '未配置'))\nconsole.log('[酷我音乐] 后端数: ' + KW_BACKENDS.length)\nconsole.log('[酷狗音乐] 后端数: ' + KG_BACKENDS.length + ' 主API: 长青海棠')\nconsole.log('[咪咕音乐] 后端数: ' + MG_BACKENDS.length)\n"},
    run: function(lx, globalThis, window, self, console) {
;
/*!
 * @name 杰翔聚合音源
 * @description 全平台支持flac，wy，qq，kw，kg支持母带
 * @version 2.3.0
 * @author https://qm.qq.com/cgi-bin/qm/qr?k=dEBGYbmu1lIRp7bAgHFim0W1uDsYl9v5&jump_from=webapi&authKey=fmTG96MhfqDQ5KARA/OvnuWAigCAloClvYhtSiEQd0jQneXmGons54BwlAh1+bUi
 * @homepage https://github.com/haonanren118/jiexiang-Music-Source
 * @license MIT
 * @update 2026-09-13
 * @changelog
    1.修复wy音源
    2.新增QQ越权
 */


const { EVENT_NAMES, request, on, send, utils, env, version, currentScriptInfo } = globalThis.lx

// ==================== 解析头部注解 ====================

const currentScript = currentScriptInfo
  ? currentScriptInfo.rawScript
  : (typeof document !== 'undefined' ? document.currentScript?.textContent || '' : '')

const parseHeader = (str) => {
  const comment = /^\/\*!(?:.|\n)+?\*\//.exec(str)?.[0]
  if (!comment) return {}
  const result = {}
  const pairs = [
    { key: 'tx_cookie', regex: /\*\s*@tx_cookie\s+(.+)/ },
    { key: 'wy_cookie', regex: /\*\s*@wy_cookie\s+(.+)/ },
  ]
  for (const { key, regex } of pairs) {
    const match = regex.exec(comment)
    const val = match?.[1]?.trim()
    result[key] = (!val || val === 'null') ? '' : val
  }
  return result
}

const config = parseHeader(currentScript)
const TX_COOKIE = config.tx_cookie
const WY_COOKIE = config.wy_cookie
const HAS_TX_COOKIE = !!TX_COOKIE
const HAS_WY_COOKIE = !!WY_COOKIE

// ==================== 音质列表（参照ikun音源格式） ====================

const MUSIC_QUALITY = JSON.parse(HAS_TX_COOKIE && HAS_WY_COOKIE
  ? '{"tx":["128k","320k","flac","flac24bit","hires","atmos","atmos_plus","master"],"wy":["128k","320k","flac","flac24bit","hires","atmos","master"],"kw":["128k","192k","320k","flac","flac24bit"],"kg":["128k","320k","flac","hires","atmos","master"],"mg":["128k","320k","flac"]}'
  : HAS_TX_COOKIE
    ? '{"tx":["128k","320k","flac","flac24bit","hires","atmos","atmos_plus","master"],"wy":["128k","320k","flac"],"kw":["128k","192k","320k","flac","flac24bit"],"kg":["128k","320k","flac","hires","atmos","master"],"mg":["128k","320k","flac"]}'
    : HAS_WY_COOKIE
      ? '{"tx":["128k","320k","flac"],"wy":["128k","320k","flac","flac24bit","hires","atmos","master"],"kw":["128k","192k","320k","flac","flac24bit"],"kg":["128k","320k","flac","hires","atmos","master"],"mg":["128k","320k","flac"]}'
      : '{"tx":["128k","320k","flac"],"wy":["128k","320k","flac"],"kw":["128k","192k","320k","flac","flac24bit"],"kg":["128k","320k","flac","hires","atmos","master"],"mg":["128k","320k","flac"]}'
)

const MUSIC_SOURCE = Object.keys(MUSIC_QUALITY)

// ==================== 工具函数 ====================

const httpFetch = (url, options = { method: 'GET' }) => new Promise((resolve, reject) => {
  request(url, options, (err, resp) => {
    if (err) return reject(err)
    let body = resp.body
    if (typeof body === 'string') {
      const trimmed = body.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
        try { body = JSON.parse(trimmed) } catch (e) {}
      }
    }
    resolve({ body, statusCode: resp.statusCode, headers: resp.headers || {} })
  })
})

const md5 = (str) => utils.crypto.md5(str)

const randomGuid = () => {
  const hex = '0123456789abcdef'
  let guid = ''
  for (let i = 0; i < 32; i++) guid += hex[Math.floor(Math.random() * 16)]
  return guid
}

const aesEncrypt = (data, key, iv, mode) => {
  if (!version) mode = mode.split('-').pop()
  return utils.crypto.aesEncrypt(data, mode, key, iv)
}

const buf2hex = (buffer) => {
  return version
    ? utils.buffer.bufToString(buffer, 'hex')
    : [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, '0')).join('')
}

const wyEapi = (url, object) => {
  const eapiKey = 'e82ckenh8dichen8'
  const text = typeof object === 'object' ? JSON.stringify(object) : object
  const digest = md5('nobody' + url + 'use' + text + 'md5forencrypt')
  const data = url + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest
  return { params: buf2hex(aesEncrypt(data, eapiKey, '', 'aes-128-ecb')).toUpperCase() }
}

const objToForm = (obj) => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k])).join('&')

const extractUrl = (obj, paths) => {
  for (const path of paths) {
    let val = obj
    for (const key of path) {
      if (val == null) { val = undefined; break }
      val = val[key]
    }
    if (Array.isArray(val)) val = val[0]
    if (typeof val === 'string' && (val.startsWith('http://') || val.startsWith('https://'))) return val
    if (typeof val === 'string' && val.startsWith('//')) return 'https:' + val
  }
  return ''
}

const cleanUrl = (url) => {
  if (!url) return ''
  const s = String(url).replace(/\\?u0026/gi, '&').replace(/\\&/g, '&').replace(/\$/g, '&')
  const idx = s.indexOf('?')
  return idx > 0 ? s.substring(0, idx) : s
}

// ==================== 通用音质转Level工具 ====================

const qualityToLevel = (quality) => {
  const map = {
    '128k': 'standard',
    '192k': 'standard',
    '320k': 'exhigh',
    'flac': 'lossless',
    'flac24bit': 'lossless',
    'hires': 'lossless',
    'atmos': 'lossless',
    'atmos_plus': 'lossless',
    'master': 'lossless',
  }
  return map[quality] || 'standard'
}

// ==================== SHA256 工具（用于 Hello World API 签名） ====================

const sha256 = (function() {
  var HEX_CHARS = '0123456789abcdef'.split('');
  function Sha256() {
    this.blocks = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
    this.h0 = 0x6a09e667;
    this.h1 = 0xbb67ae85;
    this.h2 = 0x3c6ef372;
    this.h3 = 0xa54ff53a;
    this.h4 = 0x510e527f;
    this.h5 = 0x9b05688c;
    this.h6 = 0x1f83d9ab;
    this.h7 = 0x5be0cd19;
    this.block = this.start = this.bytes = this.hBytes = 0;
    this.finalized = this.hashed = false;
    this.first = true;
  }
  Sha256.prototype.update = function(message) {
    if (this.finalized) return;
    var notString = typeof message !== 'string';
    var blocks = this.blocks;
    for (var i = 0; i < message.length; i++) {
      if (this.hashed) {
        this.hashed = false;
        blocks[0] = this.block;
        blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;
      }
      var code = notString ? message[i] : message.charCodeAt(i);
      blocks[this.start >> 2] |= code << (24 - (this.start % 4) * 8);
      this.start++;
      if (this.start === 64) {
        this.block = blocks[16];
        this.start = 0;
        this.hash();
        this.hashed = true;
      }
    }
    this.bytes += message.length;
    if (this.bytes > 4294967295) {
      this.hBytes += this.bytes / 4294967296 << 0;
      this.bytes = this.bytes % 4294967296;
    }
    return this;
  };
  Sha256.prototype.finalize = function() {
    if (this.finalized) return;
    this.finalized = true;
    var blocks = this.blocks;
    var i = this.start;
    blocks[16] = this.block;
    blocks[i >> 2] |= 0x80 << (24 - (i % 4) * 8);
    this.block = blocks[16];
    if (i >= 56) {
      if (!this.hashed) this.hash();
      blocks[0] = this.block;
      blocks[16] = blocks[1] = blocks[2] = blocks[3] = blocks[4] = blocks[5] = blocks[6] = blocks[7] = blocks[8] = blocks[9] = blocks[10] = blocks[11] = blocks[12] = blocks[13] = blocks[14] = blocks[15] = 0;
    }
    blocks[14] = this.hBytes << 3 | this.bytes >>> 29;
    blocks[15] = this.bytes << 3;
    this.hash();
  };
  Sha256.prototype.hash = function() {
    var K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    var a = this.h0, b = this.h1, c = this.h2, d = this.h3, e = this.h4, f = this.h5, g = this.h6, h = this.h7, blocks = this.blocks;
    for (var j = 0; j < 64; j++) {
      if (j >= 16) {
        var w0 = blocks[j - 15];
        var w1 = blocks[j - 2];
        var s0 = ((w0 >>> 7) | (w0 << 25)) ^ ((w0 >>> 18) | (w0 << 14)) ^ (w0 >>> 3);
        var s1 = ((w1 >>> 17) | (w1 << 15)) ^ ((w1 >>> 19) | (w1 << 13)) ^ (w1 >>> 10);
        blocks[j] = blocks[j - 16] + s0 + blocks[j - 7] + s1;
      }
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ ((~e) & g);
      var temp1 = h + S1 + ch + K[j] + (blocks[j] >>> 0);
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var temp2 = S0 + maj;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  };
  Sha256.prototype.hex = function() {
    this.finalize();
    var h0 = this.h0, h1 = this.h1, h2 = this.h2, h3 = this.h3, h4 = this.h4, h5 = this.h5, h6 = this.h6, h7 = this.h7;
    return HEX_CHARS[(h0 >> 28) & 0x0F] + HEX_CHARS[(h0 >> 24) & 0x0F] + HEX_CHARS[(h0 >> 20) & 0x0F] + HEX_CHARS[(h0 >> 16) & 0x0F] + HEX_CHARS[(h0 >> 12) & 0x0F] + HEX_CHARS[(h0 >> 8) & 0x0F] + HEX_CHARS[(h0 >> 4) & 0x0F] + HEX_CHARS[h0 & 0x0F] + HEX_CHARS[(h1 >> 28) & 0x0F] + HEX_CHARS[(h1 >> 24) & 0x0F] + HEX_CHARS[(h1 >> 20) & 0x0F] + HEX_CHARS[(h1 >> 16) & 0x0F] + HEX_CHARS[(h1 >> 12) & 0x0F] + HEX_CHARS[(h1 >> 8) & 0x0F] + HEX_CHARS[(h1 >> 4) & 0x0F] + HEX_CHARS[h1 & 0x0F] + HEX_CHARS[(h2 >> 28) & 0x0F] + HEX_CHARS[(h2 >> 24) & 0x0F] + HEX_CHARS[(h2 >> 20) & 0x0F] + HEX_CHARS[(h2 >> 16) & 0x0F] + HEX_CHARS[(h2 >> 12) & 0x0F] + HEX_CHARS[(h2 >> 8) & 0x0F] + HEX_CHARS[(h2 >> 4) & 0x0F] + HEX_CHARS[h2 & 0x0F] + HEX_CHARS[(h3 >> 28) & 0x0F] + HEX_CHARS[(h3 >> 24) & 0x0F] + HEX_CHARS[(h3 >> 20) & 0x0F] + HEX_CHARS[(h3 >> 16) & 0x0F] + HEX_CHARS[(h3 >> 12) & 0x0F] + HEX_CHARS[(h3 >> 8) & 0x0F] + HEX_CHARS[(h3 >> 4) & 0x0F] + HEX_CHARS[h3 & 0x0F] + HEX_CHARS[(h4 >> 28) & 0x0F] + HEX_CHARS[(h4 >> 24) & 0x0F] + HEX_CHARS[(h4 >> 20) & 0x0F] + HEX_CHARS[(h4 >> 16) & 0x0F] + HEX_CHARS[(h4 >> 12) & 0x0F] + HEX_CHARS[(h4 >> 8) & 0x0F] + HEX_CHARS[(h4 >> 4) & 0x0F] + HEX_CHARS[h4 & 0x0F] + HEX_CHARS[(h5 >> 28) & 0x0F] + HEX_CHARS[(h5 >> 24) & 0x0F] + HEX_CHARS[(h5 >> 20) & 0x0F] + HEX_CHARS[(h5 >> 16) & 0x0F] + HEX_CHARS[(h5 >> 12) & 0x0F] + HEX_CHARS[(h5 >> 8) & 0x0F] + HEX_CHARS[(h5 >> 4) & 0x0F] + HEX_CHARS[h5 & 0x0F] + HEX_CHARS[(h6 >> 28) & 0x0F] + HEX_CHARS[(h6 >> 24) & 0x0F] + HEX_CHARS[(h6 >> 20) & 0x0F] + HEX_CHARS[(h6 >> 16) & 0x0F] + HEX_CHARS[(h6 >> 12) & 0x0F] + HEX_CHARS[(h6 >> 8) & 0x0F] + HEX_CHARS[(h6 >> 4) & 0x0F] + HEX_CHARS[h6 & 0x0F] + HEX_CHARS[(h7 >> 28) & 0x0F] + HEX_CHARS[(h7 >> 24) & 0x0F] + HEX_CHARS[(h7 >> 20) & 0x0F] + HEX_CHARS[(h7 >> 16) & 0x0F] + HEX_CHARS[(h7 >> 12) & 0x0F] + HEX_CHARS[(h7 >> 8) & 0x0F] + HEX_CHARS[(h7 >> 4) & 0x0F] + HEX_CHARS[h7 & 0x0F];
  };
  return function(message) {
    return new Sha256().update(message).hex();
  };
})();

const HELLO_WORLD_API_KEY = 'lxmusic';
const HELLO_WORLD_SECRET_KEY = 'JaJ?a7Nwk_Fgj?2o:znAkst';
const HELLO_WORLD_SCRIPT_MD5 = '1888f9865338afe6d5534b35171c61a4';
const HELLO_WORLD_API_URL = 'https://88.lxmusic.xn--fiqs8s';

const helloWorldSign = (requestPath) => sha256(requestPath + HELLO_WORLD_SCRIPT_MD5 + HELLO_WORLD_SECRET_KEY);

const HYW_API_BASE = 'http://103.79.184.97';
const HYW_CARD_KEY = 'MOLAN-BAIJI';

// ==================== QQ 音乐音质文件映射 ====================

const TX_FILE_CONFIG = {
  '128k': { s: 'M500', e: '.mp3', br: '128k' },
  '320k': { s: 'M800', e: '.mp3', br: '320k' },
  flac: { s: 'F000', e: '.flac', br: 'flac' },
  flac24bit: { s: 'AI00', e: '.flac', br: 'flac24bit' },
  hires: { s: 'AI00', e: '.flac', br: 'hires' },
  atmos: { s: 'AI00', e: '.flac', br: 'atmos' },
  atmos_plus: { s: 'AI00', e: '.flac', br: 'atmos' },
  master: { s: 'AI00', e: '.flac', br: 'master' },
}

// ==================== 网易云音质映射 ====================

const WY_LEVEL_MAP = {
  '128k': 'standard',
  '320k': 'exhigh',
  flac: 'lossless',
  flac24bit: 'hires',
  hires: 'hires',
  atmos: 'sky',
  master: 'jymaster',
}

const WY_BR_MAP = {
  '128k': 128000,
  '320k': 320000,
  flac: 999000,
  flac24bit: 999000,
  hires: 999001,
  atmos: 999002,
  master: 999003,
}

// ==================== 酷我音质Level映射（笒鬼鬼等专用） ====================

const KW_LEVEL_MAP = {
  '128k': '128k',
  '192k': '128k',
  '320k': '320k',
  flac: 'lossless',
  flac24bit: 'lossless',
}

// ==================== 酷狗音质Level映射（长青SVIP音源二改版专用） ====================

const KG_LEVEL_MAP = {
  '128k': 'standard',
  '192k': 'standard',
  '320k': 'exhigh',
  flac: 'lossless',
  flac24bit: 'hires',
  hires: 'hires',
  atmos: 'atmos',
  atmos_plus: 'atmos',
  master: 'clear',
}

// ==================== 酷我流媒体音质Level映射（175.27.166.236:8928 专用） ====================

const KW_STREAM_LEVEL_MAP = {
  '128k': '128k',
  '192k': '128k',
  '320k': '320k',
  flac: 'flac',
  flac24bit: 'flac',
  hires: 'hires',
  atmos: 'atmos',
  atmos_plus: 'atmos_plus',
  master: 'master',
}

// ==================== Fish API 签名工具 ====================

const FISH_DOMAIN = 'music.gdstudio.xyz'
const FISH_VERSION = '20260510'

const fishSign = async (secret) => {
  const timeRes = await httpFetch('https://' + FISH_DOMAIN + '/time', { method: 'GET', timeout: 10000 })
  const timeStr = String(Number(timeRes.body) || Date.now()).slice(0, 9)
  const signInput = FISH_DOMAIN + '|' + FISH_VERSION + '|' + timeStr + '|' + secret
  return md5(signInput).slice(-8).toUpperCase()
}

const fishPost = async (params, secret) => {
  const sign = await fishSign(secret)
  params.s = sign
  const body = objToForm(params)
  const res = await httpFetch('https://' + FISH_DOMAIN + '/api.php', {
    method: 'POST',
    timeout: 15000,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Origin: 'https://' + FISH_DOMAIN,
      Referer: 'https://' + FISH_DOMAIN + '/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: body,
  })
  return res.body
}

// ==================== 新增后端函数（取自星澜聚合音源 v3.1.1.1） ====================

// -------- QQ越权（3重策略） --------
const getQQExploit = async (songId, quality, musicInfo) => {
  const songmid = songId || musicInfo?.songmid || musicInfo?.id
  if (!songmid) throw new Error('QQ越权: 缺少 songmid')
  const mediaMid = musicInfo?.mediaMid || musicInfo?.strMediaMid || musicInfo?.media_mid || ''
  const prefixMap = { '128k':'M500','192k':'M800','320k':'M800','flac':'F000','flac24bit':'RS01','hires':'RS01','atmos':'atmosphere','atmos_plus':'atmosphere','master':'AIM00' }
  const prefix = prefixMap[quality] || 'M800'
  const extMap = { 'M500':'mp3','M800':'mp3','F000':'flac','RS01':'flac','AIM00':'mflac','atmosphere':'flac' }
  const ext = extMap[prefix] || 'mp3'
  const midForFile = mediaMid || songmid
  const qqKey = '1984LZXvCR'
  const qqUin = '1234567890'
  const pgv_pvid = Math.floor(Math.random() * 10000000000).toString()
  const qqCookie = `qm_keyst=${qqKey}; uin=o${qqUin}; pgv_pvid=${pgv_pvid}; qqmusic_key=${qqKey}; qqmusic_uin=o${qqUin}; psrf_qqaccess_token=${qqKey}; ts_uid=${pgv_pvid}; psi=${pgv_pvid}`

  // 策略A: ut.y.qq.com GetEVkey
  const filename = `${prefix}${midForFile}.${ext}`
  const bodyA = {
    comm: { ct: 19, cv: 0, guid: pgv_pvid, tmeAppID: 'qqmusic', qq: qqUin },
    hot: { method: 'CgiGetHotVkey', module: 'music.vkey.GetEVkey', param: { filename: [filename], songmid: [songmid] } },
    ekey: { method: 'GetEkey', module: 'music.vkey.GetEVkey', param: { finfo: [{ filename, mid: midForFile || '0' }] } }
  }
  try {
    const resp = await httpFetch('https://ut.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST', timeout: 8000,
      headers: { 'Content-Type': 'application/json', 'Referer': 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Cookie': qqCookie },
      body: JSON.stringify(bodyA)
    })
    const d = resp.body
    if (d?.hot?.data?.urls?.[0]?.purl) {
      return 'https://dl.stream.qqmusic.qq.com/' + d.hot.data.urls[0].purl
    }
  } catch (e) {}

  // 策略B: u.y.qq.com platform=23
  const variants = [
    { name: '双songmid', filename: `${prefix}${songmid}${songmid}.${ext}`, uin: qqUin, loginflag: 1 },
    { name: '单songmid', filename: `${prefix}${songmid}.${ext}`, uin: qqUin, loginflag: 1 },
    { name: '双空uin', filename: `${prefix}${songmid}${songmid}.${ext}`, uin: '', loginflag: 1 },
    { name: '单空uin', filename: `${prefix}${songmid}.${ext}`, uin: '', loginflag: 1 }
  ]
  for (const v of variants) {
    try {
      const param = { filename: [v.filename], songmid: [songmid], songtype: [0], uin: v.uin, loginflag: v.loginflag, platform: '23', firstlogin: 1, newver: 1, nohash: 0, cms: 0 }
      const apiData = JSON.stringify({
        comm: { uin: v.uin ? parseInt(v.uin) : 0, format: 'json', ct: 23, cv: 0, ...(v.uin ? { qq: v.uin } : {}) },
        req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param }
      })
      const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(apiData)}`
      const resp = await httpFetch(url, {
        method: 'GET', timeout: 8000,
        headers: { 'Referer': 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Cookie': qqCookie }
      })
      const d = resp.body
      if (d?.code === 0 && d?.req_0?.data?.midurlinfo?.[0]?.purl) {
        const sip = d.req_0.data.sip?.[0] || 'https://dl.stream.qqmusic.qq.com/'
        return sip + d.req_0.data.midurlinfo[0].purl
      }
    } catch (e) {}
  }

  // 策略C: ut+key 增强
  try {
    const bodyC = {
      comm: { ct: 19, cv: 0, guid: pgv_pvid, tmeAppID: 'qqmusic', qq: qqUin },
      hot: { method: 'CgiGetHotVkey', module: 'music.vkey.GetEVkey', param: { filename: [filename], songmid: [songmid] } }
    }
    const resp = await httpFetch('https://ut.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST', timeout: 8000,
      headers: { 'Content-Type': 'application/json', 'Referer': 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0 QQMusic/2201', 'Cookie': qqCookie },
      body: JSON.stringify(bodyC)
    })
    const d = resp.body
    if (d?.hot?.data?.urls?.[0]?.purl) {
      return 'https://dl.stream.qqmusic.qq.com/' + d.hot.data.urls[0].purl
    }
  } catch (e) {}

  throw new Error('QQ越权全部失败')
}

// -------- ygking QQ（全音质） --------
const getYgkingTx = async (songId, quality, musicInfo) => {
  const mid = musicInfo?.songmid || musicInfo?.strMediaMid || musicInfo?.mediaMid || songId
  if (!mid) throw new Error('ygking: 缺少 mid')
  const qMap = { '128k':'128','192k':'320','320k':'320','flac':'flac','flac24bit':'hires','hires':'hires','master':'master','atmos':'master','atmos_plus':'master' }
  const q = qMap[quality] || '320'
  const url = `https://api.ygking.cn/api/song/url?mid=${encodeURIComponent(mid)}&quality=${q}`
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 0 && d?.data?.[mid]) {
    return d.data[mid]
  }
  throw new Error('ygking 失败')
}

// -------- 残像 WY（母带） --------
const getCanxiang = async (songId, quality, musicInfo) => {
  const id = musicInfo?.songId || musicInfo?.id || songId
  const name = musicInfo?.songName || musicInfo?.name || ''
  const singer = musicInfo?.singer || ''
  const qMap = { '128k':'128k','192k':'320k','320k':'320k','flac':'flac','flac24bit':'hires','hires':'hires','master':'jymaster','atmos':'jymaster','atmos_plus':'jymaster' }
  const type = qMap[quality] || '320k'
  const token = 'canxiang_token_2026'
  let params = { token, type }
  if (id) params.id = String(id)
  else if (name) { params.msg = name + (singer ? ' ' + singer : ''); params.n = 1 }
  else throw new Error('残像: 缺少 id 或歌名')
  const query = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&')
  const url = `https://api.canxiang.cn/api/wyymusic?${query}`
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.data?.url) {
    return d.data.url
  }
  throw new Error('残像 失败')
}

// -------- 星海聚合（通用） --------
const getXinghai = async (platform, songId, quality, musicInfo) => {
  const sourceMap = { kw: 'kw', kg: 'kg', mg: 'migu' }
  const source = sourceMap[platform]
  if (!source) throw new Error('星海聚合: 不支持平台 ' + platform)
  const id = platform === 'kg' ? (musicInfo?.hash || songId) : (musicInfo?.songmid || musicInfo?.rid || songId)
  if (!id) throw new Error('星海聚合: 缺少 id')
  const name = musicInfo?.name || musicInfo?.songName || ''
  const singer = musicInfo?.singer || ''
  const qMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'flac','flac24bit':'hires','hires':'hires','master':'flac','atmos':'flac','atmos_plus':'flac' }
  const qualityParam = qMap[quality] || '320kmp3'
  const url = `https://api.xinghai.com/lx/api/?source=${source}&name=${encodeURIComponent(name + ' ' + singer)}&songmid=${encodeURIComponent(id)}&quality=${qualityParam}`
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.url) return d.url
  throw new Error('星海聚合 失败')
}
const getXinghaiKw = (songId, quality, musicInfo) => getXinghai('kw', songId, quality, musicInfo)
const getXinghaiKg = (songId, quality, musicInfo) => getXinghai('kg', songId, quality, musicInfo)
const getXinghaiMg = (songId, quality, musicInfo) => getXinghai('mg', songId, quality, musicInfo)

// -------- yunmge 酷我 --------
const getYunmgeKw = async (songId, quality, musicInfo) => {
  const id = musicInfo?.rid || musicInfo?.songmid || songId
  if (!id) throw new Error('yunmge: 缺少 id')
  const brMap = { '128k':128, '192k':192, '320k':320, 'flac':2000, 'flac24bit':2000, 'hires':4000, 'master':4000 }
  const wantBr = brMap[quality] || 320
  const url = `https://api.yunmge.com/kuwo?key=yunmge_key&token=yunmge_token&id=${encodeURIComponent(id)}`
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.data?.all_bitrates) {
    const list = d.data.all_bitrates
    const brOrder = [4000, 2000, 320, 192, 128]
    for (const br of brOrder) {
      if (br < wantBr) continue
      const item = list.find(b => b.bitrate === br || String(b.bitrate) === String(br))
      if (item && item.play_url) return item.play_url
    }
    const fallback = list.find(b => b.play_url)
    if (fallback) return fallback.play_url
  }
  throw new Error('yunmge 失败')
}

// -------- 念心酷狗 --------
const getNianxinKg = async (songId, quality, musicInfo) => {
  const hash = musicInfo?.hash || musicInfo?.songmid || songId
  if (!hash) throw new Error('念心: 缺少 hash')
  const levelMap = { '128k':'128kmp3','192k':'320kmp3','320k':'320kmp3','flac':'2000kflac','flac24bit':'4000kflac','hires':'hires','master':'4000kflac','atmos':'4000kflac','atmos_plus':'4000kflac' }
  const level = levelMap[quality] || '320kmp3'
  const url = `https://mcp.nianxinxz.com/kgqq/kg.php?id=${encodeURIComponent(hash)}&level=${level}&type=mp3`
  const resp = await httpFetch(url, { method: 'GET', timeout: 8000 })
  const d = resp.body
  if (d?.code === 200 && d?.url) return d.url
  if (typeof d === 'string' && d.startsWith('http')) return d
  throw new Error('念心 失败')
}

// ==================== QQ音乐 后端接口列表（按优先级排列） ====================

const TX_BACKENDS = [

  // === 后端1: QQ官方接口（带Cookie可解锁VIP） ===
  {
    name: 'QQ官方',
    fetch: async (songmid, quality) => {
      const fileInfo = TX_FILE_CONFIG[quality]
      if (!fileInfo) throw new Error('不支持的音质')
      const guid = randomGuid()
      const file = fileInfo.s + songmid + fileInfo.e
      const reqData = {
        req_0: {
          module: 'vkey.GetVkeyServer',
          method: 'CgiGetVkey',
          param: { filename: [file], guid, songmid: [songmid], songtype: [0], uin: '0', loginflag: HAS_TX_COOKIE ? 1 : 0, platform: '20' },
        },
        loginUin: '0',
        comm: { uin: '0', format: 'json', ct: 24, cv: 0 },
      }
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' }
      if (HAS_TX_COOKIE) headers.Cookie = TX_COOKIE
      const res = await httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', { method: 'POST', headers, body: JSON.stringify(reqData) })
      const d = res.body
      if (d && d.req_0 && d.req_0.data && d.req_0.data.midurlinfo && d.req_0.data.midurlinfo[0] && d.req_0.data.midurlinfo[0].purl) {
        const sip = d.req_0.data.sip || ['https://isure.stream.qqmusic.qq.com/']
        return sip[Math.floor(Math.random() * sip.length)] + d.req_0.data.midurlinfo[0].purl
      }
      throw new Error('QQ官方: 无数据')
    },
  },

  // === 后端2: 星海音乐源主后端（yy.zddyr.top） ===
  {
    name: '星海主后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=qq&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端3: 星海音乐源备用后端（zrcdy） ===
  {
    name: '星海备后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=qq&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海备后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端4: 溯音API（oiapi.net） ===
  {
    name: '溯音QQ',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '7', '320k': '5', flac: '4', flac24bit: '1', hires: '1', atmos: '1', master: '1' }
      const br = brMap[quality] || '7'
      const res = await httpFetch('https://oiapi.net/api/QQ_Music?key=oiapi-ef6133b7-ac2f-dc7d-878c-d3e207a82575&type=json&br=' + br + '&n=1&mid=' + songmid, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['data', 'music'], ['data', 'url'], ['url']])
      if (url) return url
      throw new Error('溯音QQ: 无数据')
    },
  },

  // === 后端5: xcvts API（fish源主用） ===
  {
    name: 'xcvts',
    fetch: async (songmid, quality) => {
      const apiKeys = ['78993344b9bf1105655599009cdba3d2', 'ce778eb0d1858edfb4b2071a115f1edf']
      const qualityMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires' }
      const q = qualityMap[quality] || 'standard'
      const errors = []
      for (const key of apiKeys) {
        try {
          const res = await httpFetch('https://api.xcvts.cn/api/music/qq?apiKey=' + key + '&mid=' + songmid + '&type=' + q, {
            method: 'GET', timeout: 10000,
            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
          })
          const d = res.body
          const url = extractUrl(d, [['data', 'music'], ['data', 'url'], ['url']])
          if (url) return url
        } catch (e) { errors.push(e.message) }
      }
      throw new Error('xcvts: ' + errors.join(' | '))
    },
  },

  // === 后端6: vkeys API ===
  {
    name: 'vkeys',
    fetch: async (songmid, quality) => {
      const qualityMap = { '128k': '8', '320k': '9', flac: '10', flac24bit: '16', hires: '14', atmos: '13', atmos_plus: '12', master: '11' }
      const q = qualityMap[quality]
      if (!q) throw new Error('vkeys 不支持的音质')
      const res = await httpFetch('https://api.vkeys.cn/v2/music/tencent/geturl?mid=' + songmid + '&quality=' + q, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.data && d.data.url) return d.data.url
      if (d && d.url) return d.url
      throw new Error('vkeys: 无数据')
    },
  },

  // === 后端7: vkeys 旧版API ===
  {
    name: 'vkeys旧版',
    fetch: async (songmid, quality) => {
      const qualityMap = { '128k': '8', '320k': '9', flac: '10', flac24bit: '16', hires: '14', atmos: '13', atmos_plus: '12', master: '11' }
      const q = qualityMap[quality]
      if (!q) throw new Error('vkeys旧版 不支持的音质')
      const res = await httpFetch('https://api.vkeys.cn/music/tencent/song/link?mid=' + songmid + '&quality=' + q, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['data', 'url'], ['url']])
      if (url) return url
      throw new Error('vkeys旧版: 无数据')
    },
  },

  // === 后端8: 柳云API（liuyunidc） ===
  {
    name: '柳云API',
    fetch: async (songmid, quality) => {
      const qualityMap = { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'master', hires: 'atmos', atmos: 'atmos', atmos_plus: 'atmos', master: 'master' }
      const q = qualityMap[quality] || '128k'
      // 先获取card密钥
      let card = ''
      try {
        const cardRes = await httpFetch('https://github.com/CharlesPikachu/musicdl/releases/download/keys/baimusic.txt', { method: 'GET', timeout: 5000 })
        card = String(cardRes.body || '').trim()
      } catch (e) {}
      const res = await httpFetch('https://api.liuyunidc.cn/baimusic/musicurl.php?source=tx&musicId=' + songmid + '&quality=' + q + (card ? '&card=' + encodeURIComponent(card) : ''), {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Referer: 'http://api.liuyunidc.cn/baimusic/' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('柳云API: 无数据')
    },
  },

  // === 后端9: 317ak API ===
  {
    name: '317ak',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '5', '320k': '6', flac: '8', flac24bit: '7', hires: '9', atmos: '10', atmos_plus: '10', master: '10' }
      const br = brMap[quality] || '5'
      const res = await httpFetch('https://api.317ak.cn/api/yinyue/qqyinyue?ckey=ZK76QJCIH5PPICJOOXUH&i=' + songmid + '&br=' + br + '&type=json&lrc=1', {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('317ak: 无数据')
    },
  },

  // === 后端10: nki.pw API（flac用） ===
  {
    name: 'nki',
    fetch: async (songmid, quality) => {
      if (quality !== 'flac') throw new Error('nki仅支持flac')
      const apiKeys = ['28fece925439b052792a97989c870ced3803a71c6b534f71e5a5338b2d31ef8', 'c4c4f5fc36bad4cacb98839e14fea40277b35ea2eb1babdad7bbde128400f3b1']
      const errors = []
      for (const key of apiKeys) {
        try {
          const res = await httpFetch('https://api.nki.pw/API/music_open_api.php?mid=' + songmid + '&apikey=' + key, {
            method: 'GET', timeout: 10000,
            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
          })
          const d = res.body
          const url = extractUrl(d, [['song_play_url_sq'], ['song_play_url_pq'], ['song_play_url_hq'], ['song_play_url'], ['song_play_url_standard']])
          if (url) return url
        } catch (e) { errors.push(e.message) }
      }
      throw new Error('nki: ' + errors.join(' | '))
    },
  },

  // === 后端11: tang.api.s01s.cn（flac用） ===
  {
    name: 'tang',
    fetch: async (songmid, quality) => {
      if (quality !== 'flac') throw new Error('tang仅支持flac')
      const res = await httpFetch('https://tang.api.s01s.cn/music_open_api.php?mid=' + songmid, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['song_play_url_sq'], ['song_play_url_pq'], ['song_play_url_hq'], ['song_play_url'], ['song_play_url_standard']])
      if (url) return url
      throw new Error('tang: 无数据')
    },
  },

  // === 后端12: 玉宁熙API ===
  {
    name: '玉宁熙',
    fetch: async (songmid, quality) => {
      const qualityMap = { '128k': '标准', '320k': 'HQ', flac: 'SQ', flac24bit: '母带', hires: '母带', atmos: '母带', master: '母带' }
      const q = qualityMap[quality] || '标准'
      const res = await httpFetch('https://api-v2.yuafeng.cn/API/qqmusic.php?type=' + encodeURIComponent(q) + '&mid=' + songmid + '&apikey=3ff23523e47465224a3f48579acf41f241540ce04b6cc0b94164f37a5b6299d5', {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.data && d.data.music) return d.data.music
      throw new Error('玉宁熙: 无数据')
    },
  },

  // === 后端13: 收集の聚合接口（cyapi） ===
  {
    name: '收集聚合',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://cyapi.top/API/qq_music.php?apikey=1ffdf5733f5d538760e63d7e46ba17438d9f7b9dfc18c51be1109386fd74c3a1&type=json&mid=' + songmid, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.url) return d.url
      throw new Error('收集聚合: 无数据')
    },
  },

  // === 后端14: 88.lxmusic（独家音源v3/v4） ===
  {
    name: 'lxmusic88',
    fetch: async (songmid, quality) => {
      try {
        const res = await httpFetch('https://88.lxmusic.xn--fiqs8s/lxmusicv4/url/tx/' + songmid + '/' + quality, {
          method: 'GET', timeout: 8000,
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'x-request-key': 'lxmusic' },
        })
        const d = res.body
        if (d && (d.code === 0 || d.code === 200) && d.data) return d.data
        if (d && d.url) return d.url
      } catch (e) {}
      // 降级到v3
      const res = await httpFetch('https://88.lxmusic.xn--fiqs8s/lxmusicv3/url/tx/' + songmid + '/' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.data) return d.data
      throw new Error('lxmusic88: 无数据')
    },
  },

  // === 后端15: 长青SVIP 海棠直链 ===
  {
    name: '长青直链',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('http://175.27.166.236/kgqq1/qq.php?type=mp3&id=' + songmid + '&level=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('长青直链: 无数据')
    },
  },

  // === 后端16: nxinxz 念心直链 ===
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://music.nxinxz.com/kgqq/tx.php?id=' + songmid + '&level=' + quality + '&type=mp3', {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },

  // === 后端17: 妖狐API ===
  {
    name: '妖狐',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.yaohud.cn/api/music/qq_plus?id=' + songmid + '&level=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('妖狐: 无数据')
    },
  },

  // === 后端18: GD Studio API ===
  {
    name: 'GDStudio',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128', '320k': '320', flac: '740', flac24bit: '999', hires: '999' }
      const br = brMap[quality] || '128'
      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?types=url&source=qq&id=' + songmid + '&br=' + br, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.url) return d.url
      throw new Error('GDStudio: 无数据')
    },
  },

  // === 后端19: ChKsZ 聚合API ===
  {
    name: 'ChKsZ',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.chksz.top/api', {
        method: 'POST', timeout: 8000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ source: 'qq', songmid, quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('ChKsZ: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端20: Huibq API ===
  {
    name: 'Huibq',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://lxmusicapi.onrender.com/url/tx/' + songmid + '/' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Request-Key': 'share-v3' },
      })
      const d = res.body
      if (d && d.code === 0) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('Huibq: 无数据')
    },
  },

  // === 后端21: 聚合API（lerd.dpdns.org） ===
  {
    name: '聚合API',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.music.lerd.dpdns.org/tx', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('聚合API: 无数据')
    },
  },

  // === 后端22: Fish API（gdstudio POST） ===
  {
    name: 'FishAPI',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }
      const br = brMap[quality]
      if (!br) throw new Error('FishAPI 不支持的音质')
      const result = await fishPost({ types: 'url', id: songmid, source: 'qq', br: br }, encodeURIComponent(songmid))
      const url = result && result.url ? cleanUrl(String(result.url)) : ''
      if (url.startsWith('http')) return url
      throw new Error('FishAPI: 无数据')
    },
  },

  // === 后端23: 汽水VIP API ===
  {
    name: '汽水VIP',
    fetch: async (songmid, quality) => {
      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires' }
      const level = levelMap[quality] || 'standard'
      const res = await httpFetch('https://api.vsaa.cn/api/music.qishui.vip?act=song&id=' + songmid + '&quality=' + level, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['data', 'data', 0, 'url'], ['data', 'data', 'url'], ['data', 'url'], ['url']])
      if (url) return url
      throw new Error('汽水VIP: 无数据')
    },
  },

  // === 后端24: HYWmusic API（白姬专用，103.79.184.97） ===
  {
    name: 'HYWmusic',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=tx&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },
      })
      const d = res.body
      if (d && d.code === 200) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('HYWmusic: 无数据')
    },
  },

  // === 后端xx: QQ越权（3重策略，取自星澜） ===
  { name: 'QQ越权', fetch: getQQExploit },

  // === 后端xx: ygking QQ（全音质，取自星澜） ===
  { name: 'ygking QQ', fetch: getYgkingTx },
]

// ==================== 网易云音乐 后端接口列表（按优先级排列） ====================

const WY_BACKENDS = [

  // === 前端1: ikun音源API（c.wwwweb.top，取自ikun音源v26） ===
  { name: 'ikun网易云', fetch: async (songmid, quality, musicInfo) => {
      const songId = musicInfo?.hash ?? songmid
      const res = await httpFetch('https://c.wwwweb.top/music/url', {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'lx-music-request/2.9.0',
          'X-Api-Key': '',
        },
        body: { source: 'wy', musicId: songId, quality: quality },
        follow_max: 5,
      })
      const d = res.body
      if (!d || isNaN(Number(d.code))) throw new Error('ikun网易云: 未知错误')
      if (d.code === 200 && d.url) return d.url
      if (d.code === 403) throw new Error('ikun网易云: 鉴权失败')
      if (d.code === 429) throw new Error('ikun网易云: 请求过速')
      throw new Error('ikun网易云: ' + (d.message || '获取URL失败'))
    },
  },

  // === 后端1: 网易云eapi官方接口（带Cookie可解锁VIP） ===
  {
    name: '网易云官方',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const targetUrl = 'https://interface3.music.163.com/eapi/song/enhance/player/url/v1'
      const eapiUrl = '/api/song/enhance/player/url/v1'
      const payload = { ids: [Number(songmid)], level, encodeType: 'flac', immerseType: 'c51' }
      const encrypted = wyEapi(eapiUrl, payload)
      let cookieValue = 'os=pc; appver=; osver=; deviceId=pyncm!'
      if (HAS_WY_COOKIE) cookieValue = WY_COOKIE + '; ' + cookieValue
      const res = await httpFetch(targetUrl, {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154',
          Referer: 'https://music.163.com/',
          Cookie: cookieValue,
        },
        form: encrypted,
      })
      const d = res.body
      if (d && d.data && d.data[0] && d.data[0].url && !d.data[0].freeTrialInfo) return d.data[0].url
      if (d && d.data && d.data[0] && d.data[0].freeTrialInfo) throw new Error('VIP歌曲仅试听（配置Cookie后可用完整版）')
      throw new Error('网易云官方: 无数据')
    },
  },

  // === 后端2: 星海音乐源VIP接口（ChKsZ） ===
  {
    name: 'ChKsZ-VIP',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch('https://api.chksz.top/api/163_music?id=' + songmid + '&level=' + level, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Referer: 'https://cp.chksz.top/' },
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('ChKsZ-VIP: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端3: 笒鬼鬼API（cenguigui） ===
  {
    name: '笒鬼鬼',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch('https://api.cenguigui.cn/api/netease/music_v1.php?id=' + songmid + '&type=json&level=' + level, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.data && d.data.url) return d.data.url
      if (d && d.url) return d.url
      throw new Error('笒鬼鬼: 无数据')
    },
  },

  // === 后端4: 溯音API（oiapi） ===
  {
    name: '溯音163',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://oiapi.net/api/Music_163?id=' + songmid + '&type=json', {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.url) return d.url
      if (d && d.data && d.data[0] && d.data[0].url) return d.data[0].url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('溯音163: 无数据')
    },
  },

  // === 后端5: wyapi.toubiec.cn（洛雪音乐源用） ===
  {
    name: 'toubiec',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch('https://wyapi.toubiec.cn/api/music/url', {
        method: 'POST', timeout: 10000,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
          Origin: 'https://wyapi.toubiec.cn',
          Referer: 'https://wyapi.toubiec.cn/',
        },
        body: JSON.stringify({ id: songmid, level }),
      })
      const d = res.body
      if (d && d.data && d.data[0] && d.data[0].url) return d.data[0].url
      if (d && d.url) return d.url
      throw new Error('toubiec: 无数据')
    },
  },

  // === 后端6: GD Studio API ===
  {
    name: 'GDStudio',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128', '320k': '320', flac: '740', flac24bit: '999', hires: '999' }
      const br = brMap[quality] || '128'
      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light&types=url&source=netease&id=' + songmid + '&br=' + br, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.url) return d.url
      throw new Error('GDStudio: 无数据')
    },
  },

  // === 后端7: 星海音乐源主后端（yy.zddyr.top） ===
  {
    name: '星海主后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=netease&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端8: 星海音乐源备用后端（zrcdy） ===
  {
    name: '星海备后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=netease&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海备后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端9: api.bugpk.com（多平台聚合音源） ===
  {
    name: 'bugpk',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch('https://api.bugpk.com/api/163_music?type=json&ids=' + songmid + '&level=' + level, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url'], ['data', 0, 'url']])
      if (url) return url
      throw new Error('bugpk: 无数据')
    },
  },

  // === 后端10: nxinxz 念心直链 ===
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('http://music.nxinxz.com/wy.php?id=' + songmid + '&level=' + quality + '&type=mp3', {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },

  // === 后端11: 长青SVIP 直链 ===
  {
    name: '长青直链',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('http://175.27.166.236/wy1/wy.php?type=mp3&id=' + songmid + '&level=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('长青直链: 无数据')
    },
  },

  // === 后端12: 妖狐API ===
  {
    name: '妖狐',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.yaohud.cn/api/music/wyvip?id=' + songmid + '&level=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('妖狐: 无数据')
    },
  },

  // === 后端13: 88.lxmusic（独家音源v4） ===
  {
    name: 'lxmusic88',
    fetch: async (songmid, quality) => {
      const level = WY_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch('https://88.lxmusic.xn--fiqs8s/lxmusicv4/url/wy/' + songmid + '/' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'x-request-key': 'lxmusic' },
      })
      const d = res.body
      if (d && (d.code === 0 || d.code === 200)) {
        if (d.data) return d.data
        if (d.url) return d.url
      }
      throw new Error('lxmusic88: 无数据')
    },
  },

  // === 后端14: Fish API（gdstudio POST） ===
  {
    name: 'FishAPI',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': 128, '320k': 320, flac: 740, flac24bit: 999 }
      const br = brMap[quality]
      if (!br) throw new Error('FishAPI 不支持的音质')
      const result = await fishPost({ types: 'url', id: songmid, source: 'netease', br: br }, encodeURIComponent(songmid))
      const url = result && result.url ? cleanUrl(String(result.url)) : ''
      if (url.startsWith('http')) return url
      throw new Error('FishAPI: 无数据')
    },
  },

  // === 后端15: Huibq API ===
  {
    name: 'Huibq',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://lxmusicapi.onrender.com/url/wy/' + songmid + '/' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Request-Key': 'share-v3' },
      })
      const d = res.body
      if (d && d.code === 0) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('Huibq: 无数据')
    },
  },

  // === 后端16: 聚合API（lerd.dpdns.org） ===
  {
    name: '聚合API',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.music.lerd.dpdns.org/wy', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('聚合API: 无数据')
    },
  },

  // === 后端17: 汽水VIP API ===
  {
    name: '汽水VIP',
    fetch: async (songmid, quality) => {
      const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires' }
      const level = levelMap[quality] || 'standard'
      const res = await httpFetch('https://api.vsaa.cn/api/music.qishui.vip?act=song&id=' + songmid + '&quality=' + level, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['data', 'data', 0, 'url'], ['data', 'data', 'url'], ['data', 'url'], ['url']])
      if (url) return url
      throw new Error('汽水VIP: 无数据')
    },
  },

  // === 后端18: HYWmusic API（白姬专用，103.79.184.97） ===
  {
    name: 'HYWmusic',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=wy&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },
      })
      const d = res.body
      if (d && d.code === 200) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('HYWmusic: 无数据')
    },
  },

  // === 后端xx: 残像 WY（母带支持，取自星澜） ===
  { name: '残像 WY', fetch: async (songmid, quality) => {
      const info = { songId: songmid, songName: '', singer: '' }
      return getCanxiang(songmid, quality, info)
    }
  },
]

// ==================== 酷我音乐(kw) 后端接口列表（按优先级排列） ====================

const KW_BACKENDS = [

  // === 后端1: 酷我流媒体直链（175.27.166.236:8928，返回二进制音频流，取自酷我流媒体音源） ===
  // 注：该服务器atmos/atmos_plus/master返回200，其他音质返回400，但URL本身即为可播放地址，无需验证
  {
    name: '酷我流媒体',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KW_STREAM_LEVEL_MAP[quality] || 'master'
      const songIdTmp = musicInfo?.songmid || musicInfo?.id || musicInfo?.hash || musicInfo?.songId || musicInfo?.musicId || songmid
      if (!songIdTmp) throw new Error('酷我流媒体: 找不到歌曲ID')
      const songId = String(songIdTmp).trim()
      // 该URL返回二进制音频流，URL本身即为可播放地址，直接返回无需验证
      return 'http://175.27.166.236:8928/kwstream?id=' + encodeURIComponent(songId) + '&level=' + level + '&stream=1'
    },
  },

  // === 后端2: 星海音乐源主后端（yy.zddyr.top，带完整歌曲信息） ===
  {
    name: '星海主后端',
    fetch: async (songmid, quality, musicInfo) => {
      const name = musicInfo?.name || ''
      const singer = musicInfo?.singer || ''
      const interval = musicInfo?.interval || ''
      const albumName = musicInfo?.albumName || musicInfo?.album || ''
      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=kw&name=' + encodeURIComponent(name) + '&singer=' + encodeURIComponent(singer) + '&songmid=' + encodeURIComponent(songmid) + '&interval=' + encodeURIComponent(interval) + '&albumName=' + encodeURIComponent(albumName) + '&quality=' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端2: 星海音乐源备用后端（zrcdy，带完整歌曲信息） ===
  {
    name: '星海备后端',
    fetch: async (songmid, quality, musicInfo) => {
      const name = musicInfo?.name || ''
      const singer = musicInfo?.singer || ''
      const interval = musicInfo?.interval || ''
      const albumName = musicInfo?.albumName || musicInfo?.album || ''
      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=kw&name=' + encodeURIComponent(name) + '&singer=' + encodeURIComponent(singer) + '&songmid=' + encodeURIComponent(songmid) + '&interval=' + encodeURIComponent(interval) + '&albumName=' + encodeURIComponent(albumName) + '&quality=' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海备后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端3: 笒鬼鬼API（cenguigui） ===
  {
    name: '笒鬼鬼',
    fetch: async (songmid, quality) => {
      const level = KW_LEVEL_MAP[quality] || '128k'
      const res = await httpFetch('https://api.cenguigui.cn/api/kuwo/music_v1.php?id=' + songmid + '&type=song&format=json&level=' + level, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['data', 'url'], ['url']])
      if (url) return url
      throw new Error('笒鬼鬼: 无数据')
    },
  },

  // === 后端4: 聚合API（lerd.dpdns.org） ===
  {
    name: '聚合API',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.music.lerd.dpdns.org/kw', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('聚合API: 无数据')
    },
  },

  // === 后端5: 妖狐API ===
  {
    name: '妖狐',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.yaohud.cn/api/music/kwvip?id=' + songmid + '&level=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('妖狐: 无数据')
    },
  },

  // === 后端6: 长青直链 ===
  {
    name: '长青直链',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch('http://175.27.166.236/kgqq1/kw.php?type=mp3&id=' + songmid + '&level=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('长青直链: 无数据')
    },
  },

  // === 后端7: 念心直链 ===
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch('https://music.nxinxz.com/kgqq/kw.php?id=' + songmid + '&level=' + level + '&type=mp3', {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },

  // === 后端8: 酷我官方接口（KuwoDES格式，surl=1） ===
  {
    name: '酷我官方',
    fetch: async (songmid, quality, musicInfo) => {
      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }
      const br = brMap[quality]
      if (!br) throw new Error('酷我官方 不支持的音质')
      let rid = musicInfo?.rid || ''
      if (!rid && musicInfo?.musicrid) rid = String(musicInfo.musicrid).replace(/^MUSIC_/, '')
      if (!rid) rid = songmid
      // 使用KuwoDES格式，surl=1让服务器返回surl字段
      const res = await httpFetch('https://mobi.kuwo.cn/mobi.s?f=web&rid=' + rid + '&br=' + br + '&source=jiakong&type=convert_url_with_sign&surl=1', {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.114 Mobile Safari/537.36' },
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.surl) return d.data.surl
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('酷我官方: 无数据')
    },
  },

  // === 后端9: 酷我手机版（不同source标识） ===
  {
    name: '酷我手机版',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }
      const br = brMap[quality]
      if (!br) throw new Error('酷我手机版 不支持的音质')
      const res = await httpFetch('https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid=' + songmid + '&br=' + br, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      if (d && d.code === 200 && d.data && d.data.surl) return d.data.surl
      throw new Error('酷我手机版: 无数据')
    },
  },

  // === 后端10: 酷我车机版（不同source标识） ===
  {
    name: '酷我车机版',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac' }
      const br = brMap[quality]
      if (!br) throw new Error('酷我车机版 不支持的音质')
      const res = await httpFetch('https://mobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk&type=convert_url_with_sign&br=' + br + '&sig=0&rid=' + songmid, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      if (d && d.code === 200 && d.data && d.data.surl) return d.data.surl
      throw new Error('酷我车机版: 无数据')
    },
  },

  // === 后端11: 聆澜API ===
  {
    name: '聆澜',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://source.shiqianjiang.cn/api/music/url?source=kw&songId=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('聆澜: 无数据')
    },
  },

  // === 后端12: HYWmusic API（白姬专用，103.79.184.97） ===
  {
    name: 'HYWmusic',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=kw&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },
      })
      const d = res.body
      if (d && d.code === 200) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('HYWmusic: 无数据')
    },
  },

  // === 后端13: 溯音酷我（oiapi.net，搜索式API，不依赖songmid） ===
  {
    name: '溯音酷我',
    fetch: async (songmid, quality, musicInfo) => {
      const brMap = { '128k': '7', '192k': '5', '320k': '5', flac: '1', flac24bit: '1' }
      const br = brMap[quality] || '7'
      const name = musicInfo?.name || ''
      const singer = musicInfo?.singer || ''
      const keyword = name + (singer ? ' ' + singer : '')
      if (!keyword) throw new Error('溯音酷我: 缺少歌曲名')
      const res = await httpFetch('https://oiapi.net/api/Kuwo?msg=' + encodeURIComponent(keyword) + '&n=1&br=' + br, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.data && d.data.url) return d.data.url
      if (d && d.url) return d.url
      throw new Error('溯音酷我: 无数据')
    },
  },

  // === 后端14: Hello World KW API（lxmusic.xn--fiqs8s，带SHA256签名） ===
  {
    name: 'HelloWorld',
    fetch: async (songmid, quality, musicInfo) => {
      const songId = musicInfo?.rid || musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!songId) throw new Error('HelloWorld: 找不到歌曲ID')
      const requestPath = '/lxmusicv4/url/kw/' + songId + '/' + quality
      const sign = helloWorldSign(requestPath)
      const url = HELLO_WORLD_API_URL + requestPath + '?sign=' + sign
      const res = await httpFetch(url, {
        method: 'GET', timeout: 10000,
        headers: {
          'accept': 'application/json',
          'x-request-key': HELLO_WORLD_API_KEY,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      })
      const d = res.body
      if (d && (d.code === 0 || d.code === 200)) {
        const musicUrl = d.data || d.url
        if (musicUrl) return musicUrl
      }
      throw new Error('HelloWorld: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端xx: yunmge酷我（多码率选择，取自星澜） ===
  { name: 'yunmge酷我', fetch: getYunmgeKw },

  // === 后端xx: 星海酷我（通用聚合，取自星澜） ===
  { name: '星海酷我', fetch: getXinghaiKw },
]

// ==================== 酷狗音乐(kg) 后端接口列表（按优先级排列） ====================

const KG_BACKENDS = [

  // === 后端1: 长青海棠主后端（musicserver.haitangw.cc，取自长青SVIP音源二改版主API） ===
  {
    name: '长青海棠',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const hash = musicInfo?.hash || musicInfo?.songmid || songmid
      const res = await httpFetch('https://musicserver.haitangw.cc/v1/music/resolve-url', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ source: 'kg', rid: hash, level: level }),
      })
      const d = res.body
      // 响应格式: {code: 0, data: {url: "..."}}
      if (d && d.code === 0 && d.data && d.data.url) return d.data.url
      throw new Error('长青海棠: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端2: 长青SVIP直链（取自Hei Music，直接构造URL，不发起HTTP请求） ===
  {
    name: '长青SVIP直链',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const hash = musicInfo?.hash || musicInfo?.songmid || songmid
      // 直接构造URL，该URL本身即为有效直链
      const url = 'https://music.haitangw.cc/kgqq1/kg.php?type=mp3&id=' + hash + '&level=' + level
      const res = await httpFetch(url, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('长青SVIP直链: 无数据')
    },
  },

  // === 后端3: 长青直链（175.27.166.236，备用） ===
  {
    name: '长青直链',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const hash = musicInfo?.hash || songmid
      const res = await httpFetch('http://175.27.166.236/kgqq1/kg.php?type=mp3&id=' + hash + '&level=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('长青直链: 无数据')
    },
  },

  // === 后端4: 长青POST（175.27.166.236 POST接口） ===
  {
    name: '长青POST',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const hash = musicInfo?.hash || songmid
      const res = await httpFetch('http://175.27.166.236/kgqq1/kg.php', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ source: 'kg', id: hash, level: level }),
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('长青POST: 无数据')
    },
  },

  // === 后端5: 星海音乐源主后端（yy.zddyr.top） ===
  {
    name: '星海主后端',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || (musicInfo?._types?.[quality]?.hash) || songmid
      const albumId = musicInfo?.albumId || ''
      const mainHash = hash
      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=kg&quality=' + quality + '&songmid=' + (musicInfo?.songmid || songmid) + '&albumId=' + albumId + '&mainHash=' + mainHash + '&hash=' + hash, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端6: 星海音乐源备用后端（zrcdy） ===
  {
    name: '星海备后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=kg&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海备后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端7: 聚合API（lerd.dpdns.org） ===
  {
    name: '聚合API',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.music.lerd.dpdns.org/kg', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('聚合API: 无数据')
    },
  },

  // === 后端8: Hello World KG API（lxmusic.xn--fiqs8s，带SHA256签名） ===
  {
    name: 'HelloWorld',
    fetch: async (songmid, quality, musicInfo) => {
      const songId = musicInfo?.hash || musicInfo?.songmid || musicInfo?.id || songmid
      if (!songId) throw new Error('HelloWorld: 找不到歌曲ID')
      const requestPath = '/lxmusicv4/url/kg/' + songId + '/' + quality
      const sign = helloWorldSign(requestPath)
      const url = HELLO_WORLD_API_URL + requestPath + '?sign=' + sign
      const res = await httpFetch(url, {
        method: 'GET', timeout: 10000,
        headers: {
          'accept': 'application/json',
          'x-request-key': HELLO_WORLD_API_KEY,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      })
      const d = res.body
      if (d && (d.code === 0 || d.code === 200)) {
        const musicUrl = d.data || d.url
        if (musicUrl) return musicUrl
      }
      throw new Error('HelloWorld: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端9: 妖狐API ===
  {
    name: '妖狐',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.yaohud.cn/api/music/kgvip?id=' + songmid + '&level=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('妖狐: 无数据')
    },
  },

  // === 后端10: 念心KG ===
  {
    name: '念心KG',
    fetch: async (songmid, quality) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const res = await httpFetch('https://music.nxinxz.com/kgqq/kg.php?id=' + songmid + '&level=' + level + '&type=mp3', {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      throw new Error('念心KG: 无数据')
    },
  },

  // === 后端11: ChKsZ 聚合API ===
  {
    name: 'ChKsZ',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.chksz.top/api', {
        method: 'POST', timeout: 8000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ source: 'kg', songmid, quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('ChKsZ: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端12: 海棠API（使用KG_LEVEL_MAP修正master音质） ===
  {
    name: '海棠API',
    fetch: async (songmid, quality, musicInfo) => {
      const level = KG_LEVEL_MAP[quality] || 'standard'
      const hash = musicInfo?.hash || (musicInfo?._types?.[quality]?.hash) || songmid
      const res = await httpFetch('https://musicapi.haitangw.net/kgqq/kg.php?type=json&id=' + hash + '&level=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      const url = extractUrl(d, [['url'], ['data', 'url']])
      if (url) return url
      throw new Error('海棠API: 无数据')
    },
  },

  // === 后端13: 酷狗官方API（直接调用酷狗官方接口） ===
  {
    name: '酷狗官方',
    fetch: async (songmid, quality, musicInfo) => {
      const hash = musicInfo?.hash || songmid
      const albumId = musicInfo?.albumId || ''
      const res = await httpFetch('https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=' + hash + '&platid=4&album_id=' + albumId + '&mid=00000000000000000000000000000000', {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
      })
      const d = res.body
      if (d && d.status === 1 && d.data && d.data.play_backup_url) return d.data.play_backup_url
      if (d && d.status === 1 && d.data && d.data.play_url) return d.data.play_url
      throw new Error('酷狗官方: 无数据')
    },
  },

  // === 后端14: 聆澜API ===
  {
    name: '聆澜',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://source.shiqianjiang.cn/api/music/url?source=kg&songId=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('聆澜: 无数据')
    },
  },

  // === 后端15: HYWmusic API（白姬专用，103.79.184.97） ===
  {
    name: 'HYWmusic',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=kg&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },
      })
      const d = res.body
      if (d && d.code === 200) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('HYWmusic: 无数据')
    },
  },

  // === 后端16: GD Studio API ===
  {
    name: 'GDStudio',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128', '320k': '320', flac: '740', flac24bit: '999', hires: '999' }
      const br = brMap[quality] || '128'
      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?types=url&source=kg&id=' + songmid + '&br=' + br, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.url) return d.url
      throw new Error('GDStudio: 无数据')
    },
  },

  // === 后端xx: 星海酷狗（通用聚合，取自星澜） ===
  { name: '星海酷狗', fetch: getXinghaiKg },

  // === 后端xx: 念心酷狗（多码率，取自星澜） ===
  { name: '念心酷狗', fetch: getNianxinKg },
]

// ==================== 咪咕音乐(mg) 后端接口列表（按优先级排列） ====================

const MG_BACKENDS = [

  // === 后端1: 星海音乐源主后端（yy.zddyr.top） ===
  {
    name: '星海主后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://yy.zddyr.top/lx/api/?source=migu&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海主后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端2: 星海音乐源备用后端（zrcdy） ===
  {
    name: '星海备后端',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://zrcdy.dpdns.org/lx/api/api.php?source=migu&songmid=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      throw new Error('星海备后端: ' + (d?.msg || '无数据'))
    },
  },

  // === 后端3: 聚合API（lerd.dpdns.org） ===
  {
    name: '聚合API',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://api.music.lerd.dpdns.org/mg', {
        method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ musicInfo: { songmid }, type: quality }),
      })
      const d = res.body
      if (d && d.code === 200 && d.data && d.data.url) return d.data.url
      throw new Error('聚合API: 无数据')
    },
  },

  // === 后端4: GD Studio API ===
  {
    name: 'GDStudio',
    fetch: async (songmid, quality) => {
      const brMap = { '128k': '128', '320k': '320', flac: '1000' }
      const br = brMap[quality] || '128'
      const res = await httpFetch('https://music-api.gdstudio.xyz/api.php?types=url&source=migu&id=' + songmid + '&br=' + br, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.url) return d.url
      throw new Error('GDStudio: 无数据')
    },
  },

  // === 后端5: Migu直接源（Hei Music） ===
  {
    name: 'Migu直接源',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch('https://music.migu.cn/v3/api/music/audioPlayer/getPlayInfo?copyrightId=' + encodeURIComponent(String(songmid)) + '&level=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Referer: 'https://music.migu.cn/' },
      })
      const d = res.body
      if (d && d.data && d.data.playUrl) return d.data.playUrl
      if (d && d.url) return d.url
      if (d && d.playUrl) return d.playUrl
      throw new Error('Migu直接源: 无数据')
    },
  },

  // === 后端6: Migu API（Hei Music） ===
  {
    name: 'Migu API',
    fetch: async (songmid, quality) => {
      const levelMap = { '128k': 'PQ', '320k': 'HQ', flac: 'SQ', flac24bit: 'ZQ' }
      const level = levelMap[quality] || 'HQ'
      const res = await httpFetch('https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.2?copyrightId=' + encodeURIComponent(String(songmid)) + '&quality=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36', Referer: 'https://app.c.nf.migu.cn/' },
      })
      const d = res.body
      if (d && d.data && d.data.url) return d.data.url
      if (d && d.url) return d.url
      if (d && d.data && d.data.playUrl) return d.data.playUrl
      throw new Error('Migu API: 无数据')
    },
  },

  // === 后端7: 星海后端（Hei Music xhbackend） ===
  {
    name: '星海后端',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch('https://api.xinghai-backend.cn/migu?id=' + encodeURIComponent(String(songmid)) + '&quality=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('星海后端: 无数据')
    },
  },

  // === 后端8: 长青直链（haitangw） ===
  {
    name: '长青直链',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch('https://music.haitangw.cc/musicapi/mg.php?type=mp3&id=' + encodeURIComponent(String(songmid)) + '&level=' + level, {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('长青直链: 无数据')
    },
  },

  // === 后端9: 念心直链 ===
  {
    name: '念心直链',
    fetch: async (songmid, quality) => {
      const level = qualityToLevel(quality)
      const res = await httpFetch('http://music.nxinxz.com/mg.php?id=' + encodeURIComponent(String(songmid)) + '&level=' + level + '&type=mp3', {
        method: 'GET', timeout: 8000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      const d = res.body
      if (typeof d === 'string' && (d.startsWith('http://') || d.startsWith('https://'))) return d
      if (d && d.url) return d.url
      throw new Error('念心直链: 无数据')
    },
  },

  // === 后端10: 聆澜API ===
  {
    name: '聆澜',
    fetch: async (songmid, quality) => {
      const res = await httpFetch('https://source.shiqianjiang.cn/api/music/url?source=mg&songId=' + songmid + '&quality=' + quality, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      })
      const d = res.body
      if (d && d.code === 200 && d.url) return d.url
      if (d && d.data && d.data.url) return d.data.url
      throw new Error('聆澜: 无数据')
    },
  },

  // === 后端11: HYWmusic API（白姬专用，103.79.184.97） ===
  {
    name: 'HYWmusic',
    fetch: async (songmid, quality) => {
      const res = await httpFetch(HYW_API_BASE + '/api/music/url?source=mg&songId=' + songmid + '&quality=' + quality + '&key=' + HYW_CARD_KEY, {
        method: 'GET', timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Card-Key': HYW_CARD_KEY },
      })
      const d = res.body
      if (d && d.code === 200) {
        if (d.url) return d.url
        if (d.data && d.data.url) return d.data.url
      }
      throw new Error('HYWmusic: 无数据')
    },
  },

  // === 后端xx: 星海咪咕（通用聚合，取自星澜） ===
  { name: '星海咪咕', fetch: getXinghaiMg },
]

// ==================== 获取音乐URL（优先级窗口并发，语义与原串行一致） ====================

// 杰翔安全加速：把后端按「优先级窗口」并发请求，但只采纳「最小索引(最高优先级)成功者」。
// 这样最终返回的 URL 与「串行按优先级逐个尝试」在数学上完全一致（不会让快但失效的低优先级后端抢先），
// 仅把「逐个等」变成「每窗口并行等」，大幅缩短等待；不改变洛雪对 musicUrl 的校验语义。
// 纪律：单个后端的 fetch/签名逻辑原样调用 —— 不并发竞速(firstSuccess)、不拦 4xx、不硬拒 URL、不动 KW 索引选择。
const CONCURRENCY = 4 // 单窗口同时发起的后端数；本窗口全军覆没才降级到下一窗口，避免无效等待
const isPlayableUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim()) // 仅做「像不像直链」的兜底，不替代洛雪自身的可达性探测

const handleGetMusicUrl = async (source, musicInfo, quality) => {
  const songId = musicInfo.hash ?? musicInfo.songmid ?? musicInfo.id
  if (!songId) throw new Error('无法获取歌曲ID')

  let backends = {
    tx: TX_BACKENDS,
    wy: WY_BACKENDS,
    kw: KW_BACKENDS,
    kg: KG_BACKENDS,
    mg: MG_BACKENDS,
  }[source]

  if (!backends) throw new Error('未知音源: ' + source)

  // 酷我音乐：高音质（atmos/atmos_plus/master）走流媒体直链，普通音质走星海等其他后端（保持原版索引逻辑不变）
  if (source === 'kw') {
    const highQuality = ['atmos', 'atmos_plus', 'master']
    if (highQuality.includes(quality)) {
      backends = [backends[0]]
    } else {
      backends = backends.filter((_, i) => i !== 0)
    }
  }

  const errors = []
  const B = backends.length

  // 优先级竞价窗口：每窗口最多 CONCURRENCY 个后端并发请求，但一旦「最高优先级(最小索引)成功者」可确定就立即返回，
  // 不再等同窗口内排在它后面的慢后端——这正是此前比原版慢的根因（Promise.allSettled 会傻等窗口里最慢的那个）。
  // 返回结果与「串行按优先级逐个尝试」完全一致：只有 backends[0..i-1] 全失败且 backends[i] 成功才采用 i，不改变洛雪对 musicUrl 的校验语义。
  const raceWindow = (indices) => new Promise((resolve) => {
    const outcomes = {} // i -> url(成功) | null(失败/非直链)
    const decide = () => {
      for (const i of indices) {
        if (!(i in outcomes)) return        // 更低优先级的后端还没结果，不能下结论，继续等
        if (outcomes[i]) {                   // 当前最低优先级已成功 -> 采用它（更高优先级无需再等）
          console.log('[' + source + '] ' + backends[i].name + ' 成功')
          resolve(outcomes[i])
          return
        }
        // 当前最低优先级失败 -> 看下一个更高优先级
      }
      resolve(null) // 本窗口全部失败
    }
    indices.forEach((i) => {
      backends[i].fetch(songId, quality, musicInfo).then(
        (url) => {
          const u = isPlayableUrl(url) ? url : null
          if (!u) { errors.push(backends[i].name + ': 返回非直链'); console.log('[' + source + '] ' + backends[i].name + ' 返回非直链') }
          outcomes[i] = u
          decide()
        },
        (e) => {
          const msg = e && e.message ? e.message : String(e)
          errors.push(backends[i].name + ': ' + msg)
          console.log('[' + source + '] ' + backends[i].name + ' 失败: ' + msg)
          outcomes[i] = null
          decide()
        }
      )
    })
  })

  for (let start = 0; start < B; start += CONCURRENCY) {
    const end = Math.min(start + CONCURRENCY, B)
    const indices = []
    for (let i = start; i < end; i++) indices.push(i)
    const win = await raceWindow(indices) // 本窗口内有成功则立即返回；全失败才降级下一窗口
    if (win) return win
  }

  throw new Error('所有后端均失败（共' + B + '个）\n' + errors.join('\n'))
}

// ==================== 注册请求事件 ====================

on(EVENT_NAMES.request, ({ action, source, info }) => {
  switch (action) {
    case 'musicUrl':
      return handleGetMusicUrl(source, info.musicInfo, info.type)
        .then((data) => Promise.resolve(data))
        .catch((err) => Promise.reject(err))
    default:
      return Promise.reject('action not support: ' + action)
  }
})

// ==================== 初始化音源 ====================

const musicSources = {}
MUSIC_SOURCE.forEach((item) => {
  const nameMap = {
    tx: 'QQ音乐',
    wy: '网易云音乐',
    kw: '酷我音乐',
    kg: '酷狗音乐',
    mg: '咪咕音乐',
  }
  musicSources[item] = {
    name: nameMap[item] || item,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: MUSIC_QUALITY[item],
  }
})

send(EVENT_NAMES.inited, {
  status: true,
  openDevTools: false,
  sources: musicSources,
})

console.log('[QQ音乐+网易云音乐+酷我+酷狗+咪咕聚合音源 v4.4.1] 已加载完成')
console.log('[QQ音乐] 后端数: ' + TX_BACKENDS.length + ' Cookie: ' + (HAS_TX_COOKIE ? '已配置' : '未配置'))
console.log('[网易云音乐] 后端数: ' + WY_BACKENDS.length + ' Cookie: ' + (HAS_WY_COOKIE ? '已配置' : '未配置'))
console.log('[酷我音乐] 后端数: ' + KW_BACKENDS.length)
console.log('[酷狗音乐] 后端数: ' + KG_BACKENDS.length + ' 主API: 长青海棠')
console.log('[咪咕音乐] 后端数: ' + MG_BACKENDS.length)

;
    }
  },
  {
    id: "qdy",
    meta: {"name":"全豆要[聚合音源]","description":"迭代9.3版本，聚合 星海/溯音/念心/长青/歌一刀专属汽水音乐，多链路自动回退","version":"9.3 93特供版 DeepSeek优化","author":"全豆要 and Gemini优化 Toskysun去混淆 TZB679兼容性处理","homepage":"","rawScript":"/*!\n * @name 全豆要[聚合音源]\n * @description 迭代9.3版本，聚合 星海/溯音/念心/长青/歌一刀专属汽水音乐，多链路自动回退\n * @version 9.3 93特供版 DeepSeek优化\n * @author 全豆要 and Gemini优化 Toskysun去混淆 TZB679兼容性处理\n * @contribution DeepSeek优化\n */\n\n// --- 常量定义 ---\nconst CACHE_TTL_MS = 21600000;        // 6小时\nconst CACHE_MAX_SIZE = 500;\nconst HTTP_URL_REGEX = /^https?:\\/\\//i;\n\n// API 端点\nconst XINGHAI_MAIN_API = \"https://music-api.gdstudio.xyz/api.php?use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light\";\nconst XINGHAI_BACKUP_API = \"https://music-dl.sayqz.com/api/\";\nconst SUYIN_QQ_API = \"https://oiapi.net/api/QQ_Music\";\nconst SUYIN_QQ_KEY = \"oiapi-ef6133b7-ac2f-dc7d-878c-d3e207a82575\";\nconst SUYIN_163_API = \"https://oiapi.net/api/Music_163\";\nconst SUYIN_KUWO_API = \"https://oiapi.net/api/Kuwo\";\nconst SUYIN_MIGU_API = \"https://api.xcvts.cn/api/music/migu\";\n\n// Huibq / 聆川 API（需自行配置有效地址与密钥）\nconst HUIBQ_API = \"https://api.huibq.com/api\";           // 请替换为实际地址\nconst HUIBQ_REQUEST_KEY = \"your_key_here\";               // 请替换为实际密钥\nconst LINGCHUAN_API = \"https://api.lingchuan.com/v1\";    // 请替换为实际地址\n\n// 长青SVIP URL模板\nconst CHANGQING_URL_TEMPLATES = {\n  tx: \"http://175.27.166.236/kgqq/qq.php?type=mp3&id={id}&level={level}\",\n  wy: \"http://175.27.166.236/wy/wy.php?type=mp3&id={id}&level={level}\",\n  kw: \"https://musicapi.haitangw.net/music/kw.php?type=mp3&id={id}&level={level}\",\n  kg: \"https://music.haitangw.cc/kgqq/kg.php?type=mp3&id={id}&level={level}\",\n  mg: \"https://music.haitangw.cc/musicapi/mg.php?type=mp3&id={id}&level={level}\"\n};\n\n// 念心SVIP URL模板\nconst NIANXIN_URL_TEMPLATES = {\n  tx: \"https://music.nxinxz.com/kgqq/tx.php?id={id}&level={level}&type=mp3\",\n  wy: \"http://music.nxinxz.com/wy.php?id={id}&level={level}&type=mp3\",\n  kw: \"http://music.nxinxz.com/kw.php?id={id}&level={level}&type=mp3\",\n  kg: \"https://music.nxinxz.com/kgqq/kg.php?id={id}&level={level}&type=mp3\",\n  mg: \"http://music.nxinxz.com/mg.php?id={id}&level={level}&type=mp3\"\n};\n\n// 汽水VIP\nconst QISHUI_SOURCE_ID = \"qsvip\";\nconst QISHUI_SOURCE_NAME = \"汽水VIP\";\nconst QISHUI_API_HTTPS = \"https://api.vsaa.cn/api/music.qishui.vip\";\nconst QISHUI_API_HTTP = \"http://api.vsaa.cn/api/music.qishui.vip\";\nconst QISHUI_PROXY_API = \"https://proxy.qishui.vsaa.cn/qishui/proxy\";\n\n// 各平台支持的音质列表\nconst PLATFORM_QUALITIES = {\n  wy: [\"24bit\", \"flac\", \"320k\", \"192k\", \"128k\"],\n  tx: [\"24bit\", \"flac\", \"320k\", \"192k\", \"128k\"],\n  kw: [\"24bit\", \"flac\", \"320k\", \"192k\", \"128k\"],\n  kg: [\"24bit\", \"flac\", \"320k\", \"192k\", \"128k\"],\n  mg: [\"24bit\", \"flac\", \"320k\", \"192k\", \"128k\"]\n};\n\n// 平台ID映射到星海主API名称\nconst PLATFORM_TO_XINGHAI = {\n  wy: \"netease\",\n  tx: \"tencent\",\n  kw: \"kuwo\",\n  kg: \"kugou\",\n  mg: \"migu\"\n};\n\n// 音质到星海主API码率参数\nconst QUALITY_TO_BR = {\n  \"128k\": \"128\",\n  \"192k\": \"192\",\n  \"320k\": \"320\",\n  flac: \"740\",\n  flac24bit: \"999\",\n  \"24bit\": \"999\"\n};\n\n// 平台ID映射到星海备API名称\nconst PLATFORM_TO_XINGHAI_BACKUP = {\n  wy: \"netease\",\n  tx: \"qq\",\n  kw: \"kuwo\"\n};\n\n// 音质到溯音QQ码率参数\nconst QUALITY_TO_SUYIN_QQ_BR = {\n  \"128k\": 7,\n  \"320k\": 5,\n  flac: 4,\n  hires: 3,\n  atmos: 2,\n  master: 1,\n  \"24bit\": 1\n};\n\n// 音质到溯音酷我码率参数\nconst QUALITY_TO_KUWO_BR = {\n  flac: 1,\n  \"320k\": 5,\n  \"128k\": 7,\n  \"24bit\": 1\n};\n\n// 高品质音质集合\nconst HIRES_QUALITY_SET = new Set([\"24bit\", \"flac\", \"flac24bit\", \"hires\", \"master\", \"atmos\"]);\n\n// 音质优先级（用于选择最接近请求质量的可用音质）\nconst QUALITY_PRIORITY = [\"flac24bit\", \"flac\", \"320k\", \"192k\", \"128k\"];\n\n// URL缓存（简单的Map，按写入顺序淘汰最早条目）\nconst urlCache = new Map();\n\nconst { EVENT_NAMES, request, on, send } = globalThis.lx;\n\n// --- 辅助函数 ---\n\n/**\n * 发起HTTP请求，返回 Promise<{statusCode, headers, body}>\n */\nfunction httpRequest(url, options = { method: \"GET\" }) {\n  return new Promise((resolve, reject) => {\n    request(url, { timeout: 2000, ...options }, (err, res) => {\n      if (err) return reject(new Error(`请求错误: ${err.message}`));\n      let body = res?.body;\n      if (typeof body === \"string\") {\n        const trimmed = body.trim();\n        if (trimmed.startsWith(\"{\") || trimmed.startsWith(\"[\") || trimmed.startsWith('\"')) {\n          try {\n            body = JSON.parse(trimmed);\n          } catch (e) { /* 保持原始字符串 */ }\n        }\n      }\n      resolve({\n        statusCode: res?.statusCode ?? 0,\n        headers: res?.headers || {},\n        body\n      });\n    });\n  });\n}\n\n/**\n * GET请求，自动拼接查询参数，返回响应body（已解析）\n */\nasync function httpGet(url, params = {}) {\n  const queryStr = Object.entries(params)\n    .filter(([, v]) => v !== undefined && v !== null)\n    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)\n    .join(\"&\");\n  const fullUrl = url + (queryStr ? (url.includes(\"?\") ? \"&\" : \"?\") + queryStr : \"\");\n  const res = await httpRequest(fullUrl, { method: \"GET\", timeout: 2000 });\n  if (res.statusCode >= 400) throw new Error(`HTTP错误: ${res.statusCode}`);\n  return res.body;\n}\n\n/**\n * POST请求，body为JSON，返回响应body\n */\nasync function httpPost(url, body = {}, timeout = 5000) {\n  const res = await httpRequest(url, {\n    method: \"POST\",\n    headers: { \"Content-Type\": \"application/json\" },\n    body,\n    timeout\n  });\n  if (res.statusCode >= 400) throw new Error(`HTTP错误: ${res.statusCode}`);\n  return res.body;\n}\n\n/**\n * 带fallback的GET请求（汽水VIP自动尝试https/http）\n */\nasync function httpGetWithFallback(url, params = {}, timeout = 5000) {\n  const urls = url === QISHUI_API_HTTPS ? [QISHUI_API_HTTPS, QISHUI_API_HTTP] : [url];\n  let lastError = null;\n  for (const u of urls) {\n    try {\n      const fullUrl = u + buildQueryString(params);\n      const res = await httpRequest(fullUrl, { method: \"GET\", timeout });\n      if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);\n      return res.body;\n    } catch (e) {\n      lastError = e;\n    }\n  }\n  throw lastError || new Error(\"汽水VIP请求失败\");\n}\n\n/**\n * 构建查询字符串（不带问号，仅参数部分）\n */\nfunction buildQueryString(params = {}) {\n  const parts = Object.entries(params)\n    .filter(([, v]) => v !== undefined && v !== null)\n    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);\n  return parts.length ? \"?\" + parts.join(\"&\") : \"\";\n}\n\n/**\n * 标准化音质字符串（低/标准/无损）\n */\nfunction normalizeQuality(quality) {\n  const q = String(quality || \"\").toLowerCase();\n  if (q === \"128k\") return \"low\";\n  if (q === \"320k\") return \"standard\";\n  if (q === \"flac\" || q === \"flac24bit\") return \"lossless\";\n  return \"128k\";\n}\n\n/**\n * 从支持的音质列表中选择最接近请求音质的实际可用音质\n */\nfunction selectQuality(requestedQuality, supportedQualities) {\n  if (requestedQuality === \"24bit\") return \"24bit\"; \n  const requested = String(requestedQuality || \"128k\").toLowerCase();\n  if (supportedQualities.includes(requested)) return requested;\n  const idx = QUALITY_PRIORITY.indexOf(requested);\n  const start = idx >= 0 ? idx : QUALITY_PRIORITY.length - 1;\n  for (let i = start; i < QUALITY_PRIORITY.length; i++) {\n    if (supportedQualities.includes(QUALITY_PRIORITY[i])) return QUALITY_PRIORITY[i];\n  }\n  for (let i = QUALITY_PRIORITY.length - 1; i >= 0; i--) {\n    if (supportedQualities.includes(QUALITY_PRIORITY[i])) return QUALITY_PRIORITY[i];\n  }\n  return supportedQualities[0] || \"128k\";\n}\n\n/**\n * 将音质转换为网易云/长青/念心所需的level格式\n */\nfunction qualityToNetease(quality) {\n  const q = String(quality || \"128k\").toLowerCase();\n  if (q === \"flac\" || q === \"flac24bit\" || q === \"hires\" || q === \"master\" || q === \"atmos\") return \"lossless\";\n  if (q === \"320k\" || q === \"192k\") return \"exhigh\";\n  return \"standard\";\n}\n\n/**\n * 将音质转换为溯音QQ码率参数\n */\nfunction qualityToSuyinQQ(quality) {\n  const q = String(quality || \"128k\").toLowerCase();\n  if (q === \"flac24bit\") return \"hires\";\n  if (q === \"192k\") return \"320k\";\n  return QUALITY_TO_SUYIN_QQ_BR[q] ? q : \"128k\";\n}\n\n/**\n * 获取移动端User-Agent\n */\nfunction getMobileUserAgent() {\n  return \"Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1\";\n}\n\n/**\n * 从歌曲信息中提取各种可能的ID\n */\nfunction getSongId(songInfo) {\n  return (songInfo?.id || songInfo?.songmid || songInfo?.songId || songInfo?.hash || songInfo?.rid || songInfo?.mid || songInfo?.strMediaMid || songInfo?.mediaId || \"\").toString();\n}\n\n/**\n * 获取歌曲的hash或mid（优先hash）\n */\nfunction getHashOrMid(songInfo) {\n  return songInfo?.hash ?? songInfo?.songmid ?? songInfo?.id ?? null;\n}\n\n/**\n * 获取QQ音乐歌曲ID（区分mid和songid）\n */\nfunction getQQSongId(songInfo) {\n  const mid = songInfo?.meta?.qq?.mid || songInfo?.meta?.mid || songInfo?.songmid ||\n    (typeof songInfo?.id === \"string\" && !/^\\d+$/.test(songInfo.id) ? songInfo.id : null);\n  if (mid) return { type: \"mid\", value: mid };\n  const songid = songInfo?.meta?.qq?.songid || songInfo?.meta?.songid ||\n    (typeof songInfo?.id === \"number\" ? songInfo.id :\n      (typeof songInfo?.id === \"string\" && /^\\d+$/.test(songInfo.id) ? Number(songInfo.id) : null));\n  if (songid) return { type: \"songid\", value: songid };\n  return null;\n}\n\n/**\n * 标准化歌曲信息（供汽水VIP搜索使用）\n */\nfunction normalizeSongInfo(raw) {\n  const id = raw?.id || raw?.vid ? String(raw.id || raw.vid) : \"\";\n  return {\n    id,\n    songmid: id,\n    hash: id,\n    name: raw?.name ? String(raw.name) : \"未知歌曲\",\n    singer: raw?.artists ? String(raw.artists) : \"未知歌手\",\n    albumName: raw?.album ? String(raw.album) : \"\",\n    duration: raw?.duration ? Math.floor(Number(raw.duration) / 1000) : 0,\n    pic: raw?.cover || raw?.pic ? String(raw.cover || raw.pic) : \"\",\n    _raw: raw || {}\n  };\n}\n\n/**\n * 获取响应数据中的第一条记录\n */\nfunction getFirstData(response) {\n  const data = response?.data;\n  if (Array.isArray(data)) return data[0] || null;\n  if (data && typeof data === \"object\" && data[0]) return data[0];\n  return null;\n}\n\n/**\n * 标准化关键词（去除括号、空格、特殊字符，转小写）\n */\nfunction normalizeKeyword(keyword) {\n  if (!keyword) return \"\";\n  return String(keyword)\n    .replace(/\\(\\s*Live\\s*\\)/gi, \"\")\n    .replace(/\\([^)]*\\)/g, \"\")\n    .replace(/\\s+/g, \"\")\n    .replace(/[^\\w\\u4e00-\\u9fa5]/g, \"\")\n    .trim()\n    .toLowerCase();\n}\n\n/**\n * 标题模糊匹配（双向包含）\n */\nfunction titleMatch(a, b) {\n  const na = normalizeKeyword(a);\n  const nb = normalizeKeyword(b);\n  if (!na || !nb) return true;\n  return na.includes(nb) || nb.includes(na);\n}\n\n/**\n * 构建搜索关键词列表（标题+专辑、标题+歌手、仅标题）\n */\nfunction buildSearchKeywords(songInfo) {\n  const keywords = [];\n  const name = songInfo?.name || \"\";\n  const album = songInfo?.albumName || songInfo?.album || \"\";\n  const singer = songInfo?.singer || \"\";\n  if (name && album) {\n    const kw = normalizeKeyword(name + album);\n    if (kw) keywords.push({ keyword: kw, strict: true });\n  }\n  if (name && singer) {\n    const kw = normalizeKeyword(name + singer);\n    if (kw) keywords.push({ keyword: kw, strict: true });\n  }\n  if (name) {\n    const kw = normalizeKeyword(name);\n    if (kw) keywords.push({ keyword: kw, strict: false });\n  }\n  return keywords;\n}\n\n/**\n * 歌曲信息匹配（用于溯音酷我）\n */\nfunction songInfoMatch(responseData, songInfo) {\n  const song = responseData?.song || responseData?.data?.song || \"\";\n  const singer = responseData?.singer || responseData?.data?.singer || \"\";\n  const album = responseData?.album || responseData?.data?.album || \"\";\n  if (!titleMatch(song, songInfo?.name || \"\")) return false;\n  if (songInfo?.singer && singer && !titleMatch(singer, songInfo.singer)) return false;\n  if ((songInfo?.albumName || songInfo?.album) && album && !titleMatch(album, songInfo.albumName || songInfo.album)) return false;\n  return true;\n}\n\n/**\n * 歌曲标题匹配（用于溯音咪咕）\n */\nfunction songTitleMatch(responseData, songInfo) {\n  if (!titleMatch(responseData?.title || \"\", songInfo?.name || \"\")) return false;\n  if (songInfo?.singer && responseData?.artist && !titleMatch(responseData.artist, songInfo.singer)) return false;\n  if ((songInfo?.albumName || songInfo?.album) && responseData?.album && !titleMatch(responseData.album, songInfo.albumName || songInfo.album)) return false;\n  return true;\n}\n\n/**\n * 从消息文本中解析歌曲信息（歌名/歌手/专辑）\n */\nfunction parseMessageSongInfo(message) {\n  if (!message) return null;\n  const result = {};\n  const lines = String(message).split(\"\\n\");\n  for (const line of lines) {\n    if (line.startsWith(\"歌名：\")) result.song = line.replace(\"歌名：\", \"\").trim();\n    if (line.startsWith(\"歌手：\")) result.singer = line.replace(\"歌手：\", \"\").trim();\n    if (line.startsWith(\"专辑：\")) result.album = line.replace(\"专辑：\", \"\").trim();\n  }\n  return result.song ? result : null;\n}\n\n/**\n * 验证URL合法性\n */\nfunction validateUrl(url, sourceName) {\n  if (!url || typeof url !== \"string\") throw new Error(`${sourceName}返回空URL`);\n  if (!HTTP_URL_REGEX.test(url.trim())) throw new Error(`${sourceName}非法URL格式`);\n  return url;\n}\n\n// --- 缓存相关 ---\nfunction buildCacheKey(prefix, songInfo, quality = \"\") {\n  const name = songInfo?.name || \"\";\n  const singer = songInfo?.singer || \"\";\n  const album = songInfo?.albumName || songInfo?.album || \"\";\n  // 简单拼接，Map大小有限，无需哈希\n  return `${prefix}_${name}_${singer}_${album}_${quality}`;\n}\n\nfunction getCachedUrl(cacheKey) {\n  const entry = urlCache.get(cacheKey);\n  if (!entry) return null;\n  if (Date.now() - entry.timestamp >= CACHE_TTL_MS) {\n    urlCache.delete(cacheKey);\n    return null;\n  }\n  return entry.url;\n}\n\nfunction setCachedUrl(cacheKey, url) {\n  urlCache.set(cacheKey, { url, timestamp: Date.now() });\n  if (urlCache.size > CACHE_MAX_SIZE) {\n    const oldestKey = urlCache.keys().next().value;\n    if (oldestKey !== undefined) urlCache.delete(oldestKey);\n  }\n}\n\n// --- 各音源获取URL的具体实现 ---\n\n/* 星海主 */\nasync function xinghaiMainGetUrl(platform, songId, quality, songInfo) {\n  const source = PLATFORM_TO_XINGHAI[platform];\n  if (!source) throw new Error(\"星海主API不支持该平台\");\n  const id = songId ?? getHashOrMid(songInfo);\n  if (!id) throw new Error(\"缺少songId\");\n  const selectedQuality = selectQuality(quality, [\"128k\", \"192k\", \"320k\", \"flac\", \"flac24bit\"]);\n  const br = QUALITY_TO_BR[selectedQuality];\n  if (!br) throw new Error(\"星海主API音质映射失败\");\n  const url = `${XINGHAI_MAIN_API}&types=url&source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&br=${br}`;\n  const res = await httpRequest(url, { method: \"GET\", headers: { \"User-Agent\": \"LX-Music-Mobile\", Accept: \"application/json\" } });\n  const body = res.body;\n  if (!body || typeof body !== \"object\" || !body.url) throw new Error(body?.message || \"星海主API未返回可用URL\");\n  return body.url;\n}\n\n/* 星海备 */\nasync function xinghaiBackupGetUrl(platform, songId, quality, songInfo) {\n  const source = PLATFORM_TO_XINGHAI_BACKUP[platform];\n  if (!source) throw new Error(\"星海备API不支持该平台\");\n  const id = songId ?? getHashOrMid(songInfo);\n  if (!id) throw new Error(\"缺少songId\");\n  const selectedQuality = selectQuality(quality, [\"128k\", \"192k\", \"320k\", \"flac\", \"flac24bit\"]);\n  return `${XINGHAI_BACKUP_API}?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&type=url&br=${encodeURIComponent(selectedQuality)}`;\n}\n\n/* Huibq */\nasync function huibqGetUrl(platform, songId, quality, songInfo) {\n  if (!HUIBQ_API || !HUIBQ_REQUEST_KEY) throw new Error(\"Huibq未配置\");\n  const hashOrMid = songInfo?.hash ?? songInfo?.songmid;\n  if (!hashOrMid) throw new Error(\"Huibq缺少hash/songmid\");\n  const selectedQuality = selectQuality(quality, [\"320k\", \"128k\"]);\n  const url = `${HUIBQ_API}/url/${platform}/${encodeURIComponent(hashOrMid)}/${encodeURIComponent(selectedQuality)}`;\n  const res = await httpRequest(url, {\n    method: \"GET\",\n    headers: { \"Content-Type\": \"application/json\", \"User-Agent\": getMobileUserAgent(), \"X-Request-Key\": HUIBQ_REQUEST_KEY }\n  });\n  const body = res.body;\n  if (!body || typeof body !== \"object\" || Number.isNaN(Number(body.code))) throw new Error(\"Huibq返回无效\");\n  switch (Number(body.code)) {\n    case 0:\n      if (!body.url) throw new Error(\"Huibq返回空URL\");\n      return body.url;\n    case 1: throw new Error(\"Huibq block ip\");\n    case 2: throw new Error(\"Huibq get music url failed\");\n    case 4: throw new Error(\"Huibq too many requests\");\n    case 5: throw new Error(\"Huibq param error\");\n    case 6: throw new Error(\"Huibq internal server error\");\n    default: throw new Error(body.message || \"Huibq unknown error\");\n  }\n}\n\n/* 聆川 */\nasync function lingchuanGetUrl(platform, songId, quality, songInfo) {\n  if (!LINGCHUAN_API) throw new Error(\"聆川未配置\");\n  const hashOrMid = songInfo?.hash ?? songInfo?.songmid;\n  if (!hashOrMid) throw new Error(\"聆川缺少hash/songmid\");\n  const selectedQuality = selectQuality(quality, [\"320k\", \"128k\"]);\n  const url = `${LINGCHUAN_API}/url?source=${encodeURIComponent(platform)}&songId=${encodeURIComponent(hashOrMid)}&quality=${encodeURIComponent(selectedQuality)}`;\n  const res = await httpRequest(url, {\n    method: \"GET\",\n    headers: { \"Content-Type\": \"application/json\", \"User-Agent\": getMobileUserAgent() },\n    follow_max: 5\n  });\n  const body = res.body;\n  if (!body || typeof body !== \"object\" || Number.isNaN(Number(body.code))) throw new Error(\"聆川返回无效\");\n  switch (Number(body.code)) {\n    case 200:\n      if (!body.url) throw new Error(\"聆川返回空URL\");\n      return body.url;\n    case 403: throw new Error(\"聆川403 forbidden\");\n    case 429: throw new Error(\"聆川429 rate limit\");\n    case 500: throw new Error(`聆川500 ${body.message || \"server error\"}`);\n    default: throw new Error(body.message || \"聆川未知错误\");\n  }\n}\n\n/* 溯音QQ */\nasync function suyinQQGetUrl(songInfo, quality) {\n  const qqId = getQQSongId(songInfo);\n  if (!qqId) throw new Error(\"溯音QQ缺少songmid/id\");\n  const normalizedQuality = qualityToSuyinQQ(quality);\n  const startBr = QUALITY_TO_SUYIN_QQ_BR[normalizedQuality] || QUALITY_TO_SUYIN_QQ_BR[\"128k\"];\n  const brList = [startBr, 4, 5, 7]\n    .filter((val, idx, arr) => arr.indexOf(val) === idx && val >= startBr)\n    .sort((a, b) => a - b);\n  let lastError = null;\n  for (const br of brList) {\n    try {\n      const reqParams = { key: SUYIN_QQ_KEY, type: \"json\", br, n: 1 };\n      if (qqId.type === \"mid\") reqParams.mid = qqId.value;\n      else reqParams.songid = qqId.value;\n      const res = await httpGet(SUYIN_QQ_API, reqParams);\n      if (res?.music) return res.music;\n      if (res?.url) return res.url;\n      if (res?.message) {\n        const match = String(res.message).match(/音频链接[：:](.+?)(?:\\n|$)/);\n        if (match && match[1]) return match[1].trim();\n      }\n      throw new Error(\"溯音QQ未找到音频链接\");\n    } catch (e) {\n      lastError = e;\n    }\n  }\n  throw new Error(`溯音QQ全部音质尝试失败: ${lastError?.message || \"unknown\"}`);\n}\n\n/* 溯音163 */\nasync function suyin163GetUrl(songInfo) {\n  const id = songInfo?.songmid || songInfo?.id;\n  if (!id) throw new Error(\"溯音163缺少songmid/id\");\n  const res = await httpGet(SUYIN_163_API, { id });\n  if (res?.code === 0 && res?.data) {\n    const item = Array.isArray(res.data) ? res.data[0] : res.data;\n    if (item?.url) return item.url;\n  }\n  throw new Error(\"溯音163获取失败\");\n}\n\n/* 溯音酷我（搜索） */\nasync function suyinKuwoSearch(keyword, br, songInfo = null) {\n  const res = await httpGet(SUYIN_KUWO_API, { msg: keyword, n: 1, br });\n  if (res?.data?.url) {\n    if (songInfo && !songInfoMatch(res, songInfo)) throw new Error(\"溯音酷我歌曲信息不匹配\");\n    return res.data.url;\n  }\n  if (res?.message) {\n    const match = String(res.message).match(/音乐链接[：:](\\S+)/);\n    if (match && match[1]) {\n      if (songInfo) {\n        const parsed = parseMessageSongInfo(res.message);\n        if (parsed && !songInfoMatch(parsed, songInfo)) throw new Error(\"溯音酷我歌曲信息不匹配\");\n      }\n      return match[1];\n    }\n  }\n  throw new Error(\"溯音酷我未找到链接\");\n}\n\nasync function suyinKuwoGetUrl(songInfo, quality) {\n  if (!songInfo?.name) throw new Error(\"溯音酷我需要歌曲名\");\n  const cacheKey = buildCacheKey(\"kw\", songInfo, quality);\n  const cached = getCachedUrl(cacheKey);\n  if (cached) return cached;\n  const selectedQuality = selectQuality(quality, [\"flac\", \"320k\", \"128k\"]);\n  const br = QUALITY_TO_KUWO_BR[selectedQuality] || 1;\n  const keywords = buildSearchKeywords(songInfo);\n  let lastError = null;\n  for (const item of keywords) {\n    try {\n      const url = await suyinKuwoSearch(item.keyword, br, item.strict ? songInfo : null);\n      if (url) {\n        setCachedUrl(cacheKey, url);\n        return url;\n      }\n    } catch (e) {\n      lastError = e;\n    }\n  }\n  throw new Error(`溯音酷我失败: ${lastError?.message || \"unknown\"}`);\n}\n\n/* 溯音咪咕 */\nasync function suyinMiguGetUrl(songInfo) {\n  if (!songInfo?.name) throw new Error(\"溯音咪咕需要歌曲名\");\n  const cacheKey = buildCacheKey(\"mg\", songInfo);\n  const cached = getCachedUrl(cacheKey);\n  if (cached) return cached;\n  const keywords = buildSearchKeywords(songInfo);\n  let lastError = null;\n  for (const item of keywords) {\n    try {\n      const res = await httpGet(SUYIN_MIGU_API, { gm: item.keyword, n: 1, num: 1, type: \"json\" });\n      if (res?.code === 200 && res?.musicInfo) {\n        if (item.strict && !songTitleMatch(res, songInfo)) throw new Error(\"溯音咪咕歌曲信息不匹配\");\n        setCachedUrl(cacheKey, res.musicInfo);\n        return res.musicInfo;\n      }\n    } catch (e) {\n      lastError = e;\n    }\n  }\n  throw new Error(`溯音咪咕失败: ${lastError?.message || \"unknown\"}`);\n}\n\n/* 溯音统一入口 */\nasync function suyinGetUrl(platform, songId, quality, songInfo) {\n  switch (platform) {\n    case \"tx\": return suyinQQGetUrl(songInfo, quality);\n    case \"wy\": return suyin163GetUrl(songInfo);\n    case \"kw\": return suyinKuwoGetUrl(songInfo, quality);\n    case \"mg\": return suyinMiguGetUrl(songInfo);\n    default: throw new Error(\"溯音不支持该平台\");\n  }\n}\n\n/* 长青SVIP */\nasync function changqingGetUrl(platform, songId, quality, songInfo) {\n  const template = CHANGQING_URL_TEMPLATES[platform];\n  if (!template) throw new Error(\"长青SVIP不支持该平台\");\n  const id = getPlatformSongId(platform, songInfo);\n  if (!id) throw new Error(\"长青SVIP缺少songId\");\n  const level = qualityToNetease(quality);\n  return template.replace(\"{id}\", encodeURIComponent(String(id))).replace(\"{level}\", encodeURIComponent(level));\n}\n\n/* 念心SVIP */\nasync function nianxinGetUrl(platform, songId, quality, songInfo) {\n  const template = NIANXIN_URL_TEMPLATES[platform];\n  if (!template) throw new Error(\"念心SVIP不支持该平台\");\n  const id = getPlatformSongId(platform, songInfo);\n  if (!id) throw new Error(\"念心SVIP缺少songId\");\n  const level = qualityToNetease(quality);\n  return template.replace(\"{id}\", encodeURIComponent(String(id))).replace(\"{level}\", encodeURIComponent(level));\n}\n\n/* 汽水VIP */\nasync function qishuiSearch(keyword, page = 1, pageSize = 30) {\n  if (!keyword) return { isEnd: true, list: [] };\n  const res = await httpGetWithFallback(QISHUI_API_HTTPS, {\n    act: \"search\", keywords: keyword, page, pagesize: pageSize, type: \"music\"\n  }, 15000);\n  const list = Array.isArray(res?.data?.lists) ? res.data.lists : [];\n  const total = res?.data?.total ? Number(res.data.total) : list.length;\n  return {\n    isEnd: list.length < pageSize,\n    list: list.map(normalizeSongInfo),\n    total\n  };\n}\n\nasync function qishuiGetUrl(songInfo, quality) {\n  const songId = getSongId(songInfo);\n  if (!songId) throw new Error(\"汽水VIP缺少歌曲ID\");\n  const res = await httpGetWithFallback(QISHUI_API_HTTPS, {\n    act: \"song\", id: songId, quality: normalizeQuality(quality)\n  }, 20000);\n  const data = getFirstData(res);\n  if (!data?.url) throw new Error(\"汽水VIP未返回可用URL\");\n  if (data.ekey) {\n    const proxyRes = await httpPost(QISHUI_PROXY_API, {\n      url: data.url, key: data.ekey, filename: data.filename || \"KMusic\", ext: data.fileExtension || \"aac\"\n    }, 60000);\n    if (Number(proxyRes?.code) === 200 && proxyRes?.url) return String(proxyRes.url);\n    throw new Error(\"汽水VIP代理解密失败\");\n  }\n  return String(data.url);\n}\n\nasync function qishuiGetLyric(songInfo) {\n  const songId = getSongId(songInfo);\n  if (!songId) return { lyric: \"\" };\n  const res = await httpGetWithFallback(QISHUI_API_HTTPS, { act: \"song\", id: songId }, 15000);\n  const data = getFirstData(res);\n  return { lyric: data?.lyric ? String(data.lyric) : \"\" };\n}\n\nasync function qishuiHandler(action, params = {}) {\n  if (action === \"musicSearch\" || action === \"search\") {\n    const keyword = params?.keyword ? String(params.keyword) : \"\";\n    const page = params?.page ? Number(params.page) : 1;\n    const pageSize = params?.pagesize ? Number(params.pagesize) : 30;\n    return qishuiSearch(keyword, page, pageSize);\n  }\n  if (action === \"musicUrl\") {\n    if (!params?.musicInfo) throw new Error(\"请求参数不完整\");\n    const url = await qishuiGetUrl(params.musicInfo, params.type);\n    return validateUrl(url, \"汽水VIP\");\n  }\n  if (action === \"lyric\") return qishuiGetLyric(params?.musicInfo || {});\n  throw new Error(\"action not support\");\n}\n\n// --- 工具函数：获取平台对应的歌曲ID ---\nfunction getPlatformSongId(platform, songInfo) {\n  if (platform === \"kg\") return songInfo?.hash || songInfo?.songmid || songInfo?.id || songInfo?.rid || songInfo?.mid || null;\n  if (platform === \"tx\") {\n    const qqId = getQQSongId(songInfo);\n    if (qqId?.value) return qqId.value;\n  }\n  return songInfo?.songmid || songInfo?.id || songInfo?.songId || songInfo?.rid || songInfo?.hash || null;\n}\n\n// --- 音源处理器注册表 ---\nconst SOURCE_HANDLERS = {\n  xinghai: { name: \"星海主\", fn: xinghaiMainGetUrl },\n  xinghaiBackup: { name: \"星海备\", fn: xinghaiBackupGetUrl },\n  huibq: { name: \"Huibq\", fn: huibqGetUrl },\n  lingchuan: { name: \"聆川\", fn: lingchuanGetUrl },\n  suyinQQ: { name: \"溯音QQ\", fn: (platform, songId, quality, songInfo) => suyinGetUrl(\"tx\", songId, quality, songInfo) },\n  suyin163: { name: \"溯音163\", fn: (platform, songId, quality, songInfo) => suyinGetUrl(\"wy\", songId, quality, songInfo) },\n  suyinSearch: { name: \"溯音搜索\", fn: (platform, songId, quality, songInfo) => suyinGetUrl(\"kw\", songId, quality, songInfo) },\n  suyinMigu: { name: \"溯音咪咕\", fn: (platform, songId, quality, songInfo) => suyinGetUrl(\"mg\", songId, quality, songInfo) },\n  changqingVip: { name: \"长青SVIP\", fn: changqingGetUrl },\n  nianxinVip: { name: \"念心SVIP\", fn: nianxinGetUrl }\n};\n\n// --- 构建音源链（按平台和是否高品质排序）---\nfunction buildSourceChain(platform, isHires, quality) {\n  const chain = [];\n  // 基础链：星海主、Huibq、溯音各平台、聆川、长青、念心\n  if (SOURCE_HANDLERS.xinghai) chain.push(SOURCE_HANDLERS.xinghai);\n  if (SOURCE_HANDLERS.huibq) chain.push(SOURCE_HANDLERS.huibq);\n  if (platform === \"wy\" && SOURCE_HANDLERS.suyin163) chain.push(SOURCE_HANDLERS.suyin163);\n  if (platform === \"tx\" && SOURCE_HANDLERS.suyinQQ) chain.push(SOURCE_HANDLERS.suyinQQ);\n  if (platform === \"kw\" && SOURCE_HANDLERS.suyinSearch) chain.push(SOURCE_HANDLERS.suyinSearch);\n  if (platform === \"mg\" && SOURCE_HANDLERS.suyinMigu) chain.push(SOURCE_HANDLERS.suyinMigu);\n  if (SOURCE_HANDLERS.lingchuan) chain.push(SOURCE_HANDLERS.lingchuan);\n  if (SOURCE_HANDLERS.changqingVip) chain.push(SOURCE_HANDLERS.changqingVip);\n  if (SOURCE_HANDLERS.nianxinVip) chain.push(SOURCE_HANDLERS.nianxinVip);\n  return chain;\n}\n\n// --- 带fallback获取URL（并发前3个，失败后顺序剩余）---\nasync function getUrlWithFallback(platform, songInfo, quality) {\n  if (!platform || typeof platform !== \"string\" || !PLATFORM_QUALITIES[platform]) {\n    throw new Error(\"无效的平台参数\");\n  }\n  if (!songInfo || typeof songInfo !== \"object\") {\n    throw new Error(\"无效的歌曲信息\");\n  }\n  const resolvedQuality = quality || \"128k\";\n  const selectedQuality = selectQuality(resolvedQuality, PLATFORM_QUALITIES[platform]);\n  const songId = getHashOrMid(songInfo);\n  const isHires = HIRES_QUALITY_SET.has(resolvedQuality.toLowerCase());\n  const chain = buildSourceChain(platform, isHires, selectedQuality);\n  if (!chain.length) throw new Error(\"未找到可用fallback链\");\n\n  const errors = [];\n  // 并发尝试前3个源\n  const firstBatch = chain.slice(0, 3);\n  if (firstBatch.length) {\n    const results = await Promise.allSettled(firstBatch.map(handler =>\n      handler.fn(platform, songId, selectedQuality, songInfo).then(url => validateUrl(url, handler.name))\n    ));\n    for (const result of results) {\n      if (result.status === \"fulfilled\") return result.value;\n      errors.push(result.reason?.message || \"unknown\");\n    }\n  }\n  // 顺序尝试剩余源\n  for (const handler of chain.slice(3)) {\n    try {\n      const url = await handler.fn(platform, songId, selectedQuality, songInfo);\n      return validateUrl(url, handler.name);\n    } catch (e) {\n      errors.push(`${handler.name}: ${e.message}`);\n    }\n  }\n  throw new Error(`所有源均失败: ${errors.join(\"; \")}`);\n}\n\n// --- 音源配置与注册 ---\nconst sourceConfig = {};\nconst PLATFORM_NAMES = {\n  wy: \"网易云音乐\", tx: \"QQ音乐\", kw: \"酷我音乐\", kg: \"酷狗音乐\", mg: \"咪咕音乐\"\n};\nObject.keys(PLATFORM_QUALITIES).forEach(platform => {\n  sourceConfig[platform] = {\n    name: PLATFORM_NAMES[platform],\n    type: \"music\",\n    actions: [\"musicUrl\"],\n    qualitys: PLATFORM_QUALITIES[platform]\n  };\n});\nsourceConfig[QISHUI_SOURCE_ID] = {\n  name: QISHUI_SOURCE_NAME,\n  type: \"music\",\n  actions: [\"musicSearch\", \"musicUrl\", \"lyric\"],\n  qualitys: [\"128k\", \"320k\", \"flac\", \"flac24bit\"]\n};\n\n// --- 事件监听 ---\non(EVENT_NAMES.request, ({ action, source, info }) => {\n  if (source === QISHUI_SOURCE_ID) {\n    return qishuiHandler(action, info);\n  }\n  if (action !== \"musicUrl\") {\n    return Promise.reject(new Error(\"action not support\"));\n  }\n  if (!info?.musicInfo) {\n    return Promise.reject(new Error(\"请求参数不完整\"));\n  }\n  return getUrlWithFallback(source, info.musicInfo, info.type || \"128k\")\n    .then(url => Promise.resolve(url))\n    .catch(err => Promise.reject(err));\n});\n\nsend(EVENT_NAMES.inited, {\n  openDevTools: false,\n  sources: sourceConfig\n});\n\n// 简单日志，供调试\nconsole.log(\"全豆要聚合音源 v9.3 已加载\");"},
    run: function(lx, globalThis, window, self, console) {
;
/*!
 * @name 全豆要[聚合音源]
 * @description 迭代9.3版本，聚合 星海/溯音/念心/长青/歌一刀专属汽水音乐，多链路自动回退
 * @version 9.3 93特供版 DeepSeek优化
 * @author 全豆要 and Gemini优化 Toskysun去混淆 TZB679兼容性处理
 * @contribution DeepSeek优化
 */

// --- 常量定义 ---
const CACHE_TTL_MS = 21600000;        // 6小时
const CACHE_MAX_SIZE = 500;
const HTTP_URL_REGEX = /^https?:\/\//i;

// API 端点
const XINGHAI_MAIN_API = "https://music-api.gdstudio.xyz/api.php?use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light";
const XINGHAI_BACKUP_API = "https://music-dl.sayqz.com/api/";
const SUYIN_QQ_API = "https://oiapi.net/api/QQ_Music";
const SUYIN_QQ_KEY = "oiapi-ef6133b7-ac2f-dc7d-878c-d3e207a82575";
const SUYIN_163_API = "https://oiapi.net/api/Music_163";
const SUYIN_KUWO_API = "https://oiapi.net/api/Kuwo";
const SUYIN_MIGU_API = "https://api.xcvts.cn/api/music/migu";

// Huibq / 聆川 API（需自行配置有效地址与密钥）
const HUIBQ_API = "https://api.huibq.com/api";           // 请替换为实际地址
const HUIBQ_REQUEST_KEY = "your_key_here";               // 请替换为实际密钥
const LINGCHUAN_API = "https://api.lingchuan.com/v1";    // 请替换为实际地址

// 长青SVIP URL模板
const CHANGQING_URL_TEMPLATES = {
  tx: "http://175.27.166.236/kgqq/qq.php?type=mp3&id={id}&level={level}",
  wy: "http://175.27.166.236/wy/wy.php?type=mp3&id={id}&level={level}",
  kw: "https://musicapi.haitangw.net/music/kw.php?type=mp3&id={id}&level={level}",
  kg: "https://music.haitangw.cc/kgqq/kg.php?type=mp3&id={id}&level={level}",
  mg: "https://music.haitangw.cc/musicapi/mg.php?type=mp3&id={id}&level={level}"
};

// 念心SVIP URL模板
const NIANXIN_URL_TEMPLATES = {
  tx: "https://music.nxinxz.com/kgqq/tx.php?id={id}&level={level}&type=mp3",
  wy: "http://music.nxinxz.com/wy.php?id={id}&level={level}&type=mp3",
  kw: "http://music.nxinxz.com/kw.php?id={id}&level={level}&type=mp3",
  kg: "https://music.nxinxz.com/kgqq/kg.php?id={id}&level={level}&type=mp3",
  mg: "http://music.nxinxz.com/mg.php?id={id}&level={level}&type=mp3"
};

// 汽水VIP
const QISHUI_SOURCE_ID = "qsvip";
const QISHUI_SOURCE_NAME = "汽水VIP";
const QISHUI_API_HTTPS = "https://api.vsaa.cn/api/music.qishui.vip";
const QISHUI_API_HTTP = "http://api.vsaa.cn/api/music.qishui.vip";
const QISHUI_PROXY_API = "https://proxy.qishui.vsaa.cn/qishui/proxy";

// 各平台支持的音质列表
const PLATFORM_QUALITIES = {
  wy: ["24bit", "flac", "320k", "192k", "128k"],
  tx: ["24bit", "flac", "320k", "192k", "128k"],
  kw: ["24bit", "flac", "320k", "192k", "128k"],
  kg: ["24bit", "flac", "320k", "192k", "128k"],
  mg: ["24bit", "flac", "320k", "192k", "128k"]
};

// 平台ID映射到星海主API名称
const PLATFORM_TO_XINGHAI = {
  wy: "netease",
  tx: "tencent",
  kw: "kuwo",
  kg: "kugou",
  mg: "migu"
};

// 音质到星海主API码率参数
const QUALITY_TO_BR = {
  "128k": "128",
  "192k": "192",
  "320k": "320",
  flac: "740",
  flac24bit: "999",
  "24bit": "999"
};

// 平台ID映射到星海备API名称
const PLATFORM_TO_XINGHAI_BACKUP = {
  wy: "netease",
  tx: "qq",
  kw: "kuwo"
};

// 音质到溯音QQ码率参数
const QUALITY_TO_SUYIN_QQ_BR = {
  "128k": 7,
  "320k": 5,
  flac: 4,
  hires: 3,
  atmos: 2,
  master: 1,
  "24bit": 1
};

// 音质到溯音酷我码率参数
const QUALITY_TO_KUWO_BR = {
  flac: 1,
  "320k": 5,
  "128k": 7,
  "24bit": 1
};

// 高品质音质集合
const HIRES_QUALITY_SET = new Set(["24bit", "flac", "flac24bit", "hires", "master", "atmos"]);

// 音质优先级（用于选择最接近请求质量的可用音质）
const QUALITY_PRIORITY = ["flac24bit", "flac", "320k", "192k", "128k"];

// URL缓存（简单的Map，按写入顺序淘汰最早条目）
const urlCache = new Map();

const { EVENT_NAMES, request, on, send } = globalThis.lx;

// --- 辅助函数 ---

/**
 * 发起HTTP请求，返回 Promise<{statusCode, headers, body}>
 */
function httpRequest(url, options = { method: "GET" }) {
  return new Promise((resolve, reject) => {
    request(url, { timeout: 2000, ...options }, (err, res) => {
      if (err) return reject(new Error(`请求错误: ${err.message}`));
      let body = res?.body;
      if (typeof body === "string") {
        const trimmed = body.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"')) {
          try {
            body = JSON.parse(trimmed);
          } catch (e) { /* 保持原始字符串 */ }
        }
      }
      resolve({
        statusCode: res?.statusCode ?? 0,
        headers: res?.headers || {},
        body
      });
    });
  });
}

/**
 * GET请求，自动拼接查询参数，返回响应body（已解析）
 */
async function httpGet(url, params = {}) {
  const queryStr = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  const fullUrl = url + (queryStr ? (url.includes("?") ? "&" : "?") + queryStr : "");
  const res = await httpRequest(fullUrl, { method: "GET", timeout: 2000 });
  if (res.statusCode >= 400) throw new Error(`HTTP错误: ${res.statusCode}`);
  return res.body;
}

/**
 * POST请求，body为JSON，返回响应body
 */
async function httpPost(url, body = {}, timeout = 5000) {
  const res = await httpRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    timeout
  });
  if (res.statusCode >= 400) throw new Error(`HTTP错误: ${res.statusCode}`);
  return res.body;
}

/**
 * 带fallback的GET请求（汽水VIP自动尝试https/http）
 */
async function httpGetWithFallback(url, params = {}, timeout = 5000) {
  const urls = url === QISHUI_API_HTTPS ? [QISHUI_API_HTTPS, QISHUI_API_HTTP] : [url];
  let lastError = null;
  for (const u of urls) {
    try {
      const fullUrl = u + buildQueryString(params);
      const res = await httpRequest(fullUrl, { method: "GET", timeout });
      if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);
      return res.body;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || new Error("汽水VIP请求失败");
}

/**
 * 构建查询字符串（不带问号，仅参数部分）
 */
function buildQueryString(params = {}) {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return parts.length ? "?" + parts.join("&") : "";
}

/**
 * 标准化音质字符串（低/标准/无损）
 */
function normalizeQuality(quality) {
  const q = String(quality || "").toLowerCase();
  if (q === "128k") return "low";
  if (q === "320k") return "standard";
  if (q === "flac" || q === "flac24bit") return "lossless";
  return "128k";
}

/**
 * 从支持的音质列表中选择最接近请求音质的实际可用音质
 */
function selectQuality(requestedQuality, supportedQualities) {
  if (requestedQuality === "24bit") return "24bit"; 
  const requested = String(requestedQuality || "128k").toLowerCase();
  if (supportedQualities.includes(requested)) return requested;
  const idx = QUALITY_PRIORITY.indexOf(requested);
  const start = idx >= 0 ? idx : QUALITY_PRIORITY.length - 1;
  for (let i = start; i < QUALITY_PRIORITY.length; i++) {
    if (supportedQualities.includes(QUALITY_PRIORITY[i])) return QUALITY_PRIORITY[i];
  }
  for (let i = QUALITY_PRIORITY.length - 1; i >= 0; i--) {
    if (supportedQualities.includes(QUALITY_PRIORITY[i])) return QUALITY_PRIORITY[i];
  }
  return supportedQualities[0] || "128k";
}

/**
 * 将音质转换为网易云/长青/念心所需的level格式
 */
function qualityToNetease(quality) {
  const q = String(quality || "128k").toLowerCase();
  if (q === "flac" || q === "flac24bit" || q === "hires" || q === "master" || q === "atmos") return "lossless";
  if (q === "320k" || q === "192k") return "exhigh";
  return "standard";
}

/**
 * 将音质转换为溯音QQ码率参数
 */
function qualityToSuyinQQ(quality) {
  const q = String(quality || "128k").toLowerCase();
  if (q === "flac24bit") return "hires";
  if (q === "192k") return "320k";
  return QUALITY_TO_SUYIN_QQ_BR[q] ? q : "128k";
}

/**
 * 获取移动端User-Agent
 */
function getMobileUserAgent() {
  return "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
}

/**
 * 从歌曲信息中提取各种可能的ID
 */
function getSongId(songInfo) {
  return (songInfo?.id || songInfo?.songmid || songInfo?.songId || songInfo?.hash || songInfo?.rid || songInfo?.mid || songInfo?.strMediaMid || songInfo?.mediaId || "").toString();
}

/**
 * 获取歌曲的hash或mid（优先hash）
 */
function getHashOrMid(songInfo) {
  return songInfo?.hash ?? songInfo?.songmid ?? songInfo?.id ?? null;
}

/**
 * 获取QQ音乐歌曲ID（区分mid和songid）
 */
function getQQSongId(songInfo) {
  const mid = songInfo?.meta?.qq?.mid || songInfo?.meta?.mid || songInfo?.songmid ||
    (typeof songInfo?.id === "string" && !/^\d+$/.test(songInfo.id) ? songInfo.id : null);
  if (mid) return { type: "mid", value: mid };
  const songid = songInfo?.meta?.qq?.songid || songInfo?.meta?.songid ||
    (typeof songInfo?.id === "number" ? songInfo.id :
      (typeof songInfo?.id === "string" && /^\d+$/.test(songInfo.id) ? Number(songInfo.id) : null));
  if (songid) return { type: "songid", value: songid };
  return null;
}

/**
 * 标准化歌曲信息（供汽水VIP搜索使用）
 */
function normalizeSongInfo(raw) {
  const id = raw?.id || raw?.vid ? String(raw.id || raw.vid) : "";
  return {
    id,
    songmid: id,
    hash: id,
    name: raw?.name ? String(raw.name) : "未知歌曲",
    singer: raw?.artists ? String(raw.artists) : "未知歌手",
    albumName: raw?.album ? String(raw.album) : "",
    duration: raw?.duration ? Math.floor(Number(raw.duration) / 1000) : 0,
    pic: raw?.cover || raw?.pic ? String(raw.cover || raw.pic) : "",
    _raw: raw || {}
  };
}

/**
 * 获取响应数据中的第一条记录
 */
function getFirstData(response) {
  const data = response?.data;
  if (Array.isArray(data)) return data[0] || null;
  if (data && typeof data === "object" && data[0]) return data[0];
  return null;
}

/**
 * 标准化关键词（去除括号、空格、特殊字符，转小写）
 */
function normalizeKeyword(keyword) {
  if (!keyword) return "";
  return String(keyword)
    .replace(/\(\s*Live\s*\)/gi, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, "")
    .replace(/[^\w\u4e00-\u9fa5]/g, "")
    .trim()
    .toLowerCase();
}

/**
 * 标题模糊匹配（双向包含）
 */
function titleMatch(a, b) {
  const na = normalizeKeyword(a);
  const nb = normalizeKeyword(b);
  if (!na || !nb) return true;
  return na.includes(nb) || nb.includes(na);
}

/**
 * 构建搜索关键词列表（标题+专辑、标题+歌手、仅标题）
 */
function buildSearchKeywords(songInfo) {
  const keywords = [];
  const name = songInfo?.name || "";
  const album = songInfo?.albumName || songInfo?.album || "";
  const singer = songInfo?.singer || "";
  if (name && album) {
    const kw = normalizeKeyword(name + album);
    if (kw) keywords.push({ keyword: kw, strict: true });
  }
  if (name && singer) {
    const kw = normalizeKeyword(name + singer);
    if (kw) keywords.push({ keyword: kw, strict: true });
  }
  if (name) {
    const kw = normalizeKeyword(name);
    if (kw) keywords.push({ keyword: kw, strict: false });
  }
  return keywords;
}

/**
 * 歌曲信息匹配（用于溯音酷我）
 */
function songInfoMatch(responseData, songInfo) {
  const song = responseData?.song || responseData?.data?.song || "";
  const singer = responseData?.singer || responseData?.data?.singer || "";
  const album = responseData?.album || responseData?.data?.album || "";
  if (!titleMatch(song, songInfo?.name || "")) return false;
  if (songInfo?.singer && singer && !titleMatch(singer, songInfo.singer)) return false;
  if ((songInfo?.albumName || songInfo?.album) && album && !titleMatch(album, songInfo.albumName || songInfo.album)) return false;
  return true;
}

/**
 * 歌曲标题匹配（用于溯音咪咕）
 */
function songTitleMatch(responseData, songInfo) {
  if (!titleMatch(responseData?.title || "", songInfo?.name || "")) return false;
  if (songInfo?.singer && responseData?.artist && !titleMatch(responseData.artist, songInfo.singer)) return false;
  if ((songInfo?.albumName || songInfo?.album) && responseData?.album && !titleMatch(responseData.album, songInfo.albumName || songInfo.album)) return false;
  return true;
}

/**
 * 从消息文本中解析歌曲信息（歌名/歌手/专辑）
 */
function parseMessageSongInfo(message) {
  if (!message) return null;
  const result = {};
  const lines = String(message).split("\n");
  for (const line of lines) {
    if (line.startsWith("歌名：")) result.song = line.replace("歌名：", "").trim();
    if (line.startsWith("歌手：")) result.singer = line.replace("歌手：", "").trim();
    if (line.startsWith("专辑：")) result.album = line.replace("专辑：", "").trim();
  }
  return result.song ? result : null;
}

/**
 * 验证URL合法性
 */
function validateUrl(url, sourceName) {
  if (!url || typeof url !== "string") throw new Error(`${sourceName}返回空URL`);
  if (!HTTP_URL_REGEX.test(url.trim())) throw new Error(`${sourceName}非法URL格式`);
  return url;
}

// --- 缓存相关 ---
function buildCacheKey(prefix, songInfo, quality = "") {
  const name = songInfo?.name || "";
  const singer = songInfo?.singer || "";
  const album = songInfo?.albumName || songInfo?.album || "";
  // 简单拼接，Map大小有限，无需哈希
  return `${prefix}_${name}_${singer}_${album}_${quality}`;
}

function getCachedUrl(cacheKey) {
  const entry = urlCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.timestamp >= CACHE_TTL_MS) {
    urlCache.delete(cacheKey);
    return null;
  }
  return entry.url;
}

function setCachedUrl(cacheKey, url) {
  urlCache.set(cacheKey, { url, timestamp: Date.now() });
  if (urlCache.size > CACHE_MAX_SIZE) {
    const oldestKey = urlCache.keys().next().value;
    if (oldestKey !== undefined) urlCache.delete(oldestKey);
  }
}

// --- 各音源获取URL的具体实现 ---

/* 星海主 */
async function xinghaiMainGetUrl(platform, songId, quality, songInfo) {
  const source = PLATFORM_TO_XINGHAI[platform];
  if (!source) throw new Error("星海主API不支持该平台");
  const id = songId ?? getHashOrMid(songInfo);
  if (!id) throw new Error("缺少songId");
  const selectedQuality = selectQuality(quality, ["128k", "192k", "320k", "flac", "flac24bit"]);
  const br = QUALITY_TO_BR[selectedQuality];
  if (!br) throw new Error("星海主API音质映射失败");
  const url = `${XINGHAI_MAIN_API}&types=url&source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&br=${br}`;
  const res = await httpRequest(url, { method: "GET", headers: { "User-Agent": "LX-Music-Mobile", Accept: "application/json" } });
  const body = res.body;
  if (!body || typeof body !== "object" || !body.url) throw new Error(body?.message || "星海主API未返回可用URL");
  return body.url;
}

/* 星海备 */
async function xinghaiBackupGetUrl(platform, songId, quality, songInfo) {
  const source = PLATFORM_TO_XINGHAI_BACKUP[platform];
  if (!source) throw new Error("星海备API不支持该平台");
  const id = songId ?? getHashOrMid(songInfo);
  if (!id) throw new Error("缺少songId");
  const selectedQuality = selectQuality(quality, ["128k", "192k", "320k", "flac", "flac24bit"]);
  return `${XINGHAI_BACKUP_API}?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&type=url&br=${encodeURIComponent(selectedQuality)}`;
}

/* Huibq */
async function huibqGetUrl(platform, songId, quality, songInfo) {
  if (!HUIBQ_API || !HUIBQ_REQUEST_KEY) throw new Error("Huibq未配置");
  const hashOrMid = songInfo?.hash ?? songInfo?.songmid;
  if (!hashOrMid) throw new Error("Huibq缺少hash/songmid");
  const selectedQuality = selectQuality(quality, ["320k", "128k"]);
  const url = `${HUIBQ_API}/url/${platform}/${encodeURIComponent(hashOrMid)}/${encodeURIComponent(selectedQuality)}`;
  const res = await httpRequest(url, {
    method: "GET",
    headers: { "Content-Type": "application/json", "User-Agent": getMobileUserAgent(), "X-Request-Key": HUIBQ_REQUEST_KEY }
  });
  const body = res.body;
  if (!body || typeof body !== "object" || Number.isNaN(Number(body.code))) throw new Error("Huibq返回无效");
  switch (Number(body.code)) {
    case 0:
      if (!body.url) throw new Error("Huibq返回空URL");
      return body.url;
    case 1: throw new Error("Huibq block ip");
    case 2: throw new Error("Huibq get music url failed");
    case 4: throw new Error("Huibq too many requests");
    case 5: throw new Error("Huibq param error");
    case 6: throw new Error("Huibq internal server error");
    default: throw new Error(body.message || "Huibq unknown error");
  }
}

/* 聆川 */
async function lingchuanGetUrl(platform, songId, quality, songInfo) {
  if (!LINGCHUAN_API) throw new Error("聆川未配置");
  const hashOrMid = songInfo?.hash ?? songInfo?.songmid;
  if (!hashOrMid) throw new Error("聆川缺少hash/songmid");
  const selectedQuality = selectQuality(quality, ["320k", "128k"]);
  const url = `${LINGCHUAN_API}/url?source=${encodeURIComponent(platform)}&songId=${encodeURIComponent(hashOrMid)}&quality=${encodeURIComponent(selectedQuality)}`;
  const res = await httpRequest(url, {
    method: "GET",
    headers: { "Content-Type": "application/json", "User-Agent": getMobileUserAgent() },
    follow_max: 5
  });
  const body = res.body;
  if (!body || typeof body !== "object" || Number.isNaN(Number(body.code))) throw new Error("聆川返回无效");
  switch (Number(body.code)) {
    case 200:
      if (!body.url) throw new Error("聆川返回空URL");
      return body.url;
    case 403: throw new Error("聆川403 forbidden");
    case 429: throw new Error("聆川429 rate limit");
    case 500: throw new Error(`聆川500 ${body.message || "server error"}`);
    default: throw new Error(body.message || "聆川未知错误");
  }
}

/* 溯音QQ */
async function suyinQQGetUrl(songInfo, quality) {
  const qqId = getQQSongId(songInfo);
  if (!qqId) throw new Error("溯音QQ缺少songmid/id");
  const normalizedQuality = qualityToSuyinQQ(quality);
  const startBr = QUALITY_TO_SUYIN_QQ_BR[normalizedQuality] || QUALITY_TO_SUYIN_QQ_BR["128k"];
  const brList = [startBr, 4, 5, 7]
    .filter((val, idx, arr) => arr.indexOf(val) === idx && val >= startBr)
    .sort((a, b) => a - b);
  let lastError = null;
  for (const br of brList) {
    try {
      const reqParams = { key: SUYIN_QQ_KEY, type: "json", br, n: 1 };
      if (qqId.type === "mid") reqParams.mid = qqId.value;
      else reqParams.songid = qqId.value;
      const res = await httpGet(SUYIN_QQ_API, reqParams);
      if (res?.music) return res.music;
      if (res?.url) return res.url;
      if (res?.message) {
        const match = String(res.message).match(/音频链接[：:](.+?)(?:\n|$)/);
        if (match && match[1]) return match[1].trim();
      }
      throw new Error("溯音QQ未找到音频链接");
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`溯音QQ全部音质尝试失败: ${lastError?.message || "unknown"}`);
}

/* 溯音163 */
async function suyin163GetUrl(songInfo) {
  const id = songInfo?.songmid || songInfo?.id;
  if (!id) throw new Error("溯音163缺少songmid/id");
  const res = await httpGet(SUYIN_163_API, { id });
  if (res?.code === 0 && res?.data) {
    const item = Array.isArray(res.data) ? res.data[0] : res.data;
    if (item?.url) return item.url;
  }
  throw new Error("溯音163获取失败");
}

/* 溯音酷我（搜索） */
async function suyinKuwoSearch(keyword, br, songInfo = null) {
  const res = await httpGet(SUYIN_KUWO_API, { msg: keyword, n: 1, br });
  if (res?.data?.url) {
    if (songInfo && !songInfoMatch(res, songInfo)) throw new Error("溯音酷我歌曲信息不匹配");
    return res.data.url;
  }
  if (res?.message) {
    const match = String(res.message).match(/音乐链接[：:](\S+)/);
    if (match && match[1]) {
      if (songInfo) {
        const parsed = parseMessageSongInfo(res.message);
        if (parsed && !songInfoMatch(parsed, songInfo)) throw new Error("溯音酷我歌曲信息不匹配");
      }
      return match[1];
    }
  }
  throw new Error("溯音酷我未找到链接");
}

async function suyinKuwoGetUrl(songInfo, quality) {
  if (!songInfo?.name) throw new Error("溯音酷我需要歌曲名");
  const cacheKey = buildCacheKey("kw", songInfo, quality);
  const cached = getCachedUrl(cacheKey);
  if (cached) return cached;
  const selectedQuality = selectQuality(quality, ["flac", "320k", "128k"]);
  const br = QUALITY_TO_KUWO_BR[selectedQuality] || 1;
  const keywords = buildSearchKeywords(songInfo);
  let lastError = null;
  for (const item of keywords) {
    try {
      const url = await suyinKuwoSearch(item.keyword, br, item.strict ? songInfo : null);
      if (url) {
        setCachedUrl(cacheKey, url);
        return url;
      }
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`溯音酷我失败: ${lastError?.message || "unknown"}`);
}

/* 溯音咪咕 */
async function suyinMiguGetUrl(songInfo) {
  if (!songInfo?.name) throw new Error("溯音咪咕需要歌曲名");
  const cacheKey = buildCacheKey("mg", songInfo);
  const cached = getCachedUrl(cacheKey);
  if (cached) return cached;
  const keywords = buildSearchKeywords(songInfo);
  let lastError = null;
  for (const item of keywords) {
    try {
      const res = await httpGet(SUYIN_MIGU_API, { gm: item.keyword, n: 1, num: 1, type: "json" });
      if (res?.code === 200 && res?.musicInfo) {
        if (item.strict && !songTitleMatch(res, songInfo)) throw new Error("溯音咪咕歌曲信息不匹配");
        setCachedUrl(cacheKey, res.musicInfo);
        return res.musicInfo;
      }
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`溯音咪咕失败: ${lastError?.message || "unknown"}`);
}

/* 溯音统一入口 */
async function suyinGetUrl(platform, songId, quality, songInfo) {
  switch (platform) {
    case "tx": return suyinQQGetUrl(songInfo, quality);
    case "wy": return suyin163GetUrl(songInfo);
    case "kw": return suyinKuwoGetUrl(songInfo, quality);
    case "mg": return suyinMiguGetUrl(songInfo);
    default: throw new Error("溯音不支持该平台");
  }
}

/* 长青SVIP */
async function changqingGetUrl(platform, songId, quality, songInfo) {
  const template = CHANGQING_URL_TEMPLATES[platform];
  if (!template) throw new Error("长青SVIP不支持该平台");
  const id = getPlatformSongId(platform, songInfo);
  if (!id) throw new Error("长青SVIP缺少songId");
  const level = qualityToNetease(quality);
  return template.replace("{id}", encodeURIComponent(String(id))).replace("{level}", encodeURIComponent(level));
}

/* 念心SVIP */
async function nianxinGetUrl(platform, songId, quality, songInfo) {
  const template = NIANXIN_URL_TEMPLATES[platform];
  if (!template) throw new Error("念心SVIP不支持该平台");
  const id = getPlatformSongId(platform, songInfo);
  if (!id) throw new Error("念心SVIP缺少songId");
  const level = qualityToNetease(quality);
  return template.replace("{id}", encodeURIComponent(String(id))).replace("{level}", encodeURIComponent(level));
}

/* 汽水VIP */
async function qishuiSearch(keyword, page = 1, pageSize = 30) {
  if (!keyword) return { isEnd: true, list: [] };
  const res = await httpGetWithFallback(QISHUI_API_HTTPS, {
    act: "search", keywords: keyword, page, pagesize: pageSize, type: "music"
  }, 15000);
  const list = Array.isArray(res?.data?.lists) ? res.data.lists : [];
  const total = res?.data?.total ? Number(res.data.total) : list.length;
  return {
    isEnd: list.length < pageSize,
    list: list.map(normalizeSongInfo),
    total
  };
}

async function qishuiGetUrl(songInfo, quality) {
  const songId = getSongId(songInfo);
  if (!songId) throw new Error("汽水VIP缺少歌曲ID");
  const res = await httpGetWithFallback(QISHUI_API_HTTPS, {
    act: "song", id: songId, quality: normalizeQuality(quality)
  }, 20000);
  const data = getFirstData(res);
  if (!data?.url) throw new Error("汽水VIP未返回可用URL");
  if (data.ekey) {
    const proxyRes = await httpPost(QISHUI_PROXY_API, {
      url: data.url, key: data.ekey, filename: data.filename || "KMusic", ext: data.fileExtension || "aac"
    }, 60000);
    if (Number(proxyRes?.code) === 200 && proxyRes?.url) return String(proxyRes.url);
    throw new Error("汽水VIP代理解密失败");
  }
  return String(data.url);
}

async function qishuiGetLyric(songInfo) {
  const songId = getSongId(songInfo);
  if (!songId) return { lyric: "" };
  const res = await httpGetWithFallback(QISHUI_API_HTTPS, { act: "song", id: songId }, 15000);
  const data = getFirstData(res);
  return { lyric: data?.lyric ? String(data.lyric) : "" };
}

async function qishuiHandler(action, params = {}) {
  if (action === "musicSearch" || action === "search") {
    const keyword = params?.keyword ? String(params.keyword) : "";
    const page = params?.page ? Number(params.page) : 1;
    const pageSize = params?.pagesize ? Number(params.pagesize) : 30;
    return qishuiSearch(keyword, page, pageSize);
  }
  if (action === "musicUrl") {
    if (!params?.musicInfo) throw new Error("请求参数不完整");
    const url = await qishuiGetUrl(params.musicInfo, params.type);
    return validateUrl(url, "汽水VIP");
  }
  if (action === "lyric") return qishuiGetLyric(params?.musicInfo || {});
  throw new Error("action not support");
}

// --- 工具函数：获取平台对应的歌曲ID ---
function getPlatformSongId(platform, songInfo) {
  if (platform === "kg") return songInfo?.hash || songInfo?.songmid || songInfo?.id || songInfo?.rid || songInfo?.mid || null;
  if (platform === "tx") {
    const qqId = getQQSongId(songInfo);
    if (qqId?.value) return qqId.value;
  }
  return songInfo?.songmid || songInfo?.id || songInfo?.songId || songInfo?.rid || songInfo?.hash || null;
}

// --- 音源处理器注册表 ---
const SOURCE_HANDLERS = {
  xinghai: { name: "星海主", fn: xinghaiMainGetUrl },
  xinghaiBackup: { name: "星海备", fn: xinghaiBackupGetUrl },
  huibq: { name: "Huibq", fn: huibqGetUrl },
  lingchuan: { name: "聆川", fn: lingchuanGetUrl },
  suyinQQ: { name: "溯音QQ", fn: (platform, songId, quality, songInfo) => suyinGetUrl("tx", songId, quality, songInfo) },
  suyin163: { name: "溯音163", fn: (platform, songId, quality, songInfo) => suyinGetUrl("wy", songId, quality, songInfo) },
  suyinSearch: { name: "溯音搜索", fn: (platform, songId, quality, songInfo) => suyinGetUrl("kw", songId, quality, songInfo) },
  suyinMigu: { name: "溯音咪咕", fn: (platform, songId, quality, songInfo) => suyinGetUrl("mg", songId, quality, songInfo) },
  changqingVip: { name: "长青SVIP", fn: changqingGetUrl },
  nianxinVip: { name: "念心SVIP", fn: nianxinGetUrl }
};

// --- 构建音源链（按平台和是否高品质排序）---
function buildSourceChain(platform, isHires, quality) {
  const chain = [];
  // 基础链：星海主、Huibq、溯音各平台、聆川、长青、念心
  if (SOURCE_HANDLERS.xinghai) chain.push(SOURCE_HANDLERS.xinghai);
  if (SOURCE_HANDLERS.huibq) chain.push(SOURCE_HANDLERS.huibq);
  if (platform === "wy" && SOURCE_HANDLERS.suyin163) chain.push(SOURCE_HANDLERS.suyin163);
  if (platform === "tx" && SOURCE_HANDLERS.suyinQQ) chain.push(SOURCE_HANDLERS.suyinQQ);
  if (platform === "kw" && SOURCE_HANDLERS.suyinSearch) chain.push(SOURCE_HANDLERS.suyinSearch);
  if (platform === "mg" && SOURCE_HANDLERS.suyinMigu) chain.push(SOURCE_HANDLERS.suyinMigu);
  if (SOURCE_HANDLERS.lingchuan) chain.push(SOURCE_HANDLERS.lingchuan);
  if (SOURCE_HANDLERS.changqingVip) chain.push(SOURCE_HANDLERS.changqingVip);
  if (SOURCE_HANDLERS.nianxinVip) chain.push(SOURCE_HANDLERS.nianxinVip);
  return chain;
}

// --- 带fallback获取URL（并发前3个，失败后顺序剩余）---
async function getUrlWithFallback(platform, songInfo, quality) {
  if (!platform || typeof platform !== "string" || !PLATFORM_QUALITIES[platform]) {
    throw new Error("无效的平台参数");
  }
  if (!songInfo || typeof songInfo !== "object") {
    throw new Error("无效的歌曲信息");
  }
  const resolvedQuality = quality || "128k";
  const selectedQuality = selectQuality(resolvedQuality, PLATFORM_QUALITIES[platform]);
  const songId = getHashOrMid(songInfo);
  const isHires = HIRES_QUALITY_SET.has(resolvedQuality.toLowerCase());
  const chain = buildSourceChain(platform, isHires, selectedQuality);
  if (!chain.length) throw new Error("未找到可用fallback链");

  const errors = [];
  // 并发尝试前3个源
  const firstBatch = chain.slice(0, 3);
  if (firstBatch.length) {
    const results = await Promise.allSettled(firstBatch.map(handler =>
      handler.fn(platform, songId, selectedQuality, songInfo).then(url => validateUrl(url, handler.name))
    ));
    for (const result of results) {
      if (result.status === "fulfilled") return result.value;
      errors.push(result.reason?.message || "unknown");
    }
  }
  // 顺序尝试剩余源
  for (const handler of chain.slice(3)) {
    try {
      const url = await handler.fn(platform, songId, selectedQuality, songInfo);
      return validateUrl(url, handler.name);
    } catch (e) {
      errors.push(`${handler.name}: ${e.message}`);
    }
  }
  throw new Error(`所有源均失败: ${errors.join("; ")}`);
}

// --- 音源配置与注册 ---
const sourceConfig = {};
const PLATFORM_NAMES = {
  wy: "网易云音乐", tx: "QQ音乐", kw: "酷我音乐", kg: "酷狗音乐", mg: "咪咕音乐"
};
Object.keys(PLATFORM_QUALITIES).forEach(platform => {
  sourceConfig[platform] = {
    name: PLATFORM_NAMES[platform],
    type: "music",
    actions: ["musicUrl"],
    qualitys: PLATFORM_QUALITIES[platform]
  };
});
sourceConfig[QISHUI_SOURCE_ID] = {
  name: QISHUI_SOURCE_NAME,
  type: "music",
  actions: ["musicSearch", "musicUrl", "lyric"],
  qualitys: ["128k", "320k", "flac", "flac24bit"]
};

// --- 事件监听 ---
on(EVENT_NAMES.request, ({ action, source, info }) => {
  if (source === QISHUI_SOURCE_ID) {
    return qishuiHandler(action, info);
  }
  if (action !== "musicUrl") {
    return Promise.reject(new Error("action not support"));
  }
  if (!info?.musicInfo) {
    return Promise.reject(new Error("请求参数不完整"));
  }
  return getUrlWithFallback(source, info.musicInfo, info.type || "128k")
    .then(url => Promise.resolve(url))
    .catch(err => Promise.reject(err));
});

send(EVENT_NAMES.inited, {
  openDevTools: false,
  sources: sourceConfig
});

// 简单日志，供调试
console.log("全豆要聚合音源 v9.3 已加载");
;
    }
  },
  {
    id: "grass",
    meta: {"name":"野草🌾","description":"","version":"1","author":"","homepage":"","rawScript":"/**\n * @name 野草🌾\n * @version 1\n */\nfunction Z(p,O){const w=R();return Z=function(r,g){r=r-(-0x237+0x2645+-0x2243);let h=w[r];return h;},Z(p,O);}function R(){const Ru=['\\x6d\\x69\\x72\\x72\\x6f\\x72\\x2e\\x63\\x6f\\x6d','\\x74\\x68\\x65\\x6e','\\x4d\\x59\\x67\\x79\\x75','\\x64\\x6f\\x4b\\x74\\x4b','\\x39\\x42\\x69\\x56\\x4c\\x77\\x65','\\x6c\\x47\\x79\\x74\\x75','\\x57\\x43\\x70\\x78\\x67','\\u670d\\u52a1\\u5668\\u5f02\\u5e38','\\x76\\x69\\x6e\\x66\\x6f','\\x68\\x61\\x73\\x68','\\x73\\x70\\x6c\\x69\\x74','\\x5a\\x71\\x70\\x45\\x54','\\x6d\\x61\\x74\\x63\\x68','\\x63\\x72\\x79\\x70\\x74\\x6f','\\x73\\x6f\\x75\\x72\\x63\\x65\\x73','\\x6d\\x75\\x73\\x69\\x63\\x55\\x72\\x6c','\\x74\\x61\\x67','\\x54\\x76\\x6d\\x49\\x77','\\x6d\\x75\\x73\\x69\\x63','\\x68\\x74\\x74\\x70\\x3a\\x2f\\x2f\\x39\\x37\\x2e','\\x62\\x6f\\x64\\x79','\\x33\\x39\\x34\\x35\\x38\\x34\\x52\\x4f\\x4b\\x58\\x72\\x4d','\\x55\\x57\\x41\\x61\\x48','\\x46\\x41\\x49\\x4c\\x45\\x44','\\x32\\x39\\x31\\x30\\x74\\x76\\x76\\x58\\x41\\x7a','\\x2f\\x67\\x72\\x61\\x73\\x73\\x2d\\x73\\x6f\\x75','\\x52\\x77\\x4f\\x70\\x5a','\\x31\\x39\\x30\\x31\\x37\\x37\\x30\\x66\\x42\\x53\\x58\\x7a\\x58','\\x2f\\x75\\x72\\x6c\\x2f','\\x66\\x61\\x69\\x6c\\x65\\x64','\\x75\\x70\\x64\\x61\\x74\\x65\\x41\\x6c\\x65\\x72','\\x69\\x6e\\x66\\x6f\\x2f\\x6c\\x61\\x74\\x65\\x73','\\x35\\x36\\x36\\x30\\x31\\x34\\x65\\x4d\\x57\\x48\\x65\\x4f','\\x46\\x56\\x74\\x68\\x62','\\x65\\x4e\\x49\\x51\\x6a','\\x6d\\x64\\x35','\\x73\\x74\\x72\\x69\\x6e\\x67\\x69\\x66\\x79','\\x62\\x75\\x66\\x54\\x6f\\x53\\x74\\x72\\x69\\x6e','\\x46\\x56\\x47\\x79\\x50','\\x6d\\x73\\x67','\\x4d\\x66\\x6a\\x72\\x45','\\x77\\x73\\x77\\x49\\x49','\\x31\\x32\\x30\\x31\\x36\\x36\\x32\\x76\\x68\\x6c\\x6d\\x41\\x69','\\x53\\x4b\\x49\\x6b\\x4d','\\x57\\x78\\x71\\x6e\\x50','\\x72\\x65\\x71\\x75\\x65\\x73\\x74','\\x69\\x66\\x73\\x42\\x71','\\x62\\x75\\x66\\x66\\x65\\x72','\\x72\\x63\\x65\\x2d\\x69\\x6e\\x66\\x6f\\x2f\\x6c','\\x36\\x34\\x2e\\x33\\x37\\x2e\\x32\\x33\\x35\\x2f','\\x73\\x68\\x69\\x66\\x74','\\x74\\x72\\x69\\x6d','\\x6a\\x6c\\x6a\\x54\\x70','\\x6b\\x77\\x7c\\x31\\x32\\x38\\x6b','\\x45\\x6e\\x76\\x41\\x78','\\x32\\x65\\x4b\\x61\\x63\\x75\\x79','\\x59\\x65\\x77\\x56\\x48','\\x73\\x73\\x2d\\x73\\x6f\\x75\\x72\\x63\\x65\\x2d','\\x61\\x6e\\x79','\\x4f\\x7a\\x42\\x6e\\x67','\\x6f\\x71\\x46\\x43\\x6e','\\x33\\x39\\x36\\x34\\x48\\x4b\\x74\\x4e\\x6b\\x42','\\x70\\x6d\\x66\\x42\\x68','\\x72\\x4a\\x55\\x55\\x55','\\x73\\x6f\\x6e\\x67\\x6d\\x69\\x64','\\x68\\x74\\x74\\x70\\x73\\x3a\\x2f\\x2f\\x72\\x65','\\x47\\x45\\x54','\\x61\\x74\\x65\\x73\\x74','\\x63\\x6f\\x64\\x65','\\x67\\x78\\x4a\\x4a\\x65','\\x56\\x46\\x78\\x42\\x68','\\x68\\x65\\x78','\\x64\\x61\\x74\\x61','\\x58\\x6d\\x78\\x4d\\x42','\\x66\\x69\\x6e\\x61\\x6c\\x6c\\x79','\\x71\\x73\\x4f\\x54\\x7a','\\x72\\x61\\x77\\x53\\x63\\x72\\x69\\x70\\x74','\\x6c\\x78\\x2d\\x6d\\x75\\x73\\x69\\x63\\x2f','\\x33\\x37\\x37\\x39\\x33\\x38\\x34\\x6e\\x59\\x4a\\x4a\\x55\\x4b','\\x69\\x6e\\x69\\x74\\x65\\x64','\\x67\\x51\\x6d\\x51\\x6a','\\x7a\\x72\\x73\\x6f\\x45','\\x67\\x69\\x73\\x74\\x72\\x79\\x2e\\x6e\\x70\\x6d','\\x53\\x61\\x46\\x7a\\x77','\\x63\\x6f\\x70\\x79\\x72\\x69\\x67\\x68\\x74\\x49','\\x66\\x69\\x61\\x6c\\x65\\x64','\\x39\\x37\\x38\\x31\\x38\\x36\\x69\\x70\\x4b\\x5a\\x7a\\x55','\\x6a\\x73\\x2e\\x6f\\x72\\x67\\x2f\\x67\\x72\\x61','\\x76\\x65\\x72\\x73\\x69\\x6f\\x6e','\\x67\\x72\\x61\\x73\\x73\\x2f\\x76\\x31','\\x4e\\x4b\\x64\\x6c\\x67','\\x66\\x72\\x6f\\x6d','\\x44\\x74\\x66\\x6f\\x48'];R=function(){return Ru;};return R();}(function(p,O){const H={p:0x1e6,O:0x1fd,w:0x21c,r:'\\x30\\x78\\x32\\x30\\x33',g:0x1de,h:0x1db,E:'\\x30\\x78\\x31\\x66\\x30',u:'\\x30\\x78\\x32\\x31\\x34',C:'\\x30\\x78\\x32\\x32\\x37',U:0x1e1},v=Z,w=p();while(!![]){try{const r=-parseInt(v(H.p))/(-0x4c*0x20+0x2404*0x1+-0x1a83*0x1)*(parseInt(v(H.O))/(0x1*0xd2d+0xf5b+-0x1c86))+parseInt(v(H.w))/(-0x7b1+0xfea+-0x41b*0x2)+-parseInt(v(H.r))/(-0xc0f+-0x1*0x1fb2+-0x2d*-0xf9)*(-parseInt(v(H.g))/(-0x1768+-0x3*-0x5b1+0x65a))+parseInt(v(H.h))/(0x3d*0x6d+0x15f6+-0x2fe9)+parseInt(v(H.E))/(0x3*0x3d1+0x186f+-0x1*0x23db)+-parseInt(v(H.u))/(-0x1f11+-0x119*0xd+0x2d5e)+parseInt(v(H.C))/(-0x1cd2+0x3af+0x6*0x432)*(parseInt(v(H.U))/(0x452+0x3b*0x47+-0x14a5));if(r===O)break;else w['push'](w['shift']());}catch(g){w['push'](w['shift']());}}}(R,-0x25a29*0x3+-0x89b60+0x141e75),((()=>{const RE={p:0x1e3,O:0x20d,w:0x1d9,r:'\\x30\\x78\\x31\\x66\\x37',g:0x21f,h:0x208,E:0x1d5,u:0x21b,C:'\\x30\\x78\\x31\\x64\\x64',U:0x1cd,T:'\\x30\\x78\\x31\\x64\\x38',z:'\\x30\\x78\\x32\\x30\\x37',P:'\\x30\\x78\\x32\\x31\\x38',e:'\\x30\\x78\\x32\\x31\\x64',L:0x1ff,o:0x1e5,l:0x207,f:'\\x30\\x78\\x32\\x31\\x38',V:'\\x30\\x78\\x32\\x32\\x33',m:0x1df,j:0x1f6,c:0x209,N:'\\x30\\x78\\x31\\x66\\x62',S:'\\x30\\x78\\x32\\x31\\x33',q:'\\x30\\x78\\x32\\x31\\x65',y:'\\x30\\x78\\x32\\x31\\x37',G:0x1f3,F:'\\x30\\x78\\x31\\x64\\x37',K:0x1cc,b:'\\x30\\x78\\x31\\x66\\x65',t:'\\x30\\x78\\x32\\x30\\x30',D:'\\x30\\x78\\x32\\x32\\x36',Ru:0x219,RC:0x224,RU:'\\x30\\x78\\x32\\x31\\x30'},Rh={p:0x20b,O:'\\x30\\x78\\x31\\x64\\x33',w:0x1e9,r:0x212,g:0x1f9,h:'\\x30\\x78\\x31\\x64\\x31',E:0x20f,u:0x1d0,C:0x1d0,U:'\\x30\\x78\\x31\\x66\\x38',T:0x1f4,z:'\\x30\\x78\\x31\\x65\\x38',P:0x1d4,e:0x1cb,L:0x215,o:0x1fc,l:0x219,f:0x1d1,V:0x21e,m:'\\x30\\x78\\x31\\x63\\x62',j:0x1e4},Rr={p:0x1ee,O:0x20c},RO={p:'\\x30\\x78\\x32\\x32\\x32',O:'\\x30\\x78\\x31\\x64\\x63',w:0x20c,r:'\\x30\\x78\\x31\\x65\\x37',g:'\\x30\\x78\\x31\\x65\\x38',h:0x219,E:'\\x30\\x78\\x32\\x30\\x35'},R9={p:0x217},R8={p:0x206,O:0x1cf,w:0x21a,r:0x219,g:'\\x30\\x78\\x31\\x65\\x30'},A=Z,p={'\\x53\\x61\\x46\\x7a\\x77':function(c,N){return c(N);},'\\x52\\x77\\x4f\\x70\\x5a':A(RE.p),'\\x7a\\x72\\x73\\x6f\\x45':function(c,N,S){return c(N,S);},'\\x44\\x74\\x66\\x6f\\x48':A(RE.O),'\\x53\\x4b\\x49\\x6b\\x4d':function(c,N,S,q){return c(N,S,q);},'\\x46\\x56\\x47\\x79\\x50':function(c,N){return c+N;},'\\x55\\x57\\x41\\x61\\x48':A(RE.w)+A(RE.r)+A(RE.g),'\\x56\\x46\\x78\\x42\\x68':A(RE.h),'\\x46\\x56\\x74\\x68\\x62':function(c,N){return c!=N;},'\\x65\\x4e\\x49\\x51\\x6a':A(RE.E),'\\x72\\x4a\\x55\\x55\\x55':A(RE.u),'\\x6a\\x6c\\x6a\\x54\\x70':function(c,N){return c(N);},'\\x4e\\x4b\\x64\\x6c\\x67':function(c,N){return c(N);},'\\x67\\x51\\x6d\\x51\\x6a':A(RE.C),'\\x4f\\x7a\\x42\\x6e\\x67':function(c,N){return c(N);},'\\x4d\\x66\\x6a\\x72\\x45':function(c,N,S,q){return c(N,S,q);},'\\x67\\x78\\x4a\\x4a\\x65':function(c,N){return c!=N;},'\\x5a\\x71\\x70\\x45\\x54':function(c,N){return c(N);},'\\x58\\x6d\\x78\\x4d\\x42':A(RE.U),'\\x69\\x66\\x73\\x42\\x71':A(RE.T),'\\x6c\\x47\\x79\\x74\\x75':function(c,N,S){return c(N,S);},'\\x45\\x6e\\x76\\x41\\x78':function(c,N){return c>N;},'\\x54\\x76\\x6d\\x49\\x77':A(RE.z)+A(RE.P)+A(RE.e)+A(RE.L)+A(RE.o)+'\\x74','\\x57\\x43\\x70\\x78\\x67':A(RE.l)+A(RE.f)+A(RE.V)+A(RE.m)+A(RE.j)+A(RE.c),'\\x59\\x65\\x77\\x56\\x48':A(RE.N),'\\x64\\x6f\\x4b\\x74\\x4b':function(c,N){return c(N);}};let {EVENT_NAMES:O,request:w,on:g,send:h,env:E,version:C,currentScriptInfo:U,utils:T}=globalThis['\\x6c\\x78'],z=(c,N)=>{const i=A;switch(c){case'\\x74\\x78':case'\\x77\\x79':case'\\x6b\\x77':return N[i(R8.p)];case'\\x6b\\x67':return N[i(R8.O)];case'\\x6d\\x67':return N[i(R8.w)+'\\x64'];}throw p[i(R8.r)](Error,p[i(R8.g)]);},P={'\\x55\\x73\\x65\\x72\\x2d\\x41\\x67\\x65\\x6e\\x74':A(RE.S)+E,'\\x76\\x65\\x72':C,'\\x73\\x6f\\x75\\x72\\x63\\x65\\x2d\\x76\\x65\\x72':U[A(RE.q)]};p[A(RE.y)](g,O[A(RE.G)],({source:c,action:N,info:{musicInfo:S,type:q}})=>{const Rp={p:'\\x30\\x78\\x31\\x65\\x32',O:'\\x30\\x78\\x32\\x30\\x32',w:0x1d6,r:'\\x30\\x78\\x31\\x66\\x35',g:0x1eb,h:'\\x30\\x78\\x32\\x32\\x31',E:'\\x30\\x78\\x31\\x65\\x61',u:0x1d2,C:'\\x30\\x78\\x32\\x30\\x34',U:0x1f2,T:'\\x30\\x78\\x32\\x32\\x35',z:'\\x30\\x78\\x32\\x31\\x31',P:0x1ef},RZ={p:0x1ec},RR={p:'\\x30\\x78\\x31\\x66\\x31'},J=A,y={'\\x6f\\x71\\x46\\x43\\x6e':function(G,F,K){const B=Z;return p[B(R9.p)](G,F,K);},'\\x70\\x6d\\x66\\x42\\x68':p[J(RO.p)],'\\x57\\x78\\x71\\x6e\\x50':function(G,F,K,b){const x=J;return p[x(RR.p)](G,F,K,b);},'\\x4d\\x59\\x67\\x79\\x75':function(G,F){const W=J;return p[W(RZ.p)](G,F);},'\\x71\\x73\\x4f\\x54\\x7a':p[J(RO.O)],'\\x77\\x73\\x77\\x49\\x49':p[J(RO.w)]};if(p[J(RO.r)](p[J(RO.g)],N))throw p[J(RO.h)](Error,p[J(RO.E)]);return new Promise((G,F)=>{const Y=J;let K=Y(Rp.p)+c+'\\x2f'+y[Y(Rp.O)](z,c,S)+'\\x2f'+q;P[Y(Rp.w)]=T[Y(Rp.r)][Y(Rp.g)+'\\x67'](T[Y(Rp.r)][Y(Rp.h)](JSON[Y(Rp.E)](K[Y(Rp.u)](/(?:\\d\\w)+/g),null,-0xb75*0x3+0x314+-0x4*-0x7d3)),y[Y(Rp.C)]),y[Y(Rp.U)](w,y[Y(Rp.T)](y[Y(Rp.z)],K),{'\\x6d\\x65\\x74\\x68\\x6f\\x64':y[Y(Rp.P)],'\\x68\\x65\\x61\\x64\\x65\\x72\\x73':P},(b,D)=>b?F(b):0xa*-0x2d2+0x1*-0xb4b+0x277f!==D[Y('\\x30\\x78\\x31\\x64\\x61')][Y(0x20a)]?F(Error(D[Y(0x1da)][Y('\\x30\\x78\\x31\\x65\\x64')])):void G(D[Y('\\x30\\x78\\x31\\x64\\x61')][Y(0x20e)]));});});let L=c=>new Promise((N,S)=>{const Rw={p:'\\x30\\x78\\x31\\x64\\x61',O:0x1ce,w:'\\x30\\x78\\x31\\x66\\x61',r:0x220,g:'\\x30\\x78\\x32\\x31\\x36',h:0x1da,E:0x1ce,u:0x21e,C:0x201,U:0x1ce,T:'\\x30\\x78\\x31\\x64\\x61',z:'\\x30\\x78\\x32\\x32\\x30'},a=A;p[a(Rr.p)](w,c,{'\\x6d\\x65\\x74\\x68\\x6f\\x64':p[a(Rr.O)]},(q,y,G)=>{const Q=a;if(q||!y[Q(Rw.p)][Q(Rw.O)])return p[Q(Rw.w)](S,p[Q(Rw.r)](Error,p[Q(Rw.g)]));(G=y[Q(Rw.h)][Q(Rw.E)]?.[U[Q(Rw.u)]])?p[Q(Rw.C)](N,{'\\x73':G['\\x73'],'\\x6d':G['\\x6d'],'\\x6c\\x76':y[Q(Rw.p)][Q(Rw.U)]['\\x6c\\x76'],'\\x6c\\x75':y[Q(Rw.T)][Q(Rw.O)]['\\x6c\\x75'],'\\x6c\\x68':y[Q(Rw.T)][Q(Rw.E)]['\\x6c\\x68']}):p[Q(Rw.z)](N,null);});}),V=[p[A(RE.F)],p[A(RE.K)]],j={'\\x73':p[A(RE.b)]};Promise[A(RE.t)]([p[A(RE.D)](L,V[-0x62c+0x7*-0x482+0x25ba]),p[A(RE.Ru)](L,V[0x241*0x3+-0x15de+0xf1c])])[A(RE.RC)](c=>{j=c;})[A(RE.RU)](()=>{const s=A;if(!j||j['\\x6d']&&p[s(Rh.p)](T[s(Rh.O)][s(Rh.w)](U[s(Rh.r)][s(Rh.g)]()),j['\\x6d']))throw p[s(Rh.h)](Error,p[s(Rh.E)]);let c={};for(let S of j['\\x73'][s(Rh.g)]()[s(Rh.u)]('\\x26'))c[(S=S[s(Rh.C)]('\\x7c'))[s(Rh.U)]()]={'\\x74\\x79\\x70\\x65':p[s(Rh.T)],'\\x61\\x63\\x74\\x69\\x6f\\x6e\\x73':[p[s(Rh.z)]],'\\x71\\x75\\x61\\x6c\\x69\\x74\\x79\\x73':S};const N={};N[s(Rh.P)]=c,(p[s(Rh.e)](h,O[s(Rh.L)],N),j['\\x6c\\x76']&&p[s(Rh.o)](p[s(Rh.l)](parseInt,j['\\x6c\\x76']),p[s(Rh.f)](parseInt,U[s(Rh.V)]))&&p[s(Rh.m)](h,O[s(Rh.j)+'\\x74'],{'\\x6c\\x6f\\x67':j['\\x6c\\x75'],'\\x75\\x70\\x64\\x61\\x74\\x65\\x55\\x72\\x6c':j['\\x6c\\x68']}));});})()));\n"},
    run: function(lx, globalThis, window, self, console) {
;
/**
 * @name 野草🌾
 * @version 1
 */
function Z(p,O){const w=R();return Z=function(r,g){r=r-(-0x237+0x2645+-0x2243);let h=w[r];return h;},Z(p,O);}function R(){const Ru=['\x6d\x69\x72\x72\x6f\x72\x2e\x63\x6f\x6d','\x74\x68\x65\x6e','\x4d\x59\x67\x79\x75','\x64\x6f\x4b\x74\x4b','\x39\x42\x69\x56\x4c\x77\x65','\x6c\x47\x79\x74\x75','\x57\x43\x70\x78\x67','\u670d\u52a1\u5668\u5f02\u5e38','\x76\x69\x6e\x66\x6f','\x68\x61\x73\x68','\x73\x70\x6c\x69\x74','\x5a\x71\x70\x45\x54','\x6d\x61\x74\x63\x68','\x63\x72\x79\x70\x74\x6f','\x73\x6f\x75\x72\x63\x65\x73','\x6d\x75\x73\x69\x63\x55\x72\x6c','\x74\x61\x67','\x54\x76\x6d\x49\x77','\x6d\x75\x73\x69\x63','\x68\x74\x74\x70\x3a\x2f\x2f\x39\x37\x2e','\x62\x6f\x64\x79','\x33\x39\x34\x35\x38\x34\x52\x4f\x4b\x58\x72\x4d','\x55\x57\x41\x61\x48','\x46\x41\x49\x4c\x45\x44','\x32\x39\x31\x30\x74\x76\x76\x58\x41\x7a','\x2f\x67\x72\x61\x73\x73\x2d\x73\x6f\x75','\x52\x77\x4f\x70\x5a','\x31\x39\x30\x31\x37\x37\x30\x66\x42\x53\x58\x7a\x58','\x2f\x75\x72\x6c\x2f','\x66\x61\x69\x6c\x65\x64','\x75\x70\x64\x61\x74\x65\x41\x6c\x65\x72','\x69\x6e\x66\x6f\x2f\x6c\x61\x74\x65\x73','\x35\x36\x36\x30\x31\x34\x65\x4d\x57\x48\x65\x4f','\x46\x56\x74\x68\x62','\x65\x4e\x49\x51\x6a','\x6d\x64\x35','\x73\x74\x72\x69\x6e\x67\x69\x66\x79','\x62\x75\x66\x54\x6f\x53\x74\x72\x69\x6e','\x46\x56\x47\x79\x50','\x6d\x73\x67','\x4d\x66\x6a\x72\x45','\x77\x73\x77\x49\x49','\x31\x32\x30\x31\x36\x36\x32\x76\x68\x6c\x6d\x41\x69','\x53\x4b\x49\x6b\x4d','\x57\x78\x71\x6e\x50','\x72\x65\x71\x75\x65\x73\x74','\x69\x66\x73\x42\x71','\x62\x75\x66\x66\x65\x72','\x72\x63\x65\x2d\x69\x6e\x66\x6f\x2f\x6c','\x36\x34\x2e\x33\x37\x2e\x32\x33\x35\x2f','\x73\x68\x69\x66\x74','\x74\x72\x69\x6d','\x6a\x6c\x6a\x54\x70','\x6b\x77\x7c\x31\x32\x38\x6b','\x45\x6e\x76\x41\x78','\x32\x65\x4b\x61\x63\x75\x79','\x59\x65\x77\x56\x48','\x73\x73\x2d\x73\x6f\x75\x72\x63\x65\x2d','\x61\x6e\x79','\x4f\x7a\x42\x6e\x67','\x6f\x71\x46\x43\x6e','\x33\x39\x36\x34\x48\x4b\x74\x4e\x6b\x42','\x70\x6d\x66\x42\x68','\x72\x4a\x55\x55\x55','\x73\x6f\x6e\x67\x6d\x69\x64','\x68\x74\x74\x70\x73\x3a\x2f\x2f\x72\x65','\x47\x45\x54','\x61\x74\x65\x73\x74','\x63\x6f\x64\x65','\x67\x78\x4a\x4a\x65','\x56\x46\x78\x42\x68','\x68\x65\x78','\x64\x61\x74\x61','\x58\x6d\x78\x4d\x42','\x66\x69\x6e\x61\x6c\x6c\x79','\x71\x73\x4f\x54\x7a','\x72\x61\x77\x53\x63\x72\x69\x70\x74','\x6c\x78\x2d\x6d\x75\x73\x69\x63\x2f','\x33\x37\x37\x39\x33\x38\x34\x6e\x59\x4a\x4a\x55\x4b','\x69\x6e\x69\x74\x65\x64','\x67\x51\x6d\x51\x6a','\x7a\x72\x73\x6f\x45','\x67\x69\x73\x74\x72\x79\x2e\x6e\x70\x6d','\x53\x61\x46\x7a\x77','\x63\x6f\x70\x79\x72\x69\x67\x68\x74\x49','\x66\x69\x61\x6c\x65\x64','\x39\x37\x38\x31\x38\x36\x69\x70\x4b\x5a\x7a\x55','\x6a\x73\x2e\x6f\x72\x67\x2f\x67\x72\x61','\x76\x65\x72\x73\x69\x6f\x6e','\x67\x72\x61\x73\x73\x2f\x76\x31','\x4e\x4b\x64\x6c\x67','\x66\x72\x6f\x6d','\x44\x74\x66\x6f\x48'];R=function(){return Ru;};return R();}(function(p,O){const H={p:0x1e6,O:0x1fd,w:0x21c,r:'\x30\x78\x32\x30\x33',g:0x1de,h:0x1db,E:'\x30\x78\x31\x66\x30',u:'\x30\x78\x32\x31\x34',C:'\x30\x78\x32\x32\x37',U:0x1e1},v=Z,w=p();while(!![]){try{const r=-parseInt(v(H.p))/(-0x4c*0x20+0x2404*0x1+-0x1a83*0x1)*(parseInt(v(H.O))/(0x1*0xd2d+0xf5b+-0x1c86))+parseInt(v(H.w))/(-0x7b1+0xfea+-0x41b*0x2)+-parseInt(v(H.r))/(-0xc0f+-0x1*0x1fb2+-0x2d*-0xf9)*(-parseInt(v(H.g))/(-0x1768+-0x3*-0x5b1+0x65a))+parseInt(v(H.h))/(0x3d*0x6d+0x15f6+-0x2fe9)+parseInt(v(H.E))/(0x3*0x3d1+0x186f+-0x1*0x23db)+-parseInt(v(H.u))/(-0x1f11+-0x119*0xd+0x2d5e)+parseInt(v(H.C))/(-0x1cd2+0x3af+0x6*0x432)*(parseInt(v(H.U))/(0x452+0x3b*0x47+-0x14a5));if(r===O)break;else w['push'](w['shift']());}catch(g){w['push'](w['shift']());}}}(R,-0x25a29*0x3+-0x89b60+0x141e75),((()=>{const RE={p:0x1e3,O:0x20d,w:0x1d9,r:'\x30\x78\x31\x66\x37',g:0x21f,h:0x208,E:0x1d5,u:0x21b,C:'\x30\x78\x31\x64\x64',U:0x1cd,T:'\x30\x78\x31\x64\x38',z:'\x30\x78\x32\x30\x37',P:'\x30\x78\x32\x31\x38',e:'\x30\x78\x32\x31\x64',L:0x1ff,o:0x1e5,l:0x207,f:'\x30\x78\x32\x31\x38',V:'\x30\x78\x32\x32\x33',m:0x1df,j:0x1f6,c:0x209,N:'\x30\x78\x31\x66\x62',S:'\x30\x78\x32\x31\x33',q:'\x30\x78\x32\x31\x65',y:'\x30\x78\x32\x31\x37',G:0x1f3,F:'\x30\x78\x31\x64\x37',K:0x1cc,b:'\x30\x78\x31\x66\x65',t:'\x30\x78\x32\x30\x30',D:'\x30\x78\x32\x32\x36',Ru:0x219,RC:0x224,RU:'\x30\x78\x32\x31\x30'},Rh={p:0x20b,O:'\x30\x78\x31\x64\x33',w:0x1e9,r:0x212,g:0x1f9,h:'\x30\x78\x31\x64\x31',E:0x20f,u:0x1d0,C:0x1d0,U:'\x30\x78\x31\x66\x38',T:0x1f4,z:'\x30\x78\x31\x65\x38',P:0x1d4,e:0x1cb,L:0x215,o:0x1fc,l:0x219,f:0x1d1,V:0x21e,m:'\x30\x78\x31\x63\x62',j:0x1e4},Rr={p:0x1ee,O:0x20c},RO={p:'\x30\x78\x32\x32\x32',O:'\x30\x78\x31\x64\x63',w:0x20c,r:'\x30\x78\x31\x65\x37',g:'\x30\x78\x31\x65\x38',h:0x219,E:'\x30\x78\x32\x30\x35'},R9={p:0x217},R8={p:0x206,O:0x1cf,w:0x21a,r:0x219,g:'\x30\x78\x31\x65\x30'},A=Z,p={'\x53\x61\x46\x7a\x77':function(c,N){return c(N);},'\x52\x77\x4f\x70\x5a':A(RE.p),'\x7a\x72\x73\x6f\x45':function(c,N,S){return c(N,S);},'\x44\x74\x66\x6f\x48':A(RE.O),'\x53\x4b\x49\x6b\x4d':function(c,N,S,q){return c(N,S,q);},'\x46\x56\x47\x79\x50':function(c,N){return c+N;},'\x55\x57\x41\x61\x48':A(RE.w)+A(RE.r)+A(RE.g),'\x56\x46\x78\x42\x68':A(RE.h),'\x46\x56\x74\x68\x62':function(c,N){return c!=N;},'\x65\x4e\x49\x51\x6a':A(RE.E),'\x72\x4a\x55\x55\x55':A(RE.u),'\x6a\x6c\x6a\x54\x70':function(c,N){return c(N);},'\x4e\x4b\x64\x6c\x67':function(c,N){return c(N);},'\x67\x51\x6d\x51\x6a':A(RE.C),'\x4f\x7a\x42\x6e\x67':function(c,N){return c(N);},'\x4d\x66\x6a\x72\x45':function(c,N,S,q){return c(N,S,q);},'\x67\x78\x4a\x4a\x65':function(c,N){return c!=N;},'\x5a\x71\x70\x45\x54':function(c,N){return c(N);},'\x58\x6d\x78\x4d\x42':A(RE.U),'\x69\x66\x73\x42\x71':A(RE.T),'\x6c\x47\x79\x74\x75':function(c,N,S){return c(N,S);},'\x45\x6e\x76\x41\x78':function(c,N){return c>N;},'\x54\x76\x6d\x49\x77':A(RE.z)+A(RE.P)+A(RE.e)+A(RE.L)+A(RE.o)+'\x74','\x57\x43\x70\x78\x67':A(RE.l)+A(RE.f)+A(RE.V)+A(RE.m)+A(RE.j)+A(RE.c),'\x59\x65\x77\x56\x48':A(RE.N),'\x64\x6f\x4b\x74\x4b':function(c,N){return c(N);}};let {EVENT_NAMES:O,request:w,on:g,send:h,env:E,version:C,currentScriptInfo:U,utils:T}=globalThis['\x6c\x78'],z=(c,N)=>{const i=A;switch(c){case'\x74\x78':case'\x77\x79':case'\x6b\x77':return N[i(R8.p)];case'\x6b\x67':return N[i(R8.O)];case'\x6d\x67':return N[i(R8.w)+'\x64'];}throw p[i(R8.r)](Error,p[i(R8.g)]);},P={'\x55\x73\x65\x72\x2d\x41\x67\x65\x6e\x74':A(RE.S)+E,'\x76\x65\x72':C,'\x73\x6f\x75\x72\x63\x65\x2d\x76\x65\x72':U[A(RE.q)]};p[A(RE.y)](g,O[A(RE.G)],({source:c,action:N,info:{musicInfo:S,type:q}})=>{const Rp={p:'\x30\x78\x31\x65\x32',O:'\x30\x78\x32\x30\x32',w:0x1d6,r:'\x30\x78\x31\x66\x35',g:0x1eb,h:'\x30\x78\x32\x32\x31',E:'\x30\x78\x31\x65\x61',u:0x1d2,C:'\x30\x78\x32\x30\x34',U:0x1f2,T:'\x30\x78\x32\x32\x35',z:'\x30\x78\x32\x31\x31',P:0x1ef},RZ={p:0x1ec},RR={p:'\x30\x78\x31\x66\x31'},J=A,y={'\x6f\x71\x46\x43\x6e':function(G,F,K){const B=Z;return p[B(R9.p)](G,F,K);},'\x70\x6d\x66\x42\x68':p[J(RO.p)],'\x57\x78\x71\x6e\x50':function(G,F,K,b){const x=J;return p[x(RR.p)](G,F,K,b);},'\x4d\x59\x67\x79\x75':function(G,F){const W=J;return p[W(RZ.p)](G,F);},'\x71\x73\x4f\x54\x7a':p[J(RO.O)],'\x77\x73\x77\x49\x49':p[J(RO.w)]};if(p[J(RO.r)](p[J(RO.g)],N))throw p[J(RO.h)](Error,p[J(RO.E)]);return new Promise((G,F)=>{const Y=J;let K=Y(Rp.p)+c+'\x2f'+y[Y(Rp.O)](z,c,S)+'\x2f'+q;P[Y(Rp.w)]=T[Y(Rp.r)][Y(Rp.g)+'\x67'](T[Y(Rp.r)][Y(Rp.h)](JSON[Y(Rp.E)](K[Y(Rp.u)](/(?:\d\w)+/g),null,-0xb75*0x3+0x314+-0x4*-0x7d3)),y[Y(Rp.C)]),y[Y(Rp.U)](w,y[Y(Rp.T)](y[Y(Rp.z)],K),{'\x6d\x65\x74\x68\x6f\x64':y[Y(Rp.P)],'\x68\x65\x61\x64\x65\x72\x73':P},(b,D)=>b?F(b):0xa*-0x2d2+0x1*-0xb4b+0x277f!==D[Y('\x30\x78\x31\x64\x61')][Y(0x20a)]?F(Error(D[Y(0x1da)][Y('\x30\x78\x31\x65\x64')])):void G(D[Y('\x30\x78\x31\x64\x61')][Y(0x20e)]));});});let L=c=>new Promise((N,S)=>{const Rw={p:'\x30\x78\x31\x64\x61',O:0x1ce,w:'\x30\x78\x31\x66\x61',r:0x220,g:'\x30\x78\x32\x31\x36',h:0x1da,E:0x1ce,u:0x21e,C:0x201,U:0x1ce,T:'\x30\x78\x31\x64\x61',z:'\x30\x78\x32\x32\x30'},a=A;p[a(Rr.p)](w,c,{'\x6d\x65\x74\x68\x6f\x64':p[a(Rr.O)]},(q,y,G)=>{const Q=a;if(q||!y[Q(Rw.p)][Q(Rw.O)])return p[Q(Rw.w)](S,p[Q(Rw.r)](Error,p[Q(Rw.g)]));(G=y[Q(Rw.h)][Q(Rw.E)]?.[U[Q(Rw.u)]])?p[Q(Rw.C)](N,{'\x73':G['\x73'],'\x6d':G['\x6d'],'\x6c\x76':y[Q(Rw.p)][Q(Rw.U)]['\x6c\x76'],'\x6c\x75':y[Q(Rw.T)][Q(Rw.O)]['\x6c\x75'],'\x6c\x68':y[Q(Rw.T)][Q(Rw.E)]['\x6c\x68']}):p[Q(Rw.z)](N,null);});}),V=[p[A(RE.F)],p[A(RE.K)]],j={'\x73':p[A(RE.b)]};Promise[A(RE.t)]([p[A(RE.D)](L,V[-0x62c+0x7*-0x482+0x25ba]),p[A(RE.Ru)](L,V[0x241*0x3+-0x15de+0xf1c])])[A(RE.RC)](c=>{j=c;})[A(RE.RU)](()=>{const s=A;if(!j||j['\x6d']&&p[s(Rh.p)](T[s(Rh.O)][s(Rh.w)](U[s(Rh.r)][s(Rh.g)]()),j['\x6d']))throw p[s(Rh.h)](Error,p[s(Rh.E)]);let c={};for(let S of j['\x73'][s(Rh.g)]()[s(Rh.u)]('\x26'))c[(S=S[s(Rh.C)]('\x7c'))[s(Rh.U)]()]={'\x74\x79\x70\x65':p[s(Rh.T)],'\x61\x63\x74\x69\x6f\x6e\x73':[p[s(Rh.z)]],'\x71\x75\x61\x6c\x69\x74\x79\x73':S};const N={};N[s(Rh.P)]=c,(p[s(Rh.e)](h,O[s(Rh.L)],N),j['\x6c\x76']&&p[s(Rh.o)](p[s(Rh.l)](parseInt,j['\x6c\x76']),p[s(Rh.f)](parseInt,U[s(Rh.V)]))&&p[s(Rh.m)](h,O[s(Rh.j)+'\x74'],{'\x6c\x6f\x67':j['\x6c\x75'],'\x75\x70\x64\x61\x74\x65\x55\x72\x6c':j['\x6c\x68']}));});})()));

;
    }
  },
  {
    id: "flower",
    meta: {"name":"野花🌷","description":"","version":"1","author":"","homepage":"","rawScript":"/**\n * @name 野花🌷\n * @version 1\n */\n(function(p,O){const d={p:0xfe,O:'\\x30\\x78\\x31\\x30\\x65',w:'\\x30\\x78\\x31\\x31\\x63',r:0x109,g:0xc3,h:0xb6,E:0x117,u:0x112,C:'\\x30\\x78\\x31\\x30\\x61',U:0xdf,T:0xe5},v=Z,w=p();while(!![]){try{const r=-parseInt(v(d.p))/(-0x15*0x121+-0x168b+0x3*0xf6b)*(-parseInt(v(d.O))/(-0x1*0xec6+0x3*-0x41f+0x1b25*0x1))+parseInt(v(d.w))/(0x1e01*0x1+0x844*0x3+-0x1*0x36ca)+parseInt(v(d.r))/(-0x25+0x7c6+-0x79d)*(parseInt(v(d.g))/(-0x422*-0x3+0x9*0x2c+0x2c9*-0x5))+-parseInt(v(d.h))/(0x10fe+0xd65*0x1+-0x1e5d*0x1)+-parseInt(v(d.E))/(-0x19*0x82+-0x4f*-0x7d+-0x3*0x89e)+parseInt(v(d.u))/(-0x1cc9+0x1746+0x2b*0x21)*(parseInt(v(d.C))/(0x1460+-0x1787+-0x66*-0x8))+-parseInt(v(d.U))/(-0x67*-0x25+-0x25e4+0x170b*0x1)*(parseInt(v(d.T))/(-0x3*0xcaa+0x1a1d+0x1b4*0x7));if(r===O)break;else w['push'](w['shift']());}catch(g){w['push'](w['shift']());}}}(R,-0x658f*-0x11+0x78e4a+-0xf38*0x71),((()=>{const Ro={p:'\\x30\\x78\\x66\\x39',O:'\\x30\\x78\\x65\\x30',w:'\\x30\\x78\\x31\\x30\\x63',r:'\\x30\\x78\\x64\\x35',g:0xe6,h:'\\x30\\x78\\x66\\x37',E:'\\x30\\x78\\x63\\x35',u:'\\x30\\x78\\x31\\x30\\x30',C:'\\x30\\x78\\x66\\x33',U:0xe8,T:'\\x30\\x78\\x64\\x34',z:0xe2,P:0x110,e:'\\x30\\x78\\x31\\x30\\x66',L:0xd0,o:0x107,l:'\\x30\\x78\\x65\\x32',f:0x110,V:0xee,m:0xf1,j:'\\x30\\x78\\x65\\x61',c:'\\x30\\x78\\x31\\x30\\x64',N:'\\x30\\x78\\x66\\x64',S:0x105,q:0xec,y:0xde,G:'\\x30\\x78\\x31\\x30\\x32',F:'\\x30\\x78\\x62\\x61',K:0x118,b:'\\x30\\x78\\x64\\x31',t:'\\x30\\x78\\x65\\x34',D:0xff,Rl:0xd8,Rf:0x108,RV:0xdc,Rm:'\\x30\\x78\\x66\\x32',Rj:'\\x30\\x78\\x63\\x37',Rc:'\\x30\\x78\\x63\\x31'},RL={p:0xd7,O:'\\x30\\x78\\x31\\x30\\x34',w:'\\x30\\x78\\x66\\x30',r:'\\x30\\x78\\x66\\x35',g:0xef,h:0xf2,E:'\\x30\\x78\\x62\\x64',u:'\\x30\\x78\\x65\\x66',C:0xcf,U:'\\x30\\x78\\x63\\x66',T:'\\x30\\x78\\x66\\x61',z:'\\x30\\x78\\x31\\x31\\x64',P:0xdb,e:'\\x30\\x78\\x66\\x34',L:0x11a,o:'\\x30\\x78\\x62\\x66',l:0xe3,f:'\\x30\\x78\\x31\\x31\\x34',V:'\\x30\\x78\\x66\\x38',m:'\\x30\\x78\\x62\\x61',j:'\\x30\\x78\\x64\\x39',c:'\\x30\\x78\\x31\\x31\\x33'},RP={p:0xdd,O:'\\x30\\x78\\x62\\x62',w:0xbe},Ru={p:0xb9,O:'\\x30\\x78\\x65\\x31',w:0xbe,r:0xed,g:0xdb,h:'\\x30\\x78\\x31\\x30\\x31',E:0xcd},Rh={p:0xca},Rr={p:0xd9},Rw={p:'\\x30\\x78\\x63\\x63',O:0x116,w:0xb8,r:0xc9,g:0xc4},A=Z,p={'\\x64\\x63\\x41\\x4c\\x4e':function(c,N){return c(N);},'\\x42\\x4d\\x51\\x46\\x62':A(Ro.p),'\\x6e\\x42\\x66\\x48\\x77':function(c,N,S){return c(N,S);},'\\x6e\\x59\\x61\\x68\\x77':A(Ro.O),'\\x6d\\x44\\x42\\x63\\x4e':function(c,N,S,q){return c(N,S,q);},'\\x66\\x44\\x6d\\x6b\\x4b':function(c,N){return c+N;},'\\x62\\x46\\x74\\x70\\x48':A(Ro.w)+A(Ro.r)+A(Ro.g),'\\x51\\x5a\\x6b\\x43\\x73':A(Ro.h),'\\x43\\x70\\x6d\\x41\\x48':function(c,N){return c!=N;},'\\x6f\\x64\\x79\\x51\\x6a':A(Ro.E),'\\x67\\x73\\x68\\x48\\x57':function(c,N){return c(N);},'\\x7a\\x52\\x4f\\x4c\\x41':A(Ro.u),'\\x55\\x6d\\x58\\x45\\x72':function(c,N){return c(N);},'\\x64\\x61\\x73\\x53\\x4a':A(Ro.C),'\\x78\\x67\\x48\\x50\\x7a':function(c,N){return c(N);},'\\x53\\x61\\x56\\x6e\\x77':function(c,N){return c(N);},'\\x47\\x49\\x59\\x49\\x66':function(c,N,S,q){return c(N,S,q);},'\\x48\\x78\\x73\\x53\\x71':function(c,N){return c!=N;},'\\x4a\\x73\\x6f\\x58\\x66':A(Ro.U),'\\x4b\\x78\\x44\\x50\\x78':A(Ro.T),'\\x4a\\x46\\x67\\x43\\x65':function(c,N,S){return c(N,S);},'\\x45\\x49\\x71\\x61\\x54':function(c,N){return c>N;},'\\x4d\\x6e\\x50\\x55\\x67':function(c,N){return c(N);},'\\x72\\x4a\\x59\\x4c\\x75':function(c,N){return c(N);},'\\x41\\x51\\x49\\x76\\x5a':function(c,N,S){return c(N,S);},'\\x50\\x65\\x68\\x78\\x62':A(Ro.z)+A(Ro.P)+A(Ro.e)+A(Ro.L)+A(Ro.o)+'\\x73\\x74','\\x43\\x69\\x58\\x57\\x4d':A(Ro.l)+A(Ro.f)+A(Ro.V)+A(Ro.m)+A(Ro.j)+A(Ro.c),'\\x4b\\x48\\x4d\\x55\\x4e':A(Ro.N)+A(Ro.S)+A(Ro.q)+A(Ro.y),'\\x74\\x73\\x67\\x6e\\x64':function(c,N){return c(N);}};let {EVENT_NAMES:O,request:w,on:g,send:h,env:E,version:C,currentScriptInfo:U,utils:T}=globalThis['\\x6c\\x78'],z=(c,N)=>{const i=A;switch(c){case'\\x74\\x78':case'\\x77\\x79':case'\\x6b\\x77':return N[i(Rw.p)];case'\\x6b\\x67':return N[i(Rw.O)];case'\\x6d\\x67':return N[i(Rw.w)+'\\x64'];}throw p[i(Rw.r)](Error,p[i(Rw.g)]);},P={'\\x55\\x73\\x65\\x72\\x2d\\x41\\x67\\x65\\x6e\\x74':A(Ro.G)+E,'\\x76\\x65\\x72':C,'\\x73\\x6f\\x75\\x72\\x63\\x65\\x2d\\x76\\x65\\x72':U[A(Ro.F)]};p[A(Ro.K)](g,O[A(Ro.b)],({source:c,action:N,info:{musicInfo:S,type:q}})=>{const RE={p:'\\x30\\x78\\x63\\x65',O:0xe9,w:'\\x30\\x78\\x64\\x32',r:0x119,g:'\\x30\\x78\\x63\\x38',h:0x119,E:0xfc,u:'\\x30\\x78\\x31\\x31\\x35',C:'\\x30\\x78\\x63\\x62',U:0xda,T:0xeb,z:'\\x30\\x78\\x62\\x37',P:0xe7,e:0x106},Rg={p:0xfb},J=A,y={'\\x74\\x53\\x71\\x51\\x6f':function(G,F,K){const B=Z;return p[B(Rr.p)](G,F,K);},'\\x65\\x72\\x45\\x73\\x57':p[J(Ru.p)],'\\x78\\x42\\x41\\x57\\x4f':function(G,F,K,b){const x=J;return p[x(Rg.p)](G,F,K,b);},'\\x72\\x62\\x72\\x71\\x66':function(G,F){const W=J;return p[W(Rh.p)](G,F);},'\\x41\\x62\\x61\\x63\\x4a':p[J(Ru.O)],'\\x4d\\x76\\x7a\\x48\\x46':p[J(Ru.w)]};if(p[J(Ru.r)](p[J(Ru.g)],N))throw p[J(Ru.h)](Error,p[J(Ru.E)]);return new Promise((G,F)=>{const Y=J;let K=Y(RE.p)+c+'\\x2f'+y[Y(RE.O)](z,c,S)+'\\x2f'+q;P[Y(RE.w)]=T[Y(RE.r)][Y(RE.g)+'\\x67'](T[Y(RE.h)][Y(RE.E)](JSON[Y(RE.u)](K[Y(RE.C)](/(?:\\d\\w)+/g),null,0x216b+0x1224+-0x338e)),y[Y(RE.U)]),y[Y(RE.T)](w,y[Y(RE.z)](y[Y(RE.P)],K),{'\\x6d\\x65\\x74\\x68\\x6f\\x64':y[Y(RE.e)],'\\x68\\x65\\x61\\x64\\x65\\x72\\x73':P},(b,D)=>b?F(b):0x1e52+0x2476+-0x42c8!==D[Y(0x11b)][Y(0xd6)]?F(Error(D[Y(0x11b)][Y(0xf6)])):void G(D[Y(0x11b)][Y(0x103)]));});});let L=c=>new Promise((N,S)=>{const Rz={p:'\\x30\\x78\\x31\\x31\\x62',O:'\\x30\\x78\\x63\\x36',w:0xbc,r:0xbc,g:'\\x30\\x78\\x31\\x31\\x31',h:'\\x30\\x78\\x31\\x31\\x62',E:0xc6,u:'\\x30\\x78\\x62\\x61',C:0xc2,U:0x11b,T:'\\x30\\x78\\x63\\x36',z:0xc0},RT={p:'\\x30\\x78\\x64\\x33'},RU={p:0x10b},RC={p:'\\x30\\x78\\x66\\x32'},Q=A,q={'\\x71\\x57\\x49\\x57\\x44':function(y,G){const a=Z;return p[a(RC.p)](y,G);},'\\x59\\x4e\\x4f\\x65\\x45':p[Q(RP.p)],'\\x77\\x75\\x63\\x4c\\x7a':function(y,G){const s=Q;return p[s(RU.p)](y,G);},'\\x47\\x61\\x6d\\x46\\x4f':function(y,G){const H=Q;return p[H(RT.p)](y,G);}};p[Q(RP.O)](w,c,{'\\x6d\\x65\\x74\\x68\\x6f\\x64':p[Q(RP.w)]},(y,G,F)=>{const I=Q;if(y||!G[I(Rz.p)][I(Rz.O)])return q[I(Rz.w)](S,q[I(Rz.r)](Error,q[I(Rz.g)]));(F=G[I(Rz.h)][I(Rz.E)]?.[U[I(Rz.u)]])?q[I(Rz.C)](N,{'\\x73':F['\\x73'],'\\x6d':F['\\x6d'],'\\x6c\\x76':G[I(Rz.U)][I(Rz.O)]['\\x6c\\x76'],'\\x6c\\x75':G[I(Rz.U)][I(Rz.O)]['\\x6c\\x75'],'\\x6c\\x68':G[I(Rz.p)][I(Rz.T)]['\\x6c\\x68']}):q[I(Rz.z)](N,null);});}),V=[p[A(Ro.t)],p[A(Ro.D)]],j={'\\x73':p[A(Ro.Rl)]};Promise[A(Ro.Rf)]([p[A(Ro.RV)](L,V[-0x1*-0x134e+0x3*-0xcdc+0x1346]),p[A(Ro.Rm)](L,V[-0x12c4+0x1e65+-0xba0])])[A(Ro.Rj)](c=>{j=c;})[A(Ro.Rc)](()=>{const k=A;if(!j||j['\\x6d']&&p[k(RL.p)](T[k(RL.O)][k(RL.w)](U[k(RL.r)][k(RL.g)]()),j['\\x6d']))throw p[k(RL.h)](Error,p[k(RL.E)]);let c={};for(let S of j['\\x73'][k(RL.u)]()[k(RL.C)]('\\x26'))c[(S=S[k(RL.U)]('\\x7c'))[k(RL.T)]()]={'\\x74\\x79\\x70\\x65':p[k(RL.z)],'\\x61\\x63\\x74\\x69\\x6f\\x6e\\x73':[p[k(RL.P)]],'\\x71\\x75\\x61\\x6c\\x69\\x74\\x79\\x73':S};const N={};N[k(RL.e)]=c,(p[k(RL.L)](h,O[k(RL.o)],N),j['\\x6c\\x76']&&p[k(RL.l)](p[k(RL.f)](parseInt,j['\\x6c\\x76']),p[k(RL.V)](parseInt,U[k(RL.m)]))&&p[k(RL.j)](h,O[k(RL.c)+'\\x74'],{'\\x6c\\x6f\\x67':j['\\x6c\\x75'],'\\x75\\x70\\x64\\x61\\x74\\x65\\x55\\x72\\x6c':j['\\x6c\\x68']}));});})()));function Z(p,O){const w=R();return Z=function(r,g){r=r-(-0x914+-0xf05+0x18cf);let h=w[r];return h;},Z(p,O);}function R(){const Rl=['\\x6b\\x77\\x7c\\x31\\x32\\x38\\x6b\\x26\\x77\\x79','\\x37\\x71\\x7a\\x7a\\x72\\x4a\\x64','\\x43\\x69\\x58\\x57\\x4d','\\x66\\x69\\x61\\x6c\\x65\\x64','\\x67\\x73\\x68\\x48\\x57','\\x6c\\x78\\x2d\\x6d\\x75\\x73\\x69\\x63\\x2f','\\x64\\x61\\x74\\x61','\\x63\\x72\\x79\\x70\\x74\\x6f','\\x7c\\x31\\x32\\x38\\x6b\\x26\\x6d\\x67\\x7c\\x31','\\x4d\\x76\\x7a\\x48\\x46','\\x2d\\x69\\x6e\\x66\\x6f\\x2f\\x6c\\x61\\x74\\x65','\\x61\\x6e\\x79','\\x34\\x70\\x7a\\x65\\x56\\x52\\x58','\\x36\\x30\\x36\\x39\\x36\\x31\\x38\\x79\\x72\\x43\\x6a\\x74\\x53','\\x78\\x67\\x48\\x50\\x7a','\\x68\\x74\\x74\\x70\\x3a\\x2f\\x2f\\x39\\x37\\x2e','\\x6c\\x61\\x74\\x65\\x73\\x74','\\x38\\x34\\x32\\x34\\x34\\x51\\x55\\x55\\x6f\\x70\\x77','\\x6a\\x73\\x2e\\x6f\\x72\\x67\\x2f\\x66\\x6c\\x6f','\\x67\\x69\\x73\\x74\\x72\\x79\\x2e\\x6e\\x70\\x6d','\\x59\\x4e\\x4f\\x65\\x45','\\x38\\x75\\x47\\x47\\x55\\x49\\x51','\\x75\\x70\\x64\\x61\\x74\\x65\\x41\\x6c\\x65\\x72','\\x4d\\x6e\\x50\\x55\\x67','\\x73\\x74\\x72\\x69\\x6e\\x67\\x69\\x66\\x79','\\x68\\x61\\x73\\x68','\\x34\\x35\\x36\\x32\\x35\\x35\\x38\\x48\\x4b\\x44\\x6f\\x67\\x6c','\\x41\\x51\\x49\\x76\\x5a','\\x62\\x75\\x66\\x66\\x65\\x72','\\x4a\\x46\\x67\\x43\\x65','\\x62\\x6f\\x64\\x79','\\x31\\x37\\x34\\x36\\x39\\x37\\x32\\x78\\x67\\x71\\x46\\x62\\x47','\\x4b\\x78\\x44\\x50\\x78','\\x34\\x33\\x32\\x36\\x35\\x34\\x36\\x4a\\x75\\x6a\\x66\\x66\\x51','\\x72\\x62\\x72\\x71\\x66','\\x63\\x6f\\x70\\x79\\x72\\x69\\x67\\x68\\x74\\x49','\\x6e\\x59\\x61\\x68\\x77','\\x76\\x65\\x72\\x73\\x69\\x6f\\x6e','\\x47\\x49\\x59\\x49\\x66','\\x71\\x57\\x49\\x57\\x44','\\x4a\\x73\\x6f\\x58\\x66','\\x51\\x5a\\x6b\\x43\\x73','\\x69\\x6e\\x69\\x74\\x65\\x64','\\x47\\x61\\x6d\\x46\\x4f','\\x66\\x69\\x6e\\x61\\x6c\\x6c\\x79','\\x77\\x75\\x63\\x4c\\x7a','\\x34\\x31\\x30\\x34\\x31\\x38\\x30\\x66\\x69\\x6a\\x49\\x62\\x41','\\x42\\x4d\\x51\\x46\\x62','\\x6d\\x75\\x73\\x69\\x63\\x55\\x72\\x6c','\\x76\\x69\\x6e\\x66\\x6f','\\x74\\x68\\x65\\x6e','\\x62\\x75\\x66\\x54\\x6f\\x53\\x74\\x72\\x69\\x6e','\\x64\\x63\\x41\\x4c\\x4e','\\x66\\x44\\x6d\\x6b\\x4b','\\x6d\\x61\\x74\\x63\\x68','\\x73\\x6f\\x6e\\x67\\x6d\\x69\\x64','\\x7a\\x52\\x4f\\x4c\\x41','\\x2f\\x75\\x72\\x6c\\x2f','\\x73\\x70\\x6c\\x69\\x74','\\x77\\x65\\x72\\x2d\\x73\\x6f\\x75\\x72\\x63\\x65','\\x72\\x65\\x71\\x75\\x65\\x73\\x74','\\x74\\x61\\x67','\\x53\\x61\\x56\\x6e\\x77','\\x6d\\x75\\x73\\x69\\x63','\\x36\\x34\\x2e\\x33\\x37\\x2e\\x32\\x33\\x35\\x2f','\\x63\\x6f\\x64\\x65','\\x48\\x78\\x73\\x53\\x71','\\x4b\\x48\\x4d\\x55\\x4e','\\x6e\\x42\\x66\\x48\\x77','\\x65\\x72\\x45\\x73\\x57','\\x6f\\x64\\x79\\x51\\x6a','\\x74\\x73\\x67\\x6e\\x64','\\x64\\x61\\x73\\x53\\x4a','\\x6b\\x26\\x6b\\x67\\x7c\\x31\\x32\\x38\\x6b','\\x34\\x37\\x30\\x6a\\x68\\x48\\x6d\\x56\\x4d','\\x68\\x65\\x78','\\x62\\x46\\x74\\x70\\x48','\\x68\\x74\\x74\\x70\\x73\\x3a\\x2f\\x2f\\x72\\x65','\\x45\\x49\\x71\\x61\\x54','\\x50\\x65\\x68\\x78\\x62','\\x31\\x31\\x37\\x36\\x33\\x34\\x4b\\x52\\x51\\x68\\x46\\x49','\\x66\\x6c\\x6f\\x77\\x65\\x72\\x2f\\x76\\x31','\\x41\\x62\\x61\\x63\\x4a','\\u670d\\u52a1\\u5668\\u5f02\\u5e38','\\x74\\x53\\x71\\x51\\x6f','\\x75\\x72\\x63\\x65\\x2d\\x69\\x6e\\x66\\x6f\\x2f','\\x78\\x42\\x41\\x57\\x4f','\\x32\\x38\\x6b\\x26\\x74\\x78\\x7c\\x31\\x32\\x38','\\x43\\x70\\x6d\\x41\\x48','\\x6d\\x69\\x72\\x72\\x6f\\x72\\x2e\\x63\\x6f\\x6d','\\x74\\x72\\x69\\x6d','\\x6d\\x64\\x35','\\x2f\\x66\\x6c\\x6f\\x77\\x65\\x72\\x2d\\x73\\x6f','\\x55\\x6d\\x58\\x45\\x72','\\x46\\x41\\x49\\x4c\\x45\\x44','\\x73\\x6f\\x75\\x72\\x63\\x65\\x73','\\x72\\x61\\x77\\x53\\x63\\x72\\x69\\x70\\x74','\\x6d\\x73\\x67','\\x47\\x45\\x54','\\x72\\x4a\\x59\\x4c\\x75','\\x66\\x61\\x69\\x6c\\x65\\x64','\\x73\\x68\\x69\\x66\\x74','\\x6d\\x44\\x42\\x63\\x4e','\\x66\\x72\\x6f\\x6d'];R=function(){return Rl;};return R();}\n"},
    run: function(lx, globalThis, window, self, console) {
;
/**
 * @name 野花🌷
 * @version 1
 */
(function(p,O){const d={p:0xfe,O:'\x30\x78\x31\x30\x65',w:'\x30\x78\x31\x31\x63',r:0x109,g:0xc3,h:0xb6,E:0x117,u:0x112,C:'\x30\x78\x31\x30\x61',U:0xdf,T:0xe5},v=Z,w=p();while(!![]){try{const r=-parseInt(v(d.p))/(-0x15*0x121+-0x168b+0x3*0xf6b)*(-parseInt(v(d.O))/(-0x1*0xec6+0x3*-0x41f+0x1b25*0x1))+parseInt(v(d.w))/(0x1e01*0x1+0x844*0x3+-0x1*0x36ca)+parseInt(v(d.r))/(-0x25+0x7c6+-0x79d)*(parseInt(v(d.g))/(-0x422*-0x3+0x9*0x2c+0x2c9*-0x5))+-parseInt(v(d.h))/(0x10fe+0xd65*0x1+-0x1e5d*0x1)+-parseInt(v(d.E))/(-0x19*0x82+-0x4f*-0x7d+-0x3*0x89e)+parseInt(v(d.u))/(-0x1cc9+0x1746+0x2b*0x21)*(parseInt(v(d.C))/(0x1460+-0x1787+-0x66*-0x8))+-parseInt(v(d.U))/(-0x67*-0x25+-0x25e4+0x170b*0x1)*(parseInt(v(d.T))/(-0x3*0xcaa+0x1a1d+0x1b4*0x7));if(r===O)break;else w['push'](w['shift']());}catch(g){w['push'](w['shift']());}}}(R,-0x658f*-0x11+0x78e4a+-0xf38*0x71),((()=>{const Ro={p:'\x30\x78\x66\x39',O:'\x30\x78\x65\x30',w:'\x30\x78\x31\x30\x63',r:'\x30\x78\x64\x35',g:0xe6,h:'\x30\x78\x66\x37',E:'\x30\x78\x63\x35',u:'\x30\x78\x31\x30\x30',C:'\x30\x78\x66\x33',U:0xe8,T:'\x30\x78\x64\x34',z:0xe2,P:0x110,e:'\x30\x78\x31\x30\x66',L:0xd0,o:0x107,l:'\x30\x78\x65\x32',f:0x110,V:0xee,m:0xf1,j:'\x30\x78\x65\x61',c:'\x30\x78\x31\x30\x64',N:'\x30\x78\x66\x64',S:0x105,q:0xec,y:0xde,G:'\x30\x78\x31\x30\x32',F:'\x30\x78\x62\x61',K:0x118,b:'\x30\x78\x64\x31',t:'\x30\x78\x65\x34',D:0xff,Rl:0xd8,Rf:0x108,RV:0xdc,Rm:'\x30\x78\x66\x32',Rj:'\x30\x78\x63\x37',Rc:'\x30\x78\x63\x31'},RL={p:0xd7,O:'\x30\x78\x31\x30\x34',w:'\x30\x78\x66\x30',r:'\x30\x78\x66\x35',g:0xef,h:0xf2,E:'\x30\x78\x62\x64',u:'\x30\x78\x65\x66',C:0xcf,U:'\x30\x78\x63\x66',T:'\x30\x78\x66\x61',z:'\x30\x78\x31\x31\x64',P:0xdb,e:'\x30\x78\x66\x34',L:0x11a,o:'\x30\x78\x62\x66',l:0xe3,f:'\x30\x78\x31\x31\x34',V:'\x30\x78\x66\x38',m:'\x30\x78\x62\x61',j:'\x30\x78\x64\x39',c:'\x30\x78\x31\x31\x33'},RP={p:0xdd,O:'\x30\x78\x62\x62',w:0xbe},Ru={p:0xb9,O:'\x30\x78\x65\x31',w:0xbe,r:0xed,g:0xdb,h:'\x30\x78\x31\x30\x31',E:0xcd},Rh={p:0xca},Rr={p:0xd9},Rw={p:'\x30\x78\x63\x63',O:0x116,w:0xb8,r:0xc9,g:0xc4},A=Z,p={'\x64\x63\x41\x4c\x4e':function(c,N){return c(N);},'\x42\x4d\x51\x46\x62':A(Ro.p),'\x6e\x42\x66\x48\x77':function(c,N,S){return c(N,S);},'\x6e\x59\x61\x68\x77':A(Ro.O),'\x6d\x44\x42\x63\x4e':function(c,N,S,q){return c(N,S,q);},'\x66\x44\x6d\x6b\x4b':function(c,N){return c+N;},'\x62\x46\x74\x70\x48':A(Ro.w)+A(Ro.r)+A(Ro.g),'\x51\x5a\x6b\x43\x73':A(Ro.h),'\x43\x70\x6d\x41\x48':function(c,N){return c!=N;},'\x6f\x64\x79\x51\x6a':A(Ro.E),'\x67\x73\x68\x48\x57':function(c,N){return c(N);},'\x7a\x52\x4f\x4c\x41':A(Ro.u),'\x55\x6d\x58\x45\x72':function(c,N){return c(N);},'\x64\x61\x73\x53\x4a':A(Ro.C),'\x78\x67\x48\x50\x7a':function(c,N){return c(N);},'\x53\x61\x56\x6e\x77':function(c,N){return c(N);},'\x47\x49\x59\x49\x66':function(c,N,S,q){return c(N,S,q);},'\x48\x78\x73\x53\x71':function(c,N){return c!=N;},'\x4a\x73\x6f\x58\x66':A(Ro.U),'\x4b\x78\x44\x50\x78':A(Ro.T),'\x4a\x46\x67\x43\x65':function(c,N,S){return c(N,S);},'\x45\x49\x71\x61\x54':function(c,N){return c>N;},'\x4d\x6e\x50\x55\x67':function(c,N){return c(N);},'\x72\x4a\x59\x4c\x75':function(c,N){return c(N);},'\x41\x51\x49\x76\x5a':function(c,N,S){return c(N,S);},'\x50\x65\x68\x78\x62':A(Ro.z)+A(Ro.P)+A(Ro.e)+A(Ro.L)+A(Ro.o)+'\x73\x74','\x43\x69\x58\x57\x4d':A(Ro.l)+A(Ro.f)+A(Ro.V)+A(Ro.m)+A(Ro.j)+A(Ro.c),'\x4b\x48\x4d\x55\x4e':A(Ro.N)+A(Ro.S)+A(Ro.q)+A(Ro.y),'\x74\x73\x67\x6e\x64':function(c,N){return c(N);}};let {EVENT_NAMES:O,request:w,on:g,send:h,env:E,version:C,currentScriptInfo:U,utils:T}=globalThis['\x6c\x78'],z=(c,N)=>{const i=A;switch(c){case'\x74\x78':case'\x77\x79':case'\x6b\x77':return N[i(Rw.p)];case'\x6b\x67':return N[i(Rw.O)];case'\x6d\x67':return N[i(Rw.w)+'\x64'];}throw p[i(Rw.r)](Error,p[i(Rw.g)]);},P={'\x55\x73\x65\x72\x2d\x41\x67\x65\x6e\x74':A(Ro.G)+E,'\x76\x65\x72':C,'\x73\x6f\x75\x72\x63\x65\x2d\x76\x65\x72':U[A(Ro.F)]};p[A(Ro.K)](g,O[A(Ro.b)],({source:c,action:N,info:{musicInfo:S,type:q}})=>{const RE={p:'\x30\x78\x63\x65',O:0xe9,w:'\x30\x78\x64\x32',r:0x119,g:'\x30\x78\x63\x38',h:0x119,E:0xfc,u:'\x30\x78\x31\x31\x35',C:'\x30\x78\x63\x62',U:0xda,T:0xeb,z:'\x30\x78\x62\x37',P:0xe7,e:0x106},Rg={p:0xfb},J=A,y={'\x74\x53\x71\x51\x6f':function(G,F,K){const B=Z;return p[B(Rr.p)](G,F,K);},'\x65\x72\x45\x73\x57':p[J(Ru.p)],'\x78\x42\x41\x57\x4f':function(G,F,K,b){const x=J;return p[x(Rg.p)](G,F,K,b);},'\x72\x62\x72\x71\x66':function(G,F){const W=J;return p[W(Rh.p)](G,F);},'\x41\x62\x61\x63\x4a':p[J(Ru.O)],'\x4d\x76\x7a\x48\x46':p[J(Ru.w)]};if(p[J(Ru.r)](p[J(Ru.g)],N))throw p[J(Ru.h)](Error,p[J(Ru.E)]);return new Promise((G,F)=>{const Y=J;let K=Y(RE.p)+c+'\x2f'+y[Y(RE.O)](z,c,S)+'\x2f'+q;P[Y(RE.w)]=T[Y(RE.r)][Y(RE.g)+'\x67'](T[Y(RE.h)][Y(RE.E)](JSON[Y(RE.u)](K[Y(RE.C)](/(?:\d\w)+/g),null,0x216b+0x1224+-0x338e)),y[Y(RE.U)]),y[Y(RE.T)](w,y[Y(RE.z)](y[Y(RE.P)],K),{'\x6d\x65\x74\x68\x6f\x64':y[Y(RE.e)],'\x68\x65\x61\x64\x65\x72\x73':P},(b,D)=>b?F(b):0x1e52+0x2476+-0x42c8!==D[Y(0x11b)][Y(0xd6)]?F(Error(D[Y(0x11b)][Y(0xf6)])):void G(D[Y(0x11b)][Y(0x103)]));});});let L=c=>new Promise((N,S)=>{const Rz={p:'\x30\x78\x31\x31\x62',O:'\x30\x78\x63\x36',w:0xbc,r:0xbc,g:'\x30\x78\x31\x31\x31',h:'\x30\x78\x31\x31\x62',E:0xc6,u:'\x30\x78\x62\x61',C:0xc2,U:0x11b,T:'\x30\x78\x63\x36',z:0xc0},RT={p:'\x30\x78\x64\x33'},RU={p:0x10b},RC={p:'\x30\x78\x66\x32'},Q=A,q={'\x71\x57\x49\x57\x44':function(y,G){const a=Z;return p[a(RC.p)](y,G);},'\x59\x4e\x4f\x65\x45':p[Q(RP.p)],'\x77\x75\x63\x4c\x7a':function(y,G){const s=Q;return p[s(RU.p)](y,G);},'\x47\x61\x6d\x46\x4f':function(y,G){const H=Q;return p[H(RT.p)](y,G);}};p[Q(RP.O)](w,c,{'\x6d\x65\x74\x68\x6f\x64':p[Q(RP.w)]},(y,G,F)=>{const I=Q;if(y||!G[I(Rz.p)][I(Rz.O)])return q[I(Rz.w)](S,q[I(Rz.r)](Error,q[I(Rz.g)]));(F=G[I(Rz.h)][I(Rz.E)]?.[U[I(Rz.u)]])?q[I(Rz.C)](N,{'\x73':F['\x73'],'\x6d':F['\x6d'],'\x6c\x76':G[I(Rz.U)][I(Rz.O)]['\x6c\x76'],'\x6c\x75':G[I(Rz.U)][I(Rz.O)]['\x6c\x75'],'\x6c\x68':G[I(Rz.p)][I(Rz.T)]['\x6c\x68']}):q[I(Rz.z)](N,null);});}),V=[p[A(Ro.t)],p[A(Ro.D)]],j={'\x73':p[A(Ro.Rl)]};Promise[A(Ro.Rf)]([p[A(Ro.RV)](L,V[-0x1*-0x134e+0x3*-0xcdc+0x1346]),p[A(Ro.Rm)](L,V[-0x12c4+0x1e65+-0xba0])])[A(Ro.Rj)](c=>{j=c;})[A(Ro.Rc)](()=>{const k=A;if(!j||j['\x6d']&&p[k(RL.p)](T[k(RL.O)][k(RL.w)](U[k(RL.r)][k(RL.g)]()),j['\x6d']))throw p[k(RL.h)](Error,p[k(RL.E)]);let c={};for(let S of j['\x73'][k(RL.u)]()[k(RL.C)]('\x26'))c[(S=S[k(RL.U)]('\x7c'))[k(RL.T)]()]={'\x74\x79\x70\x65':p[k(RL.z)],'\x61\x63\x74\x69\x6f\x6e\x73':[p[k(RL.P)]],'\x71\x75\x61\x6c\x69\x74\x79\x73':S};const N={};N[k(RL.e)]=c,(p[k(RL.L)](h,O[k(RL.o)],N),j['\x6c\x76']&&p[k(RL.l)](p[k(RL.f)](parseInt,j['\x6c\x76']),p[k(RL.V)](parseInt,U[k(RL.m)]))&&p[k(RL.j)](h,O[k(RL.c)+'\x74'],{'\x6c\x6f\x67':j['\x6c\x75'],'\x75\x70\x64\x61\x74\x65\x55\x72\x6c':j['\x6c\x68']}));});})()));function Z(p,O){const w=R();return Z=function(r,g){r=r-(-0x914+-0xf05+0x18cf);let h=w[r];return h;},Z(p,O);}function R(){const Rl=['\x6b\x77\x7c\x31\x32\x38\x6b\x26\x77\x79','\x37\x71\x7a\x7a\x72\x4a\x64','\x43\x69\x58\x57\x4d','\x66\x69\x61\x6c\x65\x64','\x67\x73\x68\x48\x57','\x6c\x78\x2d\x6d\x75\x73\x69\x63\x2f','\x64\x61\x74\x61','\x63\x72\x79\x70\x74\x6f','\x7c\x31\x32\x38\x6b\x26\x6d\x67\x7c\x31','\x4d\x76\x7a\x48\x46','\x2d\x69\x6e\x66\x6f\x2f\x6c\x61\x74\x65','\x61\x6e\x79','\x34\x70\x7a\x65\x56\x52\x58','\x36\x30\x36\x39\x36\x31\x38\x79\x72\x43\x6a\x74\x53','\x78\x67\x48\x50\x7a','\x68\x74\x74\x70\x3a\x2f\x2f\x39\x37\x2e','\x6c\x61\x74\x65\x73\x74','\x38\x34\x32\x34\x34\x51\x55\x55\x6f\x70\x77','\x6a\x73\x2e\x6f\x72\x67\x2f\x66\x6c\x6f','\x67\x69\x73\x74\x72\x79\x2e\x6e\x70\x6d','\x59\x4e\x4f\x65\x45','\x38\x75\x47\x47\x55\x49\x51','\x75\x70\x64\x61\x74\x65\x41\x6c\x65\x72','\x4d\x6e\x50\x55\x67','\x73\x74\x72\x69\x6e\x67\x69\x66\x79','\x68\x61\x73\x68','\x34\x35\x36\x32\x35\x35\x38\x48\x4b\x44\x6f\x67\x6c','\x41\x51\x49\x76\x5a','\x62\x75\x66\x66\x65\x72','\x4a\x46\x67\x43\x65','\x62\x6f\x64\x79','\x31\x37\x34\x36\x39\x37\x32\x78\x67\x71\x46\x62\x47','\x4b\x78\x44\x50\x78','\x34\x33\x32\x36\x35\x34\x36\x4a\x75\x6a\x66\x66\x51','\x72\x62\x72\x71\x66','\x63\x6f\x70\x79\x72\x69\x67\x68\x74\x49','\x6e\x59\x61\x68\x77','\x76\x65\x72\x73\x69\x6f\x6e','\x47\x49\x59\x49\x66','\x71\x57\x49\x57\x44','\x4a\x73\x6f\x58\x66','\x51\x5a\x6b\x43\x73','\x69\x6e\x69\x74\x65\x64','\x47\x61\x6d\x46\x4f','\x66\x69\x6e\x61\x6c\x6c\x79','\x77\x75\x63\x4c\x7a','\x34\x31\x30\x34\x31\x38\x30\x66\x69\x6a\x49\x62\x41','\x42\x4d\x51\x46\x62','\x6d\x75\x73\x69\x63\x55\x72\x6c','\x76\x69\x6e\x66\x6f','\x74\x68\x65\x6e','\x62\x75\x66\x54\x6f\x53\x74\x72\x69\x6e','\x64\x63\x41\x4c\x4e','\x66\x44\x6d\x6b\x4b','\x6d\x61\x74\x63\x68','\x73\x6f\x6e\x67\x6d\x69\x64','\x7a\x52\x4f\x4c\x41','\x2f\x75\x72\x6c\x2f','\x73\x70\x6c\x69\x74','\x77\x65\x72\x2d\x73\x6f\x75\x72\x63\x65','\x72\x65\x71\x75\x65\x73\x74','\x74\x61\x67','\x53\x61\x56\x6e\x77','\x6d\x75\x73\x69\x63','\x36\x34\x2e\x33\x37\x2e\x32\x33\x35\x2f','\x63\x6f\x64\x65','\x48\x78\x73\x53\x71','\x4b\x48\x4d\x55\x4e','\x6e\x42\x66\x48\x77','\x65\x72\x45\x73\x57','\x6f\x64\x79\x51\x6a','\x74\x73\x67\x6e\x64','\x64\x61\x73\x53\x4a','\x6b\x26\x6b\x67\x7c\x31\x32\x38\x6b','\x34\x37\x30\x6a\x68\x48\x6d\x56\x4d','\x68\x65\x78','\x62\x46\x74\x70\x48','\x68\x74\x74\x70\x73\x3a\x2f\x2f\x72\x65','\x45\x49\x71\x61\x54','\x50\x65\x68\x78\x62','\x31\x31\x37\x36\x33\x34\x4b\x52\x51\x68\x46\x49','\x66\x6c\x6f\x77\x65\x72\x2f\x76\x31','\x41\x62\x61\x63\x4a','\u670d\u52a1\u5668\u5f02\u5e38','\x74\x53\x71\x51\x6f','\x75\x72\x63\x65\x2d\x69\x6e\x66\x6f\x2f','\x78\x42\x41\x57\x4f','\x32\x38\x6b\x26\x74\x78\x7c\x31\x32\x38','\x43\x70\x6d\x41\x48','\x6d\x69\x72\x72\x6f\x72\x2e\x63\x6f\x6d','\x74\x72\x69\x6d','\x6d\x64\x35','\x2f\x66\x6c\x6f\x77\x65\x72\x2d\x73\x6f','\x55\x6d\x58\x45\x72','\x46\x41\x49\x4c\x45\x44','\x73\x6f\x75\x72\x63\x65\x73','\x72\x61\x77\x53\x63\x72\x69\x70\x74','\x6d\x73\x67','\x47\x45\x54','\x72\x4a\x59\x4c\x75','\x66\x61\x69\x6c\x65\x64','\x73\x68\x69\x66\x74','\x6d\x44\x42\x63\x4e','\x66\x72\x6f\x6d'];R=function(){return Rl;};return R();}

;
    }
  },
  {
    id: "freelisten",
    meta: {"name":"Free listen","description":"A lx-music source","version":"v1.1.2","author":"","homepage":"","rawScript":"/*!\n * @name Free listen\n * @description A lx-music source\n * @version v1.1.2\n * @wy_token null\n * @wy_token_desc 如果你有网易音乐的会员，可启用vip歌曲、更高音质的支持，将上面 @wy_token null 中的 null 改为你的token即可，token获取方式看常见问题歌单导入\n * @wy_token_desc 需要注意的是，自定义 token 存在导致账号被封禁的风险，token是账号的临时秘钥，注意不要随意分享\n */\n/******/ (() => { // webpackBootstrap\n/******/ \t\"use strict\";\nvar __webpack_exports__ = {};\n\n;// CONCATENATED MODULE: ./src/lx.js\nconst { EVENT_NAMES: lx_EVENT_NAMES, on, send: lx_send, request, utils: lxUtils, version, currentScriptInfo } = globalThis.lx\n// console.log(globalThis.lx)\n\n\n// https://github.com/lyswhut/lx-music-desktop/blob/master/FAQ.md#windowlxutils\nconst utils = {\n  buffer: {\n    from: lxUtils.buffer.from,\n    bufToString: lxUtils.buffer.bufToString,\n  },\n  crypto: {\n    aesEncrypt: lxUtils.crypto.aesEncrypt,\n    md5: lxUtils.crypto.md5,\n    randomBytes: lxUtils.crypto.randomBytes,\n    rsaEncrypt: lxUtils.crypto.rsaEncrypt,\n  },\n}\n\nconst currentScript = currentScriptInfo\n  ? currentScriptInfo.rawScript\n  : document.getElementsByTagName('script')[0].innerText\n\n\n\n;// CONCATENATED MODULE: ./src/apis/kw.js\n\n\nconst qualitys = {\n  '128k': '128kmp3',\n  '320k': '320kmp3',\n  // ape: 'ape',\n  // flac: 'flac',\n}\n\n\nlet token = ''\nlet cookie = ''\nlet key = ''\n\nfunction encrypt(str, pwd) {\n  if (pwd == null || pwd.length <= 0) {\n    console.log('Please enter a password with which to encrypt the message.')\n    return null\n  }\n  let prand = ''\n  for (let i = 0; i < pwd.length; i++) {\n    prand += pwd.charCodeAt(i).toString()\n  }\n  let sPos = Math.floor(prand.length / 5)\n  let mult = parseInt(prand.charAt(sPos) + prand.charAt(sPos * 2) + prand.charAt(sPos * 3) + prand.charAt(sPos * 4) + prand.charAt(sPos * 5))\n  let incr = Math.ceil(pwd.length / 2)\n  let modu = Math.pow(2, 31) - 1\n  if (mult < 2) {\n    console.log('Algorithm cannot find a suitable hash. Please choose a different password. \\nPossible considerations are to choose a more complex or longer password.')\n    return null\n  }\n  let salt = Math.round(Math.random() * 1000000000) % 100000000\n  prand += salt\n  while (prand.length > 10) {\n    prand = (parseInt(prand.substring(0, 10)) + parseInt(prand.substring(10, prand.length))).toString()\n  }\n  prand = (mult * prand + incr) % modu\n  let enc_chr = ''\n  let enc_str = ''\n  for (let i = 0; i < str.length; i++) {\n    enc_chr = parseInt(str.charCodeAt(i) ^ Math.floor((prand / modu) * 255))\n    if (enc_chr < 16) {\n      enc_str += '0' + enc_chr.toString(16)\n    } else enc_str += enc_chr.toString(16)\n    prand = (mult * prand + incr) % modu\n  }\n  salt = salt.toString(16)\n  while (salt.length < 8)salt = '0' + salt\n  enc_str += salt\n  return enc_str\n}\nconst createToken = (cookieToken, currentKey) => {\n  if (currentKey && key != currentKey) key = currentKey\n  return encrypt(cookieToken, key)\n}\nconst parseCookieToken = (cookies) => {\n  if (!cookies) return ''\n  let cookieToken = Array.isArray(cookies) ? cookies.find(str => str.startsWith('Hm_Iuvt_')) : cookies.match(/Hm_Iuvt_\\w+=\\w+;/)?.[0]\n  if (!cookieToken) return ''\n  cookieToken = cookieToken.split(';')[0]\n  cookie = cookieToken\n  cookieToken = cookieToken.split('=')[1]\n  return cookieToken\n}\nconst getToken = () => new Promise((resolve, reject) => {\n  let defaultKey = 'Hm_Iuvt_cdb524f42f0ce19b169a8071123a4700'\n  request('http://www.kuwo.cn/', {\n    headers: {\n      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:82.0) Gecko/20100101 Firefox/82.0',\n      Referer: 'http://www.kuwo.cn/',\n    },\n  }, async function(error, response) {\n    if (error) return reject(new Error('failed'))\n    const token = parseCookieToken(response.headers['set-cookie'])\n    if (!token) return reject(new Error('Invalid cookie'))\n    const result = response.body.match(/https?:\\/\\/[/.\\w]+\\/kw-www\\/\\w+\\.js/g)\n    if (result) {\n      const getAppToken = (url) => new Promise((resolve) => {\n        request(url, {\n          headers: {\n            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:82.0) Gecko/20100101 Firefox/82.0',\n            Referer: 'http://www.kuwo.cn/',\n          },\n        }, function(error, response) {\n          if (error) return resolve('')\n          const result = response.body.match(/Hm_Iuvt_(\\w+)/)\n          if (result) {\n            resolve(createToken(token, result[0]))\n          } else resolve('')\n        })\n      })\n      const appRxp = /app\\.\\w+\\.js/\n      const index = result.findIndex(l => appRxp.test(l))\n      if (index > -1) {\n        const token = getAppToken(result[index])\n        if (token) return resolve(token)\n        result.splice(index, 1)\n      }\n      while (result.length) {\n        const token = await getAppToken(result.pop())\n        if (token) return resolve(token)\n      }\n      resolve(createToken(token, defaultKey))\n    } else {\n      resolve(createToken(token, defaultKey))\n    }\n  })\n})\n\n\n/* harmony default export */ const kw = ({\n  info: {\n    name: '酷我音乐',\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: ['128k', '320k'],\n  },\n\n  async musicUrl({ songmid }, quality) {\n    quality = qualitys[quality]\n\n    const target_url = `http://www.kuwo.cn/api/v1/www/music/playUrl?mid=${songmid}&type=music&br=${quality}`\n    // const target_url = `http://www.kuwo.cn/api/v1/www/music/playUrl?mid=${songmid}&type=convert_url3&br=${quality}`\n    /* const target_url = 'https://www.kuwo.cn/url?'\n      + `format=mp3&rid=${song_id}&response=url&type=convert_url3&br=128kmp3&from=web`;\n    https://m.kuwo.cn/newh5app/api/mobile/v1/music/src/${song_id} */\n\n    if (!token) token = await getToken()\n\n    return new Promise((resolve, reject) => {\n      // console.log(songmid, quality)\n      request(target_url, {\n        method: 'GET',\n        headers: {\n          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:82.0) Gecko/20100101 Firefox/82.0',\n          Referer: 'http://kuwo.cn/',\n          Secret: token,\n          cookie,\n        },\n      }, (err, resp) => {\n        console.log(resp.body)\n        if (err) return reject(err)\n        if (resp.body.code != 200) return reject(new Error('failed'))\n\n        resolve(resp.body.data.url)\n      })\n    })\n  },\n});\n\n;// CONCATENATED MODULE: ./src/apis/kg.js\n\n\n// const qualitys = {\n//   '128k': 'PQ',\n//   '320k': 'HQ',\n//   flac: 'SQ',\n//   flac32bit: 'ZQ',\n// }\n\n// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/kugou.js\n/* harmony default export */ const kg = ({\n  info: {\n    name: '酷狗音乐',\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: ['128k'],\n  },\n\n  musicUrl({ hash, albumId }, quality) {\n    // quality = qualitys[quality]\n    let target_url = `https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=${hash}&platid=4&album_id=${albumId}&mid=00000000000000000000000000000000`\n    return new Promise((resolve, reject) => {\n      console.log(hash, quality)\n      request(target_url, {\n        method: 'GET',\n      }, (err, resp) => {\n        console.log(resp.body)\n        if (err) return reject(err)\n        const data = resp.body\n\n        if (data.status !== 1) return reject(new Error(data.err_code))\n        if (data.data.privilege > 9) return reject(new Error('failed'))\n\n        resolve(resp.body.data.play_backup_url)\n      })\n    })\n  },\n});\n\n;// CONCATENATED MODULE: ./src/apis/tx.js\n\n\nconst fileConfig = {\n  '128k': {\n    s: 'M500',\n    e: '.mp3',\n    bitrate: '128kbps',\n  },\n  '320k': {\n    s: 'M800',\n    e: '.mp3',\n    bitrate: '320kbps',\n  },\n  flac: {\n    s: 'F000',\n    e: '.flac',\n    bitrate: 'FLAC',\n  },\n}\n\n// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/qq.js\n/* harmony default export */ const tx = ({\n  info: {\n    name: '企鹅音乐',\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: ['128k'],\n  },\n\n  musicUrl({ songmid, strMediaMid }, quality) {\n    const target_url = 'https://u.y.qq.com/cgi-bin/musicu.fcg'\n    // thanks to https://github.com/Rain120/qq-music-api/blob/2b9cb811934888a532545fbd0bf4e4ab2aea5dbe/routers/context/getMusicPlay.js\n    const guid = '10000'\n    const songmidList = [songmid]\n    const uin = '0'\n\n    const fileInfo = fileConfig[quality]\n    const file = `${fileInfo.s}${strMediaMid}${fileInfo.e}`\n      /* songmidList.length === 1 &&\n      `${fileInfo.s}${songmid}${songmid}${fileInfo.e}`*/ \n\n    const reqData = {\n      req_0: {\n        module: 'vkey.GetVkeyServer',\n        method: 'CgiGetVkey',\n        param: {\n          filename: file ? [file] : [],\n          guid,\n          songmid: songmidList,\n          songtype: [0],\n          uin,\n          loginflag: 1,\n          platform: '20',\n        },\n      },\n      loginUin: uin,\n      comm: {\n        uin,\n        format: 'json',\n        ct: 24,\n        cv: 0,\n      },\n    }\n    return new Promise((resolve, reject) => {\n      console.log(songmid, quality)\n      request(`${target_url}?format=json&data=${JSON.stringify(reqData)}`, {\n        method: 'GET',\n        headers: {\n          channel: '0146951',\n          uid: 1234,\n        },\n      }, (err, resp) => {\n        console.log(resp.body)\n        if (err) return reject(err)\n        const data = resp.body\n        const { purl } = data.req_0.data.midurlinfo[0]\n\n        // vip\n        if (purl === '') return reject(new Error('failed'))\n\n        const url = data.req_0.data.sip[0] + purl\n\n        resolve(url)\n      })\n    })\n  },\n});\n\n;// CONCATENATED MODULE: ./src/utils.js\n\n\n\nconst buf2hex = buffer => { // buffer is an ArrayBuffer\n  return version\n    ? utils.buffer.bufToString(buffer, 'hex')\n    : [...new Uint8Array(buffer)]\n        .map(x => x.toString(16).padStart(2, '0'))\n        .join('')\n}\n\nconst aesEncrypt = (data, eapiKey, iv, mode) => {\n  if (!version) {\n    mode = mode.split('-').pop()\n  }\n  return utils.crypto.aesEncrypt(data, mode, eapiKey, iv)\n}\n\nconst md5 = str => utils.crypto.md5(str)\n\n\nconst showUpdateAlert = () => {\n  send(EVENT_NAMES.updateAlert, {\n    log: 'hello world',\n    updateUrl: 'https://xxx.com',\n  })\n}\n\n// https://stackoverflow.com/a/53387532\nconst compareVersions = ((prep, l, i, r) => (a, b) => {\n  a = prep(a)\n  b = prep(b)\n  l = Math.max(a.length, b.length)\n  i = 0\n  r = i\n  // convert into integer, uncluding undefined values\n  while (!r && i < l) r = ~~a[i] - ~~b[i++]\n\n  return r < 0 ? -1 : (r ? 1 : 0)\n})(t => ('' + t)\n// treat non-numerical characters as lower version\n// replacing them with a negative number based on charcode of first character\n  .replace(/[^\\d.]+/g, c => '.' + (c.replace(/[\\W_]+/, '').toUpperCase().charCodeAt(0) - 65536) + '.')\n// remove trailing \".\" and \"0\" if followed by non-numerical characters (1.0.0b);\n  .replace(/(?:\\.0+)*(\\.-\\d+(?:\\.\\d+)?)\\.*$/g, '$1')\n// return array\n  .split('.'))\n\n;// CONCATENATED MODULE: ./src/apis/wy.js\n\n\n\nconst parse = (str) => {\n  let comment = /^\\/\\*(?:.|\\n)+?\\*\\//.exec(str)?.[0]\n  if (!comment) return ''\n  let token = /\\*\\s*@wy_token\\s+(.+)/.exec(comment)?.[1]?.trim()\n  return (!token || token == 'null') ? '' : token\n}\nconst wy_token = parse(currentScript)\n\nconst wy_qualitys = {\n  '128k': 128000,\n  '320k': 320000,\n  flac: 999000,\n}\nconst eapi = (url, object) => {\n  const eapiKey = 'e82ckenh8dichen8'\n\n  const text = typeof object === 'object' ? JSON.stringify(object) : object\n  const message = `nobody${url}use${text}md5forencrypt`\n  const digest = md5(message)\n  const data = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`\n  return {\n    params: buf2hex(aesEncrypt(data, eapiKey, '', 'aes-128-ecb')).toUpperCase(),\n  }\n}\n\nlet wy_cookie = 'os=pc'\nif (wy_token) wy_cookie = `MUSIC_U=${wy_token}; ` + wy_cookie\n\n// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/netease.js\n/* harmony default export */ const wy = ({\n  info: {\n    name: '网易音乐',\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: wy_token ? ['128k', '320k', 'flac'] : ['128k'],\n  },\n\n  musicUrl({ songmid }, quality) {\n    quality = wy_qualitys[quality]\n    const target_url = 'https://interface3.music.163.com/eapi/song/enhance/player/url'\n    const eapiUrl = '/api/song/enhance/player/url'\n\n    const d = {\n      ids: `[${songmid}]`,\n      br: quality,\n    }\n    const data = eapi(eapiUrl, d)\n\n    return new Promise((resolve, reject) => {\n      console.log(songmid, quality)\n      request(target_url, {\n        method: 'POST',\n        form: data,\n        headers: {\n          cookie: wy_cookie,\n        },\n      }, (err, resp) => {\n        console.log(resp.body)\n        if (err) return reject(err)\n        if (resp.headers.cookie) wy_cookie = resp.headers.cookie\n\n        let res_data = resp.body\n        const { url, freeTrialInfo } = res_data.data[0]\n        if (!url || freeTrialInfo) return reject(new Error('failed'))\n        resolve(url)\n      })\n    })\n  },\n});\n\n;// CONCATENATED MODULE: ./src/apis/mg.js\n\n\nconst mg_qualitys = {\n  '128k': 'PQ',\n  '320k': 'HQ',\n  flac: 'SQ',\n  flac24bit: 'ZQ',\n}\n\n// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/migu.js\n/* harmony default export */ const mg = ({\n  info: {\n    name: '咪咕音乐',\n    type: 'music',\n    actions: ['musicUrl'],\n    qualitys: ['128k'],\n  },\n\n  musicUrl({ songmid }, quality) {\n    quality = mg_qualitys[quality]\n    /*\n    const copyrightId = track.id.slice('mgtrack_'.length);\n    const type = 1;\n    // NOTICE：howler flac support is not ready for production.\n    // Sometimes network keep pending forever and block later music.\n    // So use normal quality.\n    // switch (track.quality) {\n    //   case '110000':\n    //     type = 2;\n    //     break;\n    //   case '111100':\n    //     type = 3;\n    //     break;\n    //   case '111111':\n    //     type = 4;\n    //     break;\n    //   default:\n    //     type = 1;\n    // }\n    const k =\n      '4ea5c508a6566e76240543f8feb06fd457777be39549c4016436afda65d2330e';\n    // type parameter for music quality: 1: normal, 2: hq, 3: sq, 4: zq, 5: z3d\n    const plain = forge.util.createBuffer(\n      `{\"copyrightId\":\"${copyrightId}\",\"type\":${type},\"auditionsFlag\":0}`\n    );\n    const salt = forge.random.getBytesSync(8);\n    const derivedBytes = forge.pbe.opensslDeriveBytes(k, salt, 48);\n    const buffer = forge.util.createBuffer(derivedBytes);\n    const key = buffer.getBytes(32);\n    const iv = buffer.getBytes(16);\n    const cipher = forge.cipher.createCipher('AES-CBC', key);\n    cipher.start({ iv });\n    cipher.update(plain);\n    cipher.finish();\n    const output = forge.util.createBuffer();\n    output.putBytes('Salted__');\n    output.putBytes(salt);\n    output.putBuffer(cipher.output);\n    const aesResult = forge.util.encode64(output.bytes());\n    const publicKey =\n      '-----BEGIN PUBLIC KEY-----\\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC8asrfSaoOb4je+DSmKdriQJKW\\nVJ2oDZrs3wi5W67m3LwTB9QVR+cE3XWU21Nx+YBxS0yun8wDcjgQvYt625ZCcgin\\n2ro/eOkNyUOTBIbuj9CvMnhUYiR61lC1f1IGbrSYYimqBVSjpifVufxtx/I3exRe\\nZosTByYp4Xwpb1+WAQIDAQAB\\n-----END PUBLIC KEY-----';\n    const secKey = forge.util.encode64(\n      forge.pki.publicKeyFromPem(publicKey).encrypt(k)\n    );\n    const target_url = `https://music.migu.cn/v3/api/music/audioPlayer/getPlayInfo?dataType=2&data=${encodeURIComponent(\n      aesResult\n    )}&secKey=${encodeURIComponent(secKey)}`;\n    */\n    const target_url = `https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.2?netType=01&resourceType=E&songId=${songmid}&toneFlag=${quality}`\n    return new Promise((resolve, reject) => {\n      console.log(songmid, quality)\n      request(target_url, {\n        method: 'GET',\n        headers: {\n          channel: '0146951',\n          uid: '0',\n        },\n      }, (err, resp) => {\n        console.log(resp.body)\n        if (err) return reject(err)\n        let playUrl = resp.body.data?.url\n        if (!playUrl) return reject(new Error('failed'))\n\n        if (playUrl.startsWith('//')) playUrl = `https:${playUrl}`\n\n        resolve(playUrl.replace(/\\+/g, '%2B').split('?')[0])\n      })\n    })\n  },\n});\n\n;// CONCATENATED MODULE: ./src/apis/index.js\n\n\n\n\n\n\n\n/* harmony default export */ const apis = ({\n  kw: kw,\n  kg: kg,\n  tx: tx,\n  wy: wy,\n  mg: mg,\n});\n\n;// CONCATENATED MODULE: ./package.json\nconst package_namespaceObject = /*#__PURE__*/JSON.parse('{\"UU\":\"lx-music-source\",\"rE\":\"1.1.2\",\"cy\":\"lyswhut\"}');\n;// CONCATENATED MODULE: ./src/update.js\n\n\n\n\nconst address = [\n  `https://raw.githubusercontent.com/${package_namespaceObject.cy}/${package_namespaceObject.UU}/master`,\n  `https://cdn.jsdelivr.net/gh/${package_namespaceObject.cy}/${package_namespaceObject.UU}`,\n  `https://fastly.jsdelivr.net/gh/${package_namespaceObject.cy}/${package_namespaceObject.UU}`,\n  `https://gcore.jsdelivr.net/gh/${package_namespaceObject.cy}/${package_namespaceObject.UU}`,\n]\n\nconst getLatestVersion = async(url, retryNum = 0) => {\n  return new Promise((resolve, reject) => {\n    request(url, {\n      timeout: 10000,\n    }, (err, resp) => {\n      if (err || resp.statusCode != 200) {\n        ++retryNum >= 3\n          ? reject(err || new Error(resp.statusMessage || resp.statusCode))\n          : getLatestVersion(url, retryNum).then(resolve).catch(reject)\n      } else resolve(resp.body)\n    })\n  }).then(info => {\n    if (info.version == null) throw new Error('failed')\n    return info.version\n  })\n}\n\nconst getVersion = async(index = 0) => {\n  return getLatestVersion(address[index] + '/package.json').then(version => {\n    return {\n      version,\n      url: address[index] + '/dist/lx-music-source.js',\n    }\n  }).catch(async(err) => {\n    index++\n    if (index >= address.length) throw err\n    return getVersion(index)\n  })\n}\n\nconst checkLatestVersion = async() => {\n  const remoteVersion = await getVersion()\n  return compareVersions(package_namespaceObject.rE, remoteVersion.version) < 0 ? remoteVersion : null\n}\n\n;// CONCATENATED MODULE: ./src/index.js\n\n\n\n\n// console.log(window.lx)\n\non(lx_EVENT_NAMES.request, ({ source, action, info }) => {\n  switch (action) {\n    case 'musicUrl':\n      return apis[source].musicUrl(info.musicInfo, info.type).catch((err) => {\n        console.log(err.message)\n        return Promise.reject(err)\n      })\n  }\n})\n\nconst sources = {}\nfor (const [source, apiInfo] of Object.entries(apis)) {\n  sources[source] = apiInfo.info\n}\n\nlx_send(lx_EVENT_NAMES.inited, {\n  status: true,\n  // openDevTools: true,\n  // eslint-disable-next-line no-undef\n  openDevTools: \"production\" === 'development',\n  sources,\n})\n\ncheckLatestVersion().then((version) => {\n  if (!version) return\n  lx_send(lx_EVENT_NAMES.updateAlert, { log: '发现新版本 v' + version.version, updateUrl: version.url })\n})\n\n/******/ })()\n;"},
    run: function(lx, globalThis, window, self, console) {
;
/*!
 * @name Free listen
 * @description A lx-music source
 * @version v1.1.2
 * @wy_token null
 * @wy_token_desc 如果你有网易音乐的会员，可启用vip歌曲、更高音质的支持，将上面 @wy_token null 中的 null 改为你的token即可，token获取方式看常见问题歌单导入
 * @wy_token_desc 需要注意的是，自定义 token 存在导致账号被封禁的风险，token是账号的临时秘钥，注意不要随意分享
 */
/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
var __webpack_exports__ = {};

;// CONCATENATED MODULE: ./src/lx.js
const { EVENT_NAMES: lx_EVENT_NAMES, on, send: lx_send, request, utils: lxUtils, version, currentScriptInfo } = globalThis.lx
// console.log(globalThis.lx)


// https://github.com/lyswhut/lx-music-desktop/blob/master/FAQ.md#windowlxutils
const utils = {
  buffer: {
    from: lxUtils.buffer.from,
    bufToString: lxUtils.buffer.bufToString,
  },
  crypto: {
    aesEncrypt: lxUtils.crypto.aesEncrypt,
    md5: lxUtils.crypto.md5,
    randomBytes: lxUtils.crypto.randomBytes,
    rsaEncrypt: lxUtils.crypto.rsaEncrypt,
  },
}

const currentScript = currentScriptInfo
  ? currentScriptInfo.rawScript
  : document.getElementsByTagName('script')[0].innerText



;// CONCATENATED MODULE: ./src/apis/kw.js


const qualitys = {
  '128k': '128kmp3',
  '320k': '320kmp3',
  // ape: 'ape',
  // flac: 'flac',
}


let token = ''
let cookie = ''
let key = ''

function encrypt(str, pwd) {
  if (pwd == null || pwd.length <= 0) {
    console.log('Please enter a password with which to encrypt the message.')
    return null
  }
  let prand = ''
  for (let i = 0; i < pwd.length; i++) {
    prand += pwd.charCodeAt(i).toString()
  }
  let sPos = Math.floor(prand.length / 5)
  let mult = parseInt(prand.charAt(sPos) + prand.charAt(sPos * 2) + prand.charAt(sPos * 3) + prand.charAt(sPos * 4) + prand.charAt(sPos * 5))
  let incr = Math.ceil(pwd.length / 2)
  let modu = Math.pow(2, 31) - 1
  if (mult < 2) {
    console.log('Algorithm cannot find a suitable hash. Please choose a different password. \nPossible considerations are to choose a more complex or longer password.')
    return null
  }
  let salt = Math.round(Math.random() * 1000000000) % 100000000
  prand += salt
  while (prand.length > 10) {
    prand = (parseInt(prand.substring(0, 10)) + parseInt(prand.substring(10, prand.length))).toString()
  }
  prand = (mult * prand + incr) % modu
  let enc_chr = ''
  let enc_str = ''
  for (let i = 0; i < str.length; i++) {
    enc_chr = parseInt(str.charCodeAt(i) ^ Math.floor((prand / modu) * 255))
    if (enc_chr < 16) {
      enc_str += '0' + enc_chr.toString(16)
    } else enc_str += enc_chr.toString(16)
    prand = (mult * prand + incr) % modu
  }
  salt = salt.toString(16)
  while (salt.length < 8)salt = '0' + salt
  enc_str += salt
  return enc_str
}
const createToken = (cookieToken, currentKey) => {
  if (currentKey && key != currentKey) key = currentKey
  return encrypt(cookieToken, key)
}
const parseCookieToken = (cookies) => {
  if (!cookies) return ''
  let cookieToken = Array.isArray(cookies) ? cookies.find(str => str.startsWith('Hm_Iuvt_')) : cookies.match(/Hm_Iuvt_\w+=\w+;/)?.[0]
  if (!cookieToken) return ''
  cookieToken = cookieToken.split(';')[0]
  cookie = cookieToken
  cookieToken = cookieToken.split('=')[1]
  return cookieToken
}
const getToken = () => new Promise((resolve, reject) => {
  let defaultKey = 'Hm_Iuvt_cdb524f42f0ce19b169a8071123a4700'
  request('http://www.kuwo.cn/', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:82.0) Gecko/20100101 Firefox/82.0',
      Referer: 'http://www.kuwo.cn/',
    },
  }, async function(error, response) {
    if (error) return reject(new Error('failed'))
    const token = parseCookieToken(response.headers['set-cookie'])
    if (!token) return reject(new Error('Invalid cookie'))
    const result = response.body.match(/https?:\/\/[/.\w]+\/kw-www\/\w+\.js/g)
    if (result) {
      const getAppToken = (url) => new Promise((resolve) => {
        request(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:82.0) Gecko/20100101 Firefox/82.0',
            Referer: 'http://www.kuwo.cn/',
          },
        }, function(error, response) {
          if (error) return resolve('')
          const result = response.body.match(/Hm_Iuvt_(\w+)/)
          if (result) {
            resolve(createToken(token, result[0]))
          } else resolve('')
        })
      })
      const appRxp = /app\.\w+\.js/
      const index = result.findIndex(l => appRxp.test(l))
      if (index > -1) {
        const token = getAppToken(result[index])
        if (token) return resolve(token)
        result.splice(index, 1)
      }
      while (result.length) {
        const token = await getAppToken(result.pop())
        if (token) return resolve(token)
      }
      resolve(createToken(token, defaultKey))
    } else {
      resolve(createToken(token, defaultKey))
    }
  })
})


/* harmony default export */ const kw = ({
  info: {
    name: '酷我音乐',
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k'],
  },

  async musicUrl({ songmid }, quality) {
    quality = qualitys[quality]

    const target_url = `http://www.kuwo.cn/api/v1/www/music/playUrl?mid=${songmid}&type=music&br=${quality}`
    // const target_url = `http://www.kuwo.cn/api/v1/www/music/playUrl?mid=${songmid}&type=convert_url3&br=${quality}`
    /* const target_url = 'https://www.kuwo.cn/url?'
      + `format=mp3&rid=${song_id}&response=url&type=convert_url3&br=128kmp3&from=web`;
    https://m.kuwo.cn/newh5app/api/mobile/v1/music/src/${song_id} */

    if (!token) token = await getToken()

    return new Promise((resolve, reject) => {
      // console.log(songmid, quality)
      request(target_url, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:82.0) Gecko/20100101 Firefox/82.0',
          Referer: 'http://kuwo.cn/',
          Secret: token,
          cookie,
        },
      }, (err, resp) => {
        console.log(resp.body)
        if (err) return reject(err)
        if (resp.body.code != 200) return reject(new Error('failed'))

        resolve(resp.body.data.url)
      })
    })
  },
});

;// CONCATENATED MODULE: ./src/apis/kg.js


// const qualitys = {
//   '128k': 'PQ',
//   '320k': 'HQ',
//   flac: 'SQ',
//   flac32bit: 'ZQ',
// }

// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/kugou.js
/* harmony default export */ const kg = ({
  info: {
    name: '酷狗音乐',
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k'],
  },

  musicUrl({ hash, albumId }, quality) {
    // quality = qualitys[quality]
    let target_url = `https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=${hash}&platid=4&album_id=${albumId}&mid=00000000000000000000000000000000`
    return new Promise((resolve, reject) => {
      console.log(hash, quality)
      request(target_url, {
        method: 'GET',
      }, (err, resp) => {
        console.log(resp.body)
        if (err) return reject(err)
        const data = resp.body

        if (data.status !== 1) return reject(new Error(data.err_code))
        if (data.data.privilege > 9) return reject(new Error('failed'))

        resolve(resp.body.data.play_backup_url)
      })
    })
  },
});

;// CONCATENATED MODULE: ./src/apis/tx.js


const fileConfig = {
  '128k': {
    s: 'M500',
    e: '.mp3',
    bitrate: '128kbps',
  },
  '320k': {
    s: 'M800',
    e: '.mp3',
    bitrate: '320kbps',
  },
  flac: {
    s: 'F000',
    e: '.flac',
    bitrate: 'FLAC',
  },
}

// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/qq.js
/* harmony default export */ const tx = ({
  info: {
    name: '企鹅音乐',
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k'],
  },

  musicUrl({ songmid, strMediaMid }, quality) {
    const target_url = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
    // thanks to https://github.com/Rain120/qq-music-api/blob/2b9cb811934888a532545fbd0bf4e4ab2aea5dbe/routers/context/getMusicPlay.js
    const guid = '10000'
    const songmidList = [songmid]
    const uin = '0'

    const fileInfo = fileConfig[quality]
    const file = `${fileInfo.s}${strMediaMid}${fileInfo.e}`
      /* songmidList.length === 1 &&
      `${fileInfo.s}${songmid}${songmid}${fileInfo.e}`*/ 

    const reqData = {
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: {
          filename: file ? [file] : [],
          guid,
          songmid: songmidList,
          songtype: [0],
          uin,
          loginflag: 1,
          platform: '20',
        },
      },
      loginUin: uin,
      comm: {
        uin,
        format: 'json',
        ct: 24,
        cv: 0,
      },
    }
    return new Promise((resolve, reject) => {
      console.log(songmid, quality)
      request(`${target_url}?format=json&data=${JSON.stringify(reqData)}`, {
        method: 'GET',
        headers: {
          channel: '0146951',
          uid: 1234,
        },
      }, (err, resp) => {
        console.log(resp.body)
        if (err) return reject(err)
        const data = resp.body
        const { purl } = data.req_0.data.midurlinfo[0]

        // vip
        if (purl === '') return reject(new Error('failed'))

        const url = data.req_0.data.sip[0] + purl

        resolve(url)
      })
    })
  },
});

;// CONCATENATED MODULE: ./src/utils.js



const buf2hex = buffer => { // buffer is an ArrayBuffer
  return version
    ? utils.buffer.bufToString(buffer, 'hex')
    : [...new Uint8Array(buffer)]
        .map(x => x.toString(16).padStart(2, '0'))
        .join('')
}

const aesEncrypt = (data, eapiKey, iv, mode) => {
  if (!version) {
    mode = mode.split('-').pop()
  }
  return utils.crypto.aesEncrypt(data, mode, eapiKey, iv)
}

const md5 = str => utils.crypto.md5(str)


const showUpdateAlert = () => {
  send(EVENT_NAMES.updateAlert, {
    log: 'hello world',
    updateUrl: 'https://xxx.com',
  })
}

// https://stackoverflow.com/a/53387532
const compareVersions = ((prep, l, i, r) => (a, b) => {
  a = prep(a)
  b = prep(b)
  l = Math.max(a.length, b.length)
  i = 0
  r = i
  // convert into integer, uncluding undefined values
  while (!r && i < l) r = ~~a[i] - ~~b[i++]

  return r < 0 ? -1 : (r ? 1 : 0)
})(t => ('' + t)
// treat non-numerical characters as lower version
// replacing them with a negative number based on charcode of first character
  .replace(/[^\d.]+/g, c => '.' + (c.replace(/[\W_]+/, '').toUpperCase().charCodeAt(0) - 65536) + '.')
// remove trailing "." and "0" if followed by non-numerical characters (1.0.0b);
  .replace(/(?:\.0+)*(\.-\d+(?:\.\d+)?)\.*$/g, '$1')
// return array
  .split('.'))

;// CONCATENATED MODULE: ./src/apis/wy.js



const parse = (str) => {
  let comment = /^\/\*(?:.|\n)+?\*\//.exec(str)?.[0]
  if (!comment) return ''
  let token = /\*\s*@wy_token\s+(.+)/.exec(comment)?.[1]?.trim()
  return (!token || token == 'null') ? '' : token
}
const wy_token = parse(currentScript)

const wy_qualitys = {
  '128k': 128000,
  '320k': 320000,
  flac: 999000,
}
const eapi = (url, object) => {
  const eapiKey = 'e82ckenh8dichen8'

  const text = typeof object === 'object' ? JSON.stringify(object) : object
  const message = `nobody${url}use${text}md5forencrypt`
  const digest = md5(message)
  const data = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`
  return {
    params: buf2hex(aesEncrypt(data, eapiKey, '', 'aes-128-ecb')).toUpperCase(),
  }
}

let wy_cookie = 'os=pc'
if (wy_token) wy_cookie = `MUSIC_U=${wy_token}; ` + wy_cookie

// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/netease.js
/* harmony default export */ const wy = ({
  info: {
    name: '网易音乐',
    type: 'music',
    actions: ['musicUrl'],
    qualitys: wy_token ? ['128k', '320k', 'flac'] : ['128k'],
  },

  musicUrl({ songmid }, quality) {
    quality = wy_qualitys[quality]
    const target_url = 'https://interface3.music.163.com/eapi/song/enhance/player/url'
    const eapiUrl = '/api/song/enhance/player/url'

    const d = {
      ids: `[${songmid}]`,
      br: quality,
    }
    const data = eapi(eapiUrl, d)

    return new Promise((resolve, reject) => {
      console.log(songmid, quality)
      request(target_url, {
        method: 'POST',
        form: data,
        headers: {
          cookie: wy_cookie,
        },
      }, (err, resp) => {
        console.log(resp.body)
        if (err) return reject(err)
        if (resp.headers.cookie) wy_cookie = resp.headers.cookie

        let res_data = resp.body
        const { url, freeTrialInfo } = res_data.data[0]
        if (!url || freeTrialInfo) return reject(new Error('failed'))
        resolve(url)
      })
    })
  },
});

;// CONCATENATED MODULE: ./src/apis/mg.js


const mg_qualitys = {
  '128k': 'PQ',
  '320k': 'HQ',
  flac: 'SQ',
  flac24bit: 'ZQ',
}

// https://github.com/listen1/listen1_chrome_extension/blob/master/js/provider/migu.js
/* harmony default export */ const mg = ({
  info: {
    name: '咪咕音乐',
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k'],
  },

  musicUrl({ songmid }, quality) {
    quality = mg_qualitys[quality]
    /*
    const copyrightId = track.id.slice('mgtrack_'.length);
    const type = 1;
    // NOTICE：howler flac support is not ready for production.
    // Sometimes network keep pending forever and block later music.
    // So use normal quality.
    // switch (track.quality) {
    //   case '110000':
    //     type = 2;
    //     break;
    //   case '111100':
    //     type = 3;
    //     break;
    //   case '111111':
    //     type = 4;
    //     break;
    //   default:
    //     type = 1;
    // }
    const k =
      '4ea5c508a6566e76240543f8feb06fd457777be39549c4016436afda65d2330e';
    // type parameter for music quality: 1: normal, 2: hq, 3: sq, 4: zq, 5: z3d
    const plain = forge.util.createBuffer(
      `{"copyrightId":"${copyrightId}","type":${type},"auditionsFlag":0}`
    );
    const salt = forge.random.getBytesSync(8);
    const derivedBytes = forge.pbe.opensslDeriveBytes(k, salt, 48);
    const buffer = forge.util.createBuffer(derivedBytes);
    const key = buffer.getBytes(32);
    const iv = buffer.getBytes(16);
    const cipher = forge.cipher.createCipher('AES-CBC', key);
    cipher.start({ iv });
    cipher.update(plain);
    cipher.finish();
    const output = forge.util.createBuffer();
    output.putBytes('Salted__');
    output.putBytes(salt);
    output.putBuffer(cipher.output);
    const aesResult = forge.util.encode64(output.bytes());
    const publicKey =
      '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC8asrfSaoOb4je+DSmKdriQJKW\nVJ2oDZrs3wi5W67m3LwTB9QVR+cE3XWU21Nx+YBxS0yun8wDcjgQvYt625ZCcgin\n2ro/eOkNyUOTBIbuj9CvMnhUYiR61lC1f1IGbrSYYimqBVSjpifVufxtx/I3exRe\nZosTByYp4Xwpb1+WAQIDAQAB\n-----END PUBLIC KEY-----';
    const secKey = forge.util.encode64(
      forge.pki.publicKeyFromPem(publicKey).encrypt(k)
    );
    const target_url = `https://music.migu.cn/v3/api/music/audioPlayer/getPlayInfo?dataType=2&data=${encodeURIComponent(
      aesResult
    )}&secKey=${encodeURIComponent(secKey)}`;
    */
    const target_url = `https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.2?netType=01&resourceType=E&songId=${songmid}&toneFlag=${quality}`
    return new Promise((resolve, reject) => {
      console.log(songmid, quality)
      request(target_url, {
        method: 'GET',
        headers: {
          channel: '0146951',
          uid: '0',
        },
      }, (err, resp) => {
        console.log(resp.body)
        if (err) return reject(err)
        let playUrl = resp.body.data?.url
        if (!playUrl) return reject(new Error('failed'))

        if (playUrl.startsWith('//')) playUrl = `https:${playUrl}`

        resolve(playUrl.replace(/\+/g, '%2B').split('?')[0])
      })
    })
  },
});

;// CONCATENATED MODULE: ./src/apis/index.js







/* harmony default export */ const apis = ({
  kw: kw,
  kg: kg,
  tx: tx,
  wy: wy,
  mg: mg,
});

;// CONCATENATED MODULE: ./package.json
const package_namespaceObject = /*#__PURE__*/JSON.parse('{"UU":"lx-music-source","rE":"1.1.2","cy":"lyswhut"}');
;// CONCATENATED MODULE: ./src/update.js




const address = [
  `https://raw.githubusercontent.com/${package_namespaceObject.cy}/${package_namespaceObject.UU}/master`,
  `https://cdn.jsdelivr.net/gh/${package_namespaceObject.cy}/${package_namespaceObject.UU}`,
  `https://fastly.jsdelivr.net/gh/${package_namespaceObject.cy}/${package_namespaceObject.UU}`,
  `https://gcore.jsdelivr.net/gh/${package_namespaceObject.cy}/${package_namespaceObject.UU}`,
]

const getLatestVersion = async(url, retryNum = 0) => {
  return new Promise((resolve, reject) => {
    request(url, {
      timeout: 10000,
    }, (err, resp) => {
      if (err || resp.statusCode != 200) {
        ++retryNum >= 3
          ? reject(err || new Error(resp.statusMessage || resp.statusCode))
          : getLatestVersion(url, retryNum).then(resolve).catch(reject)
      } else resolve(resp.body)
    })
  }).then(info => {
    if (info.version == null) throw new Error('failed')
    return info.version
  })
}

const getVersion = async(index = 0) => {
  return getLatestVersion(address[index] + '/package.json').then(version => {
    return {
      version,
      url: address[index] + '/dist/lx-music-source.js',
    }
  }).catch(async(err) => {
    index++
    if (index >= address.length) throw err
    return getVersion(index)
  })
}

const checkLatestVersion = async() => {
  const remoteVersion = await getVersion()
  return compareVersions(package_namespaceObject.rE, remoteVersion.version) < 0 ? remoteVersion : null
}

;// CONCATENATED MODULE: ./src/index.js




// console.log(window.lx)

on(lx_EVENT_NAMES.request, ({ source, action, info }) => {
  switch (action) {
    case 'musicUrl':
      return apis[source].musicUrl(info.musicInfo, info.type).catch((err) => {
        console.log(err.message)
        return Promise.reject(err)
      })
  }
})

const sources = {}
for (const [source, apiInfo] of Object.entries(apis)) {
  sources[source] = apiInfo.info
}

lx_send(lx_EVENT_NAMES.inited, {
  status: true,
  // openDevTools: true,
  // eslint-disable-next-line no-undef
  openDevTools: "production" === 'development',
  sources,
})

checkLatestVersion().then((version) => {
  if (!version) return
  lx_send(lx_EVENT_NAMES.updateAlert, { log: '发现新版本 v' + version.version, updateUrl: version.url })
})

/******/ })()
;
;
    }
  }
];
"use strict";(()=>{var M=["kw","kg","tx","wy","mg"],w=["master","atmos_plus","atmos","hires","flac24bit","flac","320k","128k"];var L=["https://cdn.jsdelivr.net/gh/CuminLo/lx-music-router@main/dist/providers.json","https://raw.githubusercontent.com/CuminLo/lx-music-router/main/dist/providers.json"];function N(i){if(!i||typeof i!="object")return!1;let e=i;return M.some(t=>Array.isArray(e[t]))}function V(i,e){if(!i)return"";let t=i.match(new RegExp(`@${e}\\s+([^\\r\\n]*)`));return t?t[1].trim():""}function H(i,e,t){return new Promise((n,r)=>{let o=!1,u=setTimeout(()=>{o||(o=!0,r(new Error("manifest_timeout")))},t);try{i.request(e,{method:"GET",timeout:t},(a,s)=>{if(!o){if(o=!0,clearTimeout(u),a||!s||s.statusCode<200||s.statusCode>=300)return r(a||new Error(`http_${s?.statusCode??0}`));try{let l=typeof s.body=="string"?JSON.parse(s.body):s.body;n(l)}catch(l){r(l)}}})}catch(a){o||(o=!0,clearTimeout(u),r(a))}})}function z(i){let e={};if(!i.scores)return e;for(let t of M){let n=(i.scores[t]||[]).filter(r=>r.pinnedRank!==void 0).sort((r,o)=>(r.pinnedRank??0)-(o.pinnedRank??0)).map(r=>r.providerId);n.length>0&&(e[t]=n)}return e}async function A(i,e,t,n=3e3){let r=e?.rawScript?V(e.rawScript,"config_url"):"",o=r&&/^https?:\/\//i.test(r)?[r,...L]:[...L];for(let u of o)try{let a=await H(i,u,n);if(a&&N(a.routes))return t(a.routes,z(a)),!0}catch{}return!1}function W(i){let e=w.indexOf(i);return e===-1?.2:e<=w.indexOf("flac")?1:i==="320k"?.6:.2}var x=class{constructor(e={}){this.history=new Map;this.windowSize=e.windowSize??20,this.halfLifeMs=e.halfLifeMs??6e5,this.latencyCapMs=e.latencyCapMs??2500}key(e,t){return`${e}:${t}`}record(e,t,n,r,o="128k",u=Date.now()){let a=this.key(e,t),s=this.history.get(a);s||(s=[],this.history.set(a,s)),s.push({ok:n,latencyMs:Math.max(1,r),quality:o,ts:u}),s.length>this.windowSize&&s.shift()}getRuntimeScore(e,t,n=Date.now()){let r=this.history.get(this.key(e,t));if(!r||r.length===0)return null;let o=0,u=0,a=0,s=0;for(let p of r){let g=Math.max(0,n-p.ts),m=Math.pow(.5,g/this.halfLifeMs);o+=m,p.ok&&(u+=m,a+=m*W(p.quality),s+=m*p.latencyMs)}if(o<.05)return null;let l=u/o,f=u>0?a/o:0,h=u>0?s/u:this.latencyCapMs,c=u>0?Math.max(0,Math.min(1,1-h/this.latencyCapMs)):0;return l*65+c*20+f*15}rankProviders(e,t,n=new Set,r=Date.now()){let o=[],u=[];for(let s of t)n.has(s)?o.push(s):u.push(s);let a=new Map;return u.forEach((s,l)=>a.set(s,l)),u.sort((s,l)=>{let f=this.history.get(this.key(s,e))?.length??0,h=this.history.get(this.key(l,e))?.length??0,c=f>=2?this.getRuntimeScore(s,e,r):null,p=h>=2?this.getRuntimeScore(l,e,r):null;return c!==null&&p!==null&&Math.abs(p-c)>=1?p-c:c!==null&&p===null&&c<40?1:p!==null&&c===null&&p<40?-1:(a.get(s)??0)-(a.get(l)??0)}),[...o,...u]}};var j=[18e4,36e4,72e4,18e5],K=/\b(401|403|404|410|429|500|502|503|504|521)\b|http_(401|403|404|410|429|5\d\d)|trial|non_audio|bad_redirect|too_many_redirects|接口不存在|已失效/i;function X(i){return K.test(i)}var T=class{constructor(e={}){this.entries=new Map;this.softFailureThreshold=e.softFailureThreshold??2,this.backoffScheduleMs=e.backoffScheduleMs??j}key(e,t){return`${e}:${t}`}getOrCreate(e){let t=this.entries.get(e);return t||(t={consecutiveFailures:0,backoffLevel:0,openedAt:null,cooldownUntil:null,halfOpenProbeInFlight:!1,lastError:null},this.entries.set(e,t)),t}canAttempt(e,t,n=Date.now()){let r=this.entries.get(this.key(e,t));return!r||r.cooldownUntil===null?"closed":n<r.cooldownUntil||r.halfOpenProbeInFlight?"open":"half-open"}markProbeStarted(e,t,n=Date.now()){let r=this.canAttempt(e,t,n);if(r==="open")return!1;if(r==="half-open"){let o=this.getOrCreate(this.key(e,t));o.halfOpenProbeInFlight=!0}return!0}recordSuccess(e,t){let n=this.key(e,t),r=this.getOrCreate(n);r.consecutiveFailures=0,r.backoffLevel=0,r.openedAt=null,r.cooldownUntil=null,r.halfOpenProbeInFlight=!1,r.lastError=null}recordFailure(e,t,n,r={}){let o=r.now??Date.now(),u=r.isHardError??X(n),a=this.key(e,t),s=this.getOrCreate(a);s.lastError=n,s.consecutiveFailures+=1;let l=s.cooldownUntil!==null&&o>=s.cooldownUntil;return s.halfOpenProbeInFlight=!1,l?(s.backoffLevel=Math.min(s.backoffLevel+1,this.backoffScheduleMs.length-1),s.openedAt=o,s.cooldownUntil=o+this.backoffScheduleMs[s.backoffLevel],"open"):u||s.consecutiveFailures>=this.softFailureThreshold?(s.openedAt=o,s.cooldownUntil=o+this.backoffScheduleMs[s.backoffLevel],"open"):"closed"}getSnapshot(e,t,n=Date.now()){let r=this.key(e,t),o=this.entries.get(r),u=this.canAttempt(e,t,n);return{key:r,state:u,consecutiveFailures:o?.consecutiveFailures??0,backoffLevel:o?.backoffLevel??0,openedAt:o?.openedAt??null,cooldownUntil:o?.cooldownUntil??null,lastError:o?.lastError??null}}reset(){this.entries.clear()}};var Y=[/trial_clip/i,/trial_url_pattern/i,/no_flac/i,/empty_url/i,/source not match/i,/\b30020\b/,/取流失败/,/获取失败/,/歌曲不存在/,/未找到/,/找不到/,/无版权/,/无可用地址/,/未获取到有效播放链接/,/没有找到歌名/,/albumid为空/i],G=[/timeout/i,/abort/i,/fetch failed/i,/econn/i,/socket/i,/\b(401|403|404|410|429|500|502|503|504|521)\b/,/http_(401|403|404|410|429|5\d\d)/i,/non_audio/i,/bad_redirect/i,/too_many_redirects/i,/relay_probe_err/i,/probe_network_err/i,/限流/,/令牌失败/,/接口不存在/,/服务器异常/,/暂不可用/];function E(i){return/当前歌曲未找到可播链接/.test(i)&&(/same-song:/i.test(i)||/没有找到歌名/.test(i))?"track_miss":G.some(e=>e.test(i))?"provider_fault":Y.some(e=>e.test(i))?"track_miss":"provider_fault"}var P=class{constructor(e=3e5,t=200){this.store=new Map;this.ttlMs=e,this.maxSize=t}get(e,t=Date.now()){let n=this.store.get(e);if(n){if(t>=n.expiresAt){this.store.delete(e);return}return n.value}}set(e,t,n=Date.now()){if(!(this.ttlMs<=0||this.maxSize<=0)){if(this.store.has(e))this.store.delete(e);else if(this.store.size>=this.maxSize){let r=this.store.keys().next().value;r!==void 0&&this.store.delete(r)}this.store.set(e,{value:t,expiresAt:n+this.ttlMs})}}clear(){this.store.clear()}};var J=[/trial/i,/preview/i,/audition/i,/sample[_-]?30/i,/\/00000000\./i,/\/RS02[0-9A-Za-z]+\.mp3/i];function Z(i){if(!i||typeof i!="string")return null;let e=i.trim().split(":").map(t=>Number(t));return e.some(t=>!Number.isFinite(t)||t<0)?null:e.length===2?e[0]*60+e[1]:e.length===3?e[0]*3600+e[1]*60+e[2]:null}function ee(i,e=5e5){let t=Z(i);return t===null||t<=0?e:t<=70?Math.max(16e3,Math.floor(t*4e3)):Math.floor(t*7e3)}var C=[/\/&redirect=/i,/^about:blank/i],te=/^(application\/(json|xml|xhtml\+xml|javascript)|text\/|image\/)/i,re=/^(audio\/|application\/octet-stream)/i,ne=/\.php(\?|$)/i,F=new Set([301,302,303,307,308]);function I(i){let e={};for(let[t,n]of Object.entries(i||{}))e[t.toLowerCase()]=String(n);return e}function O(i){let e=i["content-range"];if(e){let n=e.split("/")[1],r=parseInt(n||"",10);if(Number.isFinite(r)&&r>0)return r}let t=i["content-length"];if(t){let n=parseInt(t,10);if(Number.isFinite(n)&&n>0)return n}return-1}function ie(i){if(i==null||i==="")return!1;if(typeof i=="string"){let e=i.trim();return e.startsWith("{")||e.startsWith("<")}return typeof i=="object"&&!ArrayBuffer.isView(i)&&!(i instanceof ArrayBuffer)}function B(i,e){let t=e.trim();if(!t)return null;if(typeof URL<"u")try{return new URL(t,i).toString()}catch{return null}if(/^https?:\/\//i.test(t))return t;let n=i.trim().match(/^(https?:)(\/\/[^/?#]+)(\/[^?#]*)?/i);if(!n)return null;let r=n[1],o=n[2],u=n[3]||"/";if(t.startsWith("//"))return`${r}${t}`;if(t.startsWith("/"))return`${r}${o}${t}`;let a=u.lastIndexOf("/"),s=a>=0?u.slice(0,a+1):"/";return`${r}${o}${s}${t}`}function U(i,e,t,n){return new Promise((r,o)=>{let u=!1,a=setTimeout(()=>{u||(u=!0,o(new Error("probe_timeout")))},n);try{i(e,{...t,timeout:n},(s,l)=>{if(!u){if(u=!0,clearTimeout(a),s)return o(s);r(l)}})}catch(s){u||(u=!0,clearTimeout(a),o(s))}})}async function oe(i,e,t,n){let r=e,o={"User-Agent":"Mozilla/5.0"};for(let u=0;u<=n;u+=1){let a=await U(i,r,{method:"HEAD",headers:o,follow_max:0},t),s=I(a.headers);if(F.has(a.statusCode)){if(u===n)return{ok:!1,reason:"too_many_redirects",statusCode:a.statusCode};let c=B(r,s.location||"");if(!c||C.some(p=>p.test(c)))return{ok:!1,reason:"bad_redirect",statusCode:a.statusCode};r=c;continue}let l=(s["content-type"]||"").split(";")[0].trim(),f=O(s);if((a.statusCode===405||a.statusCode===501||a.statusCode===200&&f<=0&&!re.test(l))&&(a=await U(i,r,{method:"GET",headers:{...o,Range:"bytes=0-1"},follow_max:0},t),s=I(a.headers),F.has(a.statusCode))){if(u===n)return{ok:!1,reason:"too_many_redirects",statusCode:a.statusCode};let c=B(r,s.location||"");if(!c||C.some(p=>p.test(c)))return{ok:!1,reason:"bad_redirect",statusCode:a.statusCode};r=c;continue}return{ok:!0,resp:a,headers:s}}return{ok:!1,reason:"too_many_redirects"}}async function Q(i,e,t={}){if(typeof i!="string"||!/^https?:\/\/\S+/i.test(i.trim()))return{valid:!1,reason:"invalid_url"};let n=i.trim();for(let s of J)if(s.test(n))return{valid:!1,reason:"trial_url_pattern"};if(t.enableStreamVerify===!1)return{valid:!0,reason:"level1_ok"};let r=t.timeoutMs??1500,o=ee(t.interval,t.minAudioBytes??5e5),u=t.maxRedirects??3,a=ne.test(n);try{let s=await oe(e,n,r,u);if(!s.ok)return{valid:!1,reason:s.reason,statusCode:s.statusCode};let{resp:l,headers:f}=s;if(l.statusCode>=400)return{valid:!1,reason:`http_${l.statusCode}`,statusCode:l.statusCode};let h=(f["content-type"]||"").split(";")[0].trim();if(h&&te.test(h))return{valid:!1,reason:`non_audio_content_type(${h})`,statusCode:l.statusCode};if(ie(l.body))return{valid:!1,reason:"non_audio_body",statusCode:l.statusCode};if(l.statusCode===200||l.statusCode===206){let c=O(f);return c>0&&c<o?{valid:!1,reason:`trial_clip(${Math.round(c/1024)}KB)`,bytes:c,statusCode:l.statusCode}:{valid:!0,reason:"probe_ok",bytes:c,statusCode:l.statusCode}}return{valid:!1,reason:`http_${l.statusCode}`,statusCode:l.statusCode}}catch(s){let l=s instanceof Error?s.message:String(s);return a?{valid:!1,reason:`relay_probe_err(${l.slice(0,24)})`}:l==="probe_timeout"||/abort|timeout/i.test(l)?{valid:!1,reason:"probe_timeout"}:{valid:!1,reason:`probe_network_err(${l.slice(0,24)})`}}}function se(i){let e=w.indexOf(i);return e===-1?["128k"]:w.slice(e)}function ae(i,e,t){return new Promise((n,r)=>{let o=setTimeout(()=>r(new Error(t)),e);i.then(u=>{clearTimeout(o),n(u)},u=>{clearTimeout(o),r(u)})})}function D(i,e){let t=w.indexOf(i),n=w.indexOf(e);return t===-1?!1:n===-1?!0:t<n}function ue(i,e){let t=w.indexOf(i),n=w.indexOf(e);return t===-1||n===-1?i===e:t<=n}var S=class{constructor(e,t,n,r={},o=new T,u){this.providers=new Map;this.pinnedByPlatform=new Map;this.generation=0;for(let a of e)this.providers.set(a.id,a);this.routeTable=t,this.breaker=o,this.adaptive=u??new x({halfLifeMs:r.ewmaHalfLifeMs??6e5}),this.cache=new P(r.cacheTtlMs??3e5,200),this.lxRequest=n,this.batchTimeoutMs=r.batchTimeoutMs??2500,this.attemptTimeoutMs=r.attemptTimeoutMs??this.batchTimeoutMs,this.totalBudgetMs=r.totalBudgetMs??8e3,this.verifyTimeoutMs=r.verifyTimeoutMs??1500,this.minAudioBytes=r.minAudioBytes??5e5,this.enableStreamVerify=r.enableStreamVerify??!0,this.batchSize=Math.max(1,r.batchSize??2),this.maxBatches=Math.max(1,r.maxBatches??5),this.graceWindowMs=Math.max(0,r.graceWindowMs??500),this.now=r.now??(()=>Date.now()),this.onLog=r.onLog,r.pinnedByPlatform&&this.updatePinnedByPlatform(r.pinnedByPlatform)}updateRouteTable(e,t){this.routeTable=e,t&&this.updatePinnedByPlatform(t)}updatePinnedByPlatform(e){this.pinnedByPlatform.clear();for(let[t,n]of Object.entries(e))n&&n.length>0&&this.pinnedByPlatform.set(t,new Set(n))}getRouteTable(){return this.routeTable}getCircuitBreaker(){return this.breaker}getAdaptiveStats(){return this.adaptive}getAggregatedSources(){let e={},t=Object.keys(this.routeTable);for(let n of t){let r=new Set;for(let o of this.routeTable[n]||[]){let u=this.providers.get(o);if(u)for(let a of u.getSupportedQualities(n))r.add(a)}if(r.size>0){let o=w.filter(u=>r.has(u)).reverse();e[n]={type:"music",actions:["musicUrl"],qualitys:o}}}return e}makeCacheKey(e,t,n){let r=String(t.songmid??t.songId??t.hash??t.id??"").trim();return r?`${e}:${r}:${n}`:null}getEligibleQualities(e,t,n){return se(n).filter(o=>e.supports(t,o))}async resolve(e,t,n){let r=++this.generation,o=this.now(),u=this.makeCacheKey(e,t,n);if(u){let d=this.cache.get(u,o);if(d){let y={providerId:d.providerId,quality:d.quality,ok:!0,ms:0,reason:"cache_hit"};return this.emitLog(e,t,n,d,[y],o),{...d,attempts:[y]}}}let a=this.routeTable[e]||[],s=this.pinnedByPlatform.get(e)??new Set,l=this.adaptive.rankProviders(e,a,s,o),f=[],h=l.filter(d=>{let y=this.providers.get(d);return!!(y&&this.getEligibleQualities(y,e,n).length>0)}),c=h.filter(d=>this.breaker.canAttempt(d,e,this.now())!=="open"),p,g=!1;if(c.length>0)p=c;else if(h.length>0){let d=this.now(),y=new Map;h.forEach((b,v)=>y.set(b,v)),p=[...h].sort((b,v)=>{let k=this.breaker.getSnapshot(b,e,d).cooldownUntil??0,R=this.breaker.getSnapshot(v,e,d).cooldownUntil??0;return k!==R?k-R:(y.get(b)??0)-(y.get(v)??0)}).slice(0,this.batchSize),g=!0}else throw this.emitLog(e,t,n,null,f,o),new Error(this.formatError(e,f,"all_providers_failed"));let m=[];for(let d=0;d<p.length&&m.length<this.maxBatches;d+=this.batchSize)m.push(p.slice(d,d+this.batchSize));for(let d of m){if(r!==this.generation)throw new Error("superseded_by_newer_request");if(this.now()-o>=this.totalBudgetMs){let k=this.formatError(e,f,"total_budget_exceeded");throw this.emitLog(e,t,n,null,f,o),new Error(k)}let b=Math.min(this.now()+this.batchTimeoutMs,o+this.totalBudgetMs),v=await this.runBatch(e,t,n,d,b,r,f,g);if(r!==this.generation)throw new Error("superseded_by_newer_request");if(v)return u&&this.cache.set(u,{url:v.url,providerId:v.providerId,quality:v.quality},this.now()),this.emitLog(e,t,n,v,f,o),{url:v.url,providerId:v.providerId,quality:v.quality,attempts:f}}throw this.emitLog(e,t,n,null,f,o),new Error(this.formatError(e,f,"all_providers_failed"))}runBatch(e,t,n,r,o,u,a,s){return r.length===0?Promise.resolve(null):new Promise(l=>{let f=!1,h=r.length,c=null,p=null,g=null,m=b=>{f||(f=!0,p&&clearTimeout(p),g&&clearTimeout(g),l(b))},d=Math.max(100,o-this.now());g=setTimeout(()=>m(c),d);let y=r.length>=2&&D(n,"320k");r.forEach((b,v)=>{let k=y&&v>=1?"320k":n;this.resolveProviderBestEffort(b,e,t,k,n,o,u,a,s).then(R=>{if(h-=1,!f){if(u!==this.generation){m(null);return}if(R.ok){if((!c||D(R.quality,c.quality))&&(c=R),ue(c.quality,n)||h===0){m(c);return}if(!p){let _=Math.max(0,o-this.now());if(this.graceWindowMs<=0||_<=0){m(c);return}p=setTimeout(()=>m(c),Math.min(this.graceWindowMs,_))}return}h===0&&m(c)}}).catch(()=>{h-=1,!f&&h===0&&m(c)})})})}async resolveProviderBestEffort(e,t,n,r,o,u,a,s,l){let f=this.providers.get(e);if(!f)return{ok:!1,providerId:e,quality:r,ms:0,reason:"missing_provider"};let h=this.getEligibleQualities(f,t,r);if(h.length===0&&(h=this.getEligibleQualities(f,t,o)),h.length===0)return{ok:!1,providerId:e,quality:r,ms:0,reason:"unsupported_quality"};let c=h[0],p=await this.attemptOne(e,t,n,c,u,a,s,l);return p.ok||p.cancelled?p:E(p.reason)==="track_miss"&&c!=="128k"&&h.includes("128k")&&a===this.generation&&u-this.now()>300?this.attemptOne(e,t,n,"128k",u,a,s,l):p}async attemptOne(e,t,n,r,o,u,a,s=!1){if(u!==this.generation)return{ok:!1,providerId:e,quality:r,ms:0,reason:"superseded",cancelled:!0};let l=this.providers.get(e);if(!l)return{ok:!1,providerId:e,quality:r,ms:0,reason:"missing_provider"};let f=this.now(),h=this.breaker.canAttempt(e,t,f);if(!s){if(h==="open")return{ok:!1,providerId:e,quality:r,ms:0,reason:"circuit_open"};if(h==="half-open"&&!this.breaker.markProbeStarted(e,t,f))return{ok:!1,providerId:e,quality:r,ms:0,reason:"circuit_open"}}let c=this.now(),p=Math.max(200,o-c),g=Math.min(this.attemptTimeoutMs,p);try{let m=await ae(l.resolveMusicUrl(t,n,r),g,"attempt_timeout");if(u!==this.generation)return{ok:!1,providerId:e,quality:r,ms:this.now()-c,reason:"superseded",cancelled:!0};let d=await Q(m,this.lxRequest,{timeoutMs:Math.min(this.verifyTimeoutMs,Math.max(200,o-this.now())),minAudioBytes:this.minAudioBytes,interval:typeof n.interval=="string"?n.interval:void 0,enableStreamVerify:this.enableStreamVerify}),y=this.now()-c;return d.valid?(this.breaker.recordSuccess(e,t),this.adaptive.record(e,t,!0,y,r,this.now()),a.push({providerId:e,quality:r,ok:!0,ms:y,reason:d.reason}),{ok:!0,url:m.trim(),providerId:e,quality:r,ms:y,reason:d.reason}):(this.recordFailureByKind(e,t,d.reason,y,r),a.push({providerId:e,quality:r,ok:!1,ms:y,reason:d.reason}),{ok:!1,providerId:e,quality:r,ms:y,reason:d.reason})}catch(m){let d=this.now()-c,y=m instanceof Error?m.message:String(m);return this.recordFailureByKind(e,t,y,d,r),a.push({providerId:e,quality:r,ok:!1,ms:d,reason:y}),{ok:!1,providerId:e,quality:r,ms:d,reason:y}}}recordFailureByKind(e,t,n,r,o){E(n)==="provider_fault"&&(this.adaptive.record(e,t,!1,r,o,this.now()),this.breaker.recordFailure(e,t,n,{now:this.now()}))}emitLog(e,t,n,r,o,u){if(!this.onLog)return;let a=t.name||String(t.songmid??t.songId??""),s=this.now()-u,l=o.filter(c=>!c.ok).map(c=>`${c.providerId}@${c.quality}:${c.reason}`),f=r?`OK via ${r.providerId}@${r.quality}`:"FAIL",h=l.length>0?` | failed: ${l.join(", ")}`:"";this.onLog(`[lx-router] ${e} "${a}" (${n}) -> ${f} (${s}ms)${h}`)}formatError(e,t,n){if(t.length===0)return`${n}(${e}): no eligible providers`;let r=t.slice(-4).map(o=>`${o.providerId}@${o.quality}:${o.reason}`).join("; ");return`${n}(${e}): ${r}`}};var le=new Set(w);function ce(i){let e=[];if(Array.isArray(i))e=i.map(String);else if(i&&typeof i=="object"){let t=i;Array.isArray(t.qualitys)?e=t.qualitys.map(String):e=Object.keys(t)}return e.filter(t=>le.has(t))}function de(){let i=()=>{};return{log:i,warn:i,error:i,info:i,debug:i,trace:i,dir:i,dirxml:i,table:i,count:i,countReset:i,group:i,groupCollapsed:i,groupEnd:i,time:i,timeLog:i,timeEnd:i,assert:i,clear:i}}function fe(i,e){let t=1,n=new Map;return{setIntervalFn:(u,a=0,...s)=>{let l=t++,f=typeof a=="number"&&Number.isFinite(a)&&a>0?a:0,h=()=>{let c=i(()=>{if(n.has(l))try{u(...s)}finally{n.has(l)&&h()}},f);n.set(l,c)};return h(),l},clearIntervalFn:u=>{if(typeof u!="number")return;let a=n.get(u);a!==void 0&&(n.delete(u),e(a))}}}function me(){let i=typeof setTimeout<"u"?setTimeout:void 0,e=typeof clearTimeout<"u"?clearTimeout:void 0;if(typeof setInterval<"u"&&typeof clearInterval<"u")return{setTimeoutFn:i,clearTimeoutFn:e,setIntervalFn:setInterval,clearIntervalFn:clearInterval};if(i&&e){let t=fe(i,e);return{setTimeoutFn:i,clearTimeoutFn:e,setIntervalFn:t.setIntervalFn,clearIntervalFn:t.clearIntervalFn}}return{setTimeoutFn:i,clearTimeoutFn:e,setIntervalFn:void 0,clearIntervalFn:void 0}}function pe(i,e){let t=me(),n={console:e,lx:i,setTimeout:t.setTimeoutFn,clearTimeout:t.clearTimeoutFn,setInterval:t.setIntervalFn,clearInterval:t.clearIntervalFn,URL:typeof URL<"u"?URL:void 0,URLSearchParams:typeof URLSearchParams<"u"?URLSearchParams:void 0,TextEncoder:typeof TextEncoder<"u"?TextEncoder:void 0,TextDecoder:typeof TextDecoder<"u"?TextDecoder:void 0,atob:typeof atob<"u"?atob:void 0,btoa:typeof btoa<"u"?btoa:void 0,Buffer:typeof Buffer<"u"?Buffer:void 0,Math,Date,JSON,RegExp,Error,TypeError,RangeError,Promise,Object,Array,String,Number,Boolean,Map,Set,WeakMap,WeakSet,Uint8Array,Int32Array,ArrayBuffer,DataView,parseInt,parseFloat,isNaN,isFinite,encodeURIComponent,decodeURIComponent,encodeURI,decodeURI};return n.globalThis=n,n.window=n,n.self=n,n}async function $(i,e,t=3e3){let n=null,r={},o,u=new Promise(g=>{o=g}),a={EVENT_NAMES:e.EVENT_NAMES,env:e.env||"desktop",version:e.version||"2.0.0",currentScriptInfo:{...i.meta},on(g,m){(g===e.EVENT_NAMES.request||g==="request")&&(n=m)},send(g,m){if(g===e.EVENT_NAMES.inited||g==="inited"){let d=m?.sources||{},y={};for(let b of["kw","kg","tx","wy","mg"])if(d[b]!==void 0){let v=ce(d[b]);v.length>0&&(y[b]=v)}r=y,o(!0)}},request(g,m,d){let y=typeof m=="function"?{}:m||{},b=typeof m=="function"?m:d;return e.request(g,y,(v,k,R)=>{let _=k??{statusCode:0,headers:{},body:""};try{b(v,_,R??_.body)}catch{}})},utils:e.utils},s=de(),l=pe(a,s),f=setTimeout(()=>o(!1),t);try{i.run(a,l,l,l,s)}catch{return clearTimeout(f),null}let h=await u;clearTimeout(f);let c=n;if(!h||!c)return null;let p=r;return{id:i.id,name:i.meta.name||i.id,version:i.meta.version||"1.0.0",supports(g,m){let d=p[g];return!!(d&&d.includes(m))},getSupportedQualities(g){return p[g]?[...p[g]]:[]},async resolveMusicUrl(g,m,d){let y={...m,songmid:m.songmid??m.songId??m.id},b=await c({source:g,action:"musicUrl",info:{type:d,musicInfo:y}});if(typeof b!="string"||!b)throw new Error("empty_url");return b}}}var he={kw:{type:"music",actions:["musicUrl"],qualitys:["128k","320k","flac","flac24bit","hires","atmos","atmos_plus","master"]},kg:{type:"music",actions:["musicUrl"],qualitys:["128k","320k","flac","flac24bit","hires","atmos","master"]},tx:{type:"music",actions:["musicUrl"],qualitys:["128k","320k","flac","flac24bit","hires","atmos","atmos_plus","master"]},wy:{type:"music",actions:["musicUrl"],qualitys:["128k","320k","flac","flac24bit","hires","atmos","master"]},mg:{type:"music",actions:["musicUrl"],qualitys:["128k","320k","flac","flac24bit","hires","atmos","master"]}};async function ye(i,e,t){let n=[],o=(await Promise.all(e.map(async a=>{try{let s=await $(a,i);return s||n.push(`${a.id}:init_failed`),s}catch(s){let l=s instanceof Error?s.message:String(s);return n.push(`${a.id}:${l}`),null}}))).filter(a=>a!==null);try{let a=n.length>0?` | failed: ${n.join(", ")}`:"";console.log(`[lx-router] mounted ${o.length}/${e.length} providers (env=${i.env||"unknown"})${a}`)}catch{}let u=new S(o,t,i.request.bind(i),{batchSize:2,maxBatches:5,batchTimeoutMs:4e3,attemptTimeoutMs:4e3,totalBudgetMs:1e4,graceWindowMs:500,verifyTimeoutMs:1500,minAudioBytes:5e5,enableStreamVerify:!0,ewmaHalfLifeMs:6e5,cacheTtlMs:3e5,onLog:a=>{try{console.log(a)}catch{}}});return A(i,i.currentScriptInfo,(a,s)=>{u.updateRouteTable(a,s)}).catch(()=>!1),u}function ge(i,e,t){let n=ye(i,e,t);return i.on(i.EVENT_NAMES.request,async({source:r,action:o,info:u})=>{if(o!=="musicUrl")throw new Error(`Unsupported action: ${o}`);let a=await n,s=r,l=u?.type||"128k",f=u?.musicInfo||{};return(await a.resolve(s,f,l)).url}),i.send(i.EVENT_NAMES.inited,{sources:he}),n}var q=globalThis.lx;q&&typeof __LX_BUNDLED_VENDORS__<"u"&&typeof __LX_EMBEDDED_ROUTES__<"u"&&ge(q,__LX_BUNDLED_VENDORS__,__LX_EMBEDDED_ROUTES__);})();

})();
