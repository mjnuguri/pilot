// Pilot 모의투자 봇 — 한국투자증권 Open API (모의투자 서버만 씀, 실전 주소는 코드에 없어요)
// - 앱(로그인)에서: status · bars · quote · order · run(dry) · claim
// - pg_cron이 장중 5분마다 x-cron-secret 헤더로 부르면 규칙대로 모의 주문을 내요
// 비밀값(Supabase Secrets): KIS_APP_KEY, KIS_APP_SECRET, KIS_ACCOUNT(모의계좌 "12345678-01"), PUSH_CRON_SECRET(공용)
// 배포: npx supabase@2 functions deploy kis-bot --project-ref qydxvhydponohecpkfks --use-api --no-verify-jwt
import { createClient } from "jsr:@supabase/supabase-js@2";
import { decide, STRATS } from "./strategies.js";
import { morning, evening, type Ctx } from "./ai.ts";
import { notify, probe } from "./push.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const BASE = "https://openapivts.koreainvestment.com:29443";   // 모의투자 전용
const APP = Deno.env.get("KIS_APP_KEY") || "", SEC = Deno.env.get("KIS_APP_SECRET") || "";
const [CANO, PRDT] = (Deno.env.get("KIS_ACCOUNT") || "").replace(/\s/g, "").split("-");
const configured = () => !!(APP && SEC && /^\d{8}$/.test(CANO || "") && /^\d{2}$/.test(PRDT || ""));

type Bar = { d: string; o: number; h: number; l: number; c: number; v: number };
// deno-lint-ignore no-explicit-any
type Any = any;

// ---------- 서울 시간 ----------
function seoul(d = new Date()) {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(d).forEach(x => p[x.type] = x.value);
  return { day: `${p.year}-${p.month}-${p.day}`, ymd: `${p.year}${p.month}${p.day}`, min: Number(p.hour) * 60 + Number(p.minute), wd: p.weekday };
}
const ymdShift = (days: number) => seoul(new Date(Date.now() + days * 864e5)).ymd;
const dash = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

// ---------- KV ----------
async function kvGet(key: string) { const { data } = await admin.from("pilot_kv").select("value").eq("key", key).maybeSingle(); return data?.value ?? null; }
async function kvSet(key: string, value: unknown) { await admin.from("pilot_kv").upsert({ key, value, updated_at: new Date().toISOString() }); }

