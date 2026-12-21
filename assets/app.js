// AI 6인 회의록 — 앱 본체 (해시 라우팅 SPA, 빌드 없음)
// #/              첫 화면: 내 리스트 + 장만 묶음 카드
// #/sheet?items=  합의 확인서
// #/brand/<id>?cat=<key>  브랜드 한 장
// #/live          실시간 API 모드 (본인 GenRank API 키 + 로컬 프록시)

import { GRADE_META, consensusOf, rankDelta, sortByConsensus, selfTest } from './consensus.js';
import { liveGet, detectProxy, resetProxyCache, LiveError, PROXY_URL } from './live.js';

const LS = { list: 'g6m:list', snap: 'g6m:snapshot', notes: 'g6m:notes', seen: 'g6m:week' };
const SS_KEY = 'g6m:liveKey';
const STALE_DAYS = 9;
const GRADE_ORDER = ['unanimous', 'majority', 'split', 'minority'];

// 6칸 미니 스트립 라벨 (줄바꿈은 좁은 칸에서 두 줄로 보이게)
const STRIP_LABEL = {
  'openai/gpt-6-luna': 'GPT-6',
  'serpapi/naver-ai-overview': '네이버\n브리핑',
  'anthropic/claude-haiku-5.5': 'Claude',
  'google/gemini-3.5-flash-lite': 'Gemini',
  'serpapi/google-ai-overview': '구글 AI\n개요',
  'serpapi/naver-ai-mode': '네이버\nAI탭',
};
const MODEL_SHORT = {
  'openai/gpt-6-luna': 'GPT-6 Luna',
  'serpapi/naver-ai-overview': '네이버 AI 브리핑',
  'anthropic/claude-haiku-5.5': 'Claude Haiku 5.5',
  'google/gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
  'serpapi/google-ai-overview': '구글 AI 개요',
  'serpapi/naver-ai-mode': '네이버 AI탭',
};

const appEl = document.getElementById('app');
const toastEl = document.getElementById('toast');
const FILTER_LABEL = { all: '전체', unanimous: '★ 만장일치만', majorityPlus: '과반 이상' };

const state = {
  index: null,
  cats: new Map(),   // key -> { status, data, error }
  ents: new Map(),   // id  -> { status, data, error }
  route: { name: 'home', params: {} },
  sheet: null,       // { keys, cats, errors, filter, expanded:Set, prevSnap }
  renderSeq: 0,
  live: { key: '', proxy: null, results: [], sheet: null, busy: false, metaNote: '' },
};

/* ────────────────────────── 유틸 ────────────────────────── */

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function lsGet(k, fallback) {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (_) { return fallback; }
}
function lsSet(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* 저장 불가(사생활 모드 등) */ }
}
function ssGet(k) { try { return sessionStorage.getItem(k) || ''; } catch (_) { return ''; } }
function ssSet(k, v) { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch (_) { /* 무시 */ } }

let toastTimer = null;
function showToast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

const fmtWeek = (ws) => (ws ? `${ws}주` : '주 데이터 없음');
const pct = (w) => `${Math.round((Number(w) || 0) * 100)}%`;

function modelName(modelId, fallback) {
  return MODEL_SHORT[modelId] || fallback || modelId;
}
function stripLabelFor(cat, s) {
  return STRIP_LABEL[s.model_id] || (s.short || s.name || s.model_id);
}

function getList() {
  const raw = lsGet(LS.list, []);
  const valid = new Set((state.index?.categories || []).map(c => c.key));
  return Array.isArray(raw) ? raw.filter(k => valid.has(k)) : [];
}
function setList(keys) {
  const valid = new Set((state.index?.categories || []).map(c => c.key));
  const out = [...new Set(keys)].filter(k => valid.has(k));
  lsSet(LS.list, out);
  return out;
}
function addToList(keys) {
  return setList([...getList(), ...keys]);
}
function toggleList(key) {
  const list = getList();
  if (list.includes(key)) { setList(list.filter(k => k !== key)); return false; }
  setList([...list, key]); return true;
}
function isKnownKey(key) {
  return !!state.index && state.index.categories.some(c => c.key === key);
}

function getNotes() { const n = lsGet(LS.notes, {}); return n && typeof n === 'object' ? n : {}; }
function getNote(id) { return getNotes()[id] || ''; }
function setNote(id, text) {
  const notes = getNotes();
  if (text && text.trim()) notes[id] = text.trim().slice(0, 300);
  else delete notes[id];
  lsSet(LS.notes, notes);
}

/* ────────────────────────── 데이터 로드 ────────────────────────── */

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function ensureIndex() {
  if (state.index) return state.index;
  const idx = await fetchJson('data/index.json');
  state.index = idx;
  const weekEl = document.getElementById('attrib-week');
  if (weekEl) weekEl.textContent = `${fmtWeek(idx.week_start)} · 방법론 v${idx.methodology_version}`;
  return idx;
}

async function ensureCategory(key) {
  const hit = state.cats.get(key);
  if (hit?.status === 'ok') return hit.data;
  if (hit?.status === 'loading') return hit.promise;
  const promise = fetchJson(`data/categories/${encodeURIComponent(key)}.json`)
    .then(data => { state.cats.set(key, { status: 'ok', data }); return data; })
    .catch(err => { state.cats.set(key, { status: 'error', error: err }); throw err; });
  state.cats.set(key, { status: 'loading', promise });
  return promise;
}

async function ensureEntity(id) {
  const hit = state.ents.get(id);
  if (hit?.status === 'ok') return hit.data;
  if (hit?.status === 'missing') return null;
  if (hit?.status === 'error') throw hit.error;
  try {
    const data = await fetchJson(`data/entities/${encodeURIComponent(id)}.json`);
    state.ents.set(id, { status: 'ok', data });
    return data;
  } catch (err) {
    if (err.status === 404) { state.ents.set(id, { status: 'missing' }); return null; }
    state.ents.set(id, { status: 'error', error: err });
    throw err;
  }
}

function isStale(idx) {
  if (!idx?.generated_at) return false;
  const t = Date.parse(idx.generated_at);
  if (!Number.isFinite(t)) return false;
  return (Date.now() - t) > STALE_DAYS * 86400 * 1000;
}

/* ────────────────────────── 공용 조각 ────────────────────────── */

function badgeHtml(consensus, large = false) {
  const meta = GRADE_META[consensus.grade] || GRADE_META.none;
  return `<span class="badge ${meta.cls}${large ? ' lg' : ''}"><span class="sym" aria-hidden="true">${meta.symbol}</span>${esc(meta.label)} <span aria-hidden="true">·</span> ${consensus.surfaces_mentioning}/${consensus.surfaces_total}곳</span>`;
}

function deltaChip(rank, prevRank, delta) {
  const d = delta ?? rankDelta(rank, prevRank);
  if (d === null || d === undefined) return `<span class="delta new">NEW</span>`;
  if (d > 0) return `<span class="delta up" title="지난주 ${prevRank}위 → 이번 주 ${rank}위">▲${d} 상승</span>`;
  if (d < 0) return `<span class="delta down" title="지난주 ${prevRank}위 → 이번 주 ${rank}위">▼${-d} 하락</span>`;
  return `<span class="delta flat" title="지난주 ${prevRank}위 → 이번 주 ${rank}위">– 변동 없음</span>`;
}

function stripHtml(cat, brand) {
  const byId = new Map((brand.cells || []).map(c => [c.model_id, c]));
  const cells = (cat.surfaces || []).map(s => {
    const c = byId.get(s.model_id) || { mentions: 0, trials: 0 };
    const m = Number(c.mentions) || 0;
    const t = Number(c.trials) || 0;
    const ratio = t > 0 ? m / t : 0;
    const alpha = m > 0 ? Math.min(0.86, 0.14 + ratio * 0.95) : 0;
    const strong = ratio > 0.45; // 진한 배경일 때만 흰 글씨(대비 확보)
    const style = m > 0
      ? `style="background:rgba(217,95,53,${alpha.toFixed(2)});border-color:rgba(217,95,53,${Math.min(0.95, alpha + 0.08).toFixed(2)});color:${strong ? '#fff' : 'var(--ink)'}"`
      : '';
    const label = stripLabelFor(cat, s);
    return `<div class="cell ${m > 0 ? 'hot' : 'zero'}" ${style} title="${esc(modelName(s.model_id, s.name))}: ${m}개 답변에서 언급 / 측정 ${t}답변" aria-label="${esc(modelName(s.model_id, s.name))} ${m}회 언급, ${t}답변 중">
      <span class="lab" aria-hidden="true">${esc(label)}</span>
      <span class="n">${m}</span><span class="t">/${t}</span>
    </div>`;
  }).join('');
  return `<div class="strip" role="group" aria-label="AI 6곳 언급 수(언급/측정 답변)">${cells}</div>`;
}

