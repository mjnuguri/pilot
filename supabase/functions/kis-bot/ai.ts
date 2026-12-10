// Pilot AI 부서 — 아침 회의(장 전)와 저녁 복기(장 후)
// 부서 5곳이 각자 데이터를 보고 보고서를 쓰면, 운용위원회가 종목마다 '진행/보류'를 정해요.
// AI는 주문을 직접 내지 않아요. 봇은 설정에서 켠 경우에만 '보류' 종목의 매수를 건너뛰어요.
// 비밀값: ZAI_API_KEY (다른 앱과 공용 GLM 키), 선택: ZAI_MODEL_CHAT(기본 glm-5.3-flash)
import { STRATS, backtest, indicators, optimize, learnPlan, COST } from "./strategies.js";

// deno-lint-ignore no-explicit-any
type Any = any;
type Bar = { d: string; o: number; h: number; l: number; c: number; v: number };
export type Ctx = {
  admin: Any; configured: () => boolean; kisBalance: () => Promise<Any>; usBalance: () => Promise<Any>;
  yahooDaily: (code: string, range: string, mkt?: string) => Promise<Bar[]>;
  yahooIndex: (sym: string) => Promise<Bar[]>;
  seoul: () => { day: string; min: number; wd: string };
};

const ZAI_URL = "https://api.z.ai/api/paas/v4/chat/completions";
const MODEL = () => Deno.env.get("ZAI_MODEL_CHAT") || "glm-5.3-flash";
const FALLBACK = "glm-5.3";
const p1 = (x: number | null | undefined) => x == null || isNaN(x) ? "-" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const won = (x: number | null | undefined) => x == null || isNaN(x) ? "-" : Math.round(x).toLocaleString("ko-KR");

async function ask(prompt: string, maxTokens = 2500): Promise<{ result: Any; model: string; error?: string }> {
  const key = Deno.env.get("ZAI_API_KEY");
  if (!key) return { result: null, model: "", error: "AI 키(ZAI_API_KEY)가 없어요" };
  const call = (model: string, extra: Record<string, unknown>) => fetch(ZAI_URL, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: false, temperature: 0.2, max_tokens: maxTokens, messages: [{ role: "user", content: prompt }], ...extra }),
  });
  let model = MODEL(), err = "";
  for (const m of [model, FALLBACK]) {
    model = m;
    let r = await call(m, { reasoning_effort: "low" }).catch(() => null);
    if (r && r.status === 400) { await r.text(); r = await call(m, {}).catch(() => null); }
    if (!r || !r.ok) { err = r ? (await r.text()).slice(0, 200) : "연결 실패"; continue; }
    const j = await r.json();
    const text: string = j?.choices?.[0]?.message?.content || "";
    const mm = text.match(/\{[\s\S]*\}/);
    try { if (mm) return { result: JSON.parse(mm[0]), model }; err = "빈 답"; } catch { err = "JSON 해석 실패"; }
  }
  return { result: null, model, error: err };
}

const RULES = `규칙:
- 아래 [데이터]에 있는 숫자와 사실만 근거로 써. 데이터에 없는 수치·사건·원인은 지어내지 마. 모르면 "데이터로는 알 수 없어요"라고 써.
- 너는 개인의 '모의투자' 자동매매 봇을 돕는 분석 부서야. 사람에게 특정 종목을 사라/팔라고 권하거나 목표가·수익을 약속하지 마.
- 한국어로, 말끝은 반드시 '~해요', '~예요' 같은 해요체로 써 ('~합니다' 금지). 짧고 구체적으로, 각 문장은 60자 안팎.
- 글 안에 caution·tone·go 같은 필드 이름이나 true/false를 쓰지 말고 우리말로 풀어 써 (예: '리스크팀이 주의를 줬어요').
- JSON 하나만 출력해. 다른 글은 쓰지 마.`;