// ---------- 한국투자증권 ----------
let last = 0;
async function throttle() { const w = last + 550 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); last = Date.now(); }   // 모의투자는 초당 2건 안팎
let tokenMem: string | null = null;
async function token(force = false): Promise<string> {
  if (!force && tokenMem) return tokenMem;
  if (!force) {
    const t = await kvGet("kis_token");
    if (t && t.token && t.exp - Date.now() > 30 * 6e4) return (tokenMem = t.token);
  }
  await throttle();
  const r = await fetch(`${BASE}/oauth2/tokenP`, { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ grant_type: "client_credentials", appkey: APP, appsecret: SEC }) });
  const j: Any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("증권사 접속 토큰을 못 받았어요: " + String(j.error_description || j.msg1 || r.status).slice(0, 120));
  await kvSet("kis_token", { token: j.access_token, exp: Date.now() + Number(j.expires_in || 86400) * 1000 });
  return (tokenMem = j.access_token);
}
async function kis(path: string, tr: string, opt: { params?: Record<string, string>; body?: Record<string, string> } = {}, retry = true): Promise<Any> {
  const t = await token();
  await throttle();
  const url = new URL(BASE + path);
  if (opt.params) Object.entries(opt.params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, {
    method: opt.body ? "POST" : "GET",
    headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${t}`, appkey: APP, appsecret: SEC, tr_id: tr, custtype: "P" },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  const j: Any = await r.json().catch(() => ({}));
  if (retry && (j.msg_cd === "EGW00123" || j.msg_cd === "EGW00121" || r.status === 401)) { tokenMem = null; await token(true); return kis(path, tr, opt, false); }
  if (j.rt_cd !== "0") throw new Error(`${j.msg1 || "증권사 응답 오류"}${j.msg_cd ? ` (${j.msg_cd})` : ""}`.trim());
  return j;
}
async function kisDaily(code: string): Promise<Bar[]> {
  const j = await kis("/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice", "FHKST03010100", { params: {
    FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code, FID_INPUT_DATE_1: ymdShift(-150), FID_INPUT_DATE_2: seoul().ymd, FID_PERIOD_DIV_CODE: "D", FID_ORG_ADJ_PRC: "0",
  } });
  return (j.output2 || []).filter((x: Any) => x && x.stck_bsop_date && Number(x.stck_clpr) > 0)
    .map((x: Any) => ({ d: dash(x.stck_bsop_date), o: +x.stck_oprc, h: +x.stck_hgpr, l: +x.stck_lwpr, c: +x.stck_clpr, v: +x.acml_vol }))
    .sort((a: Bar, b: Bar) => a.d < b.d ? -1 : 1);
}
async function kisPrice(code: string) {
  const j = await kis("/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100", { params: { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code } });
  const o = j.output || {};
  return { code, price: +o.stck_prpr, open: +o.stck_oprc, high: +o.stck_hgpr, low: +o.stck_lwpr, chg: +o.prdy_ctrt / 100, vol: +o.acml_vol, src: "kis" };
}
async function kisBalance() {
  const j = await kis("/uapi/domestic-stock/v1/trading/inquire-balance", "VTTC8434R", { params: {
    CANO, ACNT_PRDT_CD: PRDT, AFHR_FLPR_YN: "N", OFL_YN: "", INQR_DVSN: "02", UNPR_DVSN: "01", FUND_STTL_ICLD_YN: "N", FNCG_AMT_AUTO_RDPT_YN: "N", PRCS_DVSN: "00", CTX_AREA_FK100: "", CTX_AREA_NK100: "",
  } });
  const holdings = (j.output1 || []).filter((x: Any) => Number(x.hldg_qty) > 0).map((x: Any) => ({
    code: x.pdno, name: x.prdt_name, qty: +x.hldg_qty, avg: +x.pchs_avg_pric, price: +x.prpr, value: +x.evlu_amt, pl: +x.evlu_pfls_amt, rate: +x.evlu_pfls_rt / 100,
  }));
  const s = (j.output2 || [])[0] || {};
  return { holdings, cash: +s.dnca_tot_amt || 0, orderable: +(s.prvs_rcdl_excc_amt ?? s.dnca_tot_amt) || 0, stock: +s.scts_evlu_amt || 0, total: +s.tot_evlu_amt || 0, pl: +s.evlu_pfls_smtl_amt || 0, buy: +s.pchs_amt_smtl_amt || 0 };
}
async function kisOrder(code: string, side: "buy" | "sell", qty: number, price = 0) {
  const j = await kis("/uapi/domestic-stock/v1/trading/order-cash", side === "buy" ? "VTTC0012U" : "VTTC0011U", { body: {
    CANO, ACNT_PRDT_CD: PRDT, PDNO: code, ORD_DVSN: price > 0 ? "00" : "01", ORD_QTY: String(qty), ORD_UNPR: String(price > 0 ? Math.round(price) : 0), EXCG_ID_DVSN_CD: "KRX",
  } });
  return { odno: j.output?.ODNO || "", msg: j.msg1 || "" };
}

// ---------- Yahoo (키 없이 백테스트용 일봉) ----------
async function yahooDaily(code: string, range: string, mkt?: string): Promise<Bar[]> {
  const tries = mkt === "KQ" ? [".KQ", ".KS"] : [".KS", ".KQ"];
  let best: Bar[] = [];
  for (const suf of tries) {
    for (const host of ["query1", "query2"]) {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${code}${suf}?range=${range}&interval=1d&includePrePost=false`, { headers: { "User-Agent": "Mozilla/5.0" } }).catch(() => null);
      if (!r || !r.ok) continue;
      const j: Any = await r.json().catch(() => null);
      const d = j?.chart?.result?.[0]; if (!d) break;
      const q = d.indicators?.quote?.[0] || {}, t: number[] = d.timestamp || [];
      const bars: Bar[] = [];
      t.forEach((ts, i) => {
        const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
        if ([o, h, l, c].some(x => x == null || !(x > 0))) return;
        bars.push({ d: seoul(new Date(ts * 1000)).day, o: Math.round(o), h: Math.round(h), l: Math.round(l), c: Math.round(c), v: q.volume?.[i] || 0 });
      });
      if (bars.length && (!best.length || bars[bars.length - 1].d > best[best.length - 1].d)) best = bars;
      break;
    }
    if (best.length && Date.parse(best[best.length - 1].d) > Date.now() - 10 * 864e5) break;   // 최근 거래가 있으면 그 시장
  }
  // 같은 날짜가 두 번 오면 뒤의 것
  const m = new Map<string, Bar>(); best.forEach(b => m.set(b.d, b));
  return [...m.values()];
}

