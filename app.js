/* ─────────────────────────────────────────────────────────────
   스위치온 다이어트 · 앱 로직
   localStorage + JSON 백업. 서버 없음, 광고 없음.
   ───────────────────────────────────────────────────────────── */
'use strict';

/* ══ 날짜 도우미 ═════════════════════════════════════════════ */
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const parseYmd = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y || 1970, (m || 1) - 1, d || 1); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const todayYmd = () => ymd(new Date());
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const fmtShort = s => { const d = parseYmd(s); return (d.getMonth() + 1) + '/' + d.getDate(); };
const fmtLong = s => { const d = parseYmd(s); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + DOW[d.getDay()] + ')'; };
const fmtFull = s => { const d = parseYmd(s); return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + DOW[d.getDay()] + ')'; };
const nowHM = () => { const d = new Date(); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
const nf = n => Number(n || 0).toLocaleString('ko-KR');
const diffDays = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ══ 상태 ═══════════════════════════════════════════════════ */
const STORE_KEY = 'switchon-diet-v1';
const APP_VERSION = '1.0.0';

function defaultState() {
  return {
    v: 1,
    startDate: todayYmd(),
    startWeight: null,
    targetWeight: null,
    waterGoal: 2000,
    maintainDays: 14,
    ops: [],
    logs: {},
    foods: {},
    exCustom: [],
    cycle: { on: false, last: '', len: 28, days: 5 },
    reminder: { on: false, every: 60, from: 9, to: 21, lastAt: 0 },
    createdAt: Date.now()
  };
}

let state = defaultState();

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      state = Object.assign(defaultState(), raw);
      state.cycle = Object.assign({ on: false, last: '', len: 28, days: 5 }, raw.cycle || {});
      state.reminder = Object.assign({ on: false, every: 60, from: 9, to: 21, lastAt: 0 }, raw.reminder || {});
      state.ops = Array.isArray(raw.ops) ? raw.ops : [];
      state.logs = raw.logs && typeof raw.logs === 'object' ? raw.logs : {};
      state.foods = raw.foods && typeof raw.foods === 'object' ? raw.foods : {};
      state.exCustom = Array.isArray(raw.exCustom) ? raw.exCustom : [];
    }
  } catch (e) { console.warn('load failed', e); }
  if (!state.startDate) state.startDate = todayYmd();
}

let quotaWarned = false;
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); return; } catch (e) { /* 용량 초과 */ }
  const slim = JSON.parse(JSON.stringify(state));
  Object.keys(slim.logs || {}).forEach(d => {
    const l = slim.logs[d];
    if (l && l.meals) Object.keys(l.meals).forEach(k => { if (l.meals[k]) delete l.meals[k].photo; });
  });
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(slim));
    if (!quotaWarned) { quotaWarned = true; toast('사진 용량이 커서 이번 사진은 기기에 저장하지 못했어요. 설정 → 데이터 백업으로 보관해 주세요.'); }
  } catch (e2) {
    if (!quotaWarned) { quotaWarned = true; toast('저장 공간이 부족해요. 설정에서 백업한 뒤 오래된 기록을 정리해 주세요.'); }
  }
}

/* ══ 일정 엔진 ══════════════════════════════════════════════ */
function defaultFast(week, dow) {
  /* 공식 표 기준 — 2주차 3일차(10일차), 3주차 2·6일차(16·20일차), 4주차 2·4·6일차(23·25·27일차) */
  if (week === 2) return dow === 3;
  if (week === 3) return dow === 2 || dow === 6;
  if (week === 4) return dow === 2 || dow === 4 || dow === 6;
  return false;
}

function buildSchedule() {
  const s = state.startDate;
  const list = [];
  for (let i = 0; i < 28; i++) {
    const week = Math.floor(i / 7) + 1;
    const dow = (i % 7) + 1;
    list.push({ date: addDays(s, i), kind: 'diet', week, dow, fast: defaultFast(week, dow) });
  }
  for (let j = 0; j < (state.maintainDays || 0); j++) {
    list.push({ date: addDays(s, 28 + j), kind: 'maintain', week: 0, dow: 0, fast: false });
  }
  (state.ops || []).forEach(op => applyOp(list, op));
  return list;
}

function idxOfDate(list, date) { return list.findIndex(e => e.date === date); }
function reindex(list) { list.forEach((e, i) => { e.date = addDays(state.startDate, i); }); }

function applyOp(list, op) {
  if (!op || !op.t) return;
  if (op.t === 'swap') {
    const a = idxOfDate(list, op.a), b = idxOfDate(list, op.b);
    if (a < 0 || b < 0 || a === b) return;
    const A = list[a], B = list[b];
    ['kind', 'week', 'dow', 'fast', 'added'].forEach(k => { const t = A[k]; A[k] = B[k]; B[k] = t; });
    return;
  }
  if (op.t === 'insert') {
    const i = idxOfDate(list, op.after);
    if (i < 0) return;
    const base = list[i];
    for (let k = 0; k < (op.n || 1); k++) {
      list.splice(i + 1 + k, 0, { kind: base.kind, week: base.week, dow: base.dow, fast: base.fast, added: true });
    }
    reindex(list);
    return;
  }
  if (op.t === 'delete') {
    const i = idxOfDate(list, op.date);
    if (i < 0) return;
    list.splice(i, op.n || 1);
    reindex(list);
    return;
  }
  if (op.t === 'fast') {
    const i = idxOfDate(list, op.date);
    if (i < 0) return;
    list[i].fast = !!op.on;
    return;
  }
  if (op.t === 'week') {
    const i = idxOfDate(list, op.date);
    if (i < 0) return;
    const e = list[i];
    if (op.week === 0) { e.kind = 'maintain'; e.week = 0; e.dow = 0; e.fast = false; }
    else { e.kind = 'diet'; e.week = op.week; if (!e.dow) e.dow = 1; }
    return;
  }
  if (op.t === 'maintain') {
    for (let k = 0; k < (op.n || 7); k++) list.push({ kind: 'maintain', week: 0, dow: 0, fast: false });
    reindex(list);
  }
}

let _sch = null;
function sch() { if (!_sch) _sch = buildSchedule(); return _sch; }
function range() {
  const l = sch();
  return [l[0] ? l[0].date : state.startDate, l.length ? l[l.length - 1].date : state.startDate];
}
function entryAt(date) { return sch().find(e => e.date === date) || null; }
function weekMetaOf(e) { return WEEK_META[e && e.kind === 'maintain' ? 0 : (e ? e.week : 1)] || WEEK_META[1]; }

function weekLabel(e) {
  if (!e) return '';
  if (e.kind === 'maintain') {
    const ms = sch().filter(x => x.kind === 'maintain');
    const i = ms.findIndex(x => x.date === e.date);
    return '유지기 ' + (i + 1) + '일차';
  }
  return e.week + '주차 ' + e.dow + '일차';
}

function dietDayNo(date) {
  const ds = sch().filter(x => x.kind === 'diet');
  const i = ds.findIndex(x => x.date === date);
  return i >= 0 ? i + 1 : null;
}

/* ══ 기록 도우미 ════════════════════════════════════════════ */
function logAt(date, create) {
  let l = state.logs[date];
  if (!l && create) { l = state.logs[date] = {}; }
  return l || {};
}
function mealSt(date, slot) {
  const l = logAt(date);
  return (l.meals && l.meals[slot]) || {};
}
function hasRecord(date) {
  const l = state.logs[date];
  if (!l) return false;
  if (typeof l.weight === 'number' || (l.water || 0) > 0 || (l.memo || '').trim()) return true;
  if (l.ex && Object.keys(l.ex).length) return true;
  if (l.exMin) return true;
  if (l.custom) { for (const k in l.custom) if ((l.custom[k] || []).length) return true; }
  if (l.meals) {
    for (const k in l.meals) {
      const m = l.meals[k];
      if (!m) continue;
      if (m.photo) return true;
      if (m.done && Object.keys(m.done).length) return true;
    }
  }
  return false;
}
function weightSeries() {
  return Object.keys(state.logs)
    .filter(d => state.logs[d] && typeof state.logs[d].weight === 'number' && state.logs[d].weight > 0)
    .sort()
    .map(d => ({ date: d, w: state.logs[d].weight }));
}
function latestWeight() {
  const s = weightSeries();
  return s.length ? s[s.length - 1].w : null;
}
function firstPhoto(date) {
  const l = state.logs[date];
  if (!l || !l.meals) return '';
  for (const k in l.meals) if (l.meals[k] && l.meals[k].photo) return l.meals[k].photo;
  return '';
}
function dayProgress(date) {
  const e = entryAt(date);
  if (!e) return null;
  const plan = planFor(e);
  const l = logAt(date);
  let total = 0, ok = 0;
  SLOTS.forEach(s => {
    const p = plan[s.k];
    if (!p) return;
    const st = (l.meals && l.meals[s.k]) || {};
    const done = st.done || {};
    const req = p.items.filter(it => !it.optional);
    total += req.length;
    ok += req.filter(it => done[it.key]).length;
    const customs = (l.custom && l.custom[s.k]) || [];
    total += customs.length;
    ok += customs.filter(c => c.done).length;
  });
  return { total, ok };
}