// ---------- 뉴스 (Google 뉴스 RSS, 최근 2일) ----------
async function news(q: string, n = 6): Promise<string[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q + " when:2d")}&hl=ko&gl=KR&ceid=KR:ko`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } }).catch(() => null);
  if (!r || !r.ok) return [];
  const x = await r.text();
  const items = [...x.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<\/item>/g)].map(m => m[1]
    .replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim());
  return [...new Set(items)].slice(0, n).map(t => t.slice(0, 140));
}

// ---------- 아침 회의 ----------
const INDEX = [["^KS11", "코스피"], ["^KQ11", "코스닥"], ["^GSPC", "S&P 500"], ["^IXIC", "나스닥"], ["^SOX", "미국 반도체"], ["KRW=X", "원/달러"], ["^VIX", "VIX(변동성)"]];

export type Test = { rules: Any[]; set: Any };
export async function morning(ctx: Ctx, owner: string, manual: boolean, test?: Test) {
  const { admin } = ctx;
  const now = ctx.seoul();
  const rules = (test ? test.rules : (await admin.from("pilot_rules").select("*").eq("user_id", owner).eq("active", true)).data || []).filter((r: Any) => r.mkt !== "US");   // 아침 회의는 국내장만
  const set = test ? test.set : (await admin.from("pilot_settings").select("*").eq("user_id", owner).maybeSingle()).data;
  const R: Any[] = [];
  const seen = new Set<string>();
  for (const r of (rules || [])) { if (!seen.has(r.code)) { seen.add(r.code); R.push(r); } }

  // 데이터 모으기 (병렬)
  const [idx, bal, mktNews, perStock] = await Promise.all([
    Promise.all(INDEX.map(async ([s, n]) => { try { const b = await ctx.yahooIndex(s); const ind = b.length > 21 ? indicators(b) : null; return ind ? { name: n, close: ind.close, chg1: ind.chg1, chg5: ind.chg5, chg20: ind.chg20, rsi14: ind.rsi14, date: ind.date } : null; } catch { return null; } })),
    ctx.configured() ? ctx.kisBalance().catch(() => null) : Promise.resolve(null),
    news("코스피 증시", 8),
    Promise.all(R.slice(0, 8).map(async r => {
      const [bars, nw] = await Promise.all([ctx.yahooDaily(r.code, "1y").catch(() => [] as Bar[]), news(r.name, 6)]);
      const ind = bars.length > 60 ? indicators(bars) : null;
      let bt: Any = null;
      if (bars.length > 120) {
        const full = backtest(r.strategy, r.params || {}, bars, { sl: +set?.stop_loss || 0, tp: +set?.take_profit || 0 });
        const recent = backtest(r.strategy, r.params || {}, bars.slice(-120), { sl: +set?.stop_loss || 0, tp: +set?.take_profit || 0 });
        bt = { y1: full.ret, y1mdd: full.mdd, y1n: full.trades.length, y1win: full.win, bh: full.bh, m6: recent.ret, m6n: recent.trades.length, m6bh: recent.bh };
      }
      return { r, ind, news: nw, bt };
    })),
  ]);
  const I = idx.filter(Boolean) as Any[];
  const stockLine = (s: Any) => `${s.r.name}(${s.r.code})`;

  const dMarket = `[데이터] 주요 지수 (최근 거래일 기준, 1일·5일·20일 등락, RSI14)
${I.map(x => `${x.name} ${won(x.close)} ${p1(x.chg1)} / ${p1(x.chg5)} / ${p1(x.chg20)} RSI ${x.rsi14?.toFixed(0)} (${x.date})`).join("\n") || "없음"}
시장 뉴스 제목(최근 2일): ${mktNews.join(" | ") || "없음"}`;
  const dNews = `[데이터] 종목별 뉴스 제목(최근 2일)
${perStock.map(s => `${stockLine(s)}: ${s.news.join(" | ") || "뉴스 없음"}`).join("\n") || "규칙 종목 없음"}
시장: ${mktNews.join(" | ") || "없음"}`;
  const dChart = `[데이터] 종목별 지표 (종가, 1·5·20·60일 등락, 5·20·60일 평균, RSI14, 20일 변동성(연), 60일 고점 대비, 거래량 20일 평균 대비)
