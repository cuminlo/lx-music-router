export type FailureKind = 'track_miss' | 'provider_fault';

const TRACK_MISS_PATTERNS: readonly RegExp[] = [
  /trial_clip/i,
  /trial_url_pattern/i,
  /no_flac/i,
  /empty_url/i,
  /source not match/i,
  /\b30020\b/,
  /取流失败/,
  /获取失败/,
  /歌曲不存在/,
  /未找到/,
  /找不到/,
  /无版权/,
  /无可用地址/,
  /未获取到有效播放链接/,
  /没有找到歌名/,
  /albumid为空/i,
];

const PROVIDER_FAULT_PATTERNS: readonly RegExp[] = [
  /timeout/i,
  /abort/i,
  /fetch failed/i,
  /econn/i,
  /socket/i,
  /\b(401|403|404|410|429|500|502|503|504|521)\b/,
  /http_(401|403|404|410|429|5\d\d)/i,
  /non_audio/i,
  /bad_redirect/i,
  /too_many_redirects/i,
  /relay_probe_err/i,
  /probe_network_err/i,
  /限流/,
  /令牌失败/,
  /接口不存在/,
  /服务器异常/,
  /暂不可用/,
];

/**
 * Distinguishes song-level catalog misses (`track_miss`, never trips the circuit)
 * from upstream service failures (`provider_fault`, trips per-platform circuit).
 */
export function classifyFailure(reason: string): FailureKind {
  // Multi-line aggregator (e.g. qingliang) exhausted both primary and same-song catalog search
  if (/当前歌曲未找到可播链接/.test(reason) && (/same-song:/i.test(reason) || /没有找到歌名/.test(reason))) {
    return 'track_miss';
  }
  // Check service-level faults first so HTTP 404/503/rate-limits wrapped in Chinese
  // messages (e.g., "未找到... HTTP 503") are properly treated as upstream faults.
  if (PROVIDER_FAULT_PATTERNS.some((pat) => pat.test(reason))) {
    return 'provider_fault';
  }
  if (TRACK_MISS_PATTERNS.some((pat) => pat.test(reason))) {
    return 'track_miss';
  }
  return 'provider_fault';
}