/* ══ 끼니 구성 ══════════════════════════════════════════════ */
function planFor(entry) {
  if (!entry) return null;
  const out = {};
  const set = (slot, keys, note) => {
    out[slot] = {
      items: keys.map((k, i) => Object.assign({}, ITEM[k] || { e: '🍽️', label: k, short: k }, { key: slot + '|' + k + '|' + i, itKey: k })),
      note: note || ''
    };
  };
  if (entry.kind === 'maintain') {
    set('breakfast', ['probiotic', 'mBreak'], '유지기에는 단식을 하지 않아요');
    set('lunch', ['mLunch'], '잡곡 1/2~2/3공기까지');
    set('snack', ['mSnack'], '배가 부르지 않으면 건너뛰어도 됩니다');
    set('dinner', ['mDinner'], '저녁은 탄수화물을 줄여요');
    return out;
  }
  if (entry.fast) {
    set('breakfast', ['probiotic', 'fast', 'water'], '24시간 단식 시작 — 아침·점심·간식 공복유지 (물·무가당 두유·블랙커피만)');
    set('lunch', ['fast'], '공복유지');
    set('snack', ['fast'], '공복유지');
    set('dinner', ['breakFast'], entry.week === 4 ? '단식 종료 — 저녁은 탄수화물제한식' : '단식 종료 식사 — 탄수화물제한식으로 천천히');
    return out;
  }
  if (entry.week === 1) {
    const withLunch = entry.dow >= 4;
    set('breakfast', ['probiotic', 'shake'], entry.dow <= 3 ? '1~3일차 · 하루 4번 쉐이크' : '4일차부터 점심에 저탄수화물식');
    set('lunch', withLunch ? ['lowCarb'] : ['shake'], withLunch ? '저탄수화물식 (현미잡곡밥 2/3공기 또는 흰쌀밥 반 공기)' : '점심 쉐이크');
    set('snack', ['shake'], '오후 간식 쉐이크');
    set('dinner', ['shake'], '저녁 쉐이크');
    if (withLunch) out.lunch.items.push(Object.assign({}, ITEM.veg, { key: 'lunch|veg|9', itKey: 'veg' }));
    return out;
  }
  if (entry.week === 4 && entry.dow === 7) {
    set('breakfast', ['probiotic', 'free'], '28일차 · 편하게 식사');
    set('lunch', ['free'], '28일차 · 편하게 식사');
    set('snack', ['free'], '28일차 · 편하게 식사');
    set('dinner', ['free'], '28일차 · 편하게 식사');
    return out;
  }
  /* 2~4주차 일반일 — 아침 쉐이크 · 점심(저탄수화물식/일반식) · 간식 쉐이크 · 저녁 탄수화물제한식 */
  set('breakfast', ['probiotic', 'shake', 'coffee'], '아침 쉐이크 · 오전 블랙커피 1잔까지 허용');
  if (entry.week === 4) {
    set('lunch', ['mLunch'], '점심 일반식 · 밥은 1/2~2/3공기');
    out.lunch.items.push(Object.assign({}, ITEM.veg, { key: 'lunch|veg|9', itKey: 'veg' }));
    set('dinner', ['dinnerLow'], '저녁은 저탄수화물식 — 밥 반 공기까지 허용, 채소·단백질 먼저');
  } else {
    set('lunch', ['lowCarb'], '저탄수화물식 (현미잡곡밥 2/3공기 또는 흰쌀밥 반 공기)');
    set('dinner', ['dinnerLow'], '저녁은 탄수화물제한식');
  }
  set('snack', ['shake'], '간식 쉐이크');
  return out;
}

/* ══ 화면 상태 ══════════════════════════════════════════════ */
let tab = 'today';
const UI = { opt: {}, food: {} };
let curSheet = null;
let deferredPrompt = null;
let memoTimer = null;
let photoTarget = null;

const $ = s => document.querySelector(s);

/* ══ 토스트 ═════════════════════════════════════════════════ */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2600);
}

/* ══ 시트 ═══════════════════════════════════════════════════ */
let sheetOpenedAt = 0;
function openSheet(html, kind, meta) {
  sheetOpenedAt = Date.now();
  curSheet = { kind: kind || 'misc', meta: meta || null };
  $('#sheetInner').innerHTML = html;
  const el = $('#sheet');
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  document.body.classList.add('locked');
}
function closeSheet() {
  curSheet = null;
  const el = $('#sheet');
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('locked');
}
function sheetHead(title) {
  return '<div class="sheet-head"><h3>' + title + '</h3><button class="x" data-act="close" aria-label="닫기">✕</button></div>';
}
function openDay(date, keepScroll) {
  const y = keepScroll || 0;
  openSheet(daySheetHtml(date), 'day', { date });
  const b = document.querySelector('.sheet-body');
  if (b) b.scrollTop = y;
}
function openFoods(date, keepScroll) {
  const y = keepScroll || 0;
  openSheet(foodsSheetHtml(date), 'foods', { date });
  const b = document.querySelector('.sheet-body');
  if (b) b.scrollTop = y;
}
function refresh() {
  const b = document.querySelector('.sheet-body');
  const y = b ? b.scrollTop : 0;
  render();
  if (curSheet && curSheet.kind === 'day' && curSheet.meta) openDay(curSheet.meta.date, y);
  else if (curSheet && curSheet.kind === 'foods' && curSheet.meta) openFoods(curSheet.meta.date, y);
}
function afterAdd(ctx) {
  render();
  if (ctx && ctx.back) {
    const back = ctx.back;
    curSheet = null;
    if (back.kind === 'foods') openFoods(back.date, ctx.backY);
    else openDay(back.date, ctx.backY);
  }
  else closeSheet();
}

/* ══ 끼니 카드 ══════════════════════════════════════════════ */
function mealCard(date, slotKey, slotName, planSlot) {
  if (!planSlot) return '';
  const l = logAt(date);
  const st = (l.meals && l.meals[slotKey]) || {};
  const cfg = (l.cfg && l.cfg[slotKey]) || {};
  const done = st.done || {};
  const customs = (l.custom && l.custom[slotKey]) || [];
  const hideOpt = !!UI.opt[date + '|' + slotKey];
  const shown = planSlot.items.filter(it => !hideOpt || !it.optional);
  const req = planSlot.items.filter(it => !it.optional);
  const total = req.length + customs.length;
  const ok = req.filter(it => done[it.key]).length + customs.filter(c => c.done).length;
  const pct = total ? Math.round(ok / total * 100) : 0;
  const items = shown.map(it => {
    const on = !!done[it.key];
    return '<button class="item' + (on ? ' on' : '') + '" data-act="check" data-date="' + date + '" data-slot="' + slotKey + '" data-key="' + esc(it.key) + '">' +
      '<span class="ic">' + it.e + '</span>' +
      '<span class="nm">' + esc(it.label) + (it.optional ? '<i class="opt">선택</i>' : '') + '</span>' +
      '<span class="ck">' + (on ? '✓' : '') + '</span></button>';
  }).join('');
  const custHtml = customs.map((c, i) =>
    '<button class="item' + (c.done ? ' on' : '') + '" data-act="ccheck" data-date="' + date + '" data-slot="' + slotKey + '" data-i="' + i + '">' +
    '<span class="ic">🍽️</span><span class="nm">' + esc(c.label) + '<i class="opt">직접 추가</i></span>' +
    '<span class="ck">' + (c.done ? '✓' : '') + '</span></button>').join('');

  return '<article class="meal' + (cfg.skip ? ' skipped' : '') + '">' +
    '<div class="meal-head">' +
    '<button class="mh" data-act="meal-time" data-date="' + date + '" data-slot="' + slotKey + '" aria-label="시간 기록">🕘</button>' +
    '<div class="mh-title">' + slotName + '</div>' +
    '<button class="mh" data-act="meal-cfg" data-date="' + date + '" data-slot="' + slotKey + '" aria-label="끼니 설정">⚙️</button>' +
    '<button class="mh" data-act="meal-photo" data-date="' + date + '" data-slot="' + slotKey + '" aria-label="사진 첨부">📷</button>' +
    '</div>' +
    '<div class="meal-body">' +
    '<div class="meal-sub"><span class="meal-note">' + esc(planSlot.note || '') + '</span>' +
    '<span class="meal-tools">' +
    '<button data-act="opt" data-date="' + date + '" data-slot="' + slotKey + '" aria-label="선택 항목 숨기기">' + (hideOpt ? '🙈' : '👁️') + '</button>' +
    '<button data-act="add-item" data-date="' + date + '" data-slot="' + slotKey + '" aria-label="항목 추가">＋</button>' +
    '</span></div>' +
    (cfg.skip
      ? '<p class="skip-note">이 끼니는 건너뛰기로 했어요 · ⚙️에서 되돌릴 수 있어요</p>'
      : '<div class="items">' + items + custHtml + '</div>') +
    '<div class="meal-foot">' +
    (cfg.skip ? '' : (total === 0 ? '<span class="rate">선택 항목</span>' : '<span class="rate' + (pct === 100 ? ' full' : '') + '">' + ok + '/' + total + ' 완료</span>')) +
    (st.time ? '<span class="mtime">⏱ ' + esc(st.time) + '</span>' : '') +
    (cfg.note ? '<span class="mnote">' + esc(cfg.note) + '</span>' : '') +
    (st.photo ? '<button class="thumb" data-act="photo-view" data-date="' + date + '" data-slot="' + slotKey + '" aria-label="사진 보기"><img src="' + st.photo + '" alt="식사 사진"></button>' : '') +
    '</div></div></article>';
}

/* ══ 오늘 화면 ══════════════════════════════════════════════ */
function cycleStatus() {
  const c = state.cycle;
  if (!c || !c.on || !c.last) return null;
  const d = diffDays(c.last, todayYmd());
  if (d < 0) return null;
  const len = c.len || 28;
  const pos = d % len;
  if (pos < (c.days || 5)) return { day: pos + 1, inPeriod: true };
  return { day: pos + 1, inPeriod: false, next: len - pos };
}

function heroHtml(date) {
  const e = entryAt(date);
  const [first, last] = range();
  if (!e) {
    if (date < first) {
      return '<section class="hero pre"><div class="hero-line">프로그램 시작까지 <b>' + diffDays(date, first) + '일</b></div>' +
        '<p>시작일은 ' + fmtLong(first) + '이에요.</p>' +
        '<button class="btn primary" data-act="start-today">오늘부터 시작하기</button></section>';
    }
    return '<section class="hero pre"><div class="hero-line">프로그램이 끝났어요</div>' +
      '<p>마지막 일정은 ' + (last ? fmtLong(last) : '-') + '이에요. 유지기를 더하거나 다시 시작할 수 있어요.</p>' +
      '<button class="btn primary" data-act="go-sched">일정 조정 열기</button></section>';
  }
  const no = dietDayNo(date);
  const pct = e.kind === 'maintain' ? 100 : clamp(Math.round((no || 1) / 28 * 100), 0, 100);
  const cyc = cycleStatus();
  const meta = WEEK_META[e.kind === 'maintain' ? 0 : e.week] || WEEK_META[1];
  const target = state.targetWeight;
  const cur = latestWeight();
  let goalTxt = '설정에서 목표 몸무게를 넣어 보세요';
  if (target != null && cur != null) {
    const left = +(cur - target).toFixed(1);
    goalTxt = left > 0 ? '목표까지 ' + left.toFixed(1) + 'kg 남았어요' : '목표 몸무게에 닿았어요 🎉';
  } else if (target != null) {
    goalTxt = '목표 ' + target.toFixed(1) + 'kg';
  }
  return '<section class="hero">' +
    '<div class="hero-top"><div class="hero-left">' +
    '<div class="hero-date">' + fmtLong(date) + '</div>' +
    '<div class="hero-week">' + weekLabel(e) + '</div>' +
    '<div class="hero-tags">' +
    (e.fast ? '<span class="chip fast">🌙 단식일</span>' : '<span class="chip">단식일 아님</span>') +
    (cyc && cyc.inPeriod ? '<span class="chip warn">생리 ' + cyc.day + '일차</span>' : '') +
    '</div></div>' +
    '<div class="hero-right"><div class="hero-big">' + pct + '<span>%</span></div>' +
    '<div class="hero-sub">' + (e.kind === 'maintain' ? '단식 없음' : (no || 1) + '/28일') + '</div></div></div>' +
    '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
    '<div class="hero-foot"><span>' + esc(meta.sub) + '</span><span>' + esc(goalTxt) + '</span></div>' +
    '</section>';
}