function coMentionsFor(cat, brandId, limit = 3) {
  const names = new Map((cat.graph?.nodes || []).map(n => [n.id, n.name]));
  for (const b of cat.brands || []) if (!names.has(b.id)) names.set(b.id, b.name);
  const edges = (cat.graph?.edges || [])
    .filter(e => e.a === brandId || e.b === brandId)
    .map(e => ({ id: e.a === brandId ? e.b : e.a, answers: e.answers ?? 0 }))
    .filter(e => names.has(e.id))
    .sort((x, y) => y.answers - x.answers);
  return edges.slice(0, limit).map(e => ({ ...e, name: names.get(e.id) }));
}

function citationsLine(cat, limit = 3) {
  const doms = (cat.citations?.domains || []).slice(0, limit);
  return doms.map(d => `${esc(d.domain)}(${d.responses}답변)`).join(' · ');
}

function brandCardHtml(cat, brand, opts = {}) {
  const { linkBrands = true } = opts;
  const c = brand.consensus || consensusOf(brand.cells);
  const meta = GRADE_META[c.grade];
  const note = getNote(brand.id);
  const co = coMentionsFor(cat, brand.id, 3);
  const href = `#/brand/${encodeURIComponent(brand.id)}?cat=${encodeURIComponent(cat.key)}`;
  const nameHtml = linkBrands
    ? `<a class="bc-name" href="${href}">${esc(brand.name)}</a>`
    : `<span class="bc-name">${esc(brand.name)}</span>`;
  const scoreText = brand.score != null ? ` · 점수 ${esc(String(brand.score))}` : '';
  const rankChip = brand.rank != null ? `#${brand.rank}` : '순위 밖';
  return `<article class="card brand-card ${c.grade === 'unanimous' ? 'is-unanimous' : ''}">
    <div class="bc-top">
      <span class="badge ${meta.cls}"><span class="sym" aria-hidden="true">${meta.symbol}</span>${esc(meta.label)}</span>
      <span class="rankchip" title="이번 주 순위">${rankChip}</span>
      ${brand.rank != null ? deltaChip(brand.rank, brand.previous_rank, brand.delta) : ''}
    </div>
    <div class="bc-name-row">${nameHtml}${linkBrands ? '<span class="bc-arrow" aria-hidden="true">자세히 →</span>' : ''}</div>
    <div class="bc-stats">6곳 중 <b>${c.surfaces_mentioning}곳</b> 언급 · 총 ${c.mentions_total}회 / ${c.trials_total}답변${scoreText}</div>
    ${stripHtml(cat, brand)}
    <div class="bc-rows">
      ${co.length ? `<div class="bc-row"><span class="k">함께 꼽힌 경쟁</span>${co.map(x => `${esc(x.name)}(${x.answers}답변)`).join(' · ')}</div>` : ''}
    </div>
    ${note ? `<div class="bc-memo">📝 내 메모: ${esc(note)}</div>` : ''}
  </article>`;
}

function questionBlockHtml(cat) {
  const qrMap = cat.question_results || {};
  const slugs = Object.keys(qrMap);
  if (!slugs.length) return '';
  const items = slugs.map(slug => {
    const qr = qrMap[slug];
    const groups = new Map();
    let none = 0;
    for (const pm of qr.per_model || []) {
      const top = pm.top && pm.top[0];
      if (!top) { none += 1; continue; }
      if (!groups.has(top.name)) groups.set(top.name, []);
      groups.get(top.name).push(pm.model_id);
    }
    const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    const win = sorted.slice(0, 3).map(([name, ids]) => `<b>${esc(name)}</b> ${ids.length}곳`).join(' · ')
      + (none ? ` · 응답 없음 ${none}곳` : '');
    const rows = (qr.per_model || []).map(pm => {
      const top = pm.top && pm.top[0];
      return `<div class="q-model-row"><span class="qm">${esc(modelName(pm.model_id, pm.model_id))}</span><span class="qb ${top ? '' : 'none'}">${top ? esc(top.name) : '브랜드를 꼽지 않음'}</span></div>`;
    }).join('');
    return `<details class="q-item"><summary><div class="q-text">“${esc(qr.text || '')}”</div><div class="q-win">1위로 꼽은 곳: ${win}</div></summary><div class="q-detail">${rows}</div></details>`;
  }).join('');
  return `<details class="qblock"><summary><span>질문별로 1위가 갈렸다 <span class="q-hint">· 질문 ${slugs.length}개 · 눌러서 AI별 1위 보기</span></span></summary><div class="q-list">${items}</div></details>`;
}

function filterBrands(brands, filter) {
  if (filter === 'unanimous') return brands.filter(b => b.consensus.grade === 'unanimous');
  if (filter === 'majorityPlus') return brands.filter(b => b.consensus.grade === 'unanimous' || b.consensus.grade === 'majority');
  return brands;
}

function categorySectionHtml(cat, opts = {}) {
  const { filter = 'all', expanded = false, linkBrands = true, showQuestions = true, windowLabel = '' } = opts;
  const all = sortByConsensus(cat.brands || []).filter(b => (b.consensus || consensusOf(b.cells)).grade !== 'none');
  const unanimous = all.filter(b => b.consensus.grade === 'unanimous');
  const filtered = filterBrands(all, filter);
  const limit = expanded ? filtered.length : Math.min(4, filtered.length);
  const shown = filtered.slice(0, limit);
  const remaining = filtered.length - shown.length;
  const trials = all[0]?.total?.trials ?? 0;
  const cites = citationsLine(cat, 3);
  const win = cat.window ? `${cat.window.from_week}~${cat.window.to_week} 4주` : windowLabel;
  const unanText = unanimous.length
    ? `★ 만장일치 ${unanimous.length}곳`
    : `<span class="cat-unanim none">만장일치 후보 없음</span>`;
  let body = '';
  if (!all.length) {
    body = `<div class="card empty-state"><b>이 항목은 이번 주 후보 데이터가 없어요</b>다른 묶음을 골라 보세요.</div>`;
  } else if (!filtered.length) {
    body = `<div class="card empty-state"><b>이 항목은 이번 주 만장일치 후보가 없어요</b>6곳의 언급이 모두 모인 후보는 없지만, 과반 합의 후보 ${all.filter(b => b.consensus.grade === 'majority').length}곳이 있어요.<br><button class="btn small" data-action="set-filter" data-value="majorityPlus" style="margin-top:8px">과반 합의 보기</button></div>`;
  } else {
    body = shown.map(b => brandCardHtml(cat, b, { linkBrands })).join('');
    if (remaining > 0) {
      body += `<button class="btn more-btn" data-action="expand-cat" data-key="${esc(cat.key)}">${remaining}곳 더 보기 (후보 ${filtered.length}곳)</button>`;
    }
  }
  return `<section class="cat-section" id="cat-${esc(cat.key)}" aria-label="${esc(cat.name_ko)}">
    <div class="cat-head">
      <div>
        <h2>${esc(cat.name_ko)}</h2>
        <div class="cat-meta">${win} · 답변 ${trials}개 · 후보 ${all.length}곳 · 질문 ${cat.questions?.length || 0}개</div>
      </div>
      <span class="cat-unanim ${unanimous.length ? '' : 'none'}">${unanText}</span>
    </div>
    ${cites ? `<div class="bc-row" style="margin-bottom:8px"><span class="k">이 항목이 많이 인용한 출처</span>${cites}</div>` : ''}
    ${body}
    ${showQuestions ? questionBlockHtml(cat) : ''}
  </section>`;
}

/* ────────────────────────── 지난 방문과 비교 ────────────────────────── */

function buildSnapshot(cats) {
  const prev = lsGet(LS.snap, null) || {};
  const items = { ...(prev.items || {}) };
  for (const cat of cats) {
    const brands = {};
    for (const b of cat.brands || []) brands[b.id] = { name: b.name, grade: b.consensus.grade, rank: b.rank };
    items[cat.key] = { name: cat.name_ko, short: cat.short || cat.name_ko, brands };
  }
  return { week: state.index?.week_start, savedAt: new Date().toISOString(), items };
}