${perStock.map(s => s.ind ? `${stockLine(s)}: 종가 ${won(s.ind.close)} | ${p1(s.ind.chg1)} ${p1(s.ind.chg5)} ${p1(s.ind.chg20)} ${p1(s.ind.chg60)} | 평균 ${won(s.ind.ma5)} ${won(s.ind.ma20)} ${s.ind.ma60 ? won(s.ind.ma60) : "-"} | RSI ${s.ind.rsi14?.toFixed(0)} | 변동성 ${(s.ind.vol20 * 100).toFixed(0)}% | 고점대비 ${p1(s.ind.fromHi60)} | 거래량 ${s.ind.volRatio?.toFixed(2)}배` : `${stockLine(s)}: 지표 없음`).join("\n") || "규칙 종목 없음"}`;
  const H = bal?.holdings || [];
  const dRisk = `[데이터] 모의계좌와 봇 규칙
총평가 ${bal ? won(bal.total) : "연결 안 됨"}원, 예수금 ${bal ? won(bal.cash) : "-"}원, 주식 ${bal ? won(bal.stock) : "-"}원
보유: ${H.map((h: Any) => `${h.name}(${h.code}) ${h.qty}주 평단 ${won(h.avg)} 현재 ${won(h.price)} 손익 ${p1(h.rate)} 비중 ${bal.total ? p1(h.value / bal.total).replace("+", "") : "-"}`).join(" / ") || "없음"}
봇 설정: 1회 ${won(set?.budget || 0)}원, 최대 ${set?.max_positions}종목, 하루 ${set?.max_orders}건, 손절 ${((+set?.stop_loss || 0) * 100).toFixed(1)}%, 익절 ${((+set?.take_profit || 0) * 100).toFixed(1)}%
종목별 20일 변동성(연): ${perStock.map(s => `${s.r.name} ${s.ind ? (s.ind.vol20 * 100).toFixed(0) + "%" : "-"}`).join(", ") || "-"}
코스피 20일 등락 ${p1(I.find(x => x.name === "코스피")?.chg20)}, VIX ${I.find(x => x.name.startsWith("VIX"))?.close?.toFixed(1) ?? "-"}`;
  const dStrat = `[데이터] 규칙별 전략과 백테스트 (손절·익절 포함, 수수료·세금 반영)
