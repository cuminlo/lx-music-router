export type Platform = 'kw' | 'kg' | 'tx' | 'wy' | 'mg';

export const PLATFORMS: readonly Platform[] = ['kw', 'kg', 'tx', 'wy', 'mg'] as const;

export type Quality =
  | '128k'
  | '320k'
  | 'flac'
  | 'flac24bit'
  | 'hires'
  | 'atmos'
  | 'atmos_plus'
  | 'master';

export const QUALITY_ORDER: readonly Quality[] = [
  'master',
  'atmos_plus',
  'atmos',
  'hires',
  'flac24bit',
  'flac',
  '320k',
  '128k',
] as const;

export interface MusicInfo {
  id?: string | number;
  name?: string;
  singer?: string;
  source?: string;
  interval?: string;
  songmid?: string | number;
  songId?: string | number;
  hash?: string;
  copyrightId?: string | number;
  strMediaMid?: string;
  albumName?: string;
  picUrl?: string;
  types?: Array<{ type: string; size?: string }>;
  _types?: Record<string, unknown>;
  qualitys?: Array<{ type: string; size?: string }>;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export type LxAction = 'musicUrl' | 'lyric' | 'pic';

export interface LxRequestEvent {
  source: string;
  action: LxAction;
  info: {
    type: Quality;
    musicInfo: MusicInfo;
  };
}

export interface LxHttpResponse<T = unknown> {
  statusCode: number;
  headers: Record<string, string>;
  body: T;
  raw?: unknown;
}

export type LxRequestFn = (
  url: string,
  options: Record<string, unknown>,
  callback: (err: Error | null, resp: LxHttpResponse, body?: unknown) => void,
) => (() => void) | void;

export interface LxScriptInfo {
  name: string;
  description: string;
  version: string;
  author: string;
  homepage: string;
  rawScript: string;
}

export interface LxHost {
  EVENT_NAMES: {
    inited: 'inited';
    request: 'request';
    updateAlert: 'updateAlert';
  };
  env: string;
  version: string;
  currentScriptInfo: LxScriptInfo;
  on: (event: string, handler: (payload: LxRequestEvent) => Promise<unknown> | unknown) => void;
  send: (event: string, data: unknown) => void;
  request: LxRequestFn;
  utils: {
    buffer: {
      from: (...args: unknown[]) => unknown;
      bufToString: (buf: unknown, format: string) => string;
    };
    crypto: {
      aesEncrypt: (buf: unknown, mode: string, key: unknown, iv: unknown) => unknown;
      md5: (str: string) => string;
      randomBytes: (size: number) => unknown;
      rsaEncrypt: (buf: unknown, key: string) => unknown;
    };
    zlib: {
      inflate: (buf: unknown) => Promise<unknown>;
      deflate: (buf: unknown) => Promise<unknown>;
    };
  };
}

export interface ProviderInitResult {
  id: string;
  name: string;
  version: string;
  sources: Partial<Record<Platform, Quality[]>>;
  handler: (event: LxRequestEvent) => Promise<string>;
}

export interface Provider {
  id: string;
  name: string;
  version: string;
  supports(platform: Platform, quality: Quality): boolean;
  getSupportedQualities(platform: Platform): Quality[];
  resolveMusicUrl(platform: Platform, musicInfo: MusicInfo, quality: Quality): Promise<string>;
}

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitSnapshot {
  key: string;
  state: CircuitState;
  consecutiveFailures: number;
  backoffLevel: number;
  openedAt: number | null;
  cooldownUntil: number | null;
  lastError: string | null;
}

export type RouteTable = Record<Platform, string[]>;

export interface RouteManifest {
  version: number;
  updatedAt: string;
  routes: RouteTable;
  scores?: Partial<Record<Platform, ProviderScore[]>>;
}

export interface ProbeMetrics {
  providerId: string;
  platform: Platform;
  successCount: number;
  totalAttempts: number;
  highQualityCount: number;
  latenciesMs: number[];
  stabilityRate: number; // 0..1 across historical runs
  pinnedRank?: number; // 1 = top, 2 = second, etc.
  disabled?: boolean;
}

export interface ProviderScore {
  providerId: string;
  platform: Platform;
  score: number;
  successRate: number;
  highQualityRate: number;
  p95LatencyMs: number;
  stabilityRate: number;
  pinnedRank?: number;
}

export interface ResolveAttempt {
  providerId: string;
  quality: Quality;
  ok: boolean;
  ms: number;
  reason: string;
}

export interface ResolveResult {
  url: string;
  providerId: string;
  quality: Quality;
  attempts: ResolveAttempt[];
}

export interface RouterOptions {
  attemptTimeoutMs?: number;
  batchTimeoutMs?: number;
  totalBudgetMs?: number;
  verifyTimeoutMs?: number;
  minAudioBytes?: number;
  enableStreamVerify?: boolean;
  batchSize?: number;
  maxBatches?: number;
  graceWindowMs?: number;
  ewmaHalfLifeMs?: number;
  cacheTtlMs?: number;
  pinnedByPlatform?: Partial<Record<Platform, string[]>>;
  now?: () => number;
  onLog?: (message: string) => void;
}