function waterCard(date) {
  const l = logAt(date);
  const w = +(l.water || 0);
  const goal = state.waterGoal || 2000;
  const pct = clamp(Math.round(w / goal * 100), 0, 100);
  return '<section class="card water">' +
    '<div class="card-head"><h2>💧 물 섭취</h2><span class="muted">' + nf(w) + ' / ' + nf(goal) + 'ml</span></div>' +
    '<div class="bar big"><i style="width:' + pct + '%"></i><b>' + pct + '%</b></div>' +
    '<div class="water-row">' +
    '<button class="btn ghost" data-act="water" data-date="' + date + '" data-d="-250">−250</button>' +
    '<button class="btn primary wide" data-act="water" data-date="' + date + '" data-d="250">+ 250ml</button>' +
    '<button class="btn ghost" data-act="water" data-date="' + date + '" data-d="500">+ 500</button>' +
    '</div>' +
    '<p class="hint">' + (w >= goal ? '오늘 목표를 채웠어요 👍' : nf(goal - w) + 'ml 남았어요') + '</p>' +
    '</section>';
}

function exerciseCard(date, e) {
  const l = logAt(date);
  const done = l.ex || {};
  const meta = e ? weekMetaOf(e) : WEEK_META[1];
  const list = EXERCISES.concat(state.exCustom || []);
  return '<section class="card">' +
    '<div class="card-head"><h2>🏃 운동</h2><span class="muted small">' + esc(meta.exercise) + '</span></div>' +
    '<div class="ex-grid">' +
    list.map(x => '<button class="ex' + (done[x.k] ? ' on' : '') + '" data-act="ex" data-date="' + date + '" data-k="' + esc(x.k) + '">' +
      '<span>' + x.e + '</span><em>' + esc(x.n) + '</em></button>').join('') +
    '<button class="ex add" data-act="ex-add" data-date="' + date + '"><span>＋</span><em>추가</em></button>' +
    '</div>' +
    '<div class="inline"><label for="exm-' + date + '">운동 시간</label>' +
    '<input id="exm-' + date + '" type="number" min="0" step="5" inputmode="numeric" data-edit="exMin" data-date="' + date + '" value="' + (l.exMin || '') + '" placeholder="0"> 분</div>' +
    '</section>';
}

function weightCard(date) {
  const l = logAt(date);
  const target = state.targetWeight;
  return '<section class="card">' +
    '<div class="card-head"><h2>⚖️ 오늘 몸무게</h2>' + (target != null ? '<span class="muted">목표 ' + target.toFixed(1) + 'kg</span>' : '') + '</div>' +
    '<div class="weight-row">' +
    '<input type="number" step="0.1" inputmode="decimal" data-edit="weight" data-date="' + date + '" value="' + (typeof l.weight === 'number' ? l.weight : '') + '" placeholder="예: 64.8">' +
    '<span class="unit">kg</span></div>' +
    '<p class="hint">아침 공복, 화장실 다녀온 뒤가 가장 정확해요.</p>' +
    '</section>';
}

function memoCard(date) {
  const l = logAt(date);
  return '<section class="card">' +
    '<div class="card-head"><h2>📝 오늘 메모</h2></div>' +
    '<textarea class="memo" data-edit="memo" data-date="' + date + '" rows="3" placeholder="허기·컨디션·배변·수면 등 오늘의 몸 상태를 적어 두세요.">' + esc(l.memo || '') + '</textarea>' +
    '</section>';
}

function viewToday() {
  const t = todayYmd();
  const e = entryAt(t);
  let body = '';
  if (e) {
    const plan = planFor(e);
    const fset = FOODS[e.kind === 'maintain' ? 0 : e.week] || FOODS[1];
    body = '<div class="today-grid">' +
      '<div class="col-main">' + SLOTS.map(s => mealCard(t, s.k, s.name, plan[s.k])).join('') + '</div>' +
      '<div class="col-side">' + waterCard(t) + exerciseCard(t, e) + weightCard(t) + memoCard(t) +
      '<section class="card mini-food" data-act="foods" data-date="' + t + '">' +
      '<div class="card-head"><h2>' + (e.kind === 'maintain' ? '유지기' : e.week + '주차') + ' 허용 / 금지 식품</h2>' +
      '<button class="btn small ghost mini-go" data-act="foods" data-date="' + t + '">전체 보기</button></div>' +
      '<p class="hint">허용 ' + fset.allowed.length + '종 · 금지 ' + fset.forbidden.length + '종 — 카드를 누르면 전체 목록과 주차 설명이 열려요.</p></section>' +
      '</div></div>';
  }
  return heroHtml(t) + body;
}

/* ══ 달력 ═══════════════════════════════════════════════════ */
function weekGroups() {
  const out = [];
  sch().forEach(e => {
    const key = e.kind === 'maintain' ? 'm' : e.week;
    let g = out.find(x => x.key === key);
    if (!g) { g = { key, label: e.kind === 'maintain' ? '유지기' : e.week + '주차', from: e.date, to: e.date, fast: 0, days: 0 }; out.push(g); }
    g.to = e.date; g.days++;
    if (e.fast) g.fast++;
  });
  return out;
}

function monthHtml(monthDate, byDate) {
  const y = monthDate.getFullYear(), m = monthDate.getMonth();
  const firstDow = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  let cells = '';
  for (let i = 0; i < firstDow; i++) cells += '<span class="mcell blank"></span>';
  for (let d = 1; d <= days; d++) {
    const ds = y + '-' + pad2(m + 1) + '-' + pad2(d);
    const e = byDate.get(ds);
    if (!e) { cells += '<span class="mcell out"><span class="dnum">' + d + '</span></span>'; continue; }
    const l = state.logs[ds];
    const cls = ['mcell', e.kind === 'maintain' ? 'maint' : 'w' + e.week];
    if (e.fast) cls.push('fast');
    if (ds === todayYmd()) cls.push('today');
    if (hasRecord(ds)) cls.push('has');
    cells += '<button class="' + cls.join(' ') + '" data-act="day" data-date="' + ds + '" aria-label="' + fmtLong(ds) + ' ' + weekLabel(e) + '">' +
      '<span class="dnum">' + d + '</span>' +
      (e.fast ? '<span class="fm">🌙</span>' : '') +
      (l && typeof l.weight === 'number' ? '<span class="wt">' + l.weight + '</span>' : '') +
      (hasRecord(ds) ? '<i class="dot"></i>' : '') +
      '</button>';
  }
  return '<section class="month"><h3>' + y + '년 ' + (m + 1) + '월</h3>' +
    '<div class="dow-row">' + DOW.map((d, i) => '<span class="' + (i === 0 ? 'sun' : i === 6 ? 'sat' : '') + '">' + d + '</span>').join('') + '</div>' +
    '<div class="mgrid">' + cells + '</div></section>';
}

function viewCalendar() {
  const list = sch();
  if (!list.length) return '<div class="empty">일정이 없어요. 설정에서 시작일을 정해 주세요.</div>';
  const first = list[0].date, last = list[list.length - 1].date;
  const byDate = new Map(list.map(e => [e.date, e]));
  const months = [];
  let cur = new Date(parseYmd(first).getFullYear(), parseYmd(first).getMonth(), 1);
  const endD = parseYmd(last);
  let guard = 0;
  while (cur <= endD && guard++ < 24) {
    months.push(new Date(cur));
    cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
  }
  const groups = weekGroups();
  const dietDays = list.filter(e => e.kind === 'diet').length;
  const maintDays = list.filter(e => e.kind === 'maintain').length;
  return '<div class="page-head"><h1>달력</h1><p>' + fmtShort(first) + ' ~ ' + fmtShort(last) + ' · 4주 ' + dietDays + '일 + 유지기 ' + maintDays + '일 · 단식 ' + list.filter(e => e.fast).length + '일</p></div>' +
    '<div class="week-strip">' + groups.map(g =>
      '<div class="wchip ' + (g.key === 'm' ? 'maint' : 'w' + g.key) + '"><b>' + g.label + '</b><span>' + fmtShort(g.from) + '~' + fmtShort(g.to) + '</span>' +
      (g.fast ? '<i>🌙' + g.fast + '</i>' : '') + '</div>').join('') + '</div>' +
    '<div class="cal-wrap">' + months.map(md => monthHtml(md, byDate)).join('') + '</div>' +
    '<div class="legend">' +
    '<span class="lgi"><span class="lg w1"></span>1주차</span><span class="lgi"><span class="lg w2"></span>2주차</span>' +
    '<span class="lgi"><span class="lg w3"></span>3주차</span><span class="lgi"><span class="lg w4"></span>4주차</span>' +
    '<span class="lgi"><span class="lg maint"></span>유지기</span><span class="lgi">🌙 단식일</span>' +
    '<span class="lgi"><span class="lgd"></span>기록 있음</span></div>';
}