// 지수·환율 (^KS11, KRW=X 등) 6개월 일봉
async function yahooIndex(sym: string): Promise<Bar[]> {
  for (const host of ["query1", "query2"]) {
    const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=6mo&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0" } }).catch(() => null);
    if (!r || !r.ok) continue;
    const d: Any = (await r.json().catch(() => null))?.chart?.result?.[0]; if (!d) return [];
    const q = d.indicators?.quote?.[0] || {}, t: number[] = d.timestamp || [];
    const m = new Map<string, Bar>();
    t.forEach((ts, i) => { const c = q.close?.[i]; if (c == null) return; m.set(seoul(new Date(ts * 1000)).day, { d: seoul(new Date(ts * 1000)).day, o: q.open?.[i] ?? c, h: q.high?.[i] ?? c, l: q.low?.[i] ?? c, c, v: q.volume?.[i] || 0 }); });
    return [...m.values()];
  }
  return [];
}
const ctx = (): Ctx => ({ admin, configured, kisBalance, yahooDaily, yahooIndex, seoul });

// ---------- 봇 ----------
const won = (x: number) => Math.round(x).toLocaleString("ko-KR");
async function runBot(dry: boolean) {
  const owner: string | null = (await kvGet("owner"))?.id || null;
  if (!owner) return { skipped: "주인 계정이 아직 없어요" };
  const { data: set } = await admin.from("pilot_settings").select("*").eq("user_id", owner).maybeSingle();
  if (!set) return { skipped: "설정이 아직 없어요" };
  if (!dry && !set.bot_on) return { skipped: "봇이 꺼져 있어요" };
  if (!configured()) return { skipped: "증권사 키가 아직 없어요" };
  const now = seoul();
  const open = !["Sat", "Sun"].includes(now.wd) && now.min >= 9 * 60 && now.min < 15 * 60 + 20;
  if (!dry && !open) return { skipped: "장 시간이 아니에요" };
  const closeOnly = dry || now.min >= 15 * 60;   // 종가 전략은 15:00 이후에만 판단 (그 전엔 손절·익절만)

  const bal = await kisBalance();
  const hold = new Map(bal.holdings.map((h: Any) => [h.code, h]));
  const { data: rules } = await admin.from("pilot_rules").select("*").eq("user_id", owner).eq("active", true);
  const { data: today } = await admin.from("pilot_orders").select("code,side,kind,ok").eq("user_id", owner).eq("day", now.day);
  const { data: buys } = await admin.from("pilot_orders").select("code,day").eq("user_id", owner).eq("side", "buy").eq("ok", true).order("at", { ascending: false }).limit(200);
  let autoN = (today || []).filter((o: Any) => o.kind === "auto" && o.ok).length;
  let cash = bal.orderable, nHold = hold.size;
  const done = new Set((today || []).filter((o: Any) => o.ok).map((o: Any) => `${o.code}:${o.side}`));
  const out: Any[] = [];
  const seen = new Set<string>();
  // AI 운용위원회 '보류' (설정에서 켠 경우만, 오늘 아침 회의 기준)
  const aiHold = new Map<string, string>();
  if (set.ai_gate) {
    const { data: am } = await admin.from("pilot_ai").select("verdicts").eq("user_id", owner).eq("day", now.day).eq("kind", "morning").order("at", { ascending: false }).limit(1).maybeSingle();
    (am?.verdicts || []).forEach((v: Any) => { if (v.go === false) aiHold.set(v.code, v.reason || ""); });
  }
  for (const r of (rules || [])) {
    if (seen.has(r.code)) { out.push({ code: r.code, name: r.name, note: "같은 종목 규칙이 여러 개면 첫 번째만 써요" }); continue; }
    seen.add(r.code);
    const row: Any = { code: r.code, name: r.name, strategy: STRATS[r.strategy as keyof typeof STRATS]?.name || r.strategy };
    try {
      const bars = await kisDaily(r.code);
      if (!bars.length) { out.push({ ...row, note: "시세가 없어요" }); continue; }
      const i = bars.length - 1;
      row.price = bars[i].c; row.bar = bars[i].d;
      if (!dry && bars[i].d !== now.day) { out.push({ ...row, note: "오늘 거래가 아직 없어요 (휴장일일 수 있어요)" }); continue; }
      const h: Any = hold.get(r.code);
      let pos = null;
      if (h) {
        const b = (buys || []).find((x: Any) => x.code === r.code);
        let pi = i - 1;
        if (b) { for (let k = i; k >= 0; k--) if (bars[k].d <= b.day) { pi = k; break; } }
        pos = { i: pi, price: h.avg };
        row.holding = h.qty;
      }
      const d = decide(r.strategy, r.params || {}, bars, i, pos, { sl: +set.stop_loss, tp: +set.take_profit }, closeOnly);
      if (!d) { out.push({ ...row, note: pos ? "보유 유지" : "신호 없음" }); continue; }
      row.act = d.act; row.why = d.why;
      if (d.act === "buy") {
        if (done.has(`${r.code}:buy`)) { out.push({ ...row, note: "오늘 이미 샀어요" }); continue; }
        if (aiHold.has(r.code)) { out.push({ ...row, note: `AI 운용위원회 보류: ${aiHold.get(r.code)}` }); continue; }
        if (nHold >= set.max_positions) { out.push({ ...row, note: `보유 종목이 최대(${set.max_positions}개)예요` }); continue; }
        if (autoN >= set.max_orders) { out.push({ ...row, note: `오늘 자동 주문 한도(${set.max_orders}건)를 다 썼어요` }); continue; }
        const qty = Math.floor(set.budget / bars[i].c);
        if (qty < 1) { out.push({ ...row, note: `1회 매수 금액(${won(set.budget)}원)으로 1주도 못 사요` }); continue; }
        if (qty * bars[i].c * 1.002 > cash) { out.push({ ...row, note: "주문 가능 현금이 부족해요" }); continue; }
        row.qty = qty;
        if (dry) { out.push({ ...row, note: "살 거예요 (점검만 함)" }); continue; }
        const o = await place(owner, r, "buy", qty, bars[i].c, d.why);
        out.push({ ...row, ok: o.ok, note: o.ok ? `시장가 매수 주문 (${o.odno})` : o.msg });
        if (o.ok) { autoN++; nHold++; cash -= qty * bars[i].c; done.add(`${r.code}:buy`); }
      } else {
        if (!h) { out.push({ ...row, note: "보유하지 않아서 팔 게 없어요" }); continue; }
        if (done.has(`${r.code}:sell`)) { out.push({ ...row, note: "오늘 이미 팔았어요" }); continue; }
        row.qty = h.qty;
        if (dry) { out.push({ ...row, note: "팔 거예요 (점검만 함)" }); continue; }
        const o = await place(owner, r, "sell", h.qty, bars[i].c, d.why);
        out.push({ ...row, ok: o.ok, note: o.ok ? `시장가 매도 주문 (${o.odno})` : o.msg });
        if (o.ok) { autoN++; done.add(`${r.code}:sell`); }
      }
    } catch (e) { out.push({ ...row, note: "오류: " + String((e as Error).message || e).slice(0, 160) }); }
  }
  const res = { at: new Date().toISOString(), dry, closeOnly, items: out };
  const errs = out.filter(x => String(x.note || "").startsWith("오류:"));
  if (!dry && errs.length) await errOnce(owner, errs.map(x => `${x.name}: ${String(x.note).slice(4, 90)}`).join("\n"));
  if (!dry) {
    await kvSet("last_run", res);
    if (bal.total > 0) await admin.from("pilot_equity").upsert({ user_id: owner, day: now.day, total: bal.total, cash: bal.cash, stock: bal.stock });
  }
  return res;
}
// 봇 오류 알림은 하루 한 번만
async function errOnce(owner: string, body: string) {
  const k = `err_push_${seoul().day}`;
  if (await kvGet(k)) return;
  await kvSet(k, { at: new Date().toISOString() });
  await notify(admin, owner, "errors", { title: "⚙️ 봇 오류", body: body.slice(0, 300), url: "./?v=home", tag: "pilot-err" }).catch(() => 0);
}
async function place(user: string, r: Any, side: "buy" | "sell", qty: number, price: number, why: string, kind = "auto", limit = 0) {
  let ok = false, odno = "", msg = "";
  try { const o = await kisOrder(r.code, side, qty, limit); ok = true; odno = o.odno; msg = o.msg; } catch (e) { msg = String((e as Error).message || e).slice(0, 200); }
  await admin.from("pilot_orders").insert({ user_id: user, code: r.code, name: r.name, side, qty, price, kind, strategy: r.strategy || null, reason: why, ok, odno, msg, day: seoul().day });
  if (kind === "auto") {
    const head = `${side === "buy" ? "🔴 매수" : "🔵 매도"} · ${r.name}`;
    await notify(admin, user, ok ? "orders" : "fails", ok
      ? { title: `${head} ${qty}주`, body: `시장가 주문 접수 (약 ${won(qty * price)}원)\n${why}`, url: "./?v=home", tag: `ord-${r.code}-${side}` }
      : { title: `⚠️ 주문 실패 · ${r.name}`, body: `${side === "buy" ? "매수" : "매도"} ${qty}주: ${msg}`, url: "./?v=orders", tag: `fail-${r.code}` }).catch(() => 0);
  }
  return { ok, odno, msg };
}