function diffSnapshots(prev, cats) {
  const out = [];
  if (!prev?.items) return out;
  for (const cat of cats) {
    const p = prev.items[cat.key];
    if (!p?.brands) continue;
    for (const b of cat.brands || []) {
      const old = p.brands[b.id];
      if (!old) continue;
      const from = old.grade;
      const to = b.consensus.grade;
      if (from === to) continue;
      let kind = 'changed';
      let label = '합의 등급 변화';
      if (to === 'unanimous' && from !== 'unanimous') { kind = 'gained-unanimous'; label = '★ 새로 만장일치'; }
      else if (from === 'unanimous' && to !== 'unanimous') { kind = 'lost-unanimous'; label = '만장일치 깨짐'; }
      out.push({
        key: cat.key, catName: cat.short || cat.name_ko, brandId: b.id, brandName: b.name,
        from, to, kind, label,
      });
    }
  }
  const order = { 'lost-unanimous': 0, 'gained-unanimous': 1, changed: 2 };
  out.sort((a, b) => (order[a.kind] - order[b.kind]) || (GRADE_META[a.to].order - GRADE_META[b.to].order));
  return out;
}

function diffBannerHtml(prev, cats, week) {
  if (!prev?.items || !prev.week) return '';
  const changes = diffSnapshots(prev, cats);
  const weekChanged = prev.week !== week;
  if (changes.length) {
    const shown = changes.slice(0, 5);
    const lines = shown.map(ch => {
      const fromM = GRADE_META[ch.from], toM = GRADE_META[ch.to];
      return `<div>· <b>${ch.label}</b> — ${esc(ch.catName)} · ${esc(ch.brandName)} <span style="color:var(--muted)">(${fromM.label} → ${toM.label})</span></div>`;
    }).join('');
    const more = changes.length > shown.length ? `<div>… 외 ${changes.length - shown.length}건</div>` : '';
    return `<div class="banner new" role="status"><div><b>${weekChanged ? `새 에디션 ${fmtWeek(week)} 반영됨` : '지난번 확인과 달라진 합의'} · 변동 ${changes.length}건</b>${lines}${more}</div></div>`;
  }
  if (weekChanged) {
    return `<div class="banner new" role="status"><b>새 에디션 ${fmtWeek(week)} 반영됨</b> — 지난 확인(${fmtWeek(prev.week)}) 이후 합의 등급이 바뀐 후보는 없어요.</div>`;
  }
  return `<div class="banner info" role="status">지난번 확인(${fmtWeek(prev.week)})과 비교해 달라진 합의가 없어요.</div>`;
}

/* ────────────────────────── 첫 화면 ────────────────────────── */

function bundleStats(bundle) {
  const idxMap = new Map((state.index?.categories || []).map(c => [c.key, c]));
  let u = 0, m = 0, brands = 0, items = 0;
  for (const c of bundle.categories || []) {
    const it = idxMap.get(c.key);
    if (!it) continue;
    items += 1; brands += it.brands || 0;
    u += it.grade_counts?.unanimous || 0;
    m += it.grade_counts?.majority || 0;
  }
  return { u, m, brands, items };
}

function homeHtml() {
  const idx = state.index;
  const list = getList();
  const cats = idx.categories || [];
  const seen = lsGet(LS.seen, null);
  const prevSnap = lsGet(LS.snap, null);
  const totals = { unanimous: 0, majority: 0, split: 0, minority: 0, brands: 0 };
  for (const c of cats) {
    totals.brands += c.brands || 0;
    for (const g of GRADE_ORDER) totals[g] += c.grade_counts?.[g] || 0;
  }
  const listChips = list.map(k => {
    const c = cats.find(x => x.key === k);
    return `<span class="chip">${esc(c?.short || c?.name_ko || k)}<button class="chip-x" type="button" data-action="remove-chip" data-key="${esc(k)}" aria-label="${esc(c?.short || k)} 빼기">×</button></span>`;
  }).join('');
  const pickerChips = cats.map(c => {
    const on = list.includes(c.key);
    return `<button type="button" class="chip ${on ? '' : 'static'}" data-action="toggle-pick" data-key="${esc(c.key)}" aria-pressed="${on}" style="${on ? 'border-color:var(--accent);color:var(--accent-strong)' : 'padding:0 10px;min-height:34px'}">${on ? '✓ ' : '＋ '}${esc(c.short || c.name_ko)}</button>`;
  }).join('');
  const bundles = (idx.bundles || []).map(b => {
    const st = bundleStats(b);
    const pills = (b.categories || []).map(c => `<span class="chip static">${esc(c.short)}</span>`).join('');
    return `<button type="button" class="bundle-card" data-action="open-bundle" data-bundle="${esc(b.id)}">
      <div class="bundle-top"><span class="bundle-emoji" aria-hidden="true">${esc(b.emoji || '🧺')}</span><span class="bundle-title">${esc(b.title)}</span></div>
      <div class="bundle-desc">${esc(b.desc || '')}</div>
      <div class="bundle-pills">${pills}</div>
      <div class="bundle-foot"><span class="bundle-stat">★ 만장일치 ${st.u}곳 · 후보 ${st.brands}곳</span><span class="bundle-go">합의서 보기 →</span></div>
    </button>`;
  }).join('');
  const models = (idx.models || []).map(m => `<div class="model-row"><span><span class="m-name">${esc(m.name)}</span> <span class="m-prov">${esc(m.provider || '')}</span></span><span class="m-w">${pct(m.weight)}</span></div>`).join('');
  const newWeekBanner = (seen && idx.week_start && seen !== idx.week_start)
    ? `<div class="banner new" role="status"><div><b>새 에디션이 확정됐어요 · ${fmtWeek(idx.week_start)}</b> — 지난 방문(${fmtWeek(seen)}) 이후의 합의 변동을 확인해 보세요.</div></div>`
    : '';
  const staleBanner = isStale(idx)
    ? `<div class="banner warn">스냅샷이 ${STALE_DAYS}일 넘게 지난 데이터예요. 지난 에디션 기준일 수 있어요. (동기화: <code>python3 scripts/sync.py</code>)</div>`
    : '';
  return `
    <section class="hero">
      <div class="eyebrow">AI 6인 회의록 · ${fmtWeek(idx.week_start)} · 출처: GenRank.com</div>
      <h1>우리 아기 살림,<br>6곳이 동의한 것만 산다</h1>
      <p class="lead">장바구니를 열기 전에, 6개 AI가 같은 질문에 누구를 꼽았는지 한 장으로 확인하세요. 후보를 <b>★ 만장일치 · ● 과반 합의 · ◐ 의견 갈림 · ○ 소수 의견</b>으로 나눠 보여 드려요.</p>
      <p class="note">AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다. 합의 등급은 GenRank.com의 AI 서비스별 언급 수로 이 서비스가 계산한 값입니다.</p>
    </section>
    ${newWeekBanner}${staleBanner}
    <div id="home-diff"></div>
    ${list.length ? `
    <section class="card list-card" aria-label="내 리스트">
      <div class="list-head"><h3>내 리스트</h3><span class="count">${list.length}개 항목</span></div>
      <div class="chips">${listChips}</div>
      <a class="btn primary block" href="#/sheet?items=${encodeURIComponent(list.join(','))}">합의 확인서 열기 →</a>
    </section>` : ''}
    <div class="section-title"><h2>장만 묶음으로 시작하기</h2><span class="hint">누르면 내 리스트에 담고 합의서로</span></div>
    <div class="bundle-grid">${bundles}</div>
    <details class="picker card" style="margin-top:12px">
      <summary>항목 직접 고르기 <span class="chip static">${list.length}/${cats.length}</span></summary>
      <div class="picker-grid">${pickerChips}</div>
      ${list.length ? `<a class="btn primary block" style="margin-top:10px" href="#/sheet?items=${encodeURIComponent(list.join(','))}">합의 확인서 열기 →</a>` : ''}
    </details>
    <div class="section-title"><h2>이번 주 합의 현황</h2><span class="hint">${cats.length}개 항목 · 후보 ${totals.brands}곳</span></div>
    <section class="card">
      <div class="stats-strip">
        <div class="stat u"><span class="n">${totals.unanimous}</span><span class="l">★ 만장일치</span></div>
        <div class="stat m"><span class="n">${totals.majority}</span><span class="l">● 과반 합의</span></div>
        <div class="stat s"><span class="n">${totals.split}</span><span class="l">◐ 의견 갈림</span></div>
        <div class="stat o"><span class="n">${totals.minority}</span><span class="l">○ 소수 의견</span></div>
      </div>
      <p class="note" style="margin-top:8px;font-size:12px;color:var(--muted)">합의 등급 규칙: 6곳 모두 언급 ★ / 과반(4~5곳) ● / 2~3곳 ◐ / 1곳 ○. 순위·점수·언급 수는 GenRank.com API 값 그대로입니다.</p>
    </section>
    <div class="section-title"><h2>6명의 회의 참석자</h2><span class="hint">GenRank.com 방법론 v${esc(idx.methodology_version)}</span></div>
    <section class="card">
      <p style="font-size:13.5px;color:var(--ink-2)">GenRank.com이 매주 같은 질문을 6곳의 AI에 던지고, 답변에서 브랜드 이름이 나온 횟수를 셉니다. 이 서비스는 그 <b>서비스별 언급 수</b>를 회의 투표처럼 옮겨 적었습니다.</p>
      <div class="model-list">${models}</div>
    </section>`;
}