/* ══ 그래프 ═════════════════════════════════════════════════ */
function graphSvg(series, target) {
  if (!series.length) {
    return '<div class="empty">아직 몸무게 기록이 없어요.<br>오늘 탭에서 오늘 몸무게를 적으면 그래프가 그려져요.</div>';
  }
  const W = 720, H = 320, L = 46, R = 20, T = 22, B = 36;
  const iw = W - L - R, ih = H - T - B;
  const xs = series.map(p => parseYmd(p.date).getTime());
  const x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
  const vals = series.map(p => p.w).concat(target != null ? [target] : []);
  let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  if (hi - lo < 1) { const mid = (hi + lo) / 2; lo = mid - 0.7; hi = mid + 0.7; }
  const padp = (hi - lo) * 0.14;
  lo -= padp; hi += padp;
  let step = 0.5;
  const cand = [0.2, 0.5, 1, 2, 5, 10];
  for (let i = 0; i < cand.length; i++) { step = cand[i]; if ((hi - lo) / step <= 5) break; }
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const X = t => L + (x1 === x0 ? iw / 2 : (t - x0) / (x1 - x0) * iw);
  const Y = v => T + (1 - (v - lo) / (hi - lo)) * ih;
  let grid = '';
  for (let v = lo; v <= hi + step / 2; v += step) {
    const y = Y(v).toFixed(1);
    grid += '<line x1="' + L + '" y1="' + y + '" x2="' + (W - R) + '" y2="' + y + '" class="gl"/>' +
      '<text x="' + (L - 8) + '" y="' + (+y + 4) + '" class="gt" text-anchor="end">' + v.toFixed(1) + '</text>';
  }
  const pts = series.map(p => [X(parseYmd(p.date).getTime()), Y(p.w)]);
  let line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  let area = '';
  if (pts.length > 1) {
    area = '<path d="' + line + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + (T + ih) + ' L' + pts[0][0].toFixed(1) + ' ' + (T + ih) + ' Z" fill="url(#gfill)"/>';
  }
  const dots = pts.map((p, i) => '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="' + (i === pts.length - 1 ? 5 : 3.4) + '" class="gd"/>').join('');
  let tline = '', tlabel = '';
  if (target != null) {
    const ty = Y(target).toFixed(1);
    tline = '<line x1="' + L + '" y1="' + ty + '" x2="' + (W - R) + '" y2="' + ty + '" class="tl"/>' +
      '<text x="' + (W - R) + '" y="' + (ty - 6) + '" class="tt" text-anchor="end">목표 ' + target.toFixed(1) + 'kg</text>';
    tlabel = '';
  }
  const lastP = pts[pts.length - 1];
  const lastVal = series[series.length - 1].w;
  const label = '<g><rect x="' + clamp(lastP[0] - 30, L, W - R - 60) + '" y="' + (lastP[1] - 30) + '" width="60" height="20" rx="10" class="lb"/><text x="' + clamp(lastP[0], L + 30, W - R - 30) + '" y="' + (lastP[1] - 16) + '" class="lt" text-anchor="middle">' + lastVal.toFixed(1) + 'kg</text></g>';
  const xLabels = '<text x="' + L + '" y="' + (H - 12) + '" class="gt" text-anchor="start">' + fmtShort(series[0].date) + '</text>' +
    (series.length > 4 ? '<text x="' + (L + iw / 2).toFixed(1) + '" y="' + (H - 12) + '" class="gt" text-anchor="middle">' + fmtShort(series[Math.floor(series.length / 2)].date) + '</text>' : '') +
    '<text x="' + (W - R) + '" y="' + (H - 12) + '" class="gt" text-anchor="end">' + fmtShort(series[series.length - 1].date) + '</text>';
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" class="chart" role="img" aria-label="일별 몸무게 그래프">' +
    '<defs><linearGradient id="gfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#6aa4e0" stop-opacity="0.35"/><stop offset="100%" stop-color="#6aa4e0" stop-opacity="0.02"/></linearGradient></defs>' +
    grid + tline + area + '<path d="' + line + '" class="pline"/>' + dots + label + xLabels + tlabel + '</svg>';
}

function statCard(label, value, cls) {
  return '<div class="stat' + (cls ? ' ' + cls : '') + '"><span>' + label + '</span><b>' + value + '</b></div>';
}

function viewGraph() {
  const series = weightSeries();
  const target = state.targetWeight;
  const start = state.startWeight != null ? state.startWeight : (series[0] ? series[0].w : null);
  const cur = latestWeight();
  const lost = (start != null && cur != null) ? +(start - cur).toFixed(1) : null;
  const togo = (target != null && cur != null) ? +(cur - target).toFixed(1) : null;
  const lostTxt = lost == null ? '-' : (lost.toFixed(1) + 'kg');
  const togoTxt = togo == null ? '-' : (togo > 0 ? togo.toFixed(1) + 'kg' : (togo === 0 ? '달성 🎉' : Math.abs(togo).toFixed(1) + 'kg 초과'));
  return '<div class="page-head"><h1>그래프</h1><p>일별 몸무게 추이' + (target != null ? ' · 목표선 포함' : '') + '</p></div>' +
    '<div class="stat-grid">' +
    statCard('시작', start != null ? start.toFixed(1) + 'kg' : '-') +
    statCard('현재', cur != null ? cur.toFixed(1) + 'kg' : '-') +
    statCard('감량', lostTxt, lost != null && lost > 0 ? 'good' : '') +
    statCard('목표까지', togoTxt, togo != null && togo <= 0 ? 'good' : '') +
    '</div>' +
    '<section class="card chart-card">' + graphSvg(series, target) + '</section>' +
    '<section class="card"><div class="card-head"><h2>📌 기록</h2><span class="muted">' + series.length + '일</span></div>' +
    (series.length ? '<div class="wlist">' + series.slice().reverse().slice(0, 12).map(p =>
      '<button class="wrow" data-act="day" data-date="' + p.date + '"><span>' + fmtLong(p.date) + '</span><b>' + p.w.toFixed(1) + 'kg</b></button>').join('') + '</div>'
      : '<p class="hint">오늘 탭에서 몸무게를 기록해 보세요.</p>') +
    '</section>';
}

/* ══ 일지 ═══════════════════════════════════════════════════ */
function journalCard(d) {
  const l = state.logs[d] || {};
  const e = entryAt(d);
  const prog = dayProgress(d);
  const photo = firstPhoto(d);
  const exN = l.ex ? Object.keys(l.ex).filter(k => l.ex[k]).length : 0;
  return '<button class="jcard" data-act="day" data-date="' + d + '">' +
    '<div class="jc-head"><b>' + fmtLong(d) + '</b><span>' + (e ? weekLabel(e) : '일정 없음') + '</span></div>' +
    '<div class="jc-chips">' +
    (typeof l.weight === 'number' ? '<span>⚖️ ' + l.weight + 'kg</span>' : '') +
    (l.water ? '<span>💧 ' + nf(l.water) + 'ml</span>' : '') +
    (prog ? '<span>🍽️ ' + prog.ok + '/' + prog.total + '</span>' : '') +
    (exN ? '<span>🏃 ' + exN + '개</span>' : '') +
    (l.memo ? '<span>📝 메모</span>' : '') +
    '</div>' +
    (photo ? '<div class="jc-photo"><img src="' + photo + '" alt="식사 사진"></div>' : '') +
    (l.memo ? '<p class="jc-memo">' + esc(l.memo.length > 80 ? l.memo.slice(0, 80) + '…' : l.memo) + '</p>' : '') +
    '</button>';
}

function viewJournal() {
  const dates = Object.keys(state.logs).filter(d => state.logs[d] && hasRecord(d)).sort().reverse();
  const series = weightSeries();
  const start = state.startWeight != null ? state.startWeight : (series[0] ? series[0].w : null);
  const cur = latestWeight();
  return '<div class="page-head"><h1>일지</h1><p>' + dates.length + '일 기록 · 몸무게·물·식단·사진·메모</p></div>' +
    '<div class="stat-grid small">' +
    statCard('기록', dates.length + '일') +
    statCard('현재', cur != null ? cur.toFixed(1) + 'kg' : '-') +
    statCard('감량', (start != null && cur != null) ? (start - cur).toFixed(1) + 'kg' : '-') +
    '</div>' +
    (dates.length ? dates.map(journalCard).join('') : '<div class="empty">아직 기록이 없어요.<br>오늘 탭에서 첫 기록을 남겨 보세요.</div>');
}

/* ══ 설정 ═══════════════════════════════════════════════════ */
function viewSettings() {
  const s = state;
  const cyc = cycleStatus();
  const [first, last] = range();
  const list = sch();
  const dietDays = list.filter(e => e.kind === 'diet').length;
  const maintDays = list.filter(e => e.kind === 'maintain').length;
  const r = s.reminder;
  return '<div class="page-head"><h1>설정</h1><p>시작일과 목표, 일정, 백업을 관리합니다.</p></div>' +

    '<section class="card"><div class="card-head"><h2>🎯 기본 설정</h2><span class="muted small">바꾸면 바로 저장돼요</span></div>' +
    '<div class="form">' +
    '<label class="f"><span>시작일</span><input type="date" data-edit="startDate" value="' + s.startDate + '"></label>' +
    '<label class="f"><span>시작 몸무게 (kg)</span><input type="number" step="0.1" inputmode="decimal" data-edit="startWeight" value="' + (s.startWeight == null ? '' : s.startWeight) + '" placeholder="예: 65.0"></label>' +
    '<label class="f"><span>목표 몸무게 (kg)</span><input type="number" step="0.1" inputmode="decimal" data-edit="targetWeight" value="' + (s.targetWeight == null ? '' : s.targetWeight) + '" placeholder="예: 58.0"></label>' +
    '<label class="f"><span>하루 목표 물 (ml)</span><input type="number" step="100" inputmode="numeric" data-edit="waterGoal" value="' + s.waterGoal + '"></label>' +
    '</div>' +
    '<p class="hint">시작 몸무게를 비워 두면 첫 기록을 시작점으로 씁니다. 시작일을 바꾸면 일정이 그날부터 다시 계산돼요.</p>' +
    '</section>' +

    '<section class="card"><div class="card-head"><h2>🌸 생리 주기</h2>' +
    '<label class="switch"><input type="checkbox" data-edit="cycleOn" ' + (s.cycle.on ? 'checked' : '') + '><span></span></label></div>' +
    (s.cycle.on ?
      '<div class="form">' +
      '<label class="f"><span>마지막 생리 시작일</span><input type="date" data-edit="cycleLast" value="' + (s.cycle.last || '') + '"></label>' +
      '<label class="f half"><span>주기 (일)</span><input type="number" min="20" max="45" inputmode="numeric" data-edit="cycleLen" value="' + s.cycle.len + '"></label>' +
      '<label class="f half"><span>생리 기간 (일)</span><input type="number" min="2" max="10" inputmode="numeric" data-edit="cycleDays" value="' + s.cycle.days + '"></label>' +
      '</div>' +
      '<p class="hint">' + (cyc ? (cyc.inPeriod ? '오늘은 생리 ' + cyc.day + '일차예요. 단식일은 뒤로 미루는 게 좋아요.' : '생리 시작까지 ' + cyc.next + '일 남았어요.') : '마지막 생리 시작일을 넣으면 생리 기간에 단식 미루기 안내를 보여 드려요.') + '</p>'
      : '<p class="hint">켜 두면 생리 기간에 단식을 미루라고 알려 드려요.</p>') +
    '</section>' +

    '<section class="card"><div class="card-head"><h2>💧 물 알림</h2>' +
    '<label class="switch"><input type="checkbox" data-edit="remOn" ' + (r.on ? 'checked' : '') + '><span></span></label></div>' +
    '<div class="form">' +
    '<label class="f half"><span>알림 간격</span><select data-edit="remEvery">' +
    [30, 60, 90, 120].map(v => '<option value="' + v + '"' + (r.every === v ? ' selected' : '') + '>' + v + '분마다</option>').join('') +
    '</select></label>' +
    '<label class="f half"><span>알림 시간</span><span class="time-range"><input type="number" min="0" max="23" data-edit="remFrom" value="' + r.from + '">시 ~ <input type="number" min="1" max="24" data-edit="remTo" value="' + r.to + '">시</span></label>' +
    '</div>' +
    '<div class="sched-list"><button class="btn ghost" data-act="reminder-test">알림 미리 받아 보기</button></div>' +
    '<p class="hint">브라우저 알림은 앱이 열려 있을 때만 와요. 홈 화면에 설치해 두고 하루 한 번 열어 주세요.</p>' +
    '</section>' +

    '<section class="card sched"><div class="card-head"><h2>🗂️ 일정 조정</h2></div>' +
    '<div class="sched-list">' +
    '<button class="btn sched-btn" data-act="sched-restart">박용우 다이어트 다시 시작 하기</button>' +
    '<button class="btn sched-btn" data-act="sched-swap">두 날짜 일정 교환(단식일 변경)</button>' +
    '<button class="btn sched-btn" data-act="sched-add">하루/일주일 추가 하기</button>' +
    '<button class="btn sched-btn" data-act="sched-maint">유지기간 추가 하기</button>' +
    '<button class="btn sched-btn" data-act="sched-fast">단식일 지정/해제, 주차 변경</button>' +
    '<button class="btn sched-btn" data-act="sched-del">하루/일주일 삭제 하기</button>' +
    '</div>' +
    '<p class="hint">현재 일정 ' + fmtShort(first) + ' ~ ' + fmtShort(last) + ' · 4주 ' + dietDays + '일 + 유지기 ' + maintDays + '일</p>' +
    '</section>' +

    '<section class="card"><div class="card-head"><h2>📖 4주 프로토콜</h2></div>' +
    '<div class="sched-list"><button class="btn ghost" data-act="protocol">1~4주차 · 유지기 설명 보기</button></div>' +
    '</section>' +

    '<section class="card"><div class="card-head"><h2>💾 데이터 백업 / 복구</h2></div>' +
    '<div class="sched-list">' +
    '<button class="btn primary" data-act="export">데이터 백업하기 (JSON)</button>' +
    '<button class="btn ghost" data-act="import">백업한 데이터로 복구하기</button>' +
    '<button class="btn ghost danger" data-act="reset">전체 기록 지우기</button>' +
    '</div>' +
    '<p class="hint">기록과 사진은 이 기기 브라우저에만 저장돼요. 기기를 바꾸기 전에 백업 파일을 꼭 내려받아 두세요.</p>' +
    '</section>' +

    '<section class="card"><div class="card-head"><h2>ℹ️ 앱 정보</h2></div>' +
    '<p class="about">스위치온 다이어트 v' + APP_VERSION + '<br>박용우 교수님의 스위치온 다이어트 4주 프로토콜을 개인 기록용으로 옮긴 앱이에요. 광고·결제·회원가입이 없고, 어떤 기관과도 관계없는 개인 제작 앱입니다.</p>' +
    '<p class="hint">몸 상태가 나쁘거나 지병·복용 중인 약이 있다면 시작 전에 의사와 상의하세요.</p>' +
    (deferredPrompt ? '<div class="sched-list"><button class="btn primary" data-act="install">홈 화면에 설치하기</button></div>' : '') +
    '</section>';
}

