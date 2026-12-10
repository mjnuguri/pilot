// Pilot — 국내·미국주식 모의투자 자동매매 연구실
// 전략 엔진은 서버 봇과 같은 파일(supabase/functions/kis-bot/strategies.js)을 써요.
import { STRATS, GROUPS, COST, backtest, defaults } from "./supabase/functions/kis-bot/strategies.js?v=6";

const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const won = x => x == null || isNaN(x) ? "-" : Math.round(x).toLocaleString("ko-KR");
const pct = (x, d = 1) => x == null || isNaN(x) ? "-" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(d)}%`;
const usd = x => x == null || isNaN(x) ? "-" : (+x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (x, mkt) => mkt === "US" ? `$${usd(x)}` : `${won(x)}원`;
const priceOnly = (x, mkt) => mkt === "US" ? `$${usd(x)}` : won(x);
const sign = x => x > 0 ? "up" : x < 0 ? "dn" : "";
const CFG = window.MONEYBOOK_CONFIG || {};
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };

// ---------- 종목 목록 (코스피·코스닥) ----------
const KRX = [];
const POP = ["005930", "000660", "035420", "005380", "035720", "373220", "068270", "069500", "229200", "105560"];
fetch("krx.json?v=1").then(r => r.json()).then(L => { L.forEach(([c, n, m]) => KRX.push({ code: c, name: n, mkt: m })); render(); }).catch(() => {});
// 미국주식: 많이 찾는 종목·ETF 목록 + 목록에 없으면 티커로 직접
const US = [];
const POP_US = ["AAPL", "NVDA", "TSLA", "SPY", "QQQ"];
fetch("us.json?v=1").then(r => r.json()).then(L => { L.forEach(([c, n, en]) => US.push({ code: c, name: n, en, mkt: "US" })); render(); }).catch(() => {});
const TICKER = /^[A-Z][A-Z.\-]{0,9}$/;
const byCode = (c, mkt) => mkt === "US" ? (US.find(x => x.code === c) || (TICKER.test(c) ? { code: c, name: c, mkt: "US" } : null)) : (KRX.find(x => x.code === c) || (!mkt && US.find(x => x.code === c)));
const isUSm = m => m === "US";
function search(q) {
  q = q.trim().toLowerCase(); if (!q) return [...POP.slice(0, 6).map(c => byCode(c)), ...POP_US.map(c => byCode(c, "US"))].filter(Boolean);
  const e = [], a = [], b = [];
  for (const x of [...KRX, ...US]) {
    const n = x.name.toLowerCase(), c = x.code.toLowerCase(), en = (x.en || "").toLowerCase();
    if (c === q || n === q || en === q) e.push(x); else if (c.startsWith(q) || n.startsWith(q) || en.startsWith(q)) a.push(x); else if (n.includes(q) || en.includes(q)) b.push(x);
  }
  a.sort((x, y) => x.name.length - y.name.length);
  const r = [...e, ...a, ...b].slice(0, 8);
  const Q = q.toUpperCase();
  if (TICKER.test(Q) && !/\d/.test(Q) && !r.some(x => x.code === Q)) r.push({ code: Q, name: `${Q} (티커로 찾기)`, mkt: "US", custom: true });
  return r;
}
// 미국 종목: 거래소(NAS·NYS·AMS)와 이름을 서버에서 확인
async function resolveUS(code) {
  const j = await bot("bars", { code, mkt: "US", range: "1y" });
  if (!j.bars || j.bars.length < 30) throw new Error(`${code}: 미국 종목을 찾지 못했거나 시세가 부족해요`);
  BARS.set(`US:${code}|1y`, j.bars);
  return j;
}

// ---------- 상태 ----------
const S = {
  user: null, guest: LS.get("pl:guest", false), view: LS.get("pl:view", "home"), authErr: "",
  st: null, set: null, rules: [], orders: [], equity: [], dry: null, busy: {},
  bt: LS.get("pl:bt", { code: "005930", name: "삼성전자", mkt: "KS", strategy: "ma", params: defaults("ma"), range: "3y", sl: 5, tp: 0 }),
  btRes: null, btBars: null, btCmp: null, pick: null, q: "", ord: { code: "", name: "", side: "buy", qty: 1, type: "market", price: "" }, quote: null,
  ruleNew: null, ai: [], aiSel: null, learn: [], push: { on: false, prefs: {} },
};
// 알림에서 열 때 ?v=ai 처럼 화면을 정해요
{ const v = new URLSearchParams(location.search).get("v"); if (v && ["home", "rules", "ai", "bt", "orders", "set"].includes(v)) { S.view = v; history.replaceState(null, "", location.pathname); } }

// ---------- 서버 ----------
async function jwt() { const { data } = await sb.auth.getSession(); return data.session?.access_token || ""; }
async function bot(op, body = {}) {
  const t = await jwt();
  const r = await fetch(CFG.supabaseUrl + "/functions/v1/kis-bot", { method: "POST", headers: { "Content-Type": "application/json", apikey: CFG.supabaseAnonKey, ...(t ? { Authorization: "Bearer " + t } : {}) }, body: JSON.stringify({ op, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `서버 오류 (${r.status})`);
  return j;
}
const BARS = new Map();
async function getBars(code, mkt, range) {
  const k = `${mkt === "US" ? "US:" : ""}${code}|${range}`; if (BARS.has(k)) return BARS.get(k);
  const j = await bot("bars", { code, mkt, range });
  if (!j.bars || j.bars.length < 30) throw new Error("이 종목은 과거 시세가 충분하지 않아요");
  BARS.set(k, j.bars); return j.bars;
}

async function loadAll() {
  if (!S.user) return;
  const [st, set, rules, orders, eq, ai, learn] = await Promise.all([
    bot("status", { us: LS.get("pl:us", false) }).catch(e => ({ error: e.message })),
    sb.from("pilot_settings").select("*").eq("user_id", S.user.id).maybeSingle(),
    sb.from("pilot_rules").select("*").order("created_at"),
    sb.from("pilot_orders").select("*").order("at", { ascending: false }).limit(60),
    sb.from("pilot_equity").select("*").order("day").limit(400),
    sb.from("pilot_ai").select("*").order("at", { ascending: false }).limit(20),
    sb.from("pilot_learn").select("*").order("at", { ascending: false }).limit(30),
  ]);
  S.ai = ai.data || []; S.learn = learn.data || [];
  await loadPush();
  const wantUS = (rules.data || []).some(r => r.mkt === "US") || !!set.data?.us_on;
  if (wantUS !== LS.get("pl:us", false)) { LS.set("pl:us", wantUS); if (wantUS && !st.us && !st.us_error && st.configured) Object.assign(st, await bot("status", { us: true }).catch(() => ({}))); }
  S.st = st; S.set = set.data || null; S.rules = rules.data || []; S.orders = orders.data || []; S.equity = eq.data || [];
  render();
}

// ---------- 공통 조각 ----------
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 3200); }
const TABS = [["home", "홈", "◉"], ["rules", "전략", "⚙︎"], ["ai", "AI 부서", "✦"], ["bt", "백테스트", "↗"], ["orders", "주문", "⇅"], ["set", "설정", "☰"]];
function nav() {
  const tabs = S.user ? TABS : TABS.filter(t => t[0] === "bt");
  return `<nav class="tabs">${tabs.map(([k, l, i]) => `<button data-view="${k}" aria-current="${S.view === k}"><b>${i}</b><span>${l}</span></button>`).join("")}</nav>`;
}
function stockPicker(id, cur) {
  const open = S.pick === id;
  return `<div class="picker">
    <button class="pick-btn" data-pick="${id}">${cur && cur.code ? `<b>${cur.mkt === "US" ? "🇺🇸 " : ""}${esc(cur.name)}</b> <small>${esc(cur.code)}</small>` : "종목 고르기"}<i>⌄</i></button>
    ${open ? `<div class="pick-pop"><input id="pick-q" placeholder="이름 · 6자리 코드 · 미국 티커(AAPL)" value="${esc(S.q)}" autocomplete="off">
      <div class="pick-list">${search(S.q).map(x => `<button data-pickset="${id}" data-code="${x.code}" data-mkt="${x.mkt}">${esc(x.name)} <small>${x.mkt === "US" ? `🇺🇸 ${x.code}${x.en ? ` · ${esc(x.en)}` : ""}` : `${x.code} · ${x.mkt === "KQ" ? "코스닥" : "코스피"}`}</small></button>`).join("") || `<p class="muted">찾는 종목이 없어요</p>`}</div></div>` : ""}
  </div>`;
}
function paramInputs(sid, P, pre) {
  return STRATS[sid].params.map(p => `<label class="fld"><span>${esc(p.label)}</span><input type="number" inputmode="decimal" data-param="${pre}" data-k="${p.k}" value="${P[p.k] ?? p.def}" min="${p.min}" max="${p.max}" step="${p.step}"></label>`).join("");
}
const stratSelect = (cur, attr) => GROUPS.map(([g, gl]) => `<p class="sgroup">${esc(gl)}</p><div class="strats">${Object.entries(STRATS).filter(([, s]) => s.group === g).map(([k, s]) => `<button ${attr}="${k}" aria-pressed="${cur === k}"><b>${s.icon}</b>${esc(s.name)}<small>${s.when === "intraday" ? "장중" : "종가"}</small></button>`).join("")}</div>`).join("");
const paramText = (sid, P) => (STRATS[sid]?.params || []).map(p => `${p.label.split(/[(:]/)[0].trim()} ${P?.[p.k] ?? p.def}`).join(" · ");

// ---------- 화면 ----------
function render() {
  const app = $("#app");
  if (!S.user && !S.guest) { app.innerHTML = loginHtml(); return; }
  if (!S.user && S.view !== "bt") S.view = "bt";
  const body = { home: homeHtml, rules: rulesHtml, ai: aiHtml, bt: btHtml, orders: ordersHtml, set: setHtml }[S.view] || homeHtml;
  app.innerHTML = `<header class="top"><h1>Pilot<span>모의투자</span></h1>${S.user ? `<span class="pill ${S.set?.bot_on ? "on" : ""}">${S.set?.bot_on ? "● 봇 켜짐" : "○ 봇 꺼짐"}</span>` : `<button class="pill" data-act="to-login">로그인</button>`}</header>
    <main>${body()}</main>${nav()}`;
  if (S.pick) { const i = $("#pick-q"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  if (S.view === "bt" && S.btRes) drawBt();
}

function loginHtml() {
  return `<div class="login"><div class="logo">✈︎</div><h1>Pilot</h1><p>국내·미국주식 모의투자 자동매매 연구실</p>
    <form id="login"><input id="em" type="email" placeholder="이메일" autocomplete="username" required><input id="pw" type="password" placeholder="비밀번호" autocomplete="current-password" required>
    ${S.authErr ? `<p class="err">${esc(S.authErr)}</p>` : ""}<button class="btn primary">로그인</button></form>
    <p class="muted">Money·Pulse와 같은 계정이에요.</p>
    <button class="btn ghost" data-act="guest">로그인 없이 백테스트만 해 보기</button>
    <p class="fine">모의투자(가상 돈) 전용이에요. 투자 권유나 수익 보장이 아니에요.</p></div>`;
}

// 홈
function homeHtml() {
  const st = S.st;
  if (!st) return `<div class="card"><p class="muted">불러오는 중…</p></div>`;
  let h = "";
  if (st.error && !st.configured && st.owner === undefined) h += `<div class="card warn">${esc(st.error)}</div>`;
  if (st.owner === null || st.owner === false) {
    h += `<div class="card"><h2>봇 주인 등록</h2>${st.owner === false ? `<p>이 봇은 이미 다른 계정에 등록돼 있어요. 등록한 계정으로 로그인해 주세요.</p>` : `<p>이 계정을 봇 주인으로 등록하면, 모의계좌를 이 계정에서만 보고 주문할 수 있어요.</p><button class="btn primary" data-act="claim">이 계정으로 등록</button>`}</div>`;
    return h;
  }
  if (!st.configured) h += setupGuide();
  else if (st.error) h += `<div class="card warn"><b>증권사 연결 오류</b><p>${esc(st.error)}</p></div>`;
  const B = st.balance;
  if (B) {
    const start = S.equity[0]?.total;
    h += `<div class="card acct"><div class="acct-top"><span class="muted">모의계좌 ${esc(st.account)}</span><button class="link" data-act="refresh">새로고침</button></div>
      <div class="big">${won(B.total)}<small>원</small></div>
      <div class="kv"><span>평가손익</span><b class="${sign(B.pl)}">${won(B.pl)}원 ${B.buy ? `(${pct(B.pl / B.buy)})` : ""}</b></div>
      <div class="kv"><span>예수금</span><b>${won(B.cash)}원</b></div>
      <div class="kv"><span>주식 평가</span><b>${won(B.stock)}원</b></div>
      ${start ? `<div class="kv"><span>기록 시작 대비</span><b class="${sign(B.total - start)}">${pct(B.total / start - 1)}</b></div>` : ""}
      ${S.equity.length > 1 ? `<div id="eq-mini">${miniLine(S.equity.map(e => +e.total))}</div>` : ""}</div>`;
    h += `<div class="card"><h2>보유 종목 <small>${B.holdings.length}</small></h2>${B.holdings.length ? `<div class="rows">${B.holdings.map(x => `<div class="row"><div><b>${esc(x.name)}</b><small>${x.code} · ${x.qty}주 · 평단 ${won(x.avg)}</small></div><div class="r"><b>${won(x.value)}</b><small class="${sign(x.pl)}">${won(x.pl)} (${pct(x.rate)})</small></div></div>`).join("")}</div>` : `<p class="muted">보유 종목이 없어요.</p>`}</div>`;
  }
  h += usCard();
  h += aiMini();
  h += botCard();
  h += usBotCard();
  const today = S.orders.filter(o => o.mkt === "US" ? o.day === st.ny?.day : o.day === st.now?.day);
  h += `<div class="card"><h2>오늘 주문 <small>${today.length}</small></h2>${today.length ? orderRows(today) : `<p class="muted">오늘 낸 주문이 없어요.</p>`}</div>`;
  h += `<p class="fine">모의투자 계좌(가상 돈)로만 주문해요. 백테스트와 모의 결과는 실제 수익을 보장하지 않아요.</p>`;
  return h;
}
function usCard() {
  const st = S.st, U = st?.us;
  if (!st?.configured || !LS.get("pl:us", false)) return "";
  if (!U) return `<div class="card warn"><b>🇺🇸 미국주식 계좌를 못 불러왔어요</b><p>${esc(st.us_error || "잠시 뒤 새로고침해 주세요")}</p><p class="muted">모의투자 신청 때 해외주식도 신청했는지 KIS Developers에서 확인해 주세요.</p></div>`;
  return `<div class="card acct"><div class="acct-top"><span class="muted">🇺🇸 미국주식 (달러)</span><button class="link" data-act="refresh">새로고침</button></div>
    <div class="big">${U.total == null ? `$${usd(U.stock)}<small> 주식 평가</small>` : `$${usd(U.total)}`}</div>
    <div class="kv"><span>평가손익</span><b class="${sign(U.pl)}">$${usd(U.pl)} ${U.buy ? `(${pct(U.pl / U.buy)})` : ""}</b></div>
    <div class="kv"><span>주문 가능 달러</span><b>${U.cash == null ? "-" : `$${usd(U.cash)}`}</b></div>
    <div class="kv"><span>주식 평가</span><b>$${usd(U.stock)}</b></div>
    ${U.holdings.length ? `<div class="rows">${U.holdings.map(x => `<div class="row"><div><b>${esc(x.name)}</b><small>${x.code} · ${x.qty}주 · 평단 $${usd(x.avg)}</small></div><div class="r"><b>$${usd(x.value)}</b><small class="${sign(x.pl)}">$${usd(x.pl)} (${pct(x.rate)})</small></div></div>`).join("")}</div>` : `<p class="muted">미국 보유 종목이 없어요.</p>`}</div>`;
}
function usBotCard() {
  const set = S.set || {}, n = S.rules.filter(r => r.active && r.mkt === "US").length;
  if (!n && !set.us_on) return "";
  const lr = S.st?.last_run_us, items = (S.dryUS || lr)?.items || [];
  return `<div class="card bot"><div class="bot-top"><div><h2>🇺🇸 미국장 봇</h2><p class="muted">미국장(뉴욕 09:30~16:00 · 한국 시간 밤 11:30~새벽 6:00, 서머타임 땐 한 시간 빨라요) 5분마다 미국 규칙 ${n}개를 확인해요</p></div>
      <button class="switch ${set.us_on ? "on" : ""}" data-act="us-toggle" role="switch" aria-checked="${!!set.us_on}" ${S.st?.configured ? "" : "disabled"}><i></i></button></div>
    <ul class="bullets"><li>모의투자는 미국주식 시장가 주문이 안 돼서, <b>현재가보다 0.5% 유리한 지정가</b>로 내요 (사기 +0.5%, 팔기 −0.5%). 그래도 안 맞으면 그날 미체결로 남아요</li>
      <li>종가 전략은 마감 30분 전(뉴욕 15:30)부터 판단해요 · 1회 $${usd(set.us_budget ?? 1000)} · 손절·최대 종목·하루 주문 수는 국내와 같은 설정을 따로 적용해요</li><li>AI 아침 회의는 국내장만 봐요. 자가학습은 미국 규칙도 같이 봐요</li></ul>
    <div class="btns"><button class="btn" data-act="dry-us" ${S.st?.configured && n ? "" : "disabled"}>${S.busy.dryUS ? "점검 중…" : "지금 점검 (주문 안 함)"}</button></div>
    ${items.length ? `<div class="runlog"><p class="muted">${S.dryUS ? "방금 점검 결과" : `마지막 실행 ${new Date(lr.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}</p>
      ${items.map(x => `<div class="run ${x.act || ""}"><b>${esc(x.name)}</b> <small>${esc(x.strategy || "")}</small><span>${x.act ? (x.act === "buy" ? "매수 " : "매도 ") : ""}${esc(x.note || "")}${x.why ? ` — ${esc(x.why)}` : ""}</span></div>`).join("")}</div>` : ""}
  </div>`;
}
function botCard() {
  const set = S.set || {}, lr = S.st?.last_run, act = S.rules.filter(r => r.active && r.mkt !== "US").length;
  const items = (S.dry || lr)?.items || [];
  return `<div class="card bot"><div class="bot-top"><div><h2>🇰🇷 국내장 봇</h2><p class="muted">장중(평일 09:00~15:20) 5분마다 규칙 ${act}개를 확인해요</p></div>
      <button class="switch ${set.bot_on ? "on" : ""}" data-act="bot-toggle" role="switch" aria-checked="${!!set.bot_on}" ${S.st?.configured ? "" : "disabled"}><i></i></button></div>
    <ul class="bullets"><li>변동성 돌파(장중 전략)는 장중에 바로, 나머지(종가 전략)는 15:00 이후에 판단해요</li>${set.ai_gate ? `<li>AI 운용위원회가 '보류'한 종목은 사지 않아요</li>` : ""}<li>손절 ${((+set.stop_loss || 0) * 100).toFixed(1)}%${+set.take_profit ? ` · 익절 ${(+set.take_profit * 100).toFixed(1)}%` : ""} · 1회 ${won(set.budget)}원 · 최대 ${set.max_positions ?? "-"}종목 · 하루 ${set.max_orders ?? "-"}건</li></ul>
    <div class="btns"><button class="btn" data-act="dry" ${S.st?.configured && act ? "" : "disabled"}>${S.busy.dry ? "점검 중…" : "지금 점검 (주문 안 함)"}</button></div>
    ${items.length ? `<div class="runlog"><p class="muted">${S.dry ? "방금 점검 결과 (최신 일봉 기준)" : `마지막 실행 ${new Date(lr.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}</p>
      ${items.map(x => `<div class="run ${x.act || ""}"><b>${esc(x.name)}</b> <small>${esc(x.strategy || "")}</small><span>${x.act ? (x.act === "buy" ? "매수 " : "매도 ") : ""}${esc(x.note || "")}${x.why ? ` — ${esc(x.why)}` : ""}</span></div>`).join("")}</div>` : ""}
  </div>`;
}
function setupGuide() {
  return `<div class="card guide"><h2>증권사 연결하기 (한 번만)</h2>
    <ol>
      <li>한국투자증권 계좌가 없으면 앱에서 비대면으로 만들어요.</li>
      <li><b>KIS Developers</b>(apiportal.koreainvestment.com)에 로그인 → <b>모의투자 신청</b>. 모의계좌 번호(8자리-2자리)가 나와요.</li>
      <li>같은 사이트에서 <b>모의투자용 앱키·앱시크릿</b>을 발급받아요. 실전투자용이 아니라 모의투자용이어야 해요.</li>
      <li>맥 터미널에서 아래 명령의 <code>…</code> 자리에 직접 넣고 실행해요. 키는 서버에만 저장되고 앱이나 채팅에는 나오지 않아요.</li>
    </ol>
    <pre>npx supabase@2 secrets set --project-ref qydxvhydponohecpkfks KIS_APP_KEY=… KIS_APP_SECRET=… KIS_ACCOUNT=12345678-01</pre>
    <p class="muted">넣고 나서 '새로고침'을 누르면 모의계좌 잔고가 보여요. 그전에도 백테스트와 전략 만들기는 할 수 있어요.</p>
    <button class="btn" data-act="refresh">새로고침</button></div>`;
}
function orderRows(list) {
  return `<div class="rows">${list.map(o => `<div class="row"><div><b>${o.mkt === "US" ? "🇺🇸 " : ""}${esc(o.name || o.code)}</b> <span class="tag ${o.side}">${o.side === "buy" ? "매수" : "매도"}</span> <span class="tag">${o.kind === "auto" ? "자동" : "수동"}</span>
    <small>${new Date(o.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ${o.qty}주 · ${money(o.price, o.mkt)}${o.reason ? ` · ${esc(o.reason)}` : ""}</small></div>
    <div class="r">${o.ok ? `<small class="ok">접수</small>` : `<small class="bad" title="${esc(o.msg)}">실패</small>`}</div></div>${o.ok ? "" : `<p class="errline">${esc(o.msg || "")}</p>`}`).join("")}</div>`;
}
function miniLine(v, w = 320, h = 54) {
  if (v.length < 2) return "";
  const lo = Math.min(...v), hi = Math.max(...v), y = x => h - 4 - (x - lo) / ((hi - lo) || 1) * (h - 8);
  const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${y(x).toFixed(1)}`).join(" ");
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="mini"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}

// 전략(규칙)
function rulesHtml() {
  let h = `<div class="card"><h2>내 규칙 <small>${S.rules.length}</small></h2><p class="muted">종목 하나에 전략 하나. 켜 둔 규칙만 봇이 따라요.</p>`;
  h += S.rules.length ? `<div class="rules">${S.rules.map(r => `<div class="rule ${r.active ? "" : "off"}">
      <div class="rule-top"><div><b>${r.mkt === "US" ? "🇺🇸 " : ""}${esc(r.name)}</b> <small>${r.code}</small>${r.off_by === "learn" && !r.active ? ` <span class="tag">자가학습이 끔</span>` : ""}</div><button class="switch sm ${r.active ? "on" : ""}" data-rule-toggle="${r.id}" role="switch" aria-checked="${r.active}"><i></i></button></div>
      <div class="rule-s">${STRATS[r.strategy]?.icon || ""} ${esc(STRATS[r.strategy]?.name || r.strategy)} <small>${esc(paramText(r.strategy, r.params))}</small></div>
      <div class="btns"><button class="btn sm" data-rule-bt="${r.id}">백테스트</button><button class="btn sm ghost" data-rule-del="${r.id}">삭제</button></div></div>`).join("")}</div>`
    : `<p class="muted">아직 규칙이 없어요. 아래에서 만들거나, 백테스트에서 '이 설정으로 규칙 만들기'를 눌러요.</p>`;
  h += `</div>`;
  const n = S.ruleNew;
  if (!n) h += `<button class="btn primary wide" data-act="rule-new">+ 규칙 만들기</button>`;
  else h += `<div class="card"><h2>새 규칙</h2>${stockPicker("rule", n)}
      <h3>전략</h3>${stratSelect(n.strategy, "data-rule-strat")}<p class="desc">${esc(STRATS[n.strategy].desc)}</p>
      <div class="grid2">${paramInputs(n.strategy, n.params, "rule")}</div>
      <div class="btns"><button class="btn primary" data-act="rule-save">저장</button><button class="btn ghost" data-act="rule-cancel">취소</button></div></div>`;
  h += `<div class="card"><h2>전략 설명 <small>${Object.keys(STRATS).length}개</small></h2>${GROUPS.map(([g, gl]) => `<h3>${esc(gl)}</h3>${Object.values(STRATS).filter(s => s.group === g).map(s => `<div class="sdesc"><b>${s.icon} ${esc(s.name)}</b> <span class="tag">${s.when === "intraday" ? "장중" : "종가"}</span><p>${esc(s.desc)}</p></div>`).join("")}`).join("")}</div>`;
  return h;
}

// AI 부서
const stanceCls = v => ({ "상승": "up", "공격": "up", "하락": "dn", "방어": "dn", "불안": "warn", "높음": "warn", "나쁨": "dn", "좋음": "up", "안 맞음": "dn", "잘 맞음": "up" }[v] || "");
const kst = iso => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const nameOf = (code, fallback) => S.rules.find(r => r.code === code)?.name || byCode(code)?.name || fallback || code;
function todayAm() { const d = S.st?.now?.day; return S.ai.find(a => a.kind === "morning" && a.day === d); }
function aiMini() {
  const am = todayAm();
  if (!am) return S.rules.some(r => r.active) ? `<div class="card ai-mini"><h2>✦ AI 부서</h2><p class="muted">오늘 아침 회의가 아직 없어요. 평일 08:40에 자동으로 열려요.</p><button class="btn sm" data-view="ai">AI 부서 보기</button></div>` : "";
  const hold = am.verdicts.filter(v => !v.go);
  return `<div class="card ai-mini" data-view="ai" role="button"><h2>✦ 오늘 아침 회의 <span class="badge ${stanceCls(am.summary?.stance)}">${esc(am.summary?.stance || "-")}</span></h2>
    <p>${esc(am.summary?.title || "")}</p><p class="muted">진행 ${am.verdicts.length - hold.length} · 보류 ${hold.length}${hold.length ? ` (${hold.map(v => esc(v.name)).join(", ")})` : ""}</p></div>`;
}
function aiHtml() {
  const set = S.set || {}, owner = S.st?.owner === true;
  let h = `<div class="card"><h2>AI 부서</h2>
    <p class="muted">부서 다섯 곳이 시장·뉴스·차트·리스크·전략 성과를 보고, 운용위원회가 종목마다 '진행/보류'를 정해요. 장이 끝나면 복기팀이 일지를 쓰고 전략 숫자를 다시 맞춰 봐요. 평일 08:40·15:40에 자동으로 열려요.</p>
    <div class="depts-row"><span>📊 시장</span><span>📰 뉴스</span><span>📈 차트</span><span>🛡 리스크</span><span>🧪 전략</span><span>🏛 위원회</span><span>📝 복기</span></div>
    <div class="btns"><button class="btn primary" data-ai-run="morning" ${owner && !S.busy.ai ? "" : "disabled"}>${S.busy.ai === "morning" ? "회의 중… (30초~1분)" : "아침 회의 열기"}</button>
      <button class="btn" data-ai-run="evening" ${owner && !S.busy.ai ? "" : "disabled"}>${S.busy.ai === "evening" ? "복기 중… (30초~1분)" : "복기하기"}</button></div>
    <label class="toggle"><span><b>위원회 '보류'를 봇이 따르기</b><small>켜면 오늘 아침 회의에서 보류된 종목은 사지 않아요. 팔기·손절은 그대로 해요.</small></span>
      <button class="switch ${set.ai_gate ? "on" : ""}" data-act="ai-gate" role="switch" aria-checked="${!!set.ai_gate}" ${S.set ? "" : "disabled"}><i></i></button></label>
    ${owner ? "" : `<p class="muted">홈에서 봇 주인 등록을 먼저 해 주세요.</p>`}${S.rules.some(r => r.active) ? "" : `<p class="muted">켜 둔 규칙이 없으면 자동 회의는 열리지 않아요.</p>`}</div>`;
  h += learnHtml();
  if (!S.ai.length) return h + `<div class="card"><p class="muted">아직 회의 기록이 없어요.</p></div>` + aiFine();
  const sel = S.ai.find(a => a.id === S.aiSel) || S.ai[0];
  h += `<div class="chips">${S.ai.slice(0, 12).map(a => `<button data-ai-sel="${a.id}" aria-pressed="${a.id === sel.id}">${a.day.slice(5).replace("-", "/")} ${a.kind === "morning" ? "아침" : "저녁"}${a.manual ? "·직접" : ""}</button>`).join("")}</div>`;
  h += sel.kind === "morning" ? amHtml(sel) : pmHtml(sel);
  return h + aiFine();
}
const LACT = { tune: ["숫자 조정", ""], switch: ["전략 바꿈", "warn"], switch_on: ["전략 바꿔 다시 켬", "up"], on: ["다시 켬", "up"], off: ["끔", "dn"] };
const ruleTxt = x => x ? `${STRATS[x.strategy]?.icon || ""} ${STRATS[x.strategy]?.name || x.strategy} · ${paramText(x.strategy, x.params)}${x.active === false ? " (꺼짐)" : ""}` : "";
function learnHtml() {
  const s = S.set || {}, on = !!s.auto_learn;
  let h = `<div class="card"><div class="bot-top"><div><h2>🧠 자동 자가학습</h2><p class="muted">평일 15:40 복기 때 규칙마다 3년 일봉을 다시 검증해서, <b>검증 구간에서도 확실히 나을 때만</b> 스스로 바꿔요.</p></div>
      <button class="switch ${on ? "on" : ""}" data-act="learn-toggle" role="switch" aria-checked="${on}" ${S.set ? "" : "disabled"}><i></i></button></div>
    <ul class="bullets"><li><b>숫자 조정</b>: 같은 전략에서 더 나은 숫자로</li><li><b>전략 바꿈</b>: 지금 전략이 검증 구간에서 약하고, 다른 전략이 학습·검증 구간 모두 낫고 실제로 수익이 났을 때</li><li><b>끔</b>: 검증 구간 -15% 아래인데 대안이 없을 때 · 나중에 회복하면 <b>다시 켬</b></li>
      <li>안전장치: 한 규칙은 7일에 한 번만 바꿔요 · 보유 중인 종목은 전략을 바꾸거나 끄지 않아요 · 하루 변경 수 한도 · 바뀌면 알림 · 언제든 되돌리기</li></ul>
    ${on ? `<label class="toggle sm"><span><b>전략 갈아타기 허용</b><small>끄면 숫자 조정·끄기·다시 켜기만 해요</small></span><button class="switch sm ${s.learn_switch !== false ? "on" : ""}" data-act="learn-switch" role="switch" aria-checked="${s.learn_switch !== false}"><i></i></button></label>
      <label class="toggle sm"><span><b>하루 최대 변경</b><small>한 번 복기에서 바꿀 수 있는 규칙 수</small></span><span class="stepper"><button class="btn sm" data-learn-max="-1">−</button><b>${s.learn_max ?? 3}</b><button class="btn sm" data-learn-max="1">+</button></span></label>` : ""}
  </div>`;
  if (S.learn.length) {
    h += `<div class="card"><h2>자가학습 변경 기록 <small>${S.learn.length}</small></h2><div class="lrows">${S.learn.map(l => {
      const [lab, cls] = LACT[l.action] || [l.action, ""];
      return `<div class="lrow ${l.undone ? "undone" : ""}"><div class="v-top"><b>${esc(l.name || "")}</b><span class="badge sm ${cls}">${lab}</span><small class="r">${kst(l.at)}</small></div>
        <p class="chg"><span>${esc(ruleTxt(l.before))}</span><i>→</i><span>${esc(ruleTxt(l.after))}</span></p><p class="muted">${esc(l.why || "")}</p>
        ${l.undone ? `<small>되돌렸어요</small>` : `<button class="btn sm ghost" data-learn-undo="${l.id}">되돌리기</button>`}</div>`;
    }).join("")}</div></div>`;
  }
  return h;
}
const aiFine = () => `<p class="fine">AI 보고는 공개 시세·뉴스 제목·백테스트 숫자만 보고 쓴 참고용이에요. 틀릴 수 있고, 투자 권유가 아니에요.</p>`;
function amHtml(a) {
  const sm = a.summary || {};
  let h = `<div class="card council"><div class="c-top"><h2>🏛 운용위원회</h2><span class="badge ${stanceCls(sm.stance)}">${esc(sm.stance || "-")}</span></div>
    <p class="muted">${kst(a.at)} · ${esc(a.model || "")}</p>${sm.error ? `<p class="err">위원회 결론을 못 만들었어요: ${esc(sm.error)}</p>` : `<h3 class="title">${esc(sm.title || "")}</h3><p>${esc(sm.summary || "")}</p>`}
    ${a.verdicts.length ? `<div class="verdicts">${a.verdicts.map(v => `<div class="v ${v.go ? "go" : "hold"}"><div class="v-top"><b>${esc(v.name || nameOf(v.code))}</b><span class="vtag">${v.go ? "진행" : "보류"}</span><span class="dots" title="확신 ${v.confidence}/5">${"●".repeat(v.confidence)}${"○".repeat(5 - v.confidence)}</span></div><p>${esc(v.reason)}</p></div>`).join("")}</div>` : ""}</div>`;
  for (const d of a.depts || []) {
    const tag = d.stance || d.level || "";
    h += `<details class="card dept" ${d.error ? "" : ""}><summary><span class="d-ic">${d.icon}</span><span class="d-nm">${esc(d.name)}</span>${tag ? `<span class="badge ${stanceCls(tag)}">${esc(tag)}</span>` : ""}<span class="d-hl">${esc(d.error ? "보고 실패: " + d.error : d.headline || "")}</span></summary>
      ${(d.points || []).length ? `<ul>${d.points.map(p => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
      ${(d.stocks || []).length ? `<div class="d-stocks">${d.stocks.map(x => { const t = x.tone || x.state || x.fit || (x.caution === true ? "주의" : x.caution === false ? "" : ""); return `<div><b>${esc(nameOf(String(x.code), x.code))}</b>${t ? ` <span class="badge sm ${stanceCls(t)} ${x.caution ? "warn" : ""}">${esc(t)}</span>` : ""}<p>${esc(x.note || "")}</p></div>`; }).join("")}</div>` : ""}</details>`;
  }
  return h;
}
function pmHtml(a) {
  const sm = a.summary || {}, notes = (sm.tuning || []);
  const noteOf = t => (notes.find(n => String(n.code) === t.code || String(n.code) === t.name) || {}).note || "";
  const list = (t, arr) => (arr || []).length ? `<h3>${t}</h3><ul>${arr.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
  let h = `<div class="card"><h2>📝 복기 일지</h2><p class="muted">${kst(a.at)} · ${esc(a.model || "")}</p>
    ${sm.error ? `<p class="err">일지를 못 만들었어요: ${esc(sm.error)}</p>` : `<h3 class="title">${esc(sm.title || "")}</h3><p>${esc(sm.summary || "")}</p>${list("잘된 점", sm.good)}${list("아쉬운 점", sm.bad)}${list("내일 살펴볼 것", sm.tomorrow)}`}</div>`;
  const L = a.learn || [];
  if (L.length) h += `<div class="card"><h2>🧠 오늘 자가학습</h2>${L.map(l => { const [lab, cls] = LACT[l.act] || [l.act, ""]; return `<div class="lrow"><div class="v-top"><b>${esc(l.name)}</b><span class="badge sm ${l.skipped ? "" : cls}">${l.skipped ? "건너뜀" : lab}</span></div>${l.to && !l.skipped ? `<p class="chg"><span>${esc(ruleTxt(l.from))}</span><i>→</i><span>${esc(ruleTxt(l.to))}</span></p>` : ""}<p class="muted">${esc(l.skipped ? `${lab}: ${l.skipped}` : l.why)}</p></div>`; }).join("")}</div>`;
  const T = a.tuning || [];
  if (T.length) {
    h += `<div class="card"><h2>🧪 전략 튜닝 <small>자가학습</small></h2><p class="muted">3년 일봉의 앞 70%에서 숫자를 고르고, 뒤 30%(${esc(T[0].cut)}~)에서 지금 숫자와 비교했어요. 검증 구간에서도 나을 때만 바꾸자고 제안해요.</p>`;
    for (const t of T) {
      const S0 = STRATS[t.strategy], ps = P => (S0?.params || []).map(p => `${p.label.split(/[(:]/)[0].trim()} ${P[p.k]}`).join(" · ");
      const rule = S.rules.find(r => r.id === t.rule);
      const applied = rule && Object.keys(t.best.P).every(k => +rule.params?.[k] === +t.best.P[k]);
      h += `<div class="tune ${t.suggest ? "sug" : ""}"><div class="v-top"><b>${esc(t.name)}</b> <small>${esc(S0?.name || t.strategy)}</small><span class="vtag">${t.suggest ? "바꾸기 제안" : "지금 숫자 유지"}</span></div>
        <table class="cmp"><thead><tr><th></th><th>숫자</th><th>학습</th><th>검증</th></tr></thead><tbody>
          <tr><td>지금</td><td>${esc(ps(t.cur.P))}</td><td class="${sign(t.cur.train.ret)}">${pct(t.cur.train.ret)}</td><td class="${sign(t.cur.test.ret)}">${pct(t.cur.test.ret)}<small> ${pct(t.cur.test.mdd)}</small></td></tr>
          <tr><td>후보</td><td>${esc(ps(t.best.P))}</td><td class="${sign(t.best.train.ret)}">${pct(t.best.train.ret)}</td><td class="${sign(t.best.test.ret)}">${pct(t.best.test.ret)}<small> ${pct(t.best.test.mdd)}</small></td></tr></tbody></table>
        ${noteOf(t) ? `<p class="muted">${esc(noteOf(t))}</p>` : ""}
        ${t.suggest && rule ? (applied ? `<p class="ok">적용했어요</p>` : `<button class="btn sm" data-tune-apply="${a.id}|${t.rule}">이 숫자로 바꾸기</button>`) : ""}</div>`;
    }
    h += `<p class="muted">작은 표의 작은 숫자는 그 구간의 최대 낙폭이에요. 과거에 맞춘 숫자라 앞으로도 낫다는 보장은 없어요.</p></div>`;
  }
  return h;
}

// 백테스트
function btHtml() {
  const B = S.bt, R = S.btRes;
  let h = `<div class="card"><h2>백테스트</h2><p class="muted">과거 일봉으로 '그때 이 규칙대로 했다면'을 계산해요. ${B.mkt === "US" ? "미국주식: 수수료 0.25%(사고팔 때 각각), 미끄러짐 0.05%를 넣었어요. 환율 변화는 빼고 달러 기준이에요." : "수수료 0.015%, 매도세 0.2%, 미끄러짐 0.05%를 넣었어요."}</p>
    ${stockPicker("bt", B)}
    <h3>전략</h3>${stratSelect(B.strategy, "data-bt-strat")}<p class="desc">${esc(STRATS[B.strategy].desc)}</p>
    <div class="grid2">${paramInputs(B.strategy, B.params, "bt")}
      <label class="fld"><span>손절 % (0 = 안 씀)</span><input type="number" inputmode="decimal" id="bt-sl" value="${B.sl}" min="0" max="50" step="0.5"></label>
      <label class="fld"><span>익절 % (0 = 안 씀)</span><input type="number" inputmode="decimal" id="bt-tp" value="${B.tp}" min="0" max="200" step="0.5"></label></div>
    <h3>기간</h3><div class="seg">${[["1y", "1년"], ["2y", "2년"], ["3y", "3년"], ["5y", "5년"], ["10y", "10년"]].map(([k, l]) => `<button data-bt-range="${k}" aria-pressed="${B.range === k}">${l}</button>`).join("")}</div>
    <div class="btns"><button class="btn primary" data-act="bt-run">${S.busy.bt ? "계산 중…" : "돌려 보기"}</button><button class="btn" data-act="bt-cmp">전략 ${Object.keys(STRATS).length}개 모두 비교</button></div></div>`;
  if (S.btCmp) h += `<div class="card"><h2>전략 비교 <small>${esc(B.name)} · 기본값 · 손절 ${B.sl}%</small></h2><table class="cmp"><thead><tr><th>전략</th><th>수익</th><th>최대 낙폭</th><th>거래</th><th>승률</th></tr></thead><tbody>
      ${S.btCmp.rows.map(r => `<tr data-bt-strat="${r.id}"><td>${STRATS[r.id].icon} ${esc(STRATS[r.id].name)}</td><td class="${sign(r.ret)}">${pct(r.ret)}</td><td class="dn">${pct(r.mdd)}</td><td>${r.n}</td><td>${(r.win * 100).toFixed(0)}%</td></tr>`).join("")}
      <tr class="bh"><td>그냥 들고 있기</td><td class="${sign(S.btCmp.bh)}">${pct(S.btCmp.bh)}</td><td class="dn">${pct(S.btCmp.bhMdd)}</td><td>1</td><td>-</td></tr></tbody></table>
      <p class="muted">줄을 누르면 그 전략으로 바꿔요. 맨 위가 늘 좋은 건 아니에요. 낙폭과 거래 수도 같이 보고, 거래가 몇 번 안 되는 결과는 우연일 수 있어요.</p></div>`;
  if (R) {
    h += `<div class="card"><h2>결과 <small>${esc(B.name)} · ${R.from} ~ ${R.to}</small></h2>
      <div class="stats">
        <div><span>총수익</span><b class="${sign(R.ret)}">${pct(R.ret)}</b></div>
        <div><span>연 환산</span><b class="${sign(R.cagr)}">${pct(R.cagr)}</b></div>
        <div><span>최대 낙폭</span><b class="dn">${pct(R.mdd)}</b></div>
        <div><span>거래 수</span><b>${R.trades.length}</b></div>
        <div><span>승률</span><b>${R.trades.length ? (R.win * 100).toFixed(0) + "%" : "-"}</b></div>
        <div><span>거래당 평균</span><b class="${sign(R.avg)}">${pct(R.avg, 2)}</b></div>
      </div>
      <p class="vs">같은 기간 <b>그냥 들고 있었다면</b> <b class="${sign(R.bh)}">${pct(R.bh)}</b> (최대 낙폭 ${pct(R.bhMdd)}) · 주식을 들고 있던 기간 ${(R.exposure * 100).toFixed(0)}%</p>
      <div id="bt-chart" class="chart"></div>
      <div class="legend"><span><i class="l1"></i>규칙대로</span><span><i class="l2"></i>그냥 들고 있기</span><span><i class="tri up">▲</i>매수</span><span><i class="tri dn">▼</i>매도</span></div>
      ${R.open ? `<p class="muted">지금 보유 중: ${R.open.in}에 ${money(R.open.pin, B.mkt)} · 현재 ${pct(R.open.ret)}</p>` : ""}
      ${S.user ? `<button class="btn primary wide" data-act="bt-to-rule">이 설정으로 규칙 만들기</button>` : ""}</div>`;
    if (R.trades.length) h += `<div class="card"><h2>거래 기록 <small>최근 ${Math.min(30, R.trades.length)}건</small></h2><div class="rows">${R.trades.slice(-30).reverse().map(t => `<div class="row"><div><b>${t.in} → ${t.out}</b><small>${priceOnly(t.pin, S.bt.mkt)} → ${priceOnly(t.pout, S.bt.mkt)} · ${t.days}일 · ${esc(t.whyOut)}</small></div><div class="r"><b class="${sign(t.ret)}">${pct(t.ret, 2)}</b></div></div>`).join("")}</div></div>`;
  }
  h += `<p class="fine">과거 결과는 미래 수익을 보장하지 않아요. 시세는 Yahoo Finance 일봉(수정주가)이라 증권사 화면과 조금 다를 수 있어요.</p>`;
  return h;
}
function drawBt() {
  const R = S.btRes, bars = S.btBars, el = $("#bt-chart"); if (!el || !R || !bars) return;
  const W = 640, H = 300, top = 170, gap = 18, P = { l: 4, r: 4 };
  const start = bars.findIndex(b => b.d === R.from), seg = bars.slice(start);
  const n = seg.length, x = i => P.l + i / Math.max(1, n - 1) * (W - P.l - P.r);
  // 가격 + 매매 표시
  const cs = seg.map(b => b.c), lo = Math.min(...cs), hi = Math.max(...cs), py = v => 8 + (1 - (v - lo) / ((hi - lo) || 1)) * (top - 16);
  const price = seg.map((b, i) => `${x(i).toFixed(1)},${py(b.c).toFixed(1)}`).join(" ");
  const idx = new Map(seg.map((b, i) => [b.d, i]));
  const marks = R.trades.flatMap(t => [[t.in, t.pin, "b"], [t.out, t.pout, "s"]]).concat(R.open ? [[R.open.in, R.open.pin, "b"]] : [])
    .filter(m => idx.has(m[0])).map(([d, p, k]) => { const X = x(idx.get(d)), Y = py(p); return k === "b" ? `<path d="M${X} ${Y + 3} l-4 7 h8z" class="mk-b"/>` : `<path d="M${X} ${Y - 3} l-4 -7 h8z" class="mk-s"/>`; }).join("");
  // 자산 곡선
  const eq = R.curve.map(c => c[1]), bh = seg.map(b => b.c / seg[0].c * eq[0]);
  const all = eq.concat(bh), elo = Math.min(...all), ehi = Math.max(...all), ey = v => top + gap + (1 - (v - elo) / ((ehi - elo) || 1)) * (H - top - gap - 6);
  const eqL = eq.map((v, i) => `${x(i).toFixed(1)},${ey(v).toFixed(1)}`).join(" "), bhL = bh.map((v, i) => `${x(i).toFixed(1)},${ey(v).toFixed(1)}`).join(" ");
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <text x="6" y="14" class="ax">가격 ${priceOnly(hi, S.bt.mkt)}</text><text x="6" y="${top - 4}" class="ax">${priceOnly(lo, S.bt.mkt)}</text>
    <polyline points="${price}" class="pl"/>${marks}
    <line x1="0" x2="${W}" y1="${top + gap / 2}" y2="${top + gap / 2}" class="sep"/>
    <text x="6" y="${top + gap + 12}" class="ax">자산</text>
    <polyline points="${bhL}" class="bhl"/><polyline points="${eqL}" class="eql"/></svg>`;
}
const btRisk = () => ({ sl: S.bt.sl / 100, tp: S.bt.tp / 100, cost: COST[S.bt.mkt === "US" ? "US" : "KR"] });
async function runBt() {
  const B = S.bt; S.busy.bt = true; S.btCmp = null; render();
  try {
    const bars = await getBars(B.code, B.mkt, B.range);
    S.btBars = bars; S.btRes = backtest(B.strategy, B.params, bars, btRisk());
  } catch (e) { toast(e.message); }
  S.busy.bt = false; render();
}
async function runCmp() {
  const B = S.bt; S.busy.bt = true; render();
  try {
    const bars = await getBars(B.code, B.mkt, B.range);
    S.btBars = bars;
    const rows = Object.keys(STRATS).map(id => { const r = backtest(id, defaults(id), bars, btRisk()); return { id, ret: r.ret, mdd: r.mdd, n: r.trades.length, win: r.win, bh: r.bh, bhMdd: r.bhMdd }; });
    S.btCmp = { rows: rows.sort((a, b) => b.ret - a.ret), bh: rows[0].bh, bhMdd: rows[0].bhMdd };
  } catch (e) { toast(e.message); }
  S.busy.bt = false; render();
}

// 주문
function ordersHtml() {
  const o = S.ord, q = S.quote;
  let h = "";
  if (!S.st?.configured) h += `<div class="card warn">증권사 키를 넣어야 주문할 수 있어요. 홈의 '증권사 연결하기'를 봐 주세요.</div>`;
  h += `<div class="card"><h2>직접 주문 <small>모의투자</small></h2>${stockPicker("ord", o)}
    ${q && q.code === o.code ? (o.mkt === "US" ? `<div class="quote"><b>$${usd(q.price)}</b> <span class="${sign(q.chg)}">${pct(q.chg, 2)}</span> <small>${q.src === "yahoo" ? "증권사 시세를 못 받아 야후 종가로 보여줘요" : "한국투자증권 시세"}</small></div>` : `<div class="quote"><b>${won(q.price)}원</b> <span class="${sign(q.chg)}">${pct(q.chg, 2)}</span> <small>시가 ${won(q.open)} · 고가 ${won(q.high)} · 저가 ${won(q.low)}</small></div>`) : ""}
    <div class="seg side"><button data-side="buy" aria-pressed="${o.side === "buy"}">사기</button><button data-side="sell" aria-pressed="${o.side === "sell"}">팔기</button></div>
    <div class="grid2"><label class="fld"><span>수량 (주)</span><input type="number" inputmode="numeric" id="o-qty" value="${o.qty}" min="1" step="1"></label>
      <label class="fld"><span>가격</span><select id="o-type"><option value="market" ${o.type === "market" ? "selected" : ""}>${o.mkt === "US" ? "현재가 근처 (자동 지정가)" : "시장가"}</option><option value="limit" ${o.type === "limit" ? "selected" : ""}>지정가</option></select></label>
      ${o.type === "limit" ? `<label class="fld"><span>지정가 (${o.mkt === "US" ? "달러" : "원"})</span><input type="number" inputmode="decimal" id="o-price" value="${o.price}" min="0.01" step="${o.mkt === "US" ? "0.01" : "1"}"></label>` : ""}</div>
    ${q && q.code === o.code && o.qty ? `<p class="muted">대략 ${money((o.type === "limit" && o.price ? +o.price : q.price) * o.qty, o.mkt)}${o.mkt === "US" ? " · 모의투자는 미국주식 시장가가 안 돼서 지정가로 내요" : ""}</p>` : ""}
    <button class="btn primary wide ${o.side}" data-act="order" ${S.st?.configured && o.code ? "" : "disabled"}>${S.busy.order ? "보내는 중…" : `${o.side === "buy" ? "모의 매수" : "모의 매도"} 주문`}</button></div>`;
  h += `<div class="card"><h2>주문 기록 <small>최근 ${S.orders.length}</small></h2>${S.orders.length ? orderRows(S.orders) : `<p class="muted">아직 주문이 없어요.</p>`}
    <p class="muted">'접수'는 증권사가 주문을 받았다는 뜻이에요. 체결 여부는 홈의 보유 종목·예수금으로 확인해요.</p></div>`;
  return h;
}

// 설정
function setHtml() {
  const s = S.set || {};
  return `${pushHtml()}<div class="card"><h2>봇 규칙</h2><div class="grid2">
      <label class="fld"><span>1회 매수 금액 (원)</span><input type="number" inputmode="numeric" id="s-budget" value="${s.budget ?? 1000000}" min="10000" step="10000"></label>
      <label class="fld"><span>🇺🇸 1회 매수 금액 (달러)</span><input type="number" inputmode="decimal" id="s-usbudget" value="${s.us_budget ?? 1000}" min="10" step="50"></label>
      <label class="fld"><span>최대 보유 종목 수</span><input type="number" inputmode="numeric" id="s-maxpos" value="${s.max_positions ?? 5}" min="1" max="30"></label>
      <label class="fld"><span>하루 최대 자동 주문</span><input type="number" inputmode="numeric" id="s-maxord" value="${s.max_orders ?? 10}" min="1" max="100"></label>
      <label class="fld"><span>손절 % (0 = 안 씀)</span><input type="number" inputmode="decimal" id="s-sl" value="${((+s.stop_loss || 0) * 100).toFixed(1)}" min="0" max="50" step="0.5"></label>
      <label class="fld"><span>익절 % (0 = 안 씀)</span><input type="number" inputmode="decimal" id="s-tp" value="${((+s.take_profit || 0) * 100).toFixed(1)}" min="0" max="200" step="0.5"></label></div>
      <button class="btn primary" data-act="set-save" ${S.set ? "" : "disabled"}>저장</button>${S.set ? "" : `<p class="muted">홈에서 봇 주인 등록을 먼저 해 주세요.</p>`}</div>
    <div class="card"><h2>증권사 연결</h2><p>${S.st?.configured ? `연결됨 · 모의계좌 ${esc(S.st.account)}` : "아직 연결 안 됨"}</p><p class="muted">한국투자증권 Open API의 <b>모의투자 서버</b>에만 접속해요. 실전 계좌로는 주문하지 않아요.</p></div>
    <div class="card"><h2>계정</h2><p>${esc(S.user?.email || "")}</p><button class="btn ghost" data-act="logout">로그아웃</button></div>
    <p class="fine">Pilot은 개인 연구용 도구예요. 종목 추천이나 투자 조언을 하지 않고, 백테스트·모의 결과는 실제 수익을 보장하지 않아요.</p>`;
}

// ---------- 알림 (웹 푸시) ----------
const VAPID_PUB = "BNPzJQvyLIXhNSgXdgIXIO0ikxrmkNyQ8J6PI_kW4MDafpnfcq5pFqYE6g53VbsQED4siqOXeWdXE0Ya9jo1-KY";
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const b64u = s => { const p = "=".repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...b].map(c => c.charCodeAt(0))); };
const PUSH_KINDS = [["orders", "자동 주문", "봇이 사고팔 때 (손절·익절 포함)"], ["fails", "주문 실패", "증권사가 주문을 거절했을 때"], ["meetings", "AI 회의", "08:40 아침 회의 결론 · 15:40 복기"], ["learn", "자가학습", "규칙의 숫자·전략을 스스로 바꿨을 때"], ["errors", "봇 오류", "증권사 연결 오류 등 (하루 한 번)"]];
async function pushSub() { if (!pushOK()) return null; const reg = await navigator.serviceWorker.getRegistration(); return reg ? reg.pushManager.getSubscription() : null; }
async function saveSub(sub, prefs) {
  const j = sub.toJSON();
  const { error } = await sb.from("pilot_push_subs").upsert({ user_id: S.user.id, endpoint: sub.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, prefs }, { onConflict: "endpoint" });
  if (error) throw error;
}
async function loadPush() {
  if (!S.user || !pushOK()) return;
  try {
    const sub = await pushSub(); if (!sub) { S.push = { on: false, prefs: {} }; return; }
    const { data } = await sb.from("pilot_push_subs").select("prefs").eq("endpoint", sub.endpoint).maybeSingle();
    const prefs = data?.prefs || {};
    if (!data) await saveSub(sub, prefs);
    S.push = { on: true, prefs };
  } catch (e) { /* 조용히 */ }
}
async function enablePush() {
  if (!pushOK()) return toast(isIOS() && !standalone() ? "아이폰은 Safari → 공유 → '홈 화면에 추가'한 앱에서 켤 수 있어요" : "이 브라우저는 앱 밖 알림을 지원하지 않아요");
  if (isIOS() && !standalone()) return toast("홈 화면에 추가한 Pilot 앱에서 켜 주세요");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return toast("알림이 꺼져 있어요 · 설정 → 알림 → Pilot에서 허용해 주세요");
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID_PUB) });
    await saveSub(sub, S.push.prefs || {});
    S.push.on = true; toast("🔔 앱을 닫아도 알림이 와요"); render();
  } catch (e) { toast("알림을 켜지 못했어요: " + (e.message || e)); }
}
async function disablePush() {
  try { const sub = await pushSub(); if (sub) { await sb.from("pilot_push_subs").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); } } catch (e) { /* 무시 */ }
  S.push = { on: false, prefs: {} }; toast("이 기기 알림을 껐어요"); render();
}
async function setPushPref(k) {
  const prefs = { ...S.push.prefs, [k]: S.push.prefs[k] === false };
  const sub = await pushSub(); if (!sub) return;
  const { error } = await sb.from("pilot_push_subs").update({ prefs }).eq("endpoint", sub.endpoint);
  if (error) return toast(error.message);
  S.push.prefs = prefs; render();
}
function pushHtml() {
  const on = S.push.on;
  const why = !pushOK() ? (isIOS() ? "아이폰은 Safari → 공유 → '홈 화면에 추가'한 앱에서만 받을 수 있어요" : "이 브라우저는 앱 밖 알림을 지원하지 않아요") : isIOS() && !standalone() ? "아이폰은 홈 화면에 추가한 앱에서만 받을 수 있어요 (iOS 16.4 이상)" : on ? "이 기기로 알림이 와요. 기기마다 따로 켜요" : "꺼져 있어요";
  return `<div class="card"><div class="bot-top"><div><h2>📳 알림</h2><p class="muted">${why}</p></div>
      <button class="switch ${on ? "on" : ""}" data-act="push" role="switch" aria-checked="${on}" ${S.st?.owner === true ? "" : "disabled"}><i></i></button></div>
    ${on ? `<div class="plist">${PUSH_KINDS.map(([k, l, d]) => `<label class="toggle sm"><span><b>${l}</b><small>${d}</small></span><button class="switch sm ${S.push.prefs[k] === false ? "" : "on"}" data-push-pref="${k}" role="switch" aria-checked="${S.push.prefs[k] !== false}"><i></i></button></label>`).join("")}</div>
      <div class="btns"><button class="btn sm" data-act="push-test">시험 알림 보내기</button></div>` : ""}
    ${S.st?.owner === true ? "" : `<p class="muted">홈에서 봇 주인 등록을 먼저 해 주세요.</p>`}</div>`;
}
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", e => { const v = e.data?.view; if (e.data?.type === "open" && v) { setView(v); if (S.user) loadAll(); } });

// ---------- 동작 ----------
function setView(v) { S.view = v; S.pick = null; LS.set("pl:view", v); render(); scrollTo(0, 0); }
async function claim() { try { await bot("claim"); toast("이 계정을 봇 주인으로 등록했어요"); await loadAll(); } catch (e) { toast(e.message); } }
async function saveSet(patch) {
  const { error } = await sb.from("pilot_settings").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", S.user.id);
  if (error) { toast("저장 못 했어요: " + error.message); return false; }
  Object.assign(S.set, patch); return true;
}
async function pickSet(id, code, mkt) {
  const x = byCode(code, mkt); if (!x) return;
  const v = { code: x.code, name: x.name.replace(/ \(티커로 찾기\)$/, ""), mkt: x.mkt, excd: null };
  if (x.mkt === "US") {
    S.pick = null; S.q = ""; toast(`${x.code} 확인 중…`); render();
    try { const j = await resolveUS(x.code); v.excd = j.excd || "NAS"; if (!US.some(u => u.code === x.code) && j.name) v.name = j.name.slice(0, 30); }
    catch (e) { return toast(e.message); }
  }
  if (id === "bt") { Object.assign(S.bt, v); S.btRes = null; S.btCmp = null; LS.set("pl:bt", S.bt); }
  if (id === "rule") Object.assign(S.ruleNew, v);
  if (id === "ord") { Object.assign(S.ord, v); S.quote = null; loadQuote(); }
  S.pick = null; S.q = ""; render();
}
async function loadQuote() {
  if (!S.st?.configured || !S.ord.code) return;
  try { const j = S.ord.mkt === "US" ? await bot("quote", { mkt: "US", code: S.ord.code, excd: S.ord.excd }) : await bot("quote", { codes: [S.ord.code] }); const q = j.quotes?.[0]; if (q && !q.error) { S.quote = q; if (S.view === "orders") render(); } } catch (e) { /* 조용히 */ }
}

document.addEventListener("click", async e => {
  const t = e.target.closest("button, tr[data-bt-strat], .ai-mini[data-view]"); if (!t) { if (S.pick && !e.target.closest(".picker")) { S.pick = null; render(); } return; }
  const d = t.dataset;
  if (d.view) return setView(d.view);
  if (d.pick) { S.pick = S.pick === d.pick ? null : d.pick; S.q = ""; return render(); }
  if (d.pickset) return pickSet(d.pickset, d.code, d.mkt);
  if (d.btStrat) { S.bt.strategy = d.btStrat; S.bt.params = defaults(d.btStrat); LS.set("pl:bt", S.bt); if (S.btBars && S.btCmp) { S.btRes = backtest(S.bt.strategy, S.bt.params, S.btBars, btRisk()); S.btCmp = null; } else S.btRes = null; render(); if (t.tagName === "TR") scrollTo(0, 9999); return; }
  if (d.btRange) { S.bt.range = d.btRange; S.btRes = null; S.btCmp = null; LS.set("pl:bt", S.bt); return render(); }
  if (d.ruleStrat) { S.ruleNew.strategy = d.ruleStrat; S.ruleNew.params = defaults(d.ruleStrat); return render(); }
  if (d.side) { S.ord.side = d.side; return render(); }
  if (d.aiSel) { S.aiSel = d.aiSel; return render(); }
  if (d.pushPref) return setPushPref(d.pushPref);
  if (d.learnMax) { const v = Math.max(1, Math.min(10, (S.set.learn_max ?? 3) + Number(d.learnMax))); if (await saveSet({ learn_max: v })) render(); return; }
  if (d.learnUndo) {
    const l = S.learn.find(x => x.id === d.learnUndo), r = S.rules.find(x => x.id === l?.rule_id);
    if (!l || !r) return toast("규칙을 찾지 못했어요 (지워졌을 수 있어요)");
    if (!confirm(`${l.name} 규칙을 바꾸기 전으로 되돌릴까요?\n${ruleTxt(l.before)}`)) return;
    const patch = { strategy: l.before.strategy, params: l.before.params || {}, active: l.before.active !== false, off_by: null };
    const { error } = await sb.from("pilot_rules").update(patch).eq("id", r.id);
    if (error) return toast(error.message);
    Object.assign(r, patch);
    await sb.from("pilot_learn").update({ undone: true }).eq("id", l.id); l.undone = true;
    toast("되돌렸어요 · 이 규칙은 7일 동안 자가학습이 다시 바꾸지 않아요"); return render();
  }
  if (d.aiRun) {
    S.busy.ai = d.aiRun; render();
    try { const r = await bot("ai", { kind: d.aiRun }); if (r.id) { S.ai.unshift(r); S.aiSel = r.id; } toast(d.aiRun === "morning" ? "아침 회의를 마쳤어요" : "복기를 마쳤어요"); } catch (err) { toast(err.message); }
    S.busy.ai = false; return render();
  }
  if (d.tuneApply) {
    const [aid, rid] = d.tuneApply.split("|"), a = S.ai.find(x => x.id === aid), t = a?.tuning?.find(x => x.rule === rid), r = S.rules.find(x => x.id === rid);
    if (!t || !r) return toast("규칙을 찾지 못했어요");
    if (!confirm(`${r.name} 규칙의 숫자를 바꿀까요?\n${JSON.stringify(r.params)} → ${JSON.stringify(t.best.P)}`)) return;
    const params = { ...r.params, ...t.best.P };
    const { error } = await sb.from("pilot_rules").update({ params }).eq("id", r.id);
    if (error) return toast(error.message);
    r.params = params; toast("규칙 숫자를 바꿨어요"); return render();
  }
  if (d.ruleToggle) { const r = S.rules.find(x => x.id === d.ruleToggle); r.active = !r.active; r.off_by = null; render(); const { error } = await sb.from("pilot_rules").update({ active: r.active, off_by: null }).eq("id", r.id); if (error) { r.active = !r.active; toast(error.message); render(); } return; }
  if (d.ruleDel) { const r = S.rules.find(x => x.id === d.ruleDel); if (!confirm(`'${r.name} · ${STRATS[r.strategy]?.name}' 규칙을 지울까요?`)) return; const { error } = await sb.from("pilot_rules").delete().eq("id", r.id); if (error) return toast(error.message); S.rules = S.rules.filter(x => x.id !== r.id); return render(); }
  if (d.ruleBt) { const r = S.rules.find(x => x.id === d.ruleBt), k = byCode(r.code, r.mkt === "US" ? "US" : undefined); S.bt = { ...S.bt, code: r.code, name: r.name, mkt: r.mkt === "US" ? "US" : k?.mkt || "KS", excd: r.excd, strategy: r.strategy, params: { ...defaults(r.strategy), ...r.params }, sl: +((+S.set?.stop_loss || 0) * 100).toFixed(1), tp: +((+S.set?.take_profit || 0) * 100).toFixed(1) }; LS.set("pl:bt", S.bt); setView("bt"); return runBt(); }
  switch (d.act) {
    case "guest": S.guest = true; LS.set("pl:guest", true); S.view = "bt"; return render();
    case "to-login": S.guest = false; LS.set("pl:guest", false); return render();
    case "claim": return claim();
    case "refresh": toast("불러오는 중…"); return loadAll();
    case "bot-toggle": {
      const on = !S.set.bot_on;
      if (on && !S.rules.some(r => r.active)) return toast("켜 둔 규칙이 없어요. 전략 탭에서 먼저 만들어요");
      if (on && !confirm("자동매매 봇을 켤까요?\n장중 5분마다 규칙대로 모의계좌에 시장가 주문을 내요.")) return;
      if (await saveSet({ bot_on: on })) { toast(on ? "봇을 켰어요" : "봇을 껐어요"); render(); } return;
    }
    case "learn-toggle": { const on = !S.set.auto_learn; if (on && !confirm("자동 자가학습을 켤까요?\n평일 15:40 복기 때 검증된 경우에만 규칙의 숫자나 전략을 스스로 바꿔요. 바뀌면 알림이 오고, 언제든 되돌릴 수 있어요.")) return; if (await saveSet({ auto_learn: on })) toast(on ? "자동 자가학습을 켰어요" : "자동 자가학습을 껐어요 · 제안만 보여줘요"); return render(); }
    case "learn-switch": { if (await saveSet({ learn_switch: S.set.learn_switch === false })) render(); return; }
    case "push": return S.push.on ? disablePush() : enablePush();
    case "push-test": try { const r = await bot("push_test"); toast(r.sent ? "시험 알림을 보냈어요 · 곧 도착해요" : "보낼 기기가 없어요. 알림을 다시 켜 주세요"); } catch (err) { toast(err.message); } return;
    case "ai-gate": { const on = !S.set.ai_gate; if (await saveSet({ ai_gate: on })) toast(on ? "위원회 '보류'를 봇이 따라요" : "위원회 판단과 상관없이 규칙대로 사요"); return render(); }
    case "dry-us": S.busy.dryUS = true; render(); try { S.dryUS = await bot("run", { dry: true, mkt: "US" }); if (S.dryUS.skipped) toast(S.dryUS.skipped); } catch (e) { toast(e.message); } S.busy.dryUS = false; return render();
    case "us-toggle": {
      const on = !S.set.us_on;
      if (on && !S.rules.some(r => r.active && r.mkt === "US")) return toast("켜 둔 미국 규칙이 없어요. 전략 탭에서 미국 종목으로 먼저 만들어요");
      if (on && !confirm("미국장 봇을 켤까요?\n미국장 시간(한국 시간 밤~새벽)에 5분마다 규칙대로 모의계좌에 지정가 주문을 내요.")) return;
      if (await saveSet({ us_on: on })) { LS.set("pl:us", true); toast(on ? "미국장 봇을 켰어요" : "미국장 봇을 껐어요"); } return render();
    }
    case "dry": S.busy.dry = true; render(); try { S.dry = await bot("run", { dry: true }); if (S.dry.skipped) toast(S.dry.skipped); } catch (e) { toast(e.message); } S.busy.dry = false; return render();
    case "rule-new": S.ruleNew = { code: "", name: "", mkt: "", strategy: "ma", params: defaults("ma") }; return render();
    case "rule-cancel": S.ruleNew = null; return render();
    case "rule-save": {
      const n = S.ruleNew; if (!n.code) return toast("종목을 골라 주세요");
      if (S.rules.some(r => r.code === n.code && r.active)) toast("같은 종목에 켜진 규칙이 이미 있어요. 봇은 첫 번째 규칙만 따라요");
      const { data, error } = await sb.from("pilot_rules").insert({ user_id: S.user.id, code: n.code, name: n.name, strategy: n.strategy, params: n.params, mkt: n.mkt === "US" ? "US" : "KR", excd: n.mkt === "US" ? (n.excd || "NAS") : null }).select().single();
      if (error) return toast(error.message);
      S.rules.push(data); S.ruleNew = null; toast(data.mkt === "US" ? "미국 규칙을 저장했어요 · 홈에서 미국장 봇을 켜야 돌아가요" : "규칙을 저장했어요"); if (data.mkt === "US" && !LS.get("pl:us", false)) { LS.set("pl:us", true); loadAll(); } return render();
    }
    case "bt-run": return runBt();
    case "bt-cmp": return runCmp();
    case "bt-to-rule": S.ruleNew = { code: S.bt.code, name: S.bt.name, mkt: S.bt.mkt, excd: S.bt.excd, strategy: S.bt.strategy, params: { ...S.bt.params } }; setView("rules"); return;
    case "order": {
      const o = S.ord; if (!o.code || !(o.qty >= 1)) return toast("종목과 수량을 확인해 주세요");
      if (o.type === "limit" && !(+o.price > 0)) return toast("지정가를 넣어 주세요");
      const txt = `${o.name} ${o.qty}주를 ${o.type === "limit" ? `${money(o.price, o.mkt)} 지정가로` : o.mkt === "US" ? "현재가 근처 지정가로" : "시장가로"} ${o.side === "buy" ? "매수" : "매도"}할까요?\n(모의투자 계좌)`;
      if (!confirm(txt)) return;
      S.busy.order = true; render();
      try { const r = await bot("order", { code: o.code, name: o.name, side: o.side, qty: o.qty, price: o.type === "limit" ? +o.price : 0, mkt: o.mkt === "US" ? "US" : undefined, excd: o.excd }); toast(r.ok ? `주문 접수 (${r.odno})` : `실패: ${r.msg}`); } catch (err) { toast(err.message); }
      S.busy.order = false; await loadAll(); return;
    }
    case "set-save": {
      const v = id => Number($(id).value);
      const patch = { budget: Math.max(10000, Math.round(v("#s-budget"))), max_positions: Math.max(1, Math.round(v("#s-maxpos"))), max_orders: Math.max(1, Math.round(v("#s-maxord"))), stop_loss: Math.max(0, v("#s-sl")) / 100, take_profit: Math.max(0, v("#s-tp")) / 100, us_budget: Math.max(10, Math.round(v("#s-usbudget") * 100) / 100) };
      if (await saveSet(patch)) toast("저장했어요"); return render();
    }
    case "logout": await sb.auth.signOut(); return;
  }
});
document.addEventListener("input", e => {
  const t = e.target;
  if (t.id === "pick-q") { S.q = t.value; const pos = t.selectionStart; render(); const i = $("#pick-q"); if (i) i.setSelectionRange(pos, pos); return; }
  if (t.dataset.param) { const tgt = t.dataset.param === "bt" ? S.bt : S.ruleNew; tgt.params[t.dataset.k] = t.value === "" ? "" : +t.value; if (t.dataset.param === "bt") LS.set("pl:bt", S.bt); return; }
  if (t.id === "bt-sl") { S.bt.sl = +t.value || 0; LS.set("pl:bt", S.bt); }
  if (t.id === "bt-tp") { S.bt.tp = +t.value || 0; LS.set("pl:bt", S.bt); }
  if (t.id === "o-qty") S.ord.qty = Math.floor(+t.value) || 0;
  if (t.id === "o-price") S.ord.price = t.value;
});
document.addEventListener("change", e => { if (e.target.id === "o-type") { S.ord.type = e.target.value; render(); } if (e.target.id === "o-qty") render(); });
document.addEventListener("keydown", e => {
  if (e.target.id === "pick-q" && e.key === "Enter") { e.preventDefault(); const r = search(S.q)[0]; if (r) pickSet(S.pick, r.code, r.mkt); }
  if (e.key === "Escape" && S.pick) { S.pick = null; render(); }
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "login") return; e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $("#em").value.trim(), password: $("#pw").value });
  S.authErr = error ? (/Invalid/.test(error.message) ? "이메일이나 비밀번호가 맞지 않아요" : error.message) : ""; if (error) render();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.user && (S.view === "home" || S.view === "orders")) loadAll(); });

sb.auth.onAuthStateChange((ev, session) => {
  const u = session?.user || null, changed = (u?.id || null) !== (S.user?.id || null);
  S.user = u;
  if (u) { S.guest = false; LS.set("pl:guest", false); }
  if (changed) { S.st = null; render(); if (u) loadAll(); }
});
render();
if (location.hostname === "localhost") window.__pl = { S, render };   // 미리보기 점검용