async function renderHome(token) {
  await ensureIndex();
  if (token !== state.renderSeq) return;
  appEl.innerHTML = homeHtml();
  updateSeenWeek();

  // 지난 방문 대비 변동 미리보기
  const list = getList();
  const prevSnap = lsGet(LS.snap, null);
  const diffEl = document.getElementById('home-diff');
  if (list.length && prevSnap?.items && diffEl) {
    try {
      const cats = await Promise.all(list.map(k => ensureCategory(k).catch(() => null)));
      if (token !== state.renderSeq) return;
      const ok = cats.filter(Boolean);
      const changes = diffSnapshots(prevSnap, ok);
      if (changes.length) {
        const first = changes[0];
        diffEl.innerHTML = `<div class="banner new"><div><b>지난번 확인(${fmtWeek(prevSnap.week)}) 이후 달라진 합의 ${changes.length}건</b> — 예: ${esc(first.catName)} · ${esc(first.brandName)} (${GRADE_META[first.from].label} → ${GRADE_META[first.to].label}). <a href="#/sheet?items=${encodeURIComponent(list.join(','))}">합의서에서 보기 →</a></div></div>`;
      }
    } catch (_) { /* 미리보기 실패는 조용히 무시 */ }
  }
}

function updateSeenWeek() {
  if (state.index?.week_start) lsSet(LS.seen, state.index.week_start);
}

/* ────────────────────────── 합의 확인서 ────────────────────────── */

function sheetBodyHtml() {
  const sh = state.sheet;
  if (!sh) return '';
  const { cats, filter, expanded, prevSnap } = sh;
  const week = state.index?.week_start;
  const totals = { unanimous: 0, majority: 0, split: 0, minority: 0, brands: 0 };
  for (const cat of cats) for (const b of cat.brands || []) {
    const g = b.consensus.grade;
    if (totals[g] !== undefined) totals[g] += 1;
    totals.brands += 1;
  }
  const pills = `<div class="sheet-summary" aria-label="합의 등급 합계">
    <span class="sum-pill g-unanimous">★ 만장일치 ${totals.unanimous}</span>
    <span class="sum-pill g-majority">● 과반 합의 ${totals.majority}</span>
    <span class="sum-pill g-split">◐ 의견 갈림 ${totals.split}</span>
    <span class="sum-pill g-minority">○ 소수 의견 ${totals.minority}</span>
  </div>`;
  const diffBanner = diffBannerHtml(prevSnap, cats, week);
  const errBanner = sh.errors.length ? `<div class="banner error"><div>일부 항목을 불러오지 못했어요: ${sh.errors.map(e => esc(e.key)).join(', ')} <button class="btn small" data-action="retry" style="margin-left:6px">다시 시도</button></div></div>` : '';
  const sections = cats.map(cat => categorySectionHtml(cat, {
    filter, expanded: expanded.has(cat.key), linkBrands: true, showQuestions: true,
  })).join('');
  const empty = !cats.length ? `<div class="error-state"><h2>이번 주 데이터가 없어요</h2><p>이 항목들은 아직 데이터가 없거나 불러오지 못했어요.</p><a class="btn primary" href="#/">다른 묶음 보기</a></div>` : '';
  return `${diffBanner}${errBanner}${pills}${empty}${sections}`;
}

function sheetSummaryText() {
  const sh = state.sheet;
  if (!sh) return '';
  const idx = state.index;
  const lines = [`[AI 6인 회의록 합의 확인서 · ${fmtWeek(idx.week_start)} · 출처: GenRank.com]`];
  for (const cat of sh.cats) {
    const brands = sortByConsensus(cat.brands).filter(b => b.consensus.grade !== 'none');
    lines.push(`■ ${cat.name_ko}`);
    for (const g of GRADE_ORDER) {
      const list = brands.filter(b => b.consensus.grade === g);
      if (!list.length) continue;
      const meta = GRADE_META[g];
      lines.push(` ${meta.symbol} ${meta.label}: ` + list.slice(0, 3).map(b => `${b.name}${b.rank ? `(#${b.rank})` : ''}`).join(', ') + (list.length > 3 ? ` 외 ${list.length - 3}곳` : ''));
    }
  }
  lines.push(`합의 등급은 GenRank.com AI 서비스별 언급 수(matrix)로 계산. AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다. 출처: GenRank.com`);
  return lines.join('\n');
}

async function copySummary() {
  const text = sheetSummaryText();
  try {
    await navigator.clipboard.writeText(text);
    showToast('합의서 요약을 복사했어요');
  } catch (_) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      showToast('합의서 요약을 복사했어요');
    } catch (__) { showToast('복사에 실패했어요'); }
  }
}

function renderSheetShell(keys) {
  const names = keys.map(k => state.index.categories.find(c => c.key === k)?.short || k);
  appEl.innerHTML = `
    <a class="back-link" href="#/">← 내 리스트 편집</a>
    <div class="sheet-head">
      <div class="eyebrow">합의 확인서 · ${fmtWeek(state.index.week_start)} · 출처: GenRank.com</div>
      <h1>AI 6곳, 무엇에 동의했나</h1>
      <p class="sheet-sub">${esc(names.join(' · '))}</p>
    </div>
    <div class="loading-page">
      <div class="sk sk-card"></div><div class="sk sk-card"></div>
      <p class="loading-text">6곳의 답변을 세어 합의를 계산하고 있어요…</p>
    </div>`;
}

async function renderSheet(token, params) {
  await ensureIndex();
  if (token !== state.renderSeq) return;
  const raw = params.items ? String(params.items).split(',') : getList();
  const keys = [...new Set(raw)].filter(isKnownKey);
  if (!keys.length) {
    appEl.innerHTML = `
      <section class="hero">
        <div class="eyebrow">AI 6인 회의록</div>
        <h1>아직 내 리스트가 비어 있어요</h1>
        <p class="lead">첫 화면에서 장만 묶음을 고르거나 항목을 골라 담아 주세요.</p>
      </section>
      <div class="error-state"><h2>합의서를 만들 항목이 없어요</h2><p>묶음 카드 하나를 누르면 5분 안에 합의 확인서가 만들어집니다.</p><a class="btn primary" href="#/">장만 묶음 고르기</a></div>`;
    return;
  }
  renderSheetShell(keys);

  const results = await Promise.all(keys.map(async k => {
    try { return { key: k, ok: true, data: await ensureCategory(k) }; }
    catch (err) { return { key: k, ok: false, error: err }; }
  }));
  if (token !== state.renderSeq) return;

  const okCats = results.filter(r => r.ok).map(r => r.data);
  const errors = results.filter(r => !r.ok).map(r => ({ key: r.key, error: r.error }));
  const prevSnap = lsGet(LS.snap, null);
  state.sheet = { keys, cats: okCats, errors, filter: 'all', expanded: new Set(), prevSnap };

  const week = state.index.week_start;
  const ver = state.index.methodology_version;
  appEl.innerHTML = `
    <a class="back-link" href="#/">← 내 리스트 편집</a>
    <div class="sheet-head">
      <div class="eyebrow">합의 확인서 · ${fmtWeek(week)} · 출처: GenRank.com</div>
      <h1>AI 6곳, 무엇에 동의했나</h1>
      <p class="sheet-sub">측정 주 ${fmtWeek(week)} (${week} 00:00 KST 시작) · 방법론 v${esc(ver)} · 항목 ${okCats.length}개 · 후보 ${okCats.reduce((s, c) => s + (c.brands?.length || 0), 0)}곳</p>
    </div>
    <div class="seg-wrap">
      <div class="seg" role="group" aria-label="합의 등급 필터">
        ${['all', 'unanimous', 'majorityPlus'].map(f => `<button type="button" data-action="set-filter" data-value="${f}" aria-pressed="${f === state.sheet.filter}">${FILTER_LABEL[f]}</button>`).join('')}
      </div>
    </div>
    <div id="sheet-body">${sheetBodyHtml()}</div>
    <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
      <button class="btn small" type="button" data-action="copy-summary">📋 합의서 요약 복사</button>
      <button class="btn small" type="button" data-action="print-sheet">🖨️ 인쇄 / PDF 저장</button>
      <a class="btn small" href="#/">＋ 항목 바꾸기</a>
    </div>
    <p class="note" style="margin-top:12px;font-size:12px;color:var(--muted)">합의 등급(★●◐○)과 정렬은 이 서비스가 GenRank.com <code>matrix</code>의 AI 서비스별 언급 수로 계산한 값이며, GenRank.com의 공식 순위가 아닙니다. 순위·점수·언급 수는 API 응답 값 그대로입니다. AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다.</p>`;

  // 다음 방문 비교용으로 현재 합의를 저장
  lsSet(LS.snap, buildSnapshot(okCats));
  updateSeenWeek();
}

function refreshSheetBody() {
  const el = document.getElementById('sheet-body');
  if (el && state.sheet) el.innerHTML = sheetBodyHtml();
  document.querySelectorAll('.seg button').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.value === state.sheet?.filter));
  });
}

