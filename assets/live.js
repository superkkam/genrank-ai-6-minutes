// 실시간 모드 API 클라이언트 (본인 GenRank API 키 사용).
//
// GenRank.com API는 CORS 헤더를 보내지 않아 브라우저에서 직접 호출할 수 없습니다.
// 그래서 두 경로를 지원합니다.
//   1) 로컬 프록시  http://localhost:8787  (scripts/live_proxy.py, 권장)
//      요청: GET {PROXY}/api{path}, 헤더 X-GenRank-Key: <사용자 키>
//      프록시는 키를 저장·기록하지 않고 GenRank.com 으로만 그대로 전달합니다.
//   2) 직접 호출    https://www.genrank.com/api/v2{path}, 헤더 Authorization: Bearer <키>
//      (서비스가 CORS를 허용하는 환경이면 동작, 보통은 브라우저가 막습니다)

export const PROXY_URL = 'http://localhost:8787';
export const API_BASE = 'https://www.genrank.com/api/v2';

export class LiveError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message || code || 'live error');
    this.name = 'LiveError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter ?? null;
  }
}

let proxyFlag = null;

export function resetProxyCache() {
  proxyFlag = null;
}

export async function detectProxy(force = false) {
  if (proxyFlag !== null && !force) return proxyFlag;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch(`${PROXY_URL}/health`, { method: 'GET', cache: 'no-store', signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const json = await res.json().catch(() => null);
      proxyFlag = !!(json && json.ok);
      return proxyFlag;
    }
  } catch (_) {
    /* 프록시가 꺼져 있음 */
  }
  proxyFlag = false;
  return false;
}

function parseRetryAfter(res, body) {
  const h = res?.headers?.get?.('Retry-After');
  const v = Number(h || body?.retry_after_seconds || 0);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

/**
 * GenRank API v2 경로 하나를 실시간으로 조회한다.
 * @param {string} path  '/categories?language=ko&q=...' 처럼 API_BASE 뒤 경로
 * @param {string} apiKey 사용자 키 (sessionStorage에만 보관)
 * @param {{viaProxy?: boolean}} opts
 */
export async function liveGet(path, apiKey, opts = {}) {
  const viaProxy = opts.viaProxy ?? await detectProxy();
  let res;
  try {
    if (viaProxy) {
      res = await fetch(`${PROXY_URL}/api${path}`, {
        method: 'GET',
        cache: 'no-store',
        headers: { 'X-GenRank-Key': apiKey, 'Accept': 'application/json' },
      });
    } else {
      res = await fetch(`${API_BASE}${path}`, {
        method: 'GET',
        cache: 'no-store',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Accept': 'application/json' },
      });
    }
  } catch (err) {
    if (viaProxy) {
      throw new LiveError(0, 'PROXY_DOWN', `로컬 프록시(${PROXY_URL})에 연결하지 못했어요. 터미널에서 python3 scripts/live_proxy.py 를 실행 중인지 확인해 주세요.`);
    }
    throw new LiveError(0, 'CORS_BLOCKED', '브라우저에서 GenRank API로 직접 요청이 막혔어요(CORS). 로컬 프록시를 켜 주세요: python3 scripts/live_proxy.py');
  }

  let body = null;
  try { body = await res.json(); } catch (_) { /* JSON 아님 */ }

  if (!res.ok) {
    const code = body?.code || `HTTP_${res.status}`;
    throw new LiveError(res.status, code, body?.error || `HTTP ${res.status}`, parseRetryAfter(res, body));
  }
  return {
    body,
    meta: {
      viaProxy,
      quotaRemaining: res.headers.get('X-Quota-Remaining'),
      quotaMonthRemaining: res.headers.get('X-Quota-Month-Remaining'),
      rateRemaining: res.headers.get('X-RateLimit-Remaining'),
      stale: res.headers.get('X-GenRank-Stale'),
    },
  };
}