/* ══ 시트 내용 ══════════════════════════════════════════════ */
function weekMetaCards(m, w) {
  const label = w === 0 ? '유지기' : w + '주차';
  return '<section class="meta-card"><h4>' + label + ' 설명 <span class="muted">' + esc(m.sub) + '</span></h4>' +
    m.desc.map(t => '<p>' + esc(t) + '</p>').join('') +
    '<div class="ex-line">🏃 ' + esc(m.exercise) + '</div></section>' +
    '<section class="meta-card warn"><h4>주의 사항!!</h4>' +
    m.caution.map(t => '<p>' + esc(t) + '</p>').join('') + '</section>';
}

function customFoods(w, type) {
  const f = state.foods[w];
  if (!f || typeof f !== 'object' || Array.isArray(f)) return [];
  return Array.isArray(f[type]) ? f[type] : [];
}
function addCustomFood(w, type, name) {
  let f = state.foods[w];
  if (!f || typeof f !== 'object' || Array.isArray(f)) { f = {}; state.foods[w] = f; }
  if (!Array.isArray(f[type])) f[type] = [];
  f[type].push({ e: type === 'f' ? '🚫' : '🥗', n: name });
}

function foodBlock(w, type, label, items, cls, openDefault) {
  const key = w + '|' + type;
  const open = (key in UI.food) ? !!UI.food[key] : !!openDefault;
  const shown = open ? items : items.slice(0, 5);
  return '<section class="food-card ' + cls + '">' +
    '<div class="food-head" data-act="food-eye" data-w="' + w + '" data-type="' + type + '" role="button" tabindex="0" aria-label="' + label + ' ' + (open ? '접기' : '전체 보기') + '"><h4>' + label + '</h4><span class="food-tools">' +
    '<button data-act="food-eye" data-w="' + w + '" data-type="' + type + '" aria-label="전체 보기">' + (open ? '🙈' : '👁️') + '</button>' +
    '<button data-act="food-add" data-w="' + w + '" data-type="' + type + '" aria-label="식품 추가">＋</button>' +
    '</span></div>' +
    '<div class="food-grid">' + shown.map(f =>
      '<div class="food' + (f.custom ? ' custom' : '') + '"><span class="fe">' + (f.e || '🥗') + '</span><span class="fn">' + esc(f.n) + '</span>' +
      (f.custom ? '<button class="fdel" data-act="food-del" data-w="' + w + '" data-type="' + type + '" data-i="' + f.i + '" aria-label="삭제">✕</button>' : '') +
      '</div>').join('') + '</div>' +
    (!open && items.length > 5 ? '<button class="more" data-act="food-eye" data-w="' + w + '" data-type="' + type + '">' + (items.length - 5) + '개 더 보기</button>' : '') +
    '</section>';
}

function foodCards(e, openDefault) {
  const w = e.kind === 'maintain' ? 0 : e.week;
  const set = FOODS[w] || FOODS[1];
  const ca = customFoods(w, 'a').map((f, i) => ({ e: f.e, n: f.n, custom: true, i }));
  const cf = customFoods(w, 'f').map((f, i) => ({ e: f.e, n: f.n, custom: true, i }));
  return '<div class="food-wrap">' +
    foodBlock(w, 'a', '허용 식품', set.allowed.concat(ca), 'allow', openDefault) +
    foodBlock(w, 'f', '금지 식품', set.forbidden.concat(cf), 'deny', openDefault) +
    '</div>';
}

function daySheetHtml(date) {
  const e = entryAt(date);
  if (!e) {
    return sheetHead(fmtLong(date)) + '<div class="sheet-body"><p class="empty">이 날은 프로그램 기간이 아니에요.</p></div>';
  }
  const plan = planFor(e);
  const w = e.kind === 'maintain' ? 0 : e.week;
  const meta = WEEK_META[w] || WEEK_META[1];
  const l = logAt(date);
  const prog = dayProgress(date);
  return sheetHead(fmtLong(date)) + '<div class="sheet-body">' +
    '<div class="chips"><span class="chip strong">' + weekLabel(e) + '</span>' +
    (e.fast ? '<span class="chip fast">🌙 단식일</span>' : '<span class="chip">단식일 아님</span>') +
    '<span class="chip">' + esc(meta.sub) + '</span></div>' +
    '<div class="quick">' +
    '<label class="q"><span>몸무게</span><input type="number" step="0.1" inputmode="decimal" data-edit="weight" data-date="' + date + '" value="' + (typeof l.weight === 'number' ? l.weight : '') + '" placeholder="-"><em>kg</em></label>' +
    '<label class="q"><span>물</span><input type="number" step="50" inputmode="numeric" data-edit="water" data-date="' + date + '" value="' + (l.water || '') + '" placeholder="0"><em>ml</em></label>' +
    '<div class="q static"><span>식단</span><b>' + (prog ? prog.ok + '/' + prog.total : '-') + '</b></div>' +
    '</div>' +
    '<h4 class="sec">식단</h4>' +
    SLOTS.map(s => mealCard(date, s.k, s.name, plan[s.k])).join('') +
    '<h4 class="sec">허용 식품 / 금지 식품 · ' + (w === 0 ? '유지기' : w + '주차') + '</h4>' +
    foodCards(e) +
    '<h4 class="sec">운동</h4>' + exerciseCard(date, e) +
    '<h4 class="sec">설명 / 주의 사항</h4>' + weekMetaCards(meta, w) +
    '<h4 class="sec">메모</h4>' +
    '<textarea class="memo" data-edit="memo" data-date="' + date + '" rows="3" placeholder="이 날의 메모">' + esc(l.memo || '') + '</textarea>' +
    '</div>';
}

/* ══ 허용 / 금지 식품 시트 (오늘 탭 카드에서 바로 열림) ═══════ */
function foodsSheetHtml(date) {
  const e = entryAt(date);
  if (!e) {
    return sheetHead('허용 / 금지 식품') + '<div class="sheet-body"><p class="empty">이 날은 프로그램 기간이 아니에요.</p></div>';
  }
  const w = e.kind === 'maintain' ? 0 : e.week;
  const label = w === 0 ? '유지기' : w + '주차';
  const meta = WEEK_META[w] || WEEK_META[1];
  const set = FOODS[w] || FOODS[1];
  const na = set.allowed.length + customFoods(w, 'a').length;
  const nf2 = set.forbidden.length + customFoods(w, 'f').length;
  return sheetHead(label + ' 허용 / 금지 식품') + '<div class="sheet-body">' +
    '<div class="chips"><span class="chip strong">' + label + ' · ' + fmtLong(date) + '</span>' +
    '<span class="chip">' + esc(meta.sub) + '</span>' +
    (e.fast ? '<span class="chip fast">🌙 단식일</span>' : '') +
    '<span class="chip">허용 ' + na + '종 · 금지 ' + nf2 + '종</span></div>' +
    foodCards(e, true) +
    '<p class="hint">식품 카드 제목을 누르면 접히고 펼쳐져요. ＋는 내 식품 추가, ✕는 직접 넣은 식품 지우기예요.</p>' +
    '<h4 class="sec">설명 / 주의 사항</h4>' + weekMetaCards(meta, w) +
    '</div>';
}

function openProtocol() {  const html = sheetHead('스위치온 4주 프로토콜') + '<div class="sheet-body">' +
    '<p class="lead">1~3일차는 장 휴식, 4일차부터 점심 일반식. 2주차부터 24시간 단식을 주 1회, 3주차 2회, 4주차 3회로 늘리고 그 뒤 유지기로 넘어갑니다.</p>' +
    [1, 2, 3, 4, 0].map(w => weekMetaCards(WEEK_META[w], w)).join('') +
    '</div>';
  openSheet(html, 'protocol');
}