${perStock.map(s => `${stockLine(s)} · ${STRATS[s.r.strategy as keyof typeof STRATS]?.name} ${JSON.stringify(s.r.params)}: ${s.bt ? `최근 1년 ${p1(s.bt.y1)} (낙폭 ${p1(s.bt.y1mdd)}, ${s.bt.y1n}회, 승률 ${(s.bt.y1win * 100).toFixed(0)}%) vs 그냥 보유 ${p1(s.bt.bh)} | 최근 6개월 ${p1(s.bt.m6)} (${s.bt.m6n}회) vs 보유 ${p1(s.bt.m6bh)}` : "백테스트 데이터 부족"}`).join("\n") || "규칙 없음"}`;

  const codes = perStock.map(s => `"${s.r.code}"`).join(", ");
  const DEPTS: [string, string, string, string][] = [
    ["market", "📊", "시장분석팀", `너는 시장분석팀이야. 오늘 한국 장이 열리기 전, 시장 분위기를 판단해.\n${RULES}\n${dMarket}\n출력 JSON: {"stance":"상승|횡보|하락|불안 중 하나","headline":"한 줄 요약","points":["근거 2~4개"]}`],
    ["news", "📰", "뉴스팀", `너는 뉴스팀이야. 뉴스 '제목'만 보고 종목별로 주목할 사건(실적, 공시, 대규모 계약, 소송, 규제, 사고 등)과 분위기를 정리해. 제목만으로 확실하지 않으면 '중립'으로 둬.\n${RULES}\n${dNews}\n출력 JSON: {"headline":"한 줄 요약","points":["시장 전반 1~3개"],"stocks":[{"code":"종목코드","tone":"좋음|중립|나쁨","note":"한두 문장"}]} — stocks에는 ${codes || "없음"} 를 모두 넣어.`],
    ["chart", "📈", "차트팀", `너는 차트(기술적 분석)팀이야. 지표 숫자만 보고 종목별 추세와 과열·침체 상태를 설명해.\n${RULES}\n${dChart}\n출력 JSON: {"headline":"한 줄 요약","points":["공통 특징 1~3개"],"stocks":[{"code":"종목코드","state":"상승 추세|하락 추세|횡보|과열|침체 중 하나","note":"한두 문장"}]} — stocks에는 ${codes || "없음"} 를 모두 넣어.`],
    ["risk", "🛡", "리스크팀", `너는 리스크관리팀이야. 계좌 집중도, 손절까지 거리, 변동성, 시장 불안을 보고 위험을 점검해.\n${RULES}\n${dRisk}\n출력 JSON: {"level":"낮음|보통|높음","headline":"한 줄 요약","points":["점검 결과 2~4개"],"stocks":[{"code":"종목코드","caution":true/false,"note":"한 문장"}]} — stocks에는 ${codes || "없음"} 를 모두 넣어.`],
    ["strategy", "🧪", "전략팀", `너는 전략연구팀이야. 각 규칙의 전략이 최근 그 종목에 잘 맞았는지 백테스트 숫자로 평가해. '그냥 보유'와 비교하고, 최근 6개월이 1년보다 나빠졌는지 봐.\n${RULES}\n${dStrat}\n출력 JSON: {"headline":"한 줄 요약","points":["공통 관찰 1~3개"],"stocks":[{"code":"종목코드","fit":"잘 맞음|보통|안 맞음","note":"한두 문장"}]} — stocks에는 ${codes || "없음"} 를 모두 넣어.`],
  ];
  const reps = await Promise.all(DEPTS.map(async ([id, icon, name, prompt]) => {
    const a = await ask(prompt, 2500);
    return { id, icon, name, ...(a.result || {}), error: a.error, model: a.model };
  }));

  // 운용위원회
  const brief = reps.map(r => `[${r.name}] ${r.error ? "보고 실패" : JSON.stringify({ stance: r.stance, level: r.level, headline: r.headline, points: r.points, stocks: r.stocks })}`).join("\n");
  let verdicts: Any[] = [], summary: Any = null, model = reps[0]?.model || MODEL();
  if (perStock.length || I.length) {
    const a = await ask(`너는 운용위원회 위원장이야. 다섯 부서의 보고를 종합해 오늘 봇의 규칙별로 '진행'(규칙대로 매수 신호가 나오면 산다) 또는 '보류'(오늘은 새로 사지 않는다)를 정해.
