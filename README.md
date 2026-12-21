# AI 6인 회의록 — 우리 아기 살림, 6곳이 동의한 것만 산다

> **첫 아이를 키우며 아기침대·베이비 모니터·로션을 장바구니에 담아 두고 결제를 미루는 부모가, 주말 저녁에 맘카페 글 50개 대신 이 화면 하나를 열어 "AI 6곳이 모두 동의한 후보"만 남기고 5분 만에 결제를 끝내기 위한 합의 확인서입니다.** 지금은 유튜브·맘카페를 2시간 뒤지며 광고와 후기를 가려내다 지치고, 정작 한 AI에게 물어보면 다른 AI와 답이 달라 더 헷갈립니다. 이 서비스는 6개 AI가 같은 질문에 답하면서 브랜드를 얼마나 자주·앞에서 언급했는지를 카테고리별로 비교해, **어느 후보가 'AI들의 합의'이고 어느 것이 '의견이 갈리는 후보'인지**를 한눈에 보여 줍니다.

- **바로 열기 (로그인·키 필요 없음):** https://superkkam.github.io/genrank-ai-6-minutes/
- **데이터 기준:** GenRank.com 한국 지수 **2026-12-20주** (2026-12-20 00:00 KST 시작 주, 방법론 v7.2) · 출처: [GenRank.com](https://www.genrank.com)
- **한 줄 고지:** 이 화면의 순위는 AI 답변에서 이름이 언급된 빈도·앞선 정도를 나타낸 **AI 추천 언급 순위**이며, **판매량·품질 순위가 아닙니다.**

---

## 누가, 언제, 왜 여나

| | |
|---|---|
| 누가 | 생후 6개월 첫 아이를 키우는 30대 워킹대디 |
| 언제 | 일요일 밤 10시, 아내와 "이번 주말에 결제하자"고 정해 놓고 장바구니를 다시 연 순간 |
| 왜 | 금액이 커서(침대+모니터+로션 세트) "AI들이 많이 꼽은 쪽으로 가자"는 기준이 필요한데, ChatGPT와 Claude가 서로 다른 이름을 대면 결정이 멈춘다 |
| 다시 여는 이유 | 매주 일요일 새 에디션이 확정되면, 지난번과 비교해 **만장일치가 깨진 항목 / 새로 합의에 오른 후보**가 합의서 상단에 뜬다 (내 리스트의 지난 방문 스냅샷을 브라우저에 저장해 비교) |

## 화면 미리보기

| 첫 화면 (390px) | 합의 확인서 | 브랜드 한 장 |
|---|---|---|
| <img src="docs/screenshots/01_home_mobile.png" width="230" alt="첫 화면: 장만 묶음 카드"> | <img src="docs/screenshots/02_sheet_top_mobile.png" width="230" alt="합의 확인서: 만장일치 배지와 6칸 스트립"> | <img src="docs/screenshots/06_brand_mobile.png" width="230" alt="브랜드 한 장: 8주 추이와 질문별 언급"> |
| 만장일치만 보기 | 지난 방문과 비교 | 질문별 1위가 갈렸다 |
| <img src="docs/screenshots/04_sheet_unanimous_mobile.png" width="230" alt="만장일치 필터"> | <img src="docs/screenshots/17_diff_banner_mobile.png" width="230" alt="새 에디션 변동 배너"> | <img src="docs/screenshots/05_questions_mobile.png" width="230" alt="질문별 1위와 AI별 선택"> |

전체 검수 스크린샷 16장은 [`docs/screenshots/`](docs/screenshots)에 있습니다(모바일 390×844·데스크톱 1280×900).

## 화면과 흐름 (3탭, 로그인 없음)

1. **첫 화면 — 내 리스트 만들기** (`#/`): 검색창 대신 "아기방 장만", "목욕·기저귀", "수유·이유식", "외출 준비", "놀이방", "집 살림 확장" 6개 묶음 카드. 묶음을 누르면 항목이 내 리스트에 담기고(브라우저 localStorage), 개별 항목을 빼고 더할 수 있습니다.
2. **합의 확인서** (`#/sheet`): 항목(카테고리)마다 후보 브랜드가 **★만장일치 / ●과반 합의 / ◐의견 갈림 / ○소수 의견** 배지로 나열됩니다. 카드마다
   - **6칸 미니 스트립** — 6개 AI 서비스(GPT-6 Luna · Naver AI Briefing · Claude Haiku 5.5 · Gemini 3.5 Flash-Lite · Google AI Overviews · Naver AI Tab)가 각각 몇 개 답변에서 이 브랜드를 언급했는지(`mentions/trials`)
   - **순위 칩** — 현재 순위, 점수, 지난주 대비 ▲▼ (`previous_rank`)
   - **함께 꼽힌 경쟁 브랜드** — 이 브랜드를 꼽은 답변이 함께 꼽은 브랜드 (`graph.edges`)
   - **많이 인용한 출처** — 이 항목의 AI 답변이 가장 많이 인용한 사이트 (`citations.domains`)
   - **질문별 1위가 갈렸다** — 같은 항목에서도 질문이 바뀌면 AI별 1위가 어떻게 달라지는지 (`questions/{slug}/results`)
3. **브랜드 한 장** (`#/brand/<id>`): 4주 순위 추이, 질문별·AI별 언급, 함께 언급된 브랜드, 인용 출처, 다른 카테고리 순위, 한 줄 메모("이 후보를 만장일치 1순위로 유지").
4. **실시간 API 모드** (`#/live`): 스냅샷에 없는 다른 카테고리를 **본인 GenRank API 키**로 조회해 같은 합의서로 볼 수 있습니다. (아래 "실시간 모드" 참고)

## 합의 등급 규칙 (이 서비스가 계산한 값)

GenRank.com `categories/{key}/matrix`의 후보별 `cells`(AI 서비스별 `mentions`, `trials`)만 사용합니다. 브랜드 B에 대해 **n = (mentions > 0 인 AI 서비스 수)**, 전체 6곳 기준:

| 등급 | 조건 | 뜻 |
|---|---|---|
| ★ 만장일치 | n = 6 (전부) | 6곳 모두가 B를 언급 |
| ● 과반 합의 | n = 4~5 | 과반(절반 초과)이 언급 |
| ◐ 의견 갈림 | n = 2~3 | 2~3곳만 언급 |
| ○ 소수 의견 | n = 1 | 한 곳만 언급 |
| (목록 제외) | n = 0 | 아무도 언급하지 않음 |

- 실제 규칙은 "n = 전체 / n×2 > 전체 / n ≥ 2 / n = 1"의 비율 정의라 AI 패널 구성이 바뀌어도 그대로 동작합니다 (`lib/consensus.py`, `assets/consensus.js`).
- **2026-12-20주 스냅샷 16개 항목·후보 320개의 분포:** 만장일치 103 · 과반 합의 152 · 의견 갈림 59 · 소수 의견 6 (질문 145개, 상위 후보 브랜드 상세 125개). 만장일치 후보가 없는 항목(베이비 스킨케어·목욕)은 화면에 "이번 주 만장일치 후보 없음 — 과반 합의부터 보세요"라고 안내합니다.
- **이 등급과 정렬은 본 서비스가 계산한 값이며 GenRank.com의 공식 순위가 아닙니다.** 순위·점수·언급 수·괄호 안 수치는 GenRank.com API 응답을 그대로(반올림·합성 없이) 씁니다.

## 사용하는 GenRank.com API v2 데이터

GenRank.com 데이터가 없으면 이 서비스는 성립하지 않습니다. 합의 등급 자체가 `matrix` 없이는 계산할 수 없습니다.

| 엔드포인트 | 화면에서 쓰는 곳 |
|---|---|
| `GET /categories/{key}/matrix` | **합의 등급의 유일한 원천** — 6칸 미니 스트립 |
| `GET /categories/{key}/rankings` | 순위·점수·지난주 대비(`previous_rank`) |
| `GET /categories/{key}/history` | 4~8주 순위 추이 |
| `GET /categories/{key}/graph` | 함께 꼽힌 경쟁 브랜드(edges), 함께 인용된 도메인 |
| `GET /categories/{key}/citations` | 이 항목에서 가장 많이 인용된 출처와 실제 페이지 |
| `GET /categories/{key}/questions`, `GET /questions/results` | 질문별 1위 변화, 질문별 AI 응답의 브랜드·인용 |
| `GET /entities/{id}/overview` | 브랜드 한 장(4주 추이·동반 언급·출처·다른 카테고리 순위, `partial` 표시) |
| `GET /runs`, `/models`, `/methodology` | 새 에디션 확정 확인(합의서 상단 "새 주 반영됨"), 6개 서비스 목록, 방법론 버전 |

### 데이터 한계와 고지

- **AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다.** 어떤 브랜드가 품질이 낮다고 말하지 않습니다.
- 측정 주(2026-12-20주)·방법론 버전(v7.2)·출처(GenRank.com)를 모든 화면 하단에 고정 표기합니다.
- `entities/{id}/overview`의 응답 원문은 전재하지 않고, 브랜드 이름·순위·출처 도메인·제목만 요약해 씁니다.
- 스냅샷은 "서비스 제공 목적의 캐시"로만 쓰고 GenRank.com 지수 전체를 다시 배포하지 않습니다(16개 항목 상위 20개 후보만).

## 실행 방법

정적 사이트입니다. 빌드·로그인·키가 필요 없습니다.

```bash
git clone https://github.com/superkkam/genrank-ai-6-minutes.git
cd genrank-ai-6-minutes
python3 -m http.server 8080
# 브라우저에서 http://localhost:8080 열기
```

### 스냅샷 직접 갱신 (선택)

GenRank.com은 한국 지수를 매주 일요일 00:00 KST 시작 주로 새로 확정합니다. 새 에디션을 반영하려면 본인 API 키로 스냅샷을 다시 받습니다.

```bash
export GENRANK_API_KEY=...          # https://www.genrank.com/api-key 에서 무료 발급 (grk_…), 셸·환경변수에만
python3 scripts/sync.py             # 표준 라이브러리만 사용 (Python 3.10+)
python3 scripts/sync.py --only products-baby-nursery   # 한 항목만
python3 scripts/sync.py --refresh   # 캐시 무시하고 새로 요청
```

- 응답은 `.cache/genrank/`에 캐시되어 중단 후 다시 실행하면 이어서 받습니다. 429/503은 `Retry-After`만큼 쉬고 재시도하고, 분당 한도(개발 트랙 30/min) 안에서 간격을 둡니다.
- **키는 `data/`·`assets/`·커밋 어디에도 저장되지 않습니다.** `.env*`와 `.cache/`는 `.gitignore`에 있습니다.
- `data/index.json`의 `week_start`가 바뀌면 앱 상단에 "새 주 반영됨" 배지가 자동으로 뜹니다.

### 실시간 모드 (`#/live`) — 본인 API 키로 조회

GenRank.com API는 **CORS 헤더를 보내지 않아 브라우저에서 직접 호출할 수 없습니다**(문서 명시). 그래서 이 저장소는 두 가지 길을 제공합니다.

1. **스냅샷 모드(기본):** 위 배포 주소에서 키 없이 즉시 모든 기능 사용.
2. **실시간 모드(선택):** 저장소에 포함된 작은 로컬 프록시를 띄우고, 웹앱에 본인 키를 입력합니다.

```bash
# 터미널에서 (키는 여기서 받지 않습니다. 웹앱 입력칸에만 넣습니다)
python3 scripts/live_proxy.py          # http://localhost:8787 에서 대기 (표준 라이브러리만)

# 브라우저에서 https://superkkam.github.io/genrank-ai-6-minutes/#/live 를 열고
# ① 본인 GenRank API 키를 입력 → ② 카테고리 검색 → ③ 합의서 보기
```

- 키는 브라우저 **sessionStorage에만** 보관되고, `http://localhost:8787` 프록시 → `https://www.genrank.com/api/v2` 외에는 어디로도 보내지 않습니다. 프록시는 키를 기록·저장하지 않습니다.
- 프록시가 없으면 `#/live`는 "로컬 프록시를 켜 주세요" 안내와 위 명령을 보여 줍니다. `GENRANK_API_KEY`를 환경변수로 준 프록시도 지원합니다.
- 잘못된 키(401), 한도 초과(429 `RATE_LIMITED`/`QUOTA_EXCEEDED`와 `Retry-After`), 데이터 없음(404), 일시 장애(503)마다 다른 안내를 보여 줍니다.

### 테스트

```bash
python3 -m unittest discover -s tests    # 합의 등급·순위 변화 규칙 19개 테스트
```

### 검수 기록 (로컬)

헤드리스 Chromium(모바일 390×844·데스크톱 1280×900)으로 앱을 실제로 열어 **41개 항목을 확인해 모두 통과**했습니다(콘솔 오류 0, 페이지 오류 0, 390px 가로 넘침 0).

- 홈: 묶음 카드 6개·제목·출처/주차 표기·한계 고지·합의 규칙 selfTest 11/11
- 합의 확인서: 3개 항목 섹션·브랜드 카드·6칸 스트립(카드×6칸)·만장일치 배지·함께 꼽힌 경쟁·인용 출처
- 필터: ★ 만장일치만(다른 배지 0) / 과반 이상(갈림·소수 0) / 전체
- 더 보기(12→28장), 질문별 1위 목록(34개 질문)과 AI별 1위 펼치기
- 브랜드 한 장: 8주 추이 SVG·질문별 언급률·메모 저장(localStorage)
- 지난 방문 비교: 새 에디션 배너(만장일치 깨짐/새로 만장일치), 홈 미리보기
- 만장일치 후보 없는 항목(베이비 스킨케어·목욕): 안내 문구와 [과반 합의 보기] 동작
- 실시간 모드: 프록시 감지, 잘못된 키 401 안내, 카테고리 검색, 실시간 합의서 렌더(실 API 호출)
- 빈 상태(없는 항목·없는 후보), 데이터 로드 실패 안내

검수 스크린샷은 `docs/screenshots/`, 체크 목록은 `docs/verification.md`에 있습니다.

### 검수 기록 (원격 배포 — GitHub Pages)

2026-12-21 10:40 KST GitHub Pages(`main` / 루트) 배포 완료 후, 원격 Chrome(1920×945)으로 **https://superkkam.github.io/genrank-ai-6-minutes/** 를 실제로 열어 확인했습니다.

- 첫 화면: 장만 묶음 카드 6개, 이번 주 합의 현황(16개 항목 · 후보 320곳 — 만장일치 103 · 과반 152 · 갈림 59 · 소수 6), 6명의 회의 참석자(가중치 25·23·19·16·9·8%), 합의 등급 selfTest 11/11 통과
- 합의 확인서(`#/sheet?items=…`): 묶음 카드 클릭 → 내 리스트 담김 → 3개 항목 섹션(유아 가구 및 아기침대 · 베이비 모니터 및 안전용품 · 공기청정기 및 냉난방 가전), 브랜드 카드 12장과 6칸 스트립·배지·순위 변화 표시, [★ 만장일치만] 필터 동작(★만 남김)
- 브랜드 한 장(`#/brand/4b1bdee5-…?cat=products-baby-nursery`, 꿈비): 8주 순위 추이 SVG·질문별 언급률·함께 꼽힌 경쟁·인용 출처·다른 항목 순위·메모 입력 표시
- 실시간 모드(`#/live` 해시 직접 진입): 페이지 새로고침 없이 라우팅, "로컬 프록시 꺼짐" 상태와 안내(`python3 scripts/live_proxy.py`)·키 입력칸·카테고리 검색 표시
- 네트워크: `index.html`·CSS·JS·`data/index.json`·카테고리 JSON·브랜드 JSON 모두 HTTP 200, 4xx/5xx 0건, 가로 넘침 없음
- 원격 페이지 → 로컬 프록시 호출용 CORS preflight 확인: `Origin: https://superkkam.github.io` + `Access-Control-Request-Private-Network: true` 에 `204` · `Access-Control-Allow-Private-Network: true` 응답(실제 키로 원격 브라우저 실시간 조회는 로컬 검수 기록만 있고 원격 배포지에서는 미실시)

원격 검수 스크린샷 6장: `documents/genrank-contest/배포_검수_스크린샷/` (공모전 제출 폴더).

## 저장소 구조

```
index.html                # 앱 셸 (해시 라우팅: #/ , #/sheet , #/brand/<id> , #/live)
assets/styles.css         # 디자인 토큰·반응형(390px 우선)·다크 모드
assets/app.js             # 화면·상태(localStorage/sessionStorage)·오류/빈 상태
assets/consensus.js       # 합의 등급 계산 (브라우저용, lib/consensus.py와 같은 규칙)
assets/live.js            # 실시간 모드 API 클라이언트 (본인 키, 로컬 프록시 감지·호출)
data/index.json           # 에디션·서비스·묶음·항목 요약
data/categories/<key>.json# 항목별 순위·matrix·추이·graph·citations·질문 결과 (16개)
data/entities/<id>.json   # 상위 후보 브랜드 한 장 (125개)
scripts/sync.py           # $GENRANK_API_KEY → 스냅샷 동기화 (캐시·재시도·간격 조절)
scripts/live_proxy.py     # 실시간 모드용 localhost CORS 프록시 (표준 라이브러리)
lib/consensus.py          # 합의 등급 순수 함수 (Python)
tests/test_consensus.py   # 단위 테스트
docs/screenshots/         # 검수 스크린샷
```

## 오류·빈 상태 처리

- 데이터 로드 실패 → "데이터를 불러오지 못했어요" + [다시 시도]
- 항목 데이터 없음/후보 0개 → "이 항목은 이번 주 데이터가 없어요" + 다른 묶음 보기
- 만장일치 후보 없음 → "이번 주 만장일치 후보 없음 — 과반 합의부터 보세요"
- 브랜드 상세 일부 실패(`overview.partial`) → "일부 정보를 불러오지 못했어요" 배너와 받아온 부분만 표시
- 스냅샷이 오래됨(9일 초과) → "지난 에디션 기준일 수 있어요" 배지
- 느린 응답 → 스켈레톤 로딩, 휴대폰 390px 1열·터치 44px 이상

## 출처·라이선스·면책

- 데이터: **출처: GenRank.com** (https://www.genrank.com). GenRank.com 이용약관 제3조에 따른 표기이며, 이 서비스는 GenRank.com의 공식 제품·제휴 서비스가 아닙니다.
- 코드: MIT. 데이터 스냅샷은 위 출처 표기와 함께 서비스 제공 목적으로만 사용합니다.
- 이 화면의 수치는 **AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다.**

## 만든 사람 / 도구

- 제작: 김경호 (@superkkam), GenRank.com 개발·영상 공모전 2027 개발 트랙 출품작 (참가번호 0091)
- AI 도구: AI 코딩 에이전트(Pickle)와 함께 설계·구현·데이터 동기화·검수를 진행했고, 데이터는 GenRank.com API v2로 조회했습니다. 외부 라이브러리·프레임워크 없이 바닐라 HTML/CSS/JS와 Python 표준 라이브러리만 사용했으며, 글꼴만 Pretendard(SIL OFL)를 CDN으로 불러옵니다.