// ---------- 요청 ----------
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const secret = Deno.env.get("PUSH_CRON_SECRET");
  if (secret && req.headers.get("x-cron-secret") === secret) {
    let cb: Any = {}; try { cb = await req.json(); } catch { /* 빈 몸 */ }
    try {
      if (cb.job === "push_probe" && cb.sub) return json(await probe(cb.sub));
      // 시험: 예시 규칙으로 회의만 열고 저장하지 않아요 (비밀 헤더로만)
      if (cb.job === "ai_test") {
        const t = { rules: Array.isArray(cb.rules) ? cb.rules.slice(0, 5) : [], set: { budget: 1000000, max_positions: 5, max_orders: 10, stop_loss: 0.05, take_profit: 0, ...(cb.set || {}) } };
        return json(cb.kind === "evening" ? await evening(ctx(), "test", true, t) : await morning(ctx(), "test", true, t));
      }
      if (cb.job === "ai_am" || cb.job === "ai_pm") {
        const owner: string | null = (await kvGet("owner"))?.id || null;
        if (!owner) return json({ skipped: "주인 계정이 아직 없어요" });
        const { count } = await admin.from("pilot_rules").select("id", { count: "exact", head: true }).eq("user_id", owner).eq("active", true);
        if (!count) return json({ skipped: "켜 둔 규칙이 없어요" });
        const r: Any = cb.job === "ai_am" ? await morning(ctx(), owner, false) : await evening(ctx(), owner, false);
        const sm = r.summary || {};
        if (cb.job === "ai_am") {
          const hold = (r.verdicts || []).filter((v: Any) => v.go === false);
          await notify(admin, owner, "meetings", { title: `🏛 아침 회의${sm.stance ? ` · ${sm.stance}` : ""}`, body: `${sm.title || "회의를 마쳤어요"}\n진행 ${(r.verdicts || []).length - hold.length} · 보류 ${hold.length}${hold.length ? ` (${hold.map((v: Any) => v.name).join(", ")})` : ""}`, url: "./?v=ai", tag: "pilot-am" }).catch(() => 0);
        } else {
          const sug = (r.tuning || []).filter((t: Any) => t.suggest).length;
          await notify(admin, owner, "meetings", { title: "📝 오늘 복기", body: `${sm.title || "복기를 마쳤어요"}${sug ? `\n전략 튜닝 제안 ${sug}건` : ""}`, url: "./?v=ai", tag: "pilot-pm" }).catch(() => 0);
          const done = (r.learn || []).filter((l: Any) => !l.skipped);
          const ACT: Record<string, string> = { tune: "숫자 조정", switch: "전략 바꿈", switch_on: "전략 바꿔 다시 켬", on: "다시 켬", off: "끔" };
          if (done.length) await notify(admin, owner, "learn", { title: `🧠 자가학습 · ${done.length}건 바꿨어요`, body: done.map((l: Any) => `${l.name}: ${ACT[l.act] || l.act}${l.to && l.act !== "off" ? ` → ${STRATS[l.to.strategy as keyof typeof STRATS]?.name || l.to.strategy}` : ""}`).join("\n") + "\nAI 부서에서 되돌릴 수 있어요", url: "./?v=ai", tag: "pilot-learn" }).catch(() => 0);
        }
        return json({ ok: true, id: r.id });
      }
      return json(await runBot(false));
    } catch (e) {
      console.error(e);
      const owner: string | null = (await kvGet("owner").catch(() => null))?.id || null;
      if (owner && !cb.job) await errOnce(owner, String((e as Error).message || e)).catch(() => {});
      return json({ error: String(e) }, 500);
    }
  }
  let b: Any = {};
  try { b = await req.json(); } catch { /* 빈 몸 */ }
  const op = String(b.op || "");
  // 백테스트용 일봉: 공개 시세라 로그인 없이도 돼요
  if (op === "bars") {
    const code = String(b.code || ""); if (!/^[0-9A-Z]{6}$/.test(code)) return json({ error: "종목 코드가 이상해요" }, 400);
    const range = ["1y", "2y", "3y", "5y", "10y"].includes(b.range) ? b.range : "3y";
    try { return json({ bars: await yahooDaily(code, range, b.mkt) }); } catch (e) { return json({ error: String((e as Error).message || e) }, 502); }
  }
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: auth } = jwt ? await admin.auth.getUser(jwt) : { data: null };
  const user = auth?.user;
  if (!user) return json({ error: "로그인이 필요해요" }, 401);
  try {
    const owner: string | null = (await kvGet("owner"))?.id || null;
    if (op === "claim") {
      if (owner && owner !== user.id) return json({ error: "이미 다른 계정이 이 봇의 주인이에요" }, 403);
      if (!owner) await kvSet("owner", { id: user.id });
      await admin.from("pilot_settings").upsert({ user_id: user.id }, { onConflict: "user_id", ignoreDuplicates: true });
      return json({ ok: true });
    }
    if (op === "status") {
      const base = { configured: configured(), owner: owner ? owner === user.id : null, account: configured() ? `••••${CANO.slice(-4)}-${PRDT}` : null, last_run: owner === user.id ? await kvGet("last_run") : null, now: seoul() };
      if (!configured() || owner !== user.id) return json(base);
      try { return json({ ...base, balance: await kisBalance() }); } catch (e) { return json({ ...base, error: String((e as Error).message || e) }); }
    }
    if (owner !== user.id) return json({ error: "이 계정은 봇 주인이 아니에요" }, 403);
    if (op === "push_test") {
      const n = await notify(admin, user.id, "test", { title: "🔔 Pilot 알림 시험", body: "앱을 닫아 둬도 주문·회의 알림이 이렇게 와요", url: "./?v=set", tag: "pilot-test" });
      return json({ sent: n });
    }
    if (op === "ai") {
      const kind = b.kind === "evening" ? "evening" : "morning";
      const { count } = await admin.from("pilot_ai").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("day", seoul().day).eq("manual", true);
      if ((count || 0) >= 8) return json({ error: "AI 회의는 하루 8번까지 직접 열 수 있어요" }, 429);
      return json(kind === "morning" ? await morning(ctx(), user.id, true) : await evening(ctx(), user.id, true));
    }
    if (!configured()) return json({ error: "증권사 키가 아직 없어요 (설정 안내를 봐 주세요)" }, 400);
    if (op === "quote") {
      const codes = (Array.isArray(b.codes) ? b.codes : []).map(String).filter((c: string) => /^[0-9A-Z]{6}$/.test(c)).slice(0, 10);
      const out = [];
      for (const c of codes) { try { out.push(await kisPrice(c)); } catch (e) { out.push({ code: c, error: String((e as Error).message) }); } }
      return json({ quotes: out });
    }
    if (op === "order") {
      const code = String(b.code || ""), side = b.side === "sell" ? "sell" : b.side === "buy" ? "buy" : null, qty = Math.floor(Number(b.qty));
      const price = b.price ? Math.round(Number(b.price)) : 0;
      if (!/^[0-9A-Z]{6}$/.test(code) || !side || !(qty >= 1 && qty <= 100000) || price < 0) return json({ error: "주문 내용이 이상해요" }, 400);
      let ref = price;
      if (!ref) { try { ref = (await kisPrice(code)).price; } catch { ref = 0; } }
      const o = await place(user.id, { code, name: String(b.name || code).slice(0, 40), strategy: null }, side, qty, ref, price ? `지정가 ${won(price)}원` : "시장가", "manual", price);
      return json(o);
    }
    if (op === "run") return json(await runBot(b.dry !== false));
    return json({ error: "모르는 요청이에요" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e).slice(0, 300) }, 500);
  }
});