/* ══ 일정 조정 시트 ═════════════════════════════════════════ */
function openRestart() {
  openSheet(sheetHead('다시 시작하기') + '<div class="sheet-body">' +
    '<p class="lead">시작일을 <b>오늘(' + fmtLong(todayYmd()) + ')</b>로 맞추고 일정 조정(단식일·추가·삭제)을 모두 초기화합니다.</p>' +
    '<ul class="bullets"><li>몸무게·물·식단·사진·메모 기록은 그대로 남아요.</li><li>오늘부터 1주차 1일차로 다시 시작해요.</li></ul>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary" data-act="do-restart">다시 시작</button></div>' +
    '</div>', 'misc');
}

function openSwap() {
  const [f, l] = range();
  openSheet(sheetHead('두 날짜 일정 교환 (단식일 변경)') + '<div class="sheet-body">' +
    '<p class="lead">두 날짜의 일정(주차·일차·단식 여부)을 서로 바꿉니다. 24시간 단식일을 다른 요일로 옮길 때 씁니다.</p>' +
    '<div class="form"><label class="f half"><span>첫째 날</span><input type="date" id="swA" value="' + todayYmd() + '" min="' + f + '" max="' + l + '"></label>' +
    '<label class="f half"><span>둘째 날</span><input type="date" id="swB" value="' + addDays(todayYmd(), 1) + '" min="' + f + '" max="' + l + '"></label></div>' +
    '<div class="preview" id="swPrev"></div>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary" data-act="do-swap">일정 교환</button></div>' +
    '</div>', 'misc');
  updateSwapPreview();
}

function updateSwapPreview() {
  const a = document.getElementById('swA'), b = document.getElementById('swB'), p = document.getElementById('swPrev');
  if (!a || !b || !p) return;
  const ea = entryAt(a.value), eb = entryAt(b.value);
  const tag = e => e ? '<span class="chip">' + weekLabel(e) + '</span>' + (e.fast ? '<span class="chip fast">🌙 단식</span>' : '') : '<span class="chip warn">기간 밖</span>';
  p.innerHTML = '<div class="pv"><b>' + fmtShort(a.value) + '</b>' + tag(ea) + '</div><div class="pv"><b>' + fmtShort(b.value) + '</b>' + tag(eb) + '</div>';
}

function openAdd() {
  const [f, l] = range();
  openSheet(sheetHead('하루 / 일주일 추가하기') + '<div class="sheet-body">' +
    '<p class="lead">고른 날 <b>뒤에</b> 하루(또는 일주일)를 끼워 넣습니다. 추가한 날은 앞 날과 같은 식단이 이어지고, 뒤 일정은 그만큼 밀려요.</p>' +
    '<label class="f"><span>기준 날짜</span><input type="date" id="aDate" value="' + todayYmd() + '" min="' + f + '" max="' + l + '"></label>' +
    '<div class="radio-row"><label><input type="radio" name="aN" value="1" checked> 하루 추가</label>' +
    '<label><input type="radio" name="aN" value="7"> 일주일 추가</label></div>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary" data-act="do-add">추가하기</button></div>' +
    '</div>', 'misc');
}

function openMaint() {
  openSheet(sheetHead('유지기간 추가하기') + '<div class="sheet-body">' +
    '<p class="lead">4주 뒤 유지기간을 더 늘립니다. 지금 유지기는 <b>' + (state.maintainDays || 0) + '일</b>이에요.</p>' +
    '<div class="btn-row"><button class="btn primary" data-act="do-maint" data-n="7">1주일</button>' +
    '<button class="btn primary" data-act="do-maint" data-n="14">2주일</button>' +
    '<button class="btn primary" data-act="do-maint" data-n="28">4주일</button></div>' +
    '<p class="hint">유지기에는 단식이 없고 세 끼를 먹습니다.</p>' +
    '</div>', 'misc');
}

function openFast() {
  const [f, l] = range();
  const base = entryAt(todayYmd()) ? todayYmd() : f;
  openSheet(sheetHead('단식일 지정 / 해제 · 주차 변경') + '<div class="sheet-body">' +
    '<p class="lead">날짜를 고르면 그 날의 단식 여부와 주차를 바꿉니다.</p>' +
    '<label class="f"><span>날짜</span><input type="date" id="fDate" value="' + base + '" min="' + f + '" max="' + l + '"></label>' +
    '<div class="preview" id="fPrev"></div>' +
    '<div class="btn-row"><button class="btn primary" data-act="do-fast" data-on="1">단식일로 지정</button>' +
    '<button class="btn ghost" data-act="do-fast" data-on="0">단식일 해제</button></div>' +
    '<h4 class="sec">주차 변경</h4>' +
    '<div class="wk-row">' + [1, 2, 3, 4].map(w => '<button class="wk" data-act="do-week" data-week="' + w + '">' + w + '주차</button>').join('') +
    '<button class="wk" data-act="do-week" data-week="0">유지기</button></div>' +
    '<p class="hint">주차를 바꾸면 그 날의 식단과 허용 식품도 함께 바뀝니다.</p>' +
    '</div>', 'misc');
  updateFastInfo();
}

function updateFastInfo() {
  const el = document.getElementById('fDate');
  const p = document.getElementById('fPrev');
  if (!el || !p) return;
  const e = entryAt(el.value);
  p.innerHTML = e
    ? '<span class="chip">' + weekLabel(e) + '</span>' + (e.fast ? '<span class="chip fast">🌙 단식일</span>' : '<span class="chip">단식일 아님</span>')
    : '<span class="chip warn">프로그램 기간이 아니에요</span>';
}

function openDel() {
  const [f, l] = range();
  openSheet(sheetHead('하루 / 일주일 삭제하기') + '<div class="sheet-body">' +
    '<p class="lead">고른 날부터 하루(또는 일주일)를 일정에서 뺍니다. 뒤 일정이 그만큼 앞으로 당겨져요.</p>' +
    '<label class="f"><span>시작 날짜</span><input type="date" id="dDate" value="' + todayYmd() + '" min="' + f + '" max="' + l + '"></label>' +
    '<div class="radio-row"><label><input type="radio" name="dN" value="1" checked> 하루 삭제</label>' +
    '<label><input type="radio" name="dN" value="7"> 일주일 삭제</label></div>' +
    '<p class="hint">그 날짜의 기록(몸무게·사진)은 일지에 그대로 남습니다.</p>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary danger" data-act="do-del">삭제하기</button></div>' +
    '</div>', 'misc');
}

function openAddText(title, placeholder, onSave) {
  const back = curSheet && (curSheet.kind === 'day' || curSheet.kind === 'foods') && curSheet.meta
    ? Object.assign({ kind: curSheet.kind }, curSheet.meta) : null;
  const backY = document.querySelector('.sheet-body') ? document.querySelector('.sheet-body').scrollTop : 0;
  openSheet(sheetHead(title) + '<div class="sheet-body">' +
    '<input class="text-input" id="txtIn" type="text" placeholder="' + esc(placeholder) + '" maxlength="40">' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary" id="txtSave">추가</button></div>' +
    '</div>', 'prompt');
  const inp = document.getElementById('txtIn');
  const btn = document.getElementById('txtSave');
  if (inp) setTimeout(() => inp.focus(), 80);
  const commit = () => {
    const v = (inp.value || '').trim();
    if (!v) { toast('내용을 적어 주세요'); return; }
    onSave(v, { back, backY });
  };
  if (btn) btn.addEventListener('click', commit);
  if (inp) inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') commit(); });
}

function openMealTime(date, slot) {
  const st = mealSt(date, slot);
  const name = (SLOTS.find(s => s.k === slot) || {}).name || '';
  openSheet(sheetHead(name + ' 시간 기록') + '<div class="sheet-body">' +
    '<p class="lead">' + fmtLong(date) + ' · 먹은 시간을 남겨 두면 나중에 식사 패턴을 볼 수 있어요.</p>' +
    '<label class="f"><span>시간</span><input type="time" id="tmIn" value="' + (st.time || nowHM()) + '"></label>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="do-time-clear" data-date="' + date + '" data-slot="' + slot + '">시간 지우기</button>' +
    '<button class="btn primary" id="tmSave" data-act="do-time" data-date="' + date + '" data-slot="' + slot + '">저장</button></div>' +
    '</div>', 'misc');
}

function openMealCfg(date, slot) {
  const l = logAt(date);
  const cfg = (l.cfg && l.cfg[slot]) || {};
  const name = (SLOTS.find(s => s.k === slot) || {}).name || '';
  openSheet(sheetHead(name + ' 설정') + '<div class="sheet-body">' +
    '<label class="switch-row"><span>이 끼니 건너뛰기</span><label class="switch"><input type="checkbox" id="skipIn" ' + (cfg.skip ? 'checked' : '') + '><span></span></label></label>' +
    '<label class="f"><span>메모</span><input type="text" id="cfgNote" value="' + esc(cfg.note || '') + '" maxlength="60" placeholder="예: 회식이라 일반식"></label>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary" id="cfgSave" data-act="do-cfg" data-date="' + date + '" data-slot="' + slot + '">저장</button></div>' +
    '</div>', 'misc');
}

function openPhoto(date, slot) {
  const st = mealSt(date, slot);
  if (!st.photo) return;
  openSheet(sheetHead('식사 사진') + '<div class="sheet-body">' +
    '<img class="photo-full" src="' + st.photo + '" alt="식사 사진">' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">닫기</button>' +
    '<button class="btn primary danger" data-act="photo-del" data-date="' + date + '" data-slot="' + slot + '">사진 지우기</button></div>' +
    '</div>', 'misc');
}

function openReset() {
  openSheet(sheetHead('전체 기록 지우기') + '<div class="sheet-body">' +
    '<p class="lead">이 기기에 저장된 몸무게·물·식단·사진·메모·설정이 모두 지워집니다. 되돌릴 수 없어요.</p>' +
    '<p class="hint">남겨야 할 기록이 있다면 먼저 <b>데이터 백업하기(JSON)</b>를 해 주세요.</p>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary danger" data-act="do-reset">모두 지우기</button></div>' +
    '</div>', 'misc');
}

