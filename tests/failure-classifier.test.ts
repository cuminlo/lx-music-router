import { describe, expect, it } from 'vitest';
import { classifyFailure } from '../src/core/failure-classifier.js';

describe('classifyFailure', () => {
  it('classifies trial clips and missing song messages as track_miss', () => {
    expect(classifyFailure('trial_clip(181KB)')).toBe('track_miss');
    expect(classifyFailure('trial_url_pattern')).toBe('track_miss');
    expect(classifyFailure('后端失败: 歌曲不存在')).toBe('track_miss');
    expect(classifyFailure('empty_url')).toBe('track_miss');
    expect(classifyFailure('source not match')).toBe('track_miss');
    expect(classifyFailure('无可用地址')).toBe('track_miss');
    expect(classifyFailure('30020')).toBe('track_miss');
    expect(classifyFailure('后端失败: 取流失败')).toBe('track_miss');
    expect(classifyFailure('酷狗接口获取失败')).toBe('track_miss');
    expect(
      classifyFailure(
        '当前歌曲未找到可播链接：qq-lzm:128k: HTTP 401；wwwweb:tx:128k: HTTP 404；same-song:wwwweb:128k: 没有找到歌名、歌手和版本一致的备用歌曲；qq-dedicated: 接口超时',
      ),
    ).toBe('track_miss');
  });

  it('classifies HTTP/network/relay/rate-limit errors as provider_fault even if wrapped in missing-song wording', () => {
    expect(classifyFailure('attempt_timeout')).toBe('provider_fault');
    expect(classifyFailure('probe_timeout')).toBe('provider_fault');
    expect(classifyFailure('probe_network_err(socket hang up)')).toBe('provider_fault');
    expect(classifyFailure('http_404')).toBe('provider_fault');
    expect(classifyFailure('http_502')).toBe('provider_fault');
    expect(classifyFailure('non_audio_content_type(application/json)')).toBe('provider_fault');
    expect(classifyFailure('bad_redirect')).toBe('provider_fault');
    expect(classifyFailure('当前歌曲未找到可播链接: HTTP 503')).toBe('provider_fault');
    expect(classifyFailure('请求限流：2秒内仅允许4次')).toBe('provider_fault');
  });
});