판단 기준: 기본은 진행. 아래처럼 구체적인 근거가 있을 때만 보류해.
- 뉴스팀이 그 종목에 '나쁨'(악재 사건)을 보고함
- 리스크팀이 그 종목에 caution=true를 주고, 시장분석팀이 '하락' 또는 '불안'이라고 함
- 전략팀이 '안 맞음'이라고 하고, 차트팀 상태도 그 전략과 반대 방향임 (예: 추세 전략인데 하락 추세)
보류 사유는 어느 부서의 어떤 보고 때문인지 밝혀. 팔기·손절은 위원회가 막지 않아.
${RULES}
[부서 보고]
${brief}
[규칙 종목] ${perStock.map(s => `${stockLine(s)} · ${STRATS[s.r.strategy as keyof typeof STRATS]?.name}`).join(", ") || "없음"}
출력 JSON: {"stance":"공격|보통|방어","title":"오늘 회의 결론 한 줄","summary":"3~4문장 총평","verdicts":[{"code":"종목코드","go":true/false,"confidence":1~5,"reason":"한두 문장"}]} — verdicts에는 ${codes || "없음"} 를 모두 넣어.`, 2500);
    model = a.model || model;
    summary = a.result ? { stance: a.result.stance, title: a.result.title, summary: a.result.summary } : { error: a.error };
    const names = new Map(perStock.map(s => [s.r.code, s.r.name]));
    verdicts = (a.result?.verdicts || []).filter((v: Any) => names.has(String(v.code))).map((v: Any) => ({ code: String(v.code), name: names.get(String(v.code)), go: v.go !== false, confidence: Math.max(1, Math.min(5, Number(v.confidence) || 3)), reason: String(v.reason || "").slice(0, 200) }));
  }
  const row = { user_id: owner, day: now.day, kind: "morning", manual, depts: reps, verdicts, summary, model };
  if (test) return row;
  const { data } = await admin.from("pilot_ai").insert(row).select().single();
  return data || row;
}

// ---------- 저녁 복기 + 전략 튜닝 ----------
export async function evening(ctx: Ctx, owner: string, manual: boolean, test?: Test) {
  const { admin } = ctx;
  const now = ctx.seoul();
  const q = async (f: () => Any) => test ? { data: null } : await f();
  const rules = test ? test.rules : (await admin.from("pilot_rules").select("*").eq("user_id", owner).or("active.eq.true,off_by.eq.learn").order("created_at")).data;
  const set = test ? test.set : (await admin.from("pilot_settings").select("*").eq("user_id", owner).maybeSingle()).data;
  const { data: orders } = await q(() => admin.from("pilot_orders").select("*").eq("user_id", owner).eq("day", now.day).order("at"));
  const { data: eq } = await q(() => admin.from("pilot_equity").select("*").eq("user_id", owner).order("day", { ascending: false }).limit(2));
  const { data: am } = await q(() => admin.from("pilot_ai").select("summary,verdicts").eq("user_id", owner).eq("day", now.day).eq("kind", "morning").order("at", { ascending: false }).limit(1).maybeSingle());
  const bal = !test && ctx.configured() ? await ctx.kisBalance().catch(() => null) : null;
  const risk0 = { sl: +set?.stop_loss || 0, tp: +set?.take_profit || 0 };

  // 전략 튜닝 (3년 일봉: 앞 70%로 고르고 뒤 30%로 검증) + 자동 자가학습
  const seen = new Set<string>();
  const tuning: Any[] = [], learn: Any[] = [];
  const auto = !!set?.auto_learn, maxN = Math.max(0, Math.min(10, Number(set?.learn_max ?? 3)));
  const held = new Set((bal?.holdings || []).map((h: Any) => h.code));
  if (!test && ctx.configured() && (rules || []).some((r: Any) => r.mkt === "US")) ((await ctx.usBalance().catch(() => null))?.holdings || []).forEach((h: Any) => held.add(h.code));
  const { data: recent } = await q(() => admin.from("pilot_learn").select("rule_id").eq("user_id", owner).eq("undone", false).gte("at", new Date(Date.now() - 7 * 864e5).toISOString()));
  const cool = new Set((recent || []).map((x: Any) => x.rule_id));
  let changed = 0;
  for (const r of (rules || [])) {
    if (seen.has(r.code) || seen.size >= 10) continue; seen.add(r.code);
    try {
      const bars = await ctx.yahooDaily(r.code, "3y", r.mkt);
      if (bars.length <= 250) continue;
      const risk = { ...risk0, cost: COST[r.mkt === "US" ? "US" : "KR"] };
      if (r.active) { const o = optimize(r.strategy, r.params || {}, bars, risk); if (o) tuning.push({ rule: r.id, code: r.code, name: r.name, strategy: r.strategy, ...o }); }
      if (!auto) continue;
      const plan = learnPlan({ strategy: r.strategy, params: r.params }, bars, risk, { allowSwitch: set?.learn_switch !== false, active: r.active });
      if (!plan.act) continue;
      const item: Any = { rule: r.id, code: r.code, name: r.name, act: plan.act, why: plan.why, from: { strategy: r.strategy, params: r.params, active: r.active }, ev: plan.ev };
      if (cool.has(r.id)) { learn.push({ ...item, skipped: "최근 7일 안에 바꾼 규칙이라 이번엔 건너뛰어요" }); continue; }
      if ((plan.act === "switch" || plan.act === "off") && held.has(r.code)) { learn.push({ ...item, skipped: "보유 중이라 정리된 뒤에 바꿀게요" }); continue; }
      if (changed >= maxN) { learn.push({ ...item, skipped: `오늘 변경 한도(${maxN}건)를 다 썼어요` }); continue; }
      const to = plan.to ? { strategy: plan.to.strategy, params: { ...plan.to.P } } : null;
      const after = plan.act === "off" ? { strategy: r.strategy, params: r.params, active: false } : { strategy: to!.strategy, params: to!.params, active: true };
      item.to = after;
      if (!test) {
        const patch: Any = { strategy: after.strategy, params: after.params, active: after.active, off_by: plan.act === "off" ? "learn" : null };
        const { error } = await admin.from("pilot_rules").update(patch).eq("id", r.id);
        if (error) { learn.push({ ...item, skipped: "저장 실패: " + error.message }); continue; }
        await admin.from("pilot_learn").insert({ user_id: owner, rule_id: r.id, day: now.day, name: r.name, action: plan.act === "switch_on" ? "switch" : plan.act, before: item.from, after, why: plan.why, evidence: plan.ev });
      }
      changed++; learn.push(item);
    } catch { /* 건너뜀 */ }
  }
  const ACT: Record<string, string> = { tune: "숫자 조정", switch: "전략 바꿈", switch_on: "전략 바꿔 다시 켬", on: "다시 켬", off: "끔" };
  const t0 = eq?.[0], t1 = eq?.[1];
  const data = `[데이터]