function openImportConfirm(st) {
  const days = st.logs ? Object.keys(st.logs).filter(d => st.logs[d] && hasRecordIn(st, d)).length : 0;
  openSheet(sheetHead('백업한 데이터로 복구') + '<div class="sheet-body">' +
    '<p class="lead">이 백업으로 지금 기록을 바꿀까요?</p>' +
    '<ul class="bullets"><li>시작일: ' + (st.startDate ? fmtLong(st.startDate) : '-') + '</li>' +
    '<li>기록: ' + days + '일</li>' +
    '<li>목표 몸무게: ' + (typeof st.targetWeight === 'number' ? st.targetWeight + 'kg' : '설정 안 함') + '</li></ul>' +
    '<p class="hint">지금 이 기기의 기록은 백업 내용으로 바뀝니다.</p>' +
    '<div class="sheet-actions"><button class="btn ghost" data-act="close">취소</button><button class="btn primary" data-act="do-import">복구하기</button></div>' +
    '</div>', 'misc');
  pendingImport = st;
}
let pendingImport = null;

function hasRecordIn(st, d) {
  const l = st.logs[d];
  if (!l) return false;
  if (typeof l.weight === 'number' || (l.water || 0) > 0 || (l.memo || '').trim()) return true;
  if (l.ex && Object.keys(l.ex).length) return true;
  return false;
}

/* ══ 동작 ═══════════════════════════════════════════════════ */
function toggleItem(date, slot, key) {
  const l = logAt(date, true);
  l.meals = l.meals || {};
  const st = l.meals[slot] = l.meals[slot] || {};
  st.done = st.done || {};
  if (st.done[key]) delete st.done[key];
  else { st.done[key] = true; if (!st.time) st.time = nowHM(); }
  save(); refresh();
}

function toggleCustom(date, slot, i) {
  const l = logAt(date, true);
  const arr = (l.custom && l.custom[slot]) || [];
  if (!arr[i]) return;
  arr[i].done = !arr[i].done;
  save(); refresh();
}

function toggleEx(date, k) {
  const l = logAt(date, true);
  l.ex = l.ex || {};
  if (l.ex[k]) delete l.ex[k]; else l.ex[k] = true;
  save(); refresh();
}

function addWater(date, d) {
  const l = logAt(date, true);
  l.water = Math.max(0, (l.water || 0) + d);
  save(); refresh();
}

function openPhotoMenu(date, slot) {
  photoTarget = { date, slot };
  const st = mealSt(date, slot);
  const name = (SLOTS.find(s => s.k === slot) || {}).name || '';
  openSheet(sheetHead(name + ' 사진') + '<div class="sheet-body">' +
    (st.photo ? '<img class="photo-full" src="' + st.photo + '" alt="식사 사진">' : '<p class="lead">' + fmtLong(date) + ' · 먹은 것을 남겨 두면 나중에 식단을 돌아보기 좋아요.</p>') +
    '<div class="sched-list">' +
    '<button class="btn primary" data-act="photo-cam">📷 사진 찍기</button>' +
    '<button class="btn ghost" data-act="photo-pick">🖼️ 앨범에서 고르기</button>' +
    (st.photo ? '<button class="btn ghost danger" data-act="photo-del" data-date="' + date + '" data-slot="' + slot + '">사진 지우기</button>' : '') +
    '</div></div>', 'misc');
}

function pickPhoto(withCamera) {
  const inp = document.getElementById(withCamera ? 'photoInputCam' : 'photoInput');
  if (!inp) return;
  closeSheet();
  inp.value = '';
  inp.click();
}

async function handlePhotoFile(file) {
  if (!file || !photoTarget) return;
  try {
    const data = await compressImage(file);
    const l = logAt(photoTarget.date, true);
    l.meals = l.meals || {};
    const st = l.meals[photoTarget.slot] = l.meals[photoTarget.slot] || {};
    st.photo = data;
    save(); refresh(); toast('사진을 붙였어요');
  } catch (e) {
    toast('사진을 읽지 못했어요. 다른 사진으로 해 보세요.');
  }
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const max = 760;
        let w = img.naturalWidth, h = img.naturalHeight;
        if (Math.max(w, h) > max) { const s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const data = c.toDataURL('image/jpeg', 0.62);
        URL.revokeObjectURL(url);
        resolve(data);
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('read')); };
    img.src = url;
  });
}

function exportData() {
  const payload = { app: 'switchon-diet', version: 1, exportedAt: new Date().toISOString(), state };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '스위치온-백업-' + todayYmd() + '.json';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast('백업 파일을 내려받았어요');
}

function applyImport(st) {
  state = Object.assign(defaultState(), st);
  state.cycle = Object.assign({ on: false, last: '', len: 28, days: 5 }, st.cycle || {});
  state.reminder = Object.assign({ on: false, every: 60, from: 9, to: 21, lastAt: 0 }, st.reminder || {});
  state.ops = Array.isArray(st.ops) ? st.ops : [];
  state.logs = st.logs && typeof st.logs === 'object' ? st.logs : {};
  state.foods = st.foods && typeof st.foods === 'object' ? st.foods : {};
  state.exCustom = Array.isArray(st.exCustom) ? st.exCustom : [];
  _sch = null;
  save();
  closeSheet();
  render();
  toast('백업으로 복구했어요');
}

/* ══ 물 알림 ════════════════════════════════════════════════ */
let reminderTimer = null;
function startReminder() {
  if (reminderTimer) { clearInterval(reminderTimer); reminderTimer = null; }
  if (!state.reminder || !state.reminder.on) return;
  reminderTimer = setInterval(() => checkReminder(false), 60000);
  checkReminder(true);
}
function checkReminder() {
  const r = state.reminder;
  if (!r || !r.on) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const now = new Date();
  const h = now.getHours();
  if (h < r.from || h >= r.to) return;
  if (Date.now() - (r.lastAt || 0) < (r.every || 60) * 60000) return;
  const l = logAt(todayYmd());
  const goal = state.waterGoal || 2000;
  const w = l.water || 0;
  if (w >= goal) return;
  r.lastAt = Date.now(); save();
  try {
    new Notification('물 마실 시간이에요 💧', { body: nf(goal - w) + 'ml 남았어요. 지금 한 잔 어떠세요?', icon: 'icon-192.png', tag: 'switchon-water' });
  } catch (e) { /* 알림 실패는 조용히 넘어간다 */ }
}
async function enableReminder() {
  if (!('Notification' in window)) { toast('이 브라우저는 알림을 지원하지 않아요. 홈 화면에 설치해 보세요.'); return; }
  let p = Notification.permission;
  if (p === 'default') { try { p = await Notification.requestPermission(); } catch (e) { p = 'denied'; } }
  if (p !== 'granted') { toast('알림 권한이 꺼져 있어요. 브라우저 설정에서 알림을 허용해 주세요.'); return; }
  state.reminder.on = true; save(); startReminder(); render(); toast('물 알림을 켰어요');
}
async function notifyTest() {
  if (!('Notification' in window)) { toast('이 브라우저는 알림을 지원하지 않아요.'); return; }
  let p = Notification.permission;
  if (p === 'default') { try { p = await Notification.requestPermission(); } catch (e) { p = 'denied'; } }
  if (p !== 'granted') { toast('알림 권한을 먼저 허용해 주세요.'); return; }
  const goal = state.waterGoal || 2000;
  const w = logAt(todayYmd()).water || 0;
  try {
    new Notification('물 마실 시간이에요 💧', { body: nf(Math.max(0, goal - w)) + 'ml 남았어요. 이렇게 알려 드릴게요.', icon: 'icon-192.png' });
    toast('알림을 보냈어요');
  } catch (e) { toast('알림을 보내지 못했어요'); }
}

