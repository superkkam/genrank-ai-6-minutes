// 합의 등급(consensus) 계산 — 브라우저 공용 ES 모듈.
// lib/consensus.py 와 같은 규칙입니다 (Python 쪽 단위 테스트 tests/test_consensus.py).
//
// 입력: GenRank.com API v2 `categories/{key}/matrix` 행의 cells
//       [{ model_id, trials, mentions }, ...] — AI 서비스(surface)별 언급 수.
//
// 규칙 (패널 = 6개 AI 서비스):
//   n = mentions > 0 인 서비스 수
//   ★ unanimous : n == 전체 (6/6)          — 만장일치
//   ● majority  : n*2 > 전체 (4~5/6)        — 과반 합의
//   ◐ split     : n >= 2 (2~3/6)            — 의견 갈림
//   ○ minority  : n == 1 (1/6)              — 소수 의견
//   · none      : n == 0                    — 언급 없음(목록에서 제외)

export const GRADE_META = {
  unanimous: { label: '만장일치', symbol: '★', order: 0, cls: 'g-unanimous', verdict: '만장일치 가결' },
  majority: { label: '과반 합의', symbol: '●', order: 1, cls: 'g-majority', verdict: '과반 찬성' },
  split: { label: '의견 갈림', symbol: '◐', order: 2, cls: 'g-split', verdict: '의견 갈림' },
  minority: { label: '소수 의견', symbol: '○', order: 3, cls: 'g-minority', verdict: '소수 의견' },
  none: { label: '언급 없음', symbol: '·', order: 4, cls: 'g-none', verdict: '언급 없음' },
};

export function gradeOf(n, total) {
  if (!total || total <= 0 || n <= 0) return 'none';
  if (n >= total) return 'unanimous';
  if (n * 2 > total) return 'majority';
  if (n >= 2) return 'split';
  return 'minority';
}

export function consensusOf(cells) {
  const list = Array.isArray(cells) ? cells : [];
  const total = list.length;
  let mentioning = 0;
  let mentionsTotal = 0;
  let trialsTotal = 0;
  for (const c of list) {
    const m = Number(c?.mentions) || 0;
    if (m > 0) mentioning += 1;
    mentionsTotal += m;
    trialsTotal += Number(c?.trials) || 0;
  }
  const grade = gradeOf(mentioning, total);
  const meta = GRADE_META[grade];
  return {
    grade,
    label: meta.label,
    symbol: meta.symbol,
    order: meta.order,
    surfaces_mentioning: mentioning,
    surfaces_total: total,
    mentions_total: mentionsTotal,
    trials_total: trialsTotal,
  };
}

// 지난주 대비 순위 변화: 양수 = 상승(숫자가 작아짐). 비교 불가면 null.
export function rankDelta(rank, previousRank) {
  if (rank === null || rank === undefined || previousRank === null || previousRank === undefined) return null;
  return Number(previousRank) - Number(rank);
}

// 합의서 정렬: 등급(만장일치 먼저) → 전체 언급 많은 순 → 순위 오름차순.
export function sortByConsensus(brands) {
  return [...(brands || [])].sort((a, b) => {
    const ca = a.consensus || consensusOf(a.cells);
    const cb = b.consensus || consensusOf(b.cells);
    if (ca.order !== cb.order) return ca.order - cb.order;
    if (ca.mentions_total !== cb.mentions_total) return cb.mentions_total - ca.mentions_total;
    return (a.rank ?? 1e6) - (b.rank ?? 1e6);
  });
}

// 페이지에서 브라우저 콘솔·검수용으로 한 번에 확인할 수 있는 자가 테스트.
export function selfTest() {
  const c = (...m) => m.map((x, i) => ({ model_id: 'm' + i, trials: 32, mentions: x }));
  const cases = [
    ['6/6 만장일치', consensusOf(c(5, 4, 4, 6, 5, 7)).grade, 'unanimous'],
    ['5/6 과반', consensusOf(c(1, 1, 1, 1, 1, 0)).grade, 'majority'],
    ['4/6 과반', consensusOf(c(6, 0, 3, 10, 6, 0)).grade, 'majority'],
    ['3/6 갈림', consensusOf(c(1, 1, 1, 0, 0, 0)).grade, 'split'],
    ['2/6 갈림', consensusOf(c(2, 0, 0, 1, 0, 0)).grade, 'split'],
    ['1/6 소수', consensusOf(c(0, 0, 0, 0, 0, 1)).grade, 'minority'],
    ['0/6 없음', consensusOf(c(0, 0, 0, 0, 0, 0)).grade, 'none'],
    ['빈 cells', consensusOf([]).grade, 'none'],
    ['상승 +1', rankDelta(1, 2), 1],
    ['하락 -3', rankDelta(4, 1), -3],
    ['신규 null', rankDelta(7, null), null],
  ];
  const failed = cases.filter(([, got, want]) => got !== want).map(([name]) => name);
  return { passed: cases.length - failed.length, total: cases.length, failed };
}

if (typeof window !== 'undefined') {
  window.__g6mConsensus = { consensusOf, rankDelta, sortByConsensus, selfTest };
}