오늘(${now.day}) 주문: ${(orders || []).map((o: Any) => `${o.name} ${o.side === "buy" ? "매수" : "매도"} ${o.qty}주 ${won(o.price)}원 ${o.kind === "auto" ? "자동" : "수동"} ${o.ok ? "접수" : "실패(" + (o.msg || "") + ")"} — ${o.reason || ""}`).join(" / ") || "없음"}
계좌: ${bal ? `총평가 ${won(bal.total)}원, 평가손익 ${won(bal.pl)}원, 예수금 ${won(bal.cash)}원` : "연결 안 됨"}${t0 && t1 ? ` · 전일 대비 ${p1(t0.total / t1.total - 1)}` : ""}
보유: ${(bal?.holdings || []).map((h: Any) => `${h.name} ${h.qty}주 ${p1(h.rate)}`).join(", ") || "없음"}
아침 회의 결론: ${am?.summary?.title || "없음"} · ${(am?.verdicts || []).map((v: Any) => `${v.name} ${v.go ? "진행" : "보류"}`).join(", ") || "-"}
전략 튜닝 (학습 구간에서 고른 숫자를 검증 구간에서 확인, suggest=true면 바꾸면 검증 구간도 나아짐):
${tuning.map(t => `${t.name} · ${STRATS[t.strategy as keyof typeof STRATS]?.name}: 지금 ${JSON.stringify(t.cur.P)} 검증 ${p1(t.cur.test.ret)}(낙폭 ${p1(t.cur.test.mdd)}) → 후보 ${JSON.stringify(t.best.P)} 검증 ${p1(t.best.test.ret)}(낙폭 ${p1(t.best.test.mdd)}) suggest=${t.suggest}`).join("\n") || "규칙 없음"}
자동 자가학습: ${auto ? (learn.map(l => `${l.name} ${ACT[l.act]}${l.skipped ? `(건너뜀: ${l.skipped})` : l.to ? ` → ${STRATS[l.to.strategy as keyof typeof STRATS]?.name} ${JSON.stringify(l.to.params)}` : ""} — ${l.why}`).join(" / ") || "바꾼 것 없음") : "꺼져 있음"}`;
  const a = await ask(`너는 복기팀이야. 오늘 봇이 한 일과 결과를 돌아보고 내일을 준비하는 일지를 써. 자동 자가학습이 규칙을 바꿨으면 무엇을 왜 바꿨는지 꼭 한 줄 넣어. 전략 튜닝 결과는 '과거 데이터에 맞춘 것이라 앞으로도 그렇다는 보장은 없다'는 점을 감안해 설명해.
${RULES}
${data}
출력 JSON: {"title":"오늘 한 줄","summary":"2~3문장","good":["잘된 점 0~3개"],"bad":["아쉬운 점 0~3개"],"tomorrow":["내일 살펴볼 것 1~3개"],"tuning":[{"code":"6자리 종목코드","note":"제안 설명 한두 문장"}]}`, 2500);
  const summary = a.result || { error: a.error };
  const row = { user_id: owner, day: now.day, kind: "evening", manual, depts: [{ id: "review", icon: "📝", name: "복기팀", ...(a.result || {}), error: a.error }], verdicts: [], summary, tuning, learn, model: a.model };
  if (test) return row;
  const { data: saved } = await admin.from("pilot_ai").insert(row).select().single();
  return saved || row;
}
