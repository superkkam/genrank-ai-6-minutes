#!/usr/bin/env python3
"""GenRank.com API v2 → 정적 스냅샷(JSON) 동기화 스크립트.

사용법:
    export GENRANK_API_KEY=...            # 본인 키 (저장소·스냅샷에 저장하지 않음)
    python3 scripts/sync.py               # 전체 동기화 (캐시가 있으면 이어서)
    python3 scripts/sync.py --refresh     # 캐시 무시하고 새로 받기
    python3 scripts/sync.py --only products-baby-nursery

동작:
  · API가 돌려주는 수치는 자르거나 합치지 않고 그대로 옮깁니다(필요한 필드만 추림).
  · 응답은 .cache/genrank/ 에 원문 캐시해서 한도를 아끼고, 중단 후 재실행 시 이어서 받습니다.
  · 분당 한도를 넘지 않게 간격을 두고, 429/503 은 Retry-After 만큼 쉬고 다시 시도합니다.
  · 결과: data/index.json, data/categories/<key>.json, data/entities/<id>.json
  · 키 값은 어떤 파일에도 쓰지 않습니다.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from lib.consensus import consensus_of, rank_delta  # noqa: E402

API_BASE = "https://www.genrank.com/api/v2"
CACHE_DIR = ROOT / ".cache" / "genrank"
DATA_DIR = ROOT / "data"

# 화면에서 쓰는 6개 AI 서비스의 짧은 이름 (긴 이름은 API의 name 사용)
SURFACE_SHORT = {
    "openai/gpt-6-luna": "GPT-6",
    "serpapi/naver-ai-overview": "네이버 브리핑",
    "anthropic/claude-haiku-5.5": "Claude",
    "google/gemini-3.5-flash-lite": "Gemini",
    "serpapi/google-ai-overview": "구글 AI 개요",
    "serpapi/naver-ai-mode": "네이버 AI탭",
}

# 합의서 묶음(첫 화면의 "장만 묶음" 카드)
BUNDLES = [
    {
        "id": "nursery",
        "emoji": "🛏️",
        "title": "아기방 장만",
        "desc": "아기침대·베이비 모니터·공기청정기 — 아기방을 채우는 가장 큰 지출부터",
        "categories": ["products-baby-nursery", "products-baby-safety", "products-home-air"],
    },
    {
        "id": "bath-diaper",
        "emoji": "🧴",
        "title": "목욕·기저귀",
        "desc": "매일 쓰는 베이비 스킨케어·목욕용품과 기저귀·물티슈",
        "categories": ["products-baby-care", "products-baby-diapering"],
    },
    {
        "id": "feeding",
        "emoji": "🍼",
        "title": "수유·이유식",
        "desc": "젖병·수유용품, 분유, 이유식까지 먹이는 것 한 묶음",
        "categories": ["products-baby-feeding", "products-baby-formula", "products-baby-food"],
    },
    {
        "id": "outing",
        "emoji": "🚼",
        "title": "외출 준비",
        "desc": "유모차·카시트, 아기띠, 유아동 의류",
        "categories": ["products-baby-strollers", "products-baby-carriers", "products-baby-clothing"],
    },
    {
        "id": "play",
        "emoji": "🧸",
        "title": "놀이방",
        "desc": "장난감과 아동 도서",
        "categories": ["products-baby-toys", "content-books-children"],
    },
    {
        "id": "home",
        "emoji": "🏠",
        "title": "집 살림 확장",
        "desc": "세제·청소용품, 청소기, 정수기 — 아기가 오면 바뀌는 집 살림",
        "categories": ["products-home-cleaning", "products-home-vacuums", "products-home-water-purifiers"],
    },
]

# 짧은 화면 라벨 (묶음 카드·항목 칩용)
CATEGORY_SHORT = {
    "products-baby-nursery": "아기침대·유아가구",
    "products-baby-safety": "베이비 모니터·안전",
    "products-baby-care": "스킨케어·목욕",
    "products-baby-diapering": "기저귀·물티슈",
    "products-baby-feeding": "수유·이유 용품",
    "products-baby-formula": "분유",
    "products-baby-food": "이유식·유아식",
    "products-baby-strollers": "유모차·카시트",
    "products-baby-carriers": "아기띠·힙시트",
    "products-baby-clothing": "유아동 의류",
    "products-baby-toys": "장난감",
    "content-books-children": "아동 도서",
    "products-home-cleaning": "세제·청소용품",
    "products-home-vacuums": "청소기·로봇청소기",
    "products-home-air": "공기청정기·냉난방",
    "products-home-water-purifiers": "정수기",
}

CATEGORY_KEYS = [k for b in BUNDLES for k in b["categories"]]
assert len(CATEGORY_KEYS) == len(set(CATEGORY_KEYS)), "묶음에 같은 카테고리가 중복됐습니다"

RANKING_LIMIT = 20      # 합의서에 보여 줄 후보 수
ENTITY_TOP_N = 8        # 브랜드 한 장을 미리 받아 둘 상위 후보 수
QUESTION_LIMIT = 12
HISTORY_WEEKS = 8
GRAPH_NODES = 30
CIT_DOMAINS = 12


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class ApiError(Exception):
    def __init__(self, status, code, message, retry_after=None, body=None):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after
        self.body = body


class GenRankClient:
    """캐시·간격 조절·재시도를 붙인 최소 API 클라이언트 (표준 라이브러리만 사용)."""

    def __init__(self, api_key: str, cache_dir: Path, min_interval: float = 2.1, refresh: bool = False):
        if not api_key:
            raise SystemExit("GENRANK_API_KEY 환경 변수가 비어 있습니다. 본인 키를 export 한 뒤 실행하세요.")
        self.api_key = api_key
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.min_interval = min_interval
        self.refresh = refresh
        self.last_request_at = 0.0
        self.requests_made = 0
        self.log = []

    def _cache_path(self, path: str) -> Path:
        name = hashlib.sha1(path.encode("utf-8")).hexdigest() + ".json"
        return self.cache_dir / name

    def _load_cache(self, path: str):
        p = self._cache_path(path)
        if not p.exists():
            return None
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return None

    def _save_cache(self, path: str, status: int, body: dict, headers: dict):
        p = self._cache_path(path)
        p.write_text(json.dumps({
            "path": path,
            "status": status,
            "fetched_at": now_iso(),
            "headers": headers,
            "body": body,
        }, ensure_ascii=False), encoding="utf-8")

    def _pace(self):
        wait = self.min_interval - (time.time() - self.last_request_at)
        if wait > 0:
            time.sleep(wait)

    def get(self, path: str, *, cache_ok: bool = True):
        """path 는 '/categories?language=ko' 같은 형태."""
        cached = None if self.refresh else self._load_cache(path)
        if cache_ok and cached is not None:
            return cached["body"]

        url = API_BASE + path
        for attempt in range(4):
            self._pace()
            req = urllib.request.Request(url, headers={
                "Authorization": f"Bearer {self.api_key}",
                "Accept": "application/json",
                "User-Agent": "genrank-ai-6-minutes-sync/1.0",
            })
            try:
                with urllib.request.urlopen(req, timeout=45) as res:
                    body = json.loads(res.read().decode("utf-8"))
                    headers = {
                        "etag": res.headers.get("etag"),
                        "x-quota-remaining": res.headers.get("x-quota-remaining"),
                        "x-ratelimit-remaining": res.headers.get("x-ratelimit-remaining"),
                    }
                    self.last_request_at = time.time()
                    self.requests_made += 1
                    self._save_cache(path, res.status, body, headers)
                    return body
            except urllib.error.HTTPError as e:
                self.last_request_at = time.time()
                self.requests_made += 1
                raw = e.read().decode("utf-8", "replace")
                try:
                    err = json.loads(raw)
                except Exception:
                    err = {"error": raw[:200], "code": f"HTTP_{e.code}"}
                retry_after = None
                try:
                    retry_after = int(float(e.headers.get("Retry-After") or err.get("retry_after_seconds") or 0)) or None
                except Exception:
                    retry_after = None
                if e.code in (429, 503, 500) and attempt < 3:
                    wait = min(retry_after or (5 * (attempt + 1)), 70)
                    print(f"  · {e.code} {err.get('code')} — {wait}초 쉬고 재시도 ({path})", flush=True)
                    time.sleep(wait)
                    continue
                if e.code == 404:
                    return None
                raise ApiError(e.code, err.get("code"), err.get("error", ""), retry_after, err)
            except urllib.error.URLError as e:
                self.last_request_at = time.time()
                if attempt < 3:
                    time.sleep(4 * (attempt + 1))
                    continue
                raise ApiError(0, "NETWORK", str(e.reason))
        raise ApiError(0, "RETRY_EXHAUSTED", f"{path} 재시도 실패")


def _surfaces(matrix: dict) -> list:
    out = []
    for s in matrix.get("surfaces", []):
        out.append({
            "model_id": s["model_id"],
            "name": s.get("name") or s["model_id"],
            "short": SURFACE_SHORT.get(s["model_id"], s.get("name") or s["model_id"]),
            "role": s.get("role"),
            "weight": s.get("weight"),
        })
    return out


def build_category(client: GenRankClient, key: str, fetched_at: str) -> dict:
    q = urllib.parse.quote(key, safe="")
    rankings = client.get(f"/categories/{q}/rankings?language=ko&limit={RANKING_LIMIT}")
    matrix = client.get(f"/categories/{q}/matrix?language=ko&limit={RANKING_LIMIT}")
    history = client.get(f"/categories/{q}/history?language=ko&weeks={HISTORY_WEEKS}&top=10")
    graph = client.get(f"/categories/{q}/graph?language=ko&nodes={GRAPH_NODES}&min_answers=2&domains=8")
    citations = client.get(f"/categories/{q}/citations?language=ko&limit={CIT_DOMAINS}&urls=2")
    questions = client.get(f"/categories/{q}/questions?language=ko&limit={QUESTION_LIMIT}")

    if not rankings or not matrix:
        raise ApiError(404, "NOT_FOUND", f"{key}: no rankings/matrix")

    week_start = rankings.get("meta", {}).get("week_start") or rankings.get("week_start")
    meta = rankings.get("meta", {})
    cat = rankings.get("category", {})

    # ---- 브랜드: 순위(rankings) + AI 서비스별 언급(matrix) + 합의 등급 ----
    matrix_by_id = {r["id"]: r for r in matrix.get("rows", [])}
    brands = []
    seen = set()
    for rk in rankings.get("rankings", []):
        mrow = matrix_by_id.get(rk["id"])
        if mrow is None:
            continue
        cells = [
            {"model_id": c["model_id"], "trials": c.get("trials", 0), "mentions": c.get("mentions", 0)}
            for c in mrow.get("cells", [])
        ]
        cons = consensus_of(cells)
        brands.append({
            "id": rk["id"],
            "slug": rk.get("slug"),
            "name": rk.get("name"),
            "rank": rk.get("rank"),
            "score": rk.get("score"),
            "previous_rank": rk.get("previous_rank"),
            "delta": rank_delta(rk.get("rank"), rk.get("previous_rank")),
            "consensus": cons,
            "cells": cells,
            "total": mrow.get("total") or {
                "trials": sum(c["trials"] for c in cells),
                "mentions": sum(c["mentions"] for c in cells),
            },
        })
        seen.add(rk["id"])
    # 행렬에는 있는데 순위 20위 밖인 후보(있다면)는 rank null 로 뒤에 붙임
    for row in matrix.get("rows", []):
        if row["id"] in seen:
            continue
        cells = [
            {"model_id": c["model_id"], "trials": c.get("trials", 0), "mentions": c.get("mentions", 0)}
            for c in row.get("cells", [])
        ]
        brands.append({
            "id": row["id"],
            "slug": row.get("slug"),
            "name": row.get("name"),
            "rank": row.get("rank"),
            "score": None,
            "previous_rank": None,
            "delta": None,
            "consensus": consensus_of(cells),
            "cells": cells,
            "total": row.get("total") or {
                "trials": sum(c["trials"] for c in cells),
                "mentions": sum(c["mentions"] for c in cells),
            },
        })

    # ---- history: 엔티티별 주간 순위 points ----
    h_weeks = [{"week_start": w["week_start"], "methodology_version": w.get("methodology_version")}
               for w in (history or {}).get("weeks", [])]
    h_points = {}
    for p in (history or {}).get("points", []):
        h_points.setdefault(p["entity_id"], []).append({
            "week_start": p["week_start"], "rank": p.get("rank"), "score": p.get("score"),
        })
    h_entities = []
    for e in (history or {}).get("entities", []):
        h_entities.append({
            "id": e["id"], "slug": e.get("slug"), "name": e.get("name"),
            "current_rank": e.get("current_rank"),
            "points": sorted(h_points.get(e["id"], []), key=lambda x: x["week_start"]),
        })

    # ---- graph ----
    g_nodes = [{"id": n["id"], "slug": n.get("slug"), "name": n.get("name"),
                "rank": n.get("rank"), "answers": n.get("answers")} for n in (graph or {}).get("nodes", [])]
    g_edges = [{"a": e["a"], "b": e["b"], "answers": e.get("answers"),
                "questions": e.get("questions"), "surfaces": e.get("surfaces")} for e in (graph or {}).get("edges", [])]
    g_domains = [{"domain": d["domain"], "type": d.get("type"), "answers": d.get("answers")}
                 for d in (graph or {}).get("sources", {}).get("domains", [])]

    # ---- citations ----
    cit = {"week_start": (citations or {}).get("week_start"), "types": [], "domains": []}
    for t in (citations or {}).get("types", []):
        cit["types"].append({
            "type": t.get("type"),
            "by_model": [{"model_id": m["model_id"], "responses": m.get("responses"),
                          "questions": m.get("questions"), "answers": m.get("answers")}
                         for m in t.get("by_model", [])],
        })
    for d in (citations or {}).get("domains", []):
        cit["domains"].append({
            "domain": d.get("domain"),
            "type": d.get("type"),
            "responses": d.get("responses"),
            "questions": d.get("questions"),
            "models": d.get("models"),
            "urls": [{"url": u.get("url"), "title": u.get("title"), "responses": u.get("responses")}
                     for u in d.get("urls", [])],
        })

    # ---- questions + 질문별 모델 응답 결과 ----
    qlist = []
    for qq in (questions or {}).get("questions", []):
        qlist.append({
            "slug": qq["slug"],
            "text": qq.get("text"),
            "intent": qq.get("intent"),
            "status": qq.get("status"),
            "weeks_measured": qq.get("weeks_measured"),
        })

    q_results = {}
    if qlist:
        slugs = ",".join(x["slug"] for x in qlist)
        bulk = client.get(f"/questions/results?slugs={urllib.parse.quote(slugs, safe=',')}&language=ko")
        results = (bulk or {}).get("results", []) if bulk else []
        panel_ids = [s["model_id"] for s in _surfaces(matrix)]
        for res in results:
            per_model = []
            for r in res.get("responses", []):
                if r.get("model_id") not in panel_ids:
                    continue
                ents = sorted(r.get("entities") or [], key=lambda e: (e.get("rank") is None, e.get("rank") or 999))
                top = [{"id": e.get("id"), "slug": e.get("slug"), "name": e.get("name"), "rank": e.get("rank")}
                       for e in ents[:3]]
                cits, seen_dom = [], set()
                for c in r.get("citations") or []:
                    if c.get("domain") in seen_dom:
                        continue
                    seen_dom.add(c.get("domain"))
                    cits.append({"domain": c.get("domain"), "title": c.get("title"),
                                 "url": c.get("url"), "type": c.get("type")})
                    if len(cits) >= 3:
                        break
                per_model.append({"model_id": r.get("model_id"), "status": r.get("status"),
                                  "top": top, "citations": cits})
            # 패널 순서로 정렬
            per_model.sort(key=lambda x: panel_ids.index(x["model_id"]) if x["model_id"] in panel_ids else 99)
            q_results[res["question"]["slug"]] = {
                "slug": res["question"]["slug"],
                "text": res["question"].get("text"),
                "status": res["question"].get("status"),
                "week_start": res.get("week_start"),
                "methodology_version": res.get("methodology_version"),
                "per_model": per_model,
            }

    return {
        "key": key,
        "name_ko": cat.get("name_ko") or key,
        "name_en": cat.get("name_en"),
        "short": CATEGORY_SHORT.get(key, cat.get("name_ko") or key),
        "week_start": week_start,
        "previous_week": rankings.get("previous_week"),
        "methodology_version": meta.get("methodology_version"),
        "fetched_at": fetched_at,
        "window": matrix.get("window"),
        "surfaces": _surfaces(matrix),
        "brands": brands,
        "history": {"weeks": h_weeks, "entities": h_entities},
        "graph": {"nodes": g_nodes, "edges": g_edges, "source_domains": g_domains},
        "citations": cit,
        "questions": qlist,
        "question_results": q_results,
    }


def trim_overview(ov: dict, entity_id: str, category_key: str) -> dict:
    e = ov.get("entity", {})
    out = {
        "id": e.get("id") or entity_id,
        "slug": e.get("slug"),
        "name": e.get("name"),
        "type": e.get("type"),
        "description": e.get("description"),
        "website": e.get("website"),
        "aliases": e.get("aliases") or [],
        "fetched_for": category_key,
        "partial": ov.get("partial") or [],
        "categories": [
            {"key": c.get("key"), "name_ko": c.get("name_ko"), "rank": c.get("rank"),
             "total": c.get("total"), "score": c.get("score"),
             "mentions_4w": c.get("mentions_4w"), "questions": c.get("questions")}
            for c in ov.get("categories", [])
        ],
        "questions": [
            {"slug": q.get("slug"), "text": q.get("text"),
             "inclusion_rate_4w": q.get("inclusion_rate_4w"), "mean_rank": q.get("mean_rank"),
             "models": [{"model_id": m.get("model_id"), "trials": m.get("trials"),
                         "mentions": m.get("mentions"), "mean_rank": m.get("mean_rank")}
                        for m in q.get("models", [])]}
            for q in (ov.get("questions") or [])[:6]
        ],
        "co_mentions": [
            {"id": c.get("id"), "slug": c.get("slug"), "name": c.get("name"),
             "answers": c.get("answers"), "questions": c.get("questions"), "surfaces": c.get("surfaces")}
            for c in (ov.get("co_mentions") or [])[:8]
        ],
        "sources": [
            {"domain": s.get("domain"), "type": s.get("type"), "answers": s.get("answers"),
             "questions": s.get("questions"), "surfaces": s.get("surfaces")}
            for s in (ov.get("sources") or [])[:8]
        ],
        "regions": (ov.get("regions") or [])[:8],
        "trend": [
            {"category": {"key": t["category"].get("key"), "name_ko": t["category"].get("name_ko")},
             "points": [{"week_start": p.get("week_start"), "rank": p.get("rank"),
                         "total": p.get("total"), "methodology_version": p.get("methodology_version")}
                        for p in t.get("points", [])]}
            for t in (ov.get("trend") or [])[:3]
        ],
        "meta": {"week_start": ov.get("meta", {}).get("week_start"),
                 "methodology_version": ov.get("meta", {}).get("methodology_version")},
    }
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="쉼표로 구분한 카테고리 key (기본: 전체)")
    ap.add_argument("--refresh", action="store_true", help="캐시를 무시하고 새로 요청")
    ap.add_argument("--min-interval", type=float, default=2.1, help="요청 사이 최소 간격(초)")
    args = ap.parse_args()

    api_key = os.environ.get("GENRANK_API_KEY", "")
    client = GenRankClient(api_key, CACHE_DIR, min_interval=args.min_interval, refresh=args.refresh)

    keys = [k.strip() for k in args.only.split(",")] if args.only else CATEGORY_KEYS
    for k in keys:
        if k not in CATEGORY_KEYS:
            raise SystemExit(f"알 수 없는 카테고리 key: {k}")

    fetched_at = now_iso()
    (DATA_DIR / "categories").mkdir(parents=True, exist_ok=True)
    (DATA_DIR / "entities").mkdir(parents=True, exist_ok=True)

    # 카테고리 파일
    for i, key in enumerate(keys, 1):
        t0 = time.time()
        print(f"[{i}/{len(keys)}] {key} …", flush=True)
        cat = build_category(client, key, fetched_at)
        out = DATA_DIR / "categories" / f"{key}.json"
        out.write_text(json.dumps(cat, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        dist = {}
        for b in cat["brands"]:
            dist[b["consensus"]["grade"]] = dist.get(b["consensus"]["grade"], 0) + 1
        print(f"   brands={len(cat['brands'])} questions={len(cat['question_results'])} "
              f"grades={dist} ({time.time() - t0:.1f}s)", flush=True)

    # 엔티티 overview (상위 후보)
    ent_ids = []
    for key in keys:
        p = DATA_DIR / "categories" / f"{key}.json"
        if not p.exists():
            continue
        cat = json.loads(p.read_text(encoding="utf-8"))
        top = [b for b in cat["brands"] if b["rank"]][:ENTITY_TOP_N]
        for b in top:
            if b["id"] not in ent_ids:
                ent_ids.append(b["id"])
    # 카테고리별로 다시 매핑(같은 브랜드가 여러 카테고리에 있으면 마지막 카테고리 기준 파일 하나)
    print(f"entities to fetch: {len(ent_ids)}", flush=True)
    done = 0
    for key in keys:
        p = DATA_DIR / "categories" / f"{key}.json"
        if not p.exists():
            continue
        cat = json.loads(p.read_text(encoding="utf-8"))
        for b in [b for b in cat["brands"] if b["rank"]][:ENTITY_TOP_N]:
            ent_file = DATA_DIR / "entities" / f"{b['id']}.json"
            if ent_file.exists() and not args.refresh:
                continue
            done += 1
            q = urllib.parse.quote(b["id"], safe="")
            try:
                ov = client.get(f"/entities/{q}/overview?language=ko")
            except ApiError as err:
                if err.status in (404, 410):
                    print(f"  · {b['name']} overview 없음 ({err.status})", flush=True)
                    continue
                raise
            if not ov:
                continue
            trimmed = trim_overview(ov, b["id"], key)
            ent_file.write_text(json.dumps(trimmed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            if done % 10 == 0:
                print(f"  · entity {done}/{len(ent_ids)} ({b['name']})", flush=True)

    # index.json
    models = client.get("/models?language=ko")
    runs = client.get("/runs?language=ko&weeks=4")
    methodology = client.get("/methodology?language=ko")

    categories_idx = []
    bundles_out = []
    for b in BUNDLES:
        bundles_out.append({**b, "categories": [{"key": k, "short": CATEGORY_SHORT.get(k, k)} for k in b["categories"]]})

    for key in CATEGORY_KEYS:
        p = DATA_DIR / "categories" / f"{key}.json"
        if not p.exists():
            continue
        cat = json.loads(p.read_text(encoding="utf-8"))
        grade_counts = {}
        for b in cat["brands"]:
            g = b["consensus"]["grade"]
            grade_counts[g] = grade_counts.get(g, 0) + 1
        first = None
        for b in sorted(cat["brands"], key=lambda x: (-x["consensus"]["mentions_total"], x["rank"] or 999)):
            if b["consensus"]["grade"] == "unanimous":
                first = {"id": b["id"], "name": b["name"], "rank": b["rank"]}
                break
        categories_idx.append({
            "key": key,
            "name_ko": cat["name_ko"],
            "short": cat["short"],
            "brands": len(cat["brands"]),
            "questions": len(cat["questions"]),
            "week_start": cat["week_start"],
            "methodology_version": cat["methodology_version"],
            "grade_counts": grade_counts,
            "unanimous_top": first,
            "trials_4w": (cat["brands"][0]["total"]["trials"] if cat["brands"] else 0),
        })

    week_start = categories_idx[0]["week_start"] if categories_idx else None
    index = {
        "generated_at": fetched_at,
        "week_start": week_start,
        "previous_week": None,
        "methodology_version": categories_idx[0]["methodology_version"] if categories_idx else None,
        "source": "GenRank.com",
        "source_url": "https://www.genrank.com",
        "disclaimer": "AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다.",
        "grade_rule": {
            "unanimous": "6곳 모두 언급",
            "majority": "4~5곳 언급(과반)",
            "split": "2~3곳 언급",
            "minority": "1곳만 언급",
        },
        "models": [
            {"model_id": m["model_id"], "name": m.get("name"), "provider": m.get("provider"),
             "weight": m.get("weight"), "short": SURFACE_SHORT.get(m["model_id"], m.get("name"))}
            for m in (models or {}).get("models", [])
        ],
        "runs": [
            {"week_start": r.get("week_start"), "status": r.get("status"),
             "questions_total": r.get("questions_total"), "questions_completed": r.get("questions_completed"),
             "completed_at": r.get("completed_at")}
            for r in (runs or {}).get("runs", [])
        ],
        "methodology_current": (methodology or {}).get("current"),
        "bundles": bundles_out,
        "categories": categories_idx,
    }
    # previous_week / week_start 은 카테고리 파일에서
    if categories_idx:
        cat0 = json.loads((DATA_DIR / "categories" / f"{categories_idx[0]['key']}.json").read_text(encoding="utf-8"))
        index["previous_week"] = cat0.get("previous_week")
        index["week_start"] = cat0.get("week_start") or week_start
        index["methodology_version"] = cat0.get("methodology_version")
    (DATA_DIR / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")

    print(f"완료: requests_made={client.requests_made} categories={len(categories_idx)} "
          f"week={index['week_start']} methodology={index['methodology_version']}", flush=True)


if __name__ == "__main__":
    main()