/* ══ 렌더 ═══════════════════════════════════════════════════ */
function render() {
  let html = '';
  if (tab === 'today') html = viewToday();
  else if (tab === 'calendar') html = viewCalendar();
  else if (tab === 'graph') html = viewGraph();
  else if (tab === 'journal') html = viewJournal();
  else html = viewSettings();
  document.getElementById('view').innerHTML = html;
  document.querySelectorAll('.tabbar [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

function setTab(t) {
  if (curSheet) closeSheet();
  tab = t;
  render();
  window.scrollTo(0, 0);
}

/* ══ 이벤트 ═════════════════════════════════════════════════ */
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const d = el.dataset;
  const act = d.act;
  switch (act) {
    case 'tab': setTab(d.tab); break;
    case 'close': closeSheet(); break;
    case 'day':
      /* 어떤 이유로 실패해도 조용히 아무 일도 없는 대신 알려 준다 */
      try { openDay(d.date); }
      catch (err) { console.error('openDay failed', err); toast('이 날 상세를 여는 중 문제가 생겼어요. 앱을 새로 고침해 주세요.'); }
      break;
    case 'foods':
      try { openFoods(d.date); }
      catch (err) { console.error('openFoods failed', err); toast('식품 목록을 여는 중 문제가 생겼어요. 앱을 새로 고침해 주세요.'); }
      break;
    case 'protocol': openProtocol(); break;
    case 'check': toggleItem(d.date, d.slot, d.key); break;
    case 'ccheck': toggleCustom(d.date, d.slot, +d.i); break;
    case 'opt': {
      const k = d.date + '|' + d.slot;
      UI.opt[k] = !UI.opt[k];
      refresh();
      break;
    }
    case 'add-item':
      openAddText('항목 추가', '예: 삶은 달걀 2개', (v, ctx) => {
        const l = logAt(d.date, true);
        l.custom = l.custom || {};
        l.custom[d.slot] = l.custom[d.slot] || [];
        l.custom[d.slot].push({ label: v, done: false });
        save(); afterAdd(ctx); toast('항목을 추가했어요');
      });
      break;
    case 'meal-time': openMealTime(d.date, d.slot); break;
    case 'do-time': {
      const inp = document.getElementById('tmIn');
      const l = logAt(d.date, true);
      l.meals = l.meals || {};
      const st = l.meals[d.slot] = l.meals[d.slot] || {};
      st.time = inp ? inp.value : '';
      save(); closeSheet(); refresh();
      break;
    }
    case 'do-time-clear': {
      const l = logAt(d.date, true);
      if (l.meals && l.meals[d.slot]) delete l.meals[d.slot].time;
      save(); closeSheet(); refresh();
      break;
    }
    case 'meal-cfg': openMealCfg(d.date, d.slot); break;
    case 'do-cfg': {
      const skip = document.getElementById('skipIn');
      const note = document.getElementById('cfgNote');
      const l = logAt(d.date, true);
      l.cfg = l.cfg || {};
      l.cfg[d.slot] = { skip: !!(skip && skip.checked), note: note ? note.value.trim() : '' };
      save(); closeSheet(); refresh();
      break;
    }
    case 'meal-photo': openPhotoMenu(d.date, d.slot); break;
    case 'photo-cam': pickPhoto(true); break;
    case 'photo-pick': pickPhoto(false); break;
    case 'photo-view': openPhoto(d.date, d.slot); break;
    case 'photo-del': {
      const l = logAt(d.date, true);
      if (l.meals && l.meals[d.slot]) delete l.meals[d.slot].photo;
      save(); closeSheet(); refresh(); toast('사진을 지웠어요');
      break;
    }
    case 'water': addWater(d.date, +d.d); break;
    case 'ex': toggleEx(d.date, d.k); break;
    case 'ex-add':
      openAddText('운동 추가', '예: 요가', (v, ctx) => {
        const k = 'x' + Date.now().toString(36);
        state.exCustom.push({ k, e: '🤸', n: v });
        const l = logAt(d.date, true);
        l.ex = l.ex || {};
        l.ex[k] = true;
        save(); afterAdd(ctx);
      });
      break;
    case 'food-eye': {
      const k = d.w + '|' + d.type;
      /* 기본 펼침(식품 시트)에서는 첫 누름이 '접기'가 되도록 현재 상태를 먼저 읽는다 */
      const now = (k in UI.food) ? !!UI.food[k] : !!(curSheet && curSheet.kind === 'foods');
      UI.food[k] = !now;
      refresh();
      break;
    }
    case 'food-add':
      openAddText(d.type === 'f' ? '금지 식품 추가' : '허용 식품 추가', '예: 오이 김치', (v, ctx) => {
        addCustomFood(d.w, d.type, v);
        save(); afterAdd(ctx); toast('목록에 넣었어요');
      });
      break;
    case 'food-del': {
      const w = d.w, type = d.type, i = +d.i;
      const f = state.foods[w];
      if (f && f[type] && f[type][i]) { f[type].splice(i, 1); save(); refresh(); }
      break;
    }
    case 'start-today':
      state.startDate = todayYmd(); state.ops = []; state.maintainDays = 14; _sch = null;
      save(); render(); toast('오늘부터 시작해요');
      break;
    case 'go-sched': setTab('settings'); break;
    case 'sched-restart': openRestart(); break;
    case 'do-restart':
      state.startDate = todayYmd(); state.ops = []; state.maintainDays = 14; _sch = null;
      save(); closeSheet(); render(); toast('오늘부터 다시 시작해요');
      break;
    case 'sched-swap': openSwap(); break;
    case 'do-swap': {
      const a = document.getElementById('swA'), b = document.getElementById('swB');
      const av = a ? a.value : '', bv = b ? b.value : '';
      if (!av || !bv) { toast('두 날짜를 골라 주세요'); break; }
      if (av === bv) { toast('서로 다른 날짜를 골라 주세요'); break; }
      if (!entryAt(av) || !entryAt(bv)) { toast('프로그램 기간 안의 날짜를 골라 주세요'); break; }
      state.ops.push({ t: 'swap', a: av, b: bv });
      _sch = null; save(); closeSheet(); render(); toast('두 날짜 일정을 바꿨어요');
      break;
    }
    case 'sched-add': openAdd(); break;
    case 'do-add': {
      const a = document.getElementById('aDate');
      const nEl = document.querySelector('input[name="aN"]:checked');
      const av = a ? a.value : '';
      const n = nEl ? +nEl.value : 1;
      if (!av || !entryAt(av)) { toast('프로그램 기간 안의 날짜를 골라 주세요'); break; }
      state.ops.push({ t: 'insert', after: av, n });
      _sch = null; save(); closeSheet(); render(); toast(n === 7 ? '일주일을 추가했어요' : '하루를 추가했어요');
      break;
    }
    case 'sched-maint': openMaint(); break;
    case 'do-maint': {
      const n = +(d.n || 7);
      state.maintainDays = (state.maintainDays || 0) + n;
      _sch = null; save(); closeSheet(); render(); toast('유지기를 ' + n + '일 늘렸어요');
      break;
    }
    case 'sched-fast': openFast(); break;
    case 'do-fast': {
      const el = document.getElementById('fDate');
      const dv = el ? el.value : '';
      if (!dv || !entryAt(dv)) { toast('프로그램 기간 안의 날짜를 골라 주세요'); break; }
      state.ops.push({ t: 'fast', date: dv, on: d.on === '1' });
      _sch = null; save(); closeSheet(); render(); toast(d.on === '1' ? '단식일로 지정했어요' : '단식일을 해제했어요');
      break;
    }
    case 'do-week': {
      const el = document.getElementById('fDate');
      const dv = el ? el.value : '';
      if (!dv || !entryAt(dv)) { toast('프로그램 기간 안의 날짜를 골라 주세요'); break; }
      const w = +(d.week || 1);
      state.ops.push({ t: 'week', date: dv, week: w });
      _sch = null; save(); closeSheet(); render(); toast((w === 0 ? '유지기' : w + '주차') + '로 바꿨어요');
      break;
    }
    case 'sched-del': openDel(); break;
    case 'do-del': {
      const el = document.getElementById('dDate');
      const nEl = document.querySelector('input[name="dN"]:checked');
      const dv = el ? el.value : '';
      const n = nEl ? +nEl.value : 1;
      if (!dv || !entryAt(dv)) { toast('프로그램 기간 안의 날짜를 골라 주세요'); break; }
      state.ops.push({ t: 'delete', date: dv, n });
      _sch = null; save(); closeSheet(); render(); toast(n === 7 ? '일주일을 뺐어요' : '하루를 뺐어요');
      break;
    }
    case 'export': exportData(); break;
    case 'import': {
      const inp = document.getElementById('importInput');
      inp.value = '';
      inp.click();
      break;
    }
    case 'do-import':
      if (pendingImport) { applyImport(pendingImport); pendingImport = null; }
      break;
    case 'reset': openReset(); break;
    case 'do-reset':
      state = defaultState(); _sch = null;
      localStorage.removeItem(STORE_KEY);
      save(); closeSheet(); render(); toast('모두 지웠어요');
      break;
    case 'reminder-test': notifyTest(); break;
    case 'install': {
      if (deferredPrompt) { deferredPrompt.prompt(); deferredPrompt = null; }
      break;
    }
  }
});

document.addEventListener('change', ev => {
  const el = ev.target;
  if (el.id === 'swA' || el.id === 'swB') { updateSwapPreview(); return; }
  if (el.id === 'fDate') { updateFastInfo(); return; }
  const ed = el.closest('[data-edit]');
  if (!ed) return;
  const k = ed.dataset.edit;
  const date = ed.dataset.date;
  const v = ed.value;
  const num = () => { const n = parseFloat(v); return isNaN(n) ? null : Math.round(n * 10) / 10; };
  if (k === 'weight') {
    const l = logAt(date, true);
    const n = num();
    if (n === null || n <= 0) delete l.weight; else l.weight = n;
    save(); refresh();
    return;
  }
  if (k === 'water') {
    const l = logAt(date, true);
    const n = parseInt(v, 10);
    if (!n || n <= 0) delete l.water; else l.water = n;
    save(); refresh();
    return;
  }
  if (k === 'exMin') {
    const l = logAt(date, true);
    const n = parseInt(v, 10);
    if (!n) delete l.exMin; else l.exMin = n;
    save();
    return;
  }
  if (k === 'startDate') {
    if (!v) return;
    state.startDate = v; _sch = null; save(); render(); toast('시작일을 ' + fmtLong(v) + '로 바꿨어요');
    return;
  }
  if (k === 'startWeight' || k === 'targetWeight') {
    const n = num();
    if (n === null) state[k] = null; else state[k] = n;
    save(); render();
    return;
  }
  if (k === 'waterGoal') {
    const n = parseInt(v, 10);
    state.waterGoal = n && n >= 500 ? n : 2000;
    save(); render();
    return;
  }
  if (k === 'cycleOn') { state.cycle.on = !!ed.checked; save(); render(); return; }
  if (k === 'cycleLast') { state.cycle.last = v; save(); render(); return; }
  if (k === 'cycleLen') { state.cycle.len = clamp(parseInt(v, 10) || 28, 20, 45); save(); render(); return; }
  if (k === 'cycleDays') { state.cycle.days = clamp(parseInt(v, 10) || 5, 2, 10); save(); render(); return; }
  if (k === 'remOn') {
    if (ed.checked) enableReminder();
    else { state.reminder.on = false; save(); startReminder(); render(); toast('물 알림을 껐어요'); }
    return;
  }
  if (k === 'remEvery') { state.reminder.every = parseInt(v, 10) || 60; save(); return; }
  if (k === 'remFrom') { state.reminder.from = clamp(parseInt(v, 10) || 0, 0, 23); save(); return; }
  if (k === 'remTo') { state.reminder.to = clamp(parseInt(v, 10) || 21, 1, 24); save(); return; }
});

document.addEventListener('input', ev => {
  const ed = ev.target.closest('[data-edit="memo"]');
  if (!ed) return;
  clearTimeout(memoTimer);
  const date = ed.dataset.date, val = ed.value;
  memoTimer = setTimeout(() => {
    const l = logAt(date, true);
    l.memo = val;
    save();
  }, 350);
});

['photoInput', 'photoInputCam'].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('change', ev => handlePhotoFile(ev.target.files && ev.target.files[0]));
});

document.getElementById('importInput').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  if (!f) return;
  try {
    const txt = await f.text();
    const obj = JSON.parse(txt);
    const st = obj && obj.state ? obj.state : obj;
    if (!st || typeof st !== 'object' || !st.startDate) throw new Error('bad');
    openImportConfirm(st);
  } catch (e) {
    toast('백업 파일을 읽지 못했어요. 스위치온 백업 JSON인지 확인해 주세요.');
  }
});

document.getElementById('sheet').addEventListener('click', ev => {
  if (ev.target.id !== 'sheet') return;
  /* 방금 시트를 연 탭이 그대로 배경 클릭으로 잡혀 바로 닫히지 않게 */
  if (Date.now() - sheetOpenedAt < 350) return;
  closeSheet();
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && curSheet) { closeSheet(); return; }
  /* Enter/Space로도 data-act 요소를 누를 수 있게 */
  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const t = ev.target;
  if (!t || !t.dataset || !t.dataset.act) return;
  if (t.tagName === 'BUTTON' || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
  ev.preventDefault();
  t.click();
});

/* ══ 시작 ═══════════════════════════════════════════════════ */
loadState();
save();
render();
startReminder();

window.addEventListener('beforeinstallprompt', ev => {
  ev.preventDefault();
  deferredPrompt = ev;
  if (tab === 'settings') render();
});

/* 서비스 워커 — 네트워크 우선 */
if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      try { reg.update(); } catch (e) { }
    }).catch(() => { });
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      location.reload();
    });
  });
}

/* 자정이 지나면 오늘 화면을 새로 그린다 */
let lastDay = todayYmd();
setInterval(() => {
  const t = todayYmd();
  if (t !== lastDay) { lastDay = t; if (tab === 'today') render(); }
}, 60000);
