"""합의 등급(consensus) 계산 — 순수 함수 모음.

이 모듈의 규칙은 assets/consensus.js 의 JavaScript 구현과 1:1로 같습니다.
화면(스냅샷 모드·실시간 모드 모두)은 JS가 계산하고, 이 Python 구현은
스냅샷 빌드(scripts/sync.py)와 단위 테스트(tests/test_consensus.py)가 사용합니다.

입력은 GenRank.com API v2 의 `categories/{key}/matrix` 행(row)의 cells입니다.
cells는 AI 서비스(surface)별 {model_id, trials, mentions} 목록입니다.

규칙 (패널 = 6개 AI 서비스):
  n = mentions > 0 인 서비스 수
  ★ unanimous : n == 전체 서비스 수 (6/6)      — 6곳 모두 언급
  ● majority  : 과반 (n*2 > total, 4~5/6)       — 과반 합의
  ◐ split     : 2곳 이상 (2~3/6)                — 의견 갈림
  ○ minority  : 1곳 (1/6)                       — 소수 의견
  none        : 0곳                             — 언급 없음(목록에 넣지 않음)

고정 숫자를 박지 않고 비율로 정의해 패널 구성이 바뀌어도 그대로 동작합니다.
"""

from __future__ import annotations

GRADES = ("unanimous", "majority", "split", "minority", "none")

GRADE_META = {
    "unanimous": {"label": "만장일치", "symbol": "★", "order": 0},
    "majority": {"label": "과반 합의", "symbol": "●", "order": 1},
    "split": {"label": "의견 갈림", "symbol": "◐", "order": 2},
    "minority": {"label": "소수 의견", "symbol": "○", "order": 3},
    "none": {"label": "언급 없음", "symbol": "·", "order": 4},
}


def grade_of(n: int, total: int) -> str:
    """언급한 서비스 수 n과 전체 서비스 수 total로 등급 키를 돌려준다."""
    if total <= 0 or n <= 0:
        return "none"
    if n >= total:
        return "unanimous"
    if n * 2 > total:
        return "majority"
    if n >= 2:
        return "split"
    return "minority"


def consensus_of(cells) -> dict:
    """matrix row의 cells로 합의 등급을 계산한다.

    반환: {
      "grade": "unanimous" | ... | "none",
      "label": "만장일치" ...,
      "symbol": "★" ...,
      "surfaces_mentioning": int,   # mentions > 0 인 서비스 수
      "surfaces_total": int,
      "mentions_total": int,        # 모든 서비스 mentions 합
      "trials_total": int,          # 모든 서비스 trials 합
    }
    """
    cells = list(cells or [])
    total = len(cells)
    mentioning = sum(1 for c in cells if (c.get("mentions") or 0) > 0)
    grade = grade_of(mentioning, total)
    meta = GRADE_META[grade]
    return {
        "grade": grade,
        "label": meta["label"],
        "symbol": meta["symbol"],
        "surfaces_mentioning": mentioning,
        "surfaces_total": total,
        "mentions_total": sum(int(c.get("mentions") or 0) for c in cells),
        "trials_total": sum(int(c.get("trials") or 0) for c in cells),
    }


def rank_delta(rank, previous_rank):
    """지난주 대비 순위 변화. 양수 = 상승(숫자가 줄어듦). 비교 불가면 None.

    예: previous_rank 2 → rank 1 이면 +1 (한 계단 상승).
    """
    if rank is None or previous_rank is None:
        return None
    return int(previous_rank) - int(rank)


def sort_key(row: dict):
    """합의서 정렬: 등급(만장일치 먼저) → mentions_total 많은 순 → rank 오름차순."""
    c = row.get("consensus") or consensus_of(row.get("cells"))
    return (GRADE_META[c["grade"]]["order"], -c["mentions_total"], row.get("rank") or 10**6)