/* ────────────────────────── 브랜드 한 장 ────────────────────────── */

function sparklineSvg(points) {
  const pts = (points || []).filter(p => p.rank != null);
  if (!pts.length) return '';
  const W = 340, H = 104, padX = 22, padTop = 22, padBot = 26;
  const maxRank = Math.max(...pts.map(p => p.rank), 3);
  const xAt = i => padX + (pts.length === 1 ? (W - padX * 2) / 2 : i * (W - padX * 2) / (pts.length - 1));
  const yAt = r => padTop + ((r - 1) / (maxRank - 1)) * (H - padTop - padBot);
  const coords = pts.map((p, i) => [xAt(i), yAt(p.rank)]);
  const line = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const dots = pts.map((p, i) => {
    const [x, y] = coords[i];
    const mmdd = String(p.week_start || '').slice(5).replace('-', '/');
    const showLabel = pts.length <= 6 || i === 0 || i === pts.length - 1 || i % 2 === 0;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.2" fill="var(--accent)" stroke="var(--surface)" stroke-width="1.6"/>
      <text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="var(--ink)">${p.rank}위</text>
      ${showLabel ? `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${mmdd}</text>` : ''}`;
  }).join('');
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="주간 순위 추이. 최근 ${last.week_start} ${last.rank}위">
    <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}
  </svg>`;
}

function brandPageHtml(cat, brand, ov) {
  const c = brand.consensus || consensusOf(brand.cells);
  const meta = GRADE_META[c.grade];
  const db = (cat.brands || []).find(b => b.id === brand.id) || brand;
  const entityType = ov?.type && ov.type !== 'brand' ? ov.type : '';
  const panelIds = new Set((cat.surfaces || []).map(s => s.model_id));
  const hist = (cat.history?.entities || []).find(e => e.id === brand.id);
  const points = hist?.points?.length ? hist.points : (ov?.trend?.[0]?.points || []);
  const historyWeeks = cat.history?.weeks || [];
  const verBreak = new Map(historyWeeks.map(w => [w.week_start, w.methodology_version]));
  const partial = ov?.partial || [];
  const note = getNote(brand.id);
  const website = ov?.website ? (/^https?:\/\//.test(ov.website) ? ov.website : `https://${ov.website}`) : null;

  // 함께 언급 — overview 우선, 없으면 graph edges
  let coRows = '';
  if (ov?.co_mentions?.length) {
    coRows = ov.co_mentions.slice(0, 6).map(cm => {
      const inCat = (cat.brands || []).some(b => b.id === cm.id);
      const inner = `<span class="k">${esc(cm.name)}</span><span class="v">${cm.answers}답변 · ${cm.questions}질문</span>`;
      return inCat
        ? `<a class="kv-row link" href="#/brand/${encodeURIComponent(cm.id)}?cat=${encodeURIComponent(cat.key)}">${inner}</a>`
        : `<div class="kv-row">${inner}</div>`;
    }).join('');
  } else {
    const co = coMentionsFor(cat, brand.id, 6);
    coRows = co.map(x => `<div class="kv-row"><span class="k">${esc(x.name)}</span><span class="v">${x.answers}답변</span></div>`).join('');
  }

  // 인용 출처
  let srcRows = '';
  if (ov?.sources?.length) {
    srcRows = ov.sources.slice(0, 6).map(s => `<div class="kv-row"><span class="k">${esc(s.domain)} <span style="color:var(--muted);font-weight:600;font-size:11px">${esc(s.type || '')}</span></span><span class="v">${s.answers}답변</span></div>`).join('');
  } else {
    srcRows = (cat.citations?.domains || []).slice(0, 6).map(d => `<div class="kv-row"><span class="k">${esc(d.domain)} <span style="color:var(--muted);font-weight:600;font-size:11px">${esc(d.type || '')}</span></span><span class="v">${d.responses}답변</span></div>`).join('');
  }

  // 질문별 언급 (overview.questions, 6개 패널만)
  const qRows = (ov?.questions || []).map(q => {
    const models = (q.models || []).filter(m => panelIds.has(m.model_id));
    const mm = (cat.surfaces || []).map(s => {
      const m = models.find(x => x.model_id === s.model_id) || { trials: 0, mentions: 0 };
      const hit = (m.mentions || 0) > 0;
      return `<span class="mm ${hit ? 'hit' : ''}" title="${esc(modelName(s.model_id, s.name))}: ${m.mentions || 0}/${m.trials || 0}">${m.mentions || 0}/${m.trials || 0}</span>`;
    }).join('');
    const rate = q.inclusion_rate_4w != null ? Math.round(q.inclusion_rate_4w * 100) : null;
    return `<div class="bar-row">
      <div class="bar-top"><span class="bt">${esc(q.text || q.slug)}</span><span class="bv">${rate != null ? `언급률 ${rate}% · 평균 ${q.mean_rank != null ? q.mean_rank + '위' : '-'}` : ''}</span></div>
      <div class="bar"><i style="width:${Math.max(2, Math.min(100, rate ?? 0))}%"></i></div>
      <div class="mini-models" aria-label="질문별 AI 6곳 언급/측정">${mm}</div>
    </div>`;
  }).join('');

  // 다른 카테고리 순위
  const otherCats = (ov?.categories || []).slice(0, 8).map(oc => `<div class="kv-row"><span class="k">${esc(oc.name_ko || oc.key)}</span><span class="v">#${oc.rank} / ${oc.total} · 언급 ${oc.mentions_4w ?? '-'}회</span></div>`).join('');

  const verMap = points.map(p => verBreak.get(p.week_start)).filter(Boolean);
  const uniqVers = [...new Set(verMap)];
  const trendNote = uniqVers.length > 1 ? `기록 기간의 방법론 버전: ${uniqVers.join(' → ')} (주 버전이 바뀐 주는 순위 비교에 주의)` : (uniqVers[0] ? `방법론 v${uniqVers[0]}` : '');

  const backKeys = state.sheet?.keys?.length ? state.sheet.keys : (getList().length ? getList() : [cat.key]);
  return `
    <a class="back-link" href="#/sheet?items=${encodeURIComponent(backKeys.join(','))}">← 합의 확인서로</a>
    <section class="brand-hero">
      <div class="eyebrow">${esc(cat.name_ko)} · 브랜드 한 장</div>
      <h1>${esc(brand.name)}</h1>
      <div class="brand-type">${entityType ? `${esc(entityType)} · ` : ''}${fmtWeek(cat.week_start)} · 출처: GenRank.com</div>
      <div class="brand-consensus">
        ${badgeHtml(c, true)}
        <span class="rankchip">${brand.rank != null ? `#${brand.rank}` : '순위 밖'} / ${cat.brands.length >= 20 ? '20+' : cat.brands.length}</span>
        ${brand.rank != null ? deltaChip(brand.rank, brand.previous_rank, brand.delta) : ''}
        ${brand.score != null ? `<span class="rankchip">점수 ${esc(String(brand.score))}</span>` : ''}
      </div>
      ${ov?.description ? `<p class="brand-desc">${esc(ov.description)}</p>` : ''}
      ${website ? `<a class="site" href="${esc(website)}" target="_blank" rel="noopener noreferrer">공식 사이트 열기 ↗</a>` : ''}
      ${stripHtml(cat, db)}
      <div class="strip-legend">칸 위쪽: AI 서비스 · 큰 숫자: 이 브랜드를 언급한 답변 수 · /작은 숫자: 그 서비스가 답한 전체 답변 수 (4주 ${esc(cat.window?.from_week || '')}~${esc(cat.window?.to_week || '')}). 붉을수록 자주 언급. 전체 ${c.surfaces_mentioning}/${c.surfaces_total}곳 · 총 ${c.mentions_total}회.</div>
    </section>

    ${partial.length ? `<div class="banner warn">일부 정보를 불러오지 못했어요: ${esc(partial.join(', '))} — 받아온 정보만 보여 드려요.</div>` : ''}
    ${!ov ? `<div class="banner info">이 후보의 상세 카드(설명·질문별 언급·다른 카테고리)는 항목별 상위 8곳만 미리 담아 두었어요. 아래에는 이 항목 데이터로 확인할 수 있는 합의 등급·추이·동반 언급·출처를 보여 드려요.</div>` : ''}

    <div class="section-title"><h2>주간 순위 추이</h2><span class="hint">위가 높은 순위</span></div>
    <section class="card">
      <div class="spark-wrap">${points.length ? sparklineSvg(points) : '<div class="empty-state">추이 데이터가 없어요</div>'}</div>
      ${trendNote ? `<div class="trend-note">${esc(trendNote)}</div>` : ''}
    </section>

    ${qRows ? `<div class="section-title"><h2>질문별로 이 후보는</h2><span class="hint">언급률과 AI 6곳의 언급/답변</span></div><section class="card">${qRows}</section>` : ''}

    <div class="section-title"><h2>함께 꼽힌 경쟁 브랜드</h2><span class="hint">같은 답변에 함께 나온 곳</span></div>
    <section class="card">${coRows || '<div class="empty-state">함께 언급된 브랜드가 없어요</div>'}</section>

    <div class="section-title"><h2>이 후보를 꼽은 답변이 인용한 출처</h2><span class="hint">도메인</span></div>
    <section class="card">${srcRows || '<div class="empty-state">인용 출처가 없어요</div>'}</section>

    ${otherCats ? `<div class="section-title"><h2>다른 항목에서의 순위</h2><span class="hint">GenRank.com 4주 언급 기준</span></div><section class="card"><div class="kv-list">${otherCats}</div></section>` : ''}

    <div class="section-title"><h2>내 메모</h2><span class="hint">이 브라우저에만 저장</span></div>
    <section class="card memo-box">
      <label for="memo-input">이 후보에 대한 나의 결정 메모</label>
      <textarea id="memo-input" maxlength="300" placeholder="예: 이 후보를 만장일치 1순위로 유지 · 주말에 결제">${esc(note)}</textarea>
      <div class="memo-actions">
        <button class="btn small primary" type="button" data-action="memo-save" data-id="${esc(brand.id)}">메모 저장</button>
        <span class="memo-saved" id="memo-saved">${note ? '저장됨 ✓' : ''}</span>
      </div>
    </section>
    <p class="note" style="margin-top:12px;font-size:12px;color:var(--muted)">합의 등급과 정렬은 이 서비스가 계산한 값이며 GenRank.com의 공식 순위가 아닙니다. AI 답변 빈도 기반 순위이며 판매량·품질 순위가 아닙니다. 출처: GenRank.com</p>`;
}

async function renderBrand(token, id, params) {
  await ensureIndex();
  if (token !== state.renderSeq) return;
  const catKey = params.cat;
  if (!catKey || !isKnownKey(catKey)) {
    appEl.innerHTML = `<div class="error-state"><h2>항목 정보를 찾지 못했어요</h2><p>합의 확인서에서 후보를 눌러 다시 열어 주세요.</p><a class="btn primary" href="#/">첫 화면으로</a></div>`;
    return;
  }
  appEl.innerHTML = `<div class="loading-page"><div class="sk sk-title"></div><div class="sk sk-card"></div><p class="loading-text">브랜드 한 장을 준비하고 있어요…</p></div>`;
  let cat;
  try { cat = await ensureCategory(catKey); }
  catch (err) {
    if (token !== state.renderSeq) return;
    appEl.innerHTML = `<div class="error-state"><h2>항목 데이터를 불러오지 못했어요</h2><p>${esc(err.message)}</p><button class="btn primary" data-action="retry">다시 시도</button></div>`;
    return;
  }
  if (token !== state.renderSeq) return;
  const brand = (cat.brands || []).find(b => b.id === id);
  if (!brand) {
    appEl.innerHTML = `<div class="error-state"><h2>이 항목에서 후보를 찾지 못했어요</h2><p>합의서의 후보 카드를 눌러 다시 열어 주세요.</p><a class="btn primary" href="#/sheet?items=${encodeURIComponent(catKey)}">합의서로 돌아가기</a></div>`;
    return;
  }
  let ov = null;
  try { ov = await ensureEntity(id); } catch (_) { ov = null; }
  if (token !== state.renderSeq) return;
  // 같은 브랜드가 이미 상세 파일을 다른 카테고리 기준으로 담고 있어도 화면은 이 항목 기준으로 그림
  appEl.innerHTML = brandPageHtml(cat, brand, ov);
}

/* ────────────────────────── 실시간 API 모드 ────────────────────────── */

function liveErrorMessage(err) {
  if (!(err instanceof LiveError)) return `요청에 실패했어요: ${err.message || err}`;
  switch (err.code) {
    case 'BLOCKED_BY_CORS':
    case 'PROXY_DOWN':
      return err.message;
    case 'UNAUTHORIZED':
      return 'API 키가 올바르지 않아요(401). https://www.genrank.com/api-key 에서 발급한 grk_… 키인지 확인해 주세요.';
    case 'RATE_LIMITED':
      return `분당 요청 한도를 넘었어요. ${err.retryAfter ? `${err.retryAfter}초 뒤에` : '잠시 뒤에'} 다시 시도해 주세요.`;
    case 'QUOTA_EXCEEDED':
      return `오늘 또는 이번 달 요청 한도를 다 썼어요. ${err.retryAfter ? `${Math.ceil(err.retryAfter / 60)}분 뒤(자정 KST)` : '다음 날'} 다시 시도해 주세요.`;
    case 'NOT_FOUND':
    case 'WEEK_NOT_MEASURED':
      return '이 항목·질문은 해당 주 데이터가 없어요(404).';
    case 'UNAVAILABLE':
      return `GenRank.com 서버가 잠시 응답하지 않아요(503). ${err.retryAfter ? `${err.retryAfter}초 뒤에` : '잠시 뒤에'} 다시 시도해 주세요.`;
    case 'VALIDATION_ERROR':
      return `요청 형식이 올바르지 않아요: ${err.message}`;
    default:
      return `요청에 실패했어요 (${err.status || '?'} ${err.code || ''}): ${err.message || ''}`;
  }
}

function normalizeLiveCategory(key, raw) {
  const { rankings, matrix, history, graph, citations, questions } = raw;
  const shortMap = new Map((state.index?.categories || []).map(c => [c.key, c.short]));
  const surfaces = (matrix.surfaces || []).map(s => ({
    model_id: s.model_id, name: s.name || s.model_id,
    short: STRIP_LABEL[s.model_id] ? s.model_id : (s.name || s.model_id),
    role: s.role, weight: s.weight,
  }));
  const matrixById = new Map((matrix.rows || []).map(r => [r.id, r]));
  const wk = rankings.meta?.week_start || rankings.week_start;
  const brands = [];
  const seen = new Set();
  for (const rk of rankings.rankings || []) {
    const row = matrixById.get(rk.id);
    if (!row) continue;
    const cells = (row.cells || []).map(c => ({ model_id: c.model_id, trials: c.trials, mentions: c.mentions }));
    brands.push({
      id: rk.id, slug: rk.slug, name: rk.name,
      rank: rk.rank, score: rk.score, previous_rank: rk.previous_rank,
      delta: rankDelta(rk.rank, rk.previous_rank),
      consensus: consensusOf(cells), cells,
      total: row.total || { trials: cells.reduce((s, c) => s + (c.trials || 0), 0), mentions: cells.reduce((s, c) => s + (c.mentions || 0), 0) },
    });
    seen.add(rk.id);
  }
  for (const row of matrix.rows || []) {
    if (seen.has(row.id)) continue;
    const cells = (row.cells || []).map(c => ({ model_id: c.model_id, trials: c.trials, mentions: c.mentions }));
    brands.push({
      id: row.id, slug: row.slug, name: row.name,
      rank: row.rank ?? null, score: null, previous_rank: null, delta: null,
      consensus: consensusOf(cells), cells, total: row.total || { trials: 0, mentions: 0 },
    });
  }
  const hPoints = new Map();
  for (const p of history.points || []) {
    if (!hPoints.has(p.entity_id)) hPoints.set(p.entity_id, []);
    hPoints.get(p.entity_id).push({ week_start: p.week_start, rank: p.rank, score: p.score });
  }
  return {
    key,
    name_ko: rankings.category?.name_ko || key,
    short: shortMap.get(key) || rankings.category?.name_ko || key,
    week_start: wk,
    previous_week: rankings.previous_week,
    methodology_version: rankings.meta?.methodology_version || matrix.meta?.methodology_version,
    fetched_at: new Date().toISOString(),
    window: matrix.window || null,
    surfaces,
    brands,
    history: {
      weeks: history.weeks || [],
      entities: (history.entities || []).map(e => ({ id: e.id, slug: e.slug, name: e.name, current_rank: e.current_rank, points: (hPoints.get(e.id) || []).sort((a, b) => (a.week_start < b.week_start ? -1 : 1)) })),
    },
    graph: {
      nodes: graph.nodes || [],
      edges: graph.edges || [],
      source_domains: graph.sources?.domains || [],
    },
    citations: {
      week_start: citations.week_start,
      types: citations.types || [],
      domains: citations.domains || [],
    },
    questions: questions.questions || [],
    question_results: {},
  };
}

function liveHtml() {
  const lv = state.live;
  const statusHtml = lv.proxy === true
    ? `<span class="live-status ok">● 로컬 프록시 연결됨 (${esc(PROXY_URL)})</span>`
    : lv.proxy === false
      ? `<span class="live-status bad">○ 로컬 프록시 꺼짐</span>`
      : `<span class="live-status">프록시 확인 중…</span>`;
  const results = (lv.results || []).map(c => `
    <button type="button" class="live-result" data-action="live-pick" data-key="${esc(c.key)}">
      <span><span class="lr-name">${esc(c.name_ko || c.key)}</span><br><span class="lr-meta">${esc(c.key)} · 후보 ${c.brands ?? '-'}곳 · 질문 ${c.questions ?? '-'}개</span></span>
      <span class="lr-go">합의서 보기 →</span>
    </button>`).join('');
  const sheetHtml = lv.sheet
    ? `<div class="section-title"><h2>${esc(lv.sheet.cat.name_ko)}</h2><span class="hint">실시간 조회 결과 · 캐시 아님</span></div>
       <p class="sheet-sub" style="margin-bottom:8px">${fmtWeek(lv.sheet.cat.week_start)} · 방법론 v${esc(lv.sheet.cat.methodology_version || '')} · 출처: GenRank.com ${lv.metaNote ? esc(lv.metaNote) : ''}</p>
       ${categorySectionHtml(lv.sheet.cat, { filter: 'all', expanded: true, linkBrands: false, showQuestions: false })}`
    : '';
  return `
    <a class="back-link" href="#/">← 첫 화면</a>
    <section class="hero">
      <div class="eyebrow">실시간 API 모드 (선택)</div>
      <h1>내 GenRank API 키로<br>다른 항목도 조회해 보기</h1>
      <p class="lead">기본 화면은 스냅샷이라 키 없이 바로 동작해요. 여기서는 <b>본인의 GenRank.com API 키</b>로 스냅샷에 없는 항목을 실시간으로 불러와 같은 합의서로 보여 드려요.</p>
      <p class="note">키는 이 탭의 sessionStorage에만 보관되고, 아래 로컬 프록시(<code>${esc(PROXY_URL)}</code>)를 통해서만 GenRank.com으로 전달됩니다. 서버·저장소에 저장하지 않아요.</p>
    </section>
    <div class="banner info" style="align-items:center;justify-content:space-between;flex-wrap:wrap">
      <span id="live-proxy-status">${statusHtml}</span>
      <button class="btn small" type="button" data-action="live-check-proxy">프록시 다시 확인</button>
    </div>
    <div id="live-proxy-help">${lv.proxy === false ? `
      <div class="banner warn"><div><b>GenRank API는 CORS 헤더를 보내지 않아 브라우저가 직접 부를 수 없어요.</b> 저장소의 작은 로컬 프록시를 켜 주세요(표준 라이브러리만 사용, 키는 프록시에 저장하지 않음):<code class="cmd" style="margin-top:6px">python3 scripts/live_proxy.py</code></div></div>` : ''}</div>
    <section class="card">
      <div class="live-form">
        <div class="field">
          <label for="live-key">① 내 GenRank API 키</label>
          <input id="live-key" type="password" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="grk_…" value="${esc(lv.key)}">
          <p class="help">발급: <a href="https://www.genrank.com/api-key" target="_blank" rel="noopener noreferrer">genrank.com/api-key</a> (무료, 로그인 후 발급). 키는 이 탭에만 유지되며 탭을 닫으면 사라집니다.</p>
        </div>
        <div class="field">
          <label for="live-q">② 카테고리 검색</label>
          <input id="live-q" type="search" autocomplete="off" placeholder="예: 캠핑용품, 커피, 반려동물 사료">
          <p class="help">GenRank.com API v2 <code>/categories?q=…</code> 로 검색합니다. 검색어는 2자 이상.</p>
        </div>
        <button class="btn primary" type="button" data-action="live-search" id="live-search-btn">카테고리 검색</button>
      </div>
      <div id="live-error"></div>
      <div class="live-result-list" id="live-results">${results}</div>
    </section>
    <div id="live-sheet">${sheetHtml}</div>`;
}

async function renderLive(token) {
  await ensureIndex();
  if (token !== state.renderSeq) return;
  state.live.key = ssGet(SS_KEY);
  appEl.innerHTML = liveHtml();
  const ok = await detectProxy(false);
  if (token !== state.renderSeq) return;
  state.live.proxy = ok;
  const st = document.getElementById('live-proxy-status');
  const help = document.getElementById('live-proxy-help');
  if (st) st.innerHTML = ok ? `<span class="live-status ok">● 로컬 프록시 연결됨 (${esc(PROXY_URL)})</span>` : `<span class="live-status bad">○ 로컬 프록시 꺼짐</span>`;
  if (help) help.innerHTML = ok ? '' : `<div class="banner warn"><div><b>GenRank API는 CORS 헤더를 보내지 않아 브라우저가 직접 부를 수 없어요.</b> 저장소의 작은 로컬 프록시를 켜 주세요(표준 라이브러리만 사용, 키는 프록시에 저장하지 않음):<code class="cmd" style="margin-top:6px">python3 scripts/live_proxy.py</code></div></div>`;
}

function liveSetError(html) {
  const el = document.getElementById('live-error');
  if (el) el.innerHTML = html ? `<div class="banner error"><div>${html}</div></div>` : '';
}

async function liveSearch() {
  const qEl = document.getElementById('live-q');
  const q = (qEl?.value || '').trim();
  if (q.length < 2) { liveSetError('검색어를 2자 이상 입력해 주세요.'); return; }
  if (!state.live.key) { liveSetError('먼저 ①에 내 GenRank API 키를 입력해 주세요.'); return; }
  const btn = document.getElementById('live-search-btn');
  if (btn) { btn.disabled = true; btn.textContent = '검색 중…'; }
  liveSetError('');
  try {
    const res = await liveGet(`/categories?language=ko&q=${encodeURIComponent(q)}&limit=20`, state.live.key);
    state.live.results = res.body.categories || [];
    const box = document.getElementById('live-results');
    if (box) {
      box.innerHTML = state.live.results.length
        ? state.live.results.map(c => `<button type="button" class="live-result" data-action="live-pick" data-key="${esc(c.key)}"><span><span class="lr-name">${esc(c.name_ko || c.key)}</span><br><span class="lr-meta">${esc(c.key)} · 후보 ${c.brands ?? '-'}곳 · 질문 ${c.questions ?? '-'}개</span></span><span class="lr-go">합의서 보기 →</span></button>`).join('')
        : `<div class="empty-state"><b>검색 결과가 없어요</b>다른 단어로 검색해 보세요. (예: 캠핑, 커피, 세제)</div>`;
    }
    if (!state.live.results.length) liveSetError('');
  } catch (err) {
    liveSetError(esc(liveErrorMessage(err)));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '카테고리 검색'; }
  }
}

async function livePick(key) {
  if (!state.live.key) { liveSetError('먼저 ①에 내 GenRank API 키를 입력해 주세요.'); return; }
  const sheetEl = document.getElementById('live-sheet');
  if (sheetEl) sheetEl.innerHTML = `<div class="loading-page"><div class="sk sk-card"></div><p class="loading-text">${esc(key)} 를 실시간으로 불러오고 있어요…</p></div>`;
  liveSetError('');
  const enc = encodeURIComponent(key);
  try {
    const [rankings, matrix, history, graph, citations, questions] = await Promise.all([
      liveGet(`/categories/${enc}/rankings?language=ko&limit=20`, state.live.key),
      liveGet(`/categories/${enc}/matrix?language=ko&limit=20`, state.live.key),
      liveGet(`/categories/${enc}/history?language=ko&weeks=8&top=10`, state.live.key),
      liveGet(`/categories/${enc}/graph?language=ko&nodes=30&min_answers=2&domains=8`, state.live.key),
      liveGet(`/categories/${enc}/citations?language=ko&limit=12&urls=2`, state.live.key),
      liveGet(`/categories/${enc}/questions?language=ko&limit=12`, state.live.key),
    ]);
    const cat = normalizeLiveCategory(key, {
      rankings: rankings.body, matrix: matrix.body, history: history.body,
      graph: graph.body, citations: citations.body, questions: questions.body,
    });
    const q = rankings.meta.quotaRemaining;
    const note = q != null ? `· 오늘 남은 요청 ${q}회` : '';
    state.live.sheet = { cat };
    state.live.metaNote = note;
    const target = document.getElementById('live-sheet');
    if (target) {
      target.innerHTML = `<div class="section-title"><h2>${esc(cat.name_ko)}</h2><span class="hint">실시간 조회 결과 · 캐시 아님</span></div>
        <p class="sheet-sub" style="margin-bottom:8px">${fmtWeek(cat.week_start)} · 방법론 v${esc(cat.methodology_version || '')} · 출처: GenRank.com ${note ? esc(note) : ''}</p>
        <div class="banner info">질문별 1위·브랜드 한 장은 스냅샷 모드(16개 항목)에서 볼 수 있어요. 여기서는 실시간으로 받아온 순위·matrix·동반 언급·인용 출처로 합의서를 만들었어요.</div>
        ${categorySectionHtml(cat, { filter: 'all', expanded: true, linkBrands: false, showQuestions: false })}`;
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (err) {
    if (sheetEl) sheetEl.innerHTML = '';
    liveSetError(esc(liveErrorMessage(err)));
  }
}

/* ────────────────────────── 클릭·입력 처리 ────────────────────────── */

async function onClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const act = el.dataset.action;
  if (act === 'open-bundle') {
    const b = (state.index?.bundles || []).find(x => x.id === el.dataset.bundle);
    if (!b) return;
    const keys = (b.categories || []).map(c => c.key);
    addToList(keys);
    showToast(`${b.title} ${keys.length}개 항목을 내 리스트에 담았어요`);
    location.hash = `#/sheet?items=${encodeURIComponent(keys.join(','))}`;
  } else if (act === 'toggle-pick') {
    const on = toggleList(el.dataset.key);
    showToast(on ? '내 리스트에 담았어요' : '내 리스트에서 뺐어요');
    const y = window.scrollY;
    await renderHome(++state.renderSeq);
    window.scrollTo(0, y);
  } else if (act === 'remove-chip') {
    toggleList(el.dataset.key);
    const y = window.scrollY;
    await renderHome(++state.renderSeq);
    window.scrollTo(0, y);
  } else if (act === 'set-filter') {
    if (!state.sheet) return;
    state.sheet.filter = el.dataset.value;
    refreshSheetBody();
  } else if (act === 'expand-cat') {
    if (!state.sheet) return;
    state.sheet.expanded.add(el.dataset.key);
    refreshSheetBody();
  } else if (act === 'retry') {
    handleRoute(true);
  } else if (act === 'copy-summary') {
    copySummary();
  } else if (act === 'print-sheet') {
    window.print();
  } else if (act === 'memo-save') {
    const ta = document.getElementById('memo-input');
    setNote(el.dataset.id, ta?.value || '');
    const ind = document.getElementById('memo-saved');
    if (ind) ind.textContent = '저장됨 ✓';
    showToast('메모를 저장했어요 (이 브라우저에만)');
  } else if (act === 'live-check-proxy') {
    resetProxyCache();
    const ok = await detectProxy(true);
    state.live.proxy = ok;
    const st = document.getElementById('live-proxy-status');
    const help = document.getElementById('live-proxy-help');
    if (st) st.innerHTML = ok ? `<span class="live-status ok">● 로컬 프록시 연결됨 (${esc(PROXY_URL)})</span>` : `<span class="live-status bad">○ 로컬 프록시 꺼짐</span>`;
    if (help) help.innerHTML = ok ? '' : `<div class="banner warn"><div><b>GenRank API는 CORS 헤더를 보내지 않아 브라우저가 직접 부를 수 없어요.</b> 저장소의 작은 로컬 프록시를 켜 주세요(표준 라이브러리만 사용, 키는 프록시에 저장하지 않음):<code class="cmd" style="margin-top:6px">python3 scripts/live_proxy.py</code></div></div>`;
    showToast(ok ? '로컬 프록시에 연결됐어요' : '프록시가 아직 꺼져 있어요');
  } else if (act === 'live-search') {
    liveSearch();
  } else if (act === 'live-pick') {
    livePick(el.dataset.key);
  }
}

async function onInput(e) {
  const t = e.target;
  if (t.id === 'live-key') {
    state.live.key = t.value.trim();
    ssSet(SS_KEY, state.live.key);
  }
}

async function onKeydown(e) {
  if (e.key !== 'Enter') return;
  const t = e.target;
  if (t.id === 'live-q') { e.preventDefault(); liveSearch(); }
  if (t.id === 'live-key') { e.preventDefault(); document.getElementById('live-q')?.focus(); }
}

/* ────────────────────────── 라우터 ────────────────────────── */

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean);
  const params = Object.fromEntries(new URLSearchParams(queryPart || ''));
  if (segs[0] === 'sheet') return { name: 'sheet', params };
  if (segs[0] === 'brand' && segs[1]) return { name: 'brand', id: decodeURIComponent(segs[1]), params };
  if (segs[0] === 'live') return { name: 'live', params };
  return { name: 'home', params };
}

function updateNav(route) {
  document.querySelectorAll('.nav a').forEach(a => {
    const active = (a.dataset.nav === 'live' && route.name === 'live') || (a.dataset.nav === 'home' && route.name !== 'live');
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

let booted = false;
async function handleRoute(fromRetry = false) {
  const token = ++state.renderSeq;
  const route = parseHash();
  state.route = route;
  updateNav(route);
  if (!fromRetry) window.scrollTo(0, 0);
  try {
    await ensureIndex();
    if (token !== state.renderSeq) return;
    if (route.name === 'sheet') await renderSheet(token, route.params);
    else if (route.name === 'brand') await renderBrand(token, route.id, route.params);
    else if (route.name === 'live') await renderLive(token);
    else await renderHome(token);
  } catch (err) {
    if (token !== state.renderSeq) return;
    console.error(err);
    appEl.innerHTML = `<div class="error-state">
      <h2>화면을 불러오지 못했어요</h2>
      <p>${esc(err?.message || '알 수 없는 오류')} — 잠시 뒤 다시 시도해 주세요.</p>
      <button class="btn primary" type="button" data-action="retry">다시 시도</button>
      <a class="btn" href="#/" style="margin-left:6px">첫 화면으로</a>
    </div>`;
  }
}

function boot() {
  if (booted) return;
  booted = true;
  appEl.addEventListener('click', onClick);
  appEl.addEventListener('input', onInput);
  appEl.addEventListener('keydown', onKeydown);
  window.addEventListener('hashchange', () => handleRoute(false));
  handleRoute(false);
}

// 검수·디버그용
window.__g6m = {
  state,
  selfTest,
  version: '1.0.0',
};

boot();
