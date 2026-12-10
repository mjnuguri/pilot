// Pilot 전략 엔진 — 앱(백테스트)과 서버 봇(kis-bot)이 이 파일 하나를 같이 써요.
// bars: [{ d: "YYYY-MM-DD", o, h, l, c, v }] 날짜 오름차순. bars[i]가 '오늘'(봇에서는 장중 진행 중인 봉).
// pos: 보유 중이면 { i: 산 날의 인덱스, price: 산 가격 }, 아니면 null
// decide()는 { act: "buy" | "sell", price, why } 또는 null을 돌려줘요. price는 백테스트 체결 가격이에요(봇은 시장가로 주문).

const num = (v, d) => (v === undefined || v === null || v === "" || isNaN(+v)) ? d : +v;

export function sma(bars, i, n, f = "c") {
  if (i - n + 1 < 0) return null;
  let s = 0; for (let k = i - n + 1; k <= i; k++) s += bars[k][f];
  return s / n;
}
export function stdev(bars, i, n) {
  const m = sma(bars, i, n); if (m === null) return null;
  let s = 0; for (let k = i - n + 1; k <= i; k++) s += (bars[k].c - m) ** 2;
  return Math.sqrt(s / n);
}
// RSI (최근 n일 평균 상승폭 ÷ 평균 하락폭)
export function rsi(bars, i, n) {
  if (i - n < 0) return null;
  let up = 0, dn = 0;
  for (let k = i - n + 1; k <= i; k++) { const d = bars[k].c - bars[k - 1].c; if (d > 0) up += d; else dn -= d; }
  if (up + dn === 0) return 50;
  return 100 * up / (up + dn);
}
const hiN = (bars, a, b, f) => { let m = -Infinity; for (let k = a; k <= b; k++) m = Math.max(m, bars[k][f]); return m; };
const loN = (bars, a, b, f) => { let m = Infinity; for (let k = a; k <= b; k++) m = Math.min(m, bars[k][f]); return m; };
const won = x => Math.round(x).toLocaleString("ko-KR");

export const STRATS = {
  vb: {
    name: "변동성 돌파", when: "intraday", icon: "⚡",
    desc: "오늘 가격이 '시가 + 전날 변동폭 × k'를 넘으면 사고, 다음 날 아침 시가에 팔아요. 하루짜리 단타 규칙이에요.",
    params: [
      { k: "k", label: "돌파 계수 k", def: 0.5, min: 0.1, max: 1, step: 0.05 },
      { k: "ma", label: "추세 확인: 어제 종가가 N일 평균 위일 때만 (0 = 안 씀)", def: 5, min: 0, max: 60, step: 1 },
    ],
    need: P => Math.max(2, num(P.ma, 5) + 1),
    decide(bars, i, pos, P) {
      const b = bars[i], y = bars[i - 1]; if (!y) return null;
      if (pos) return pos.i < i ? { act: "sell", price: b.o, why: "다음 날 시가에 정리" } : null;
      const k = num(P.k, 0.5), n = num(P.ma, 5);
      if (n > 0) { const m = sma(bars, i - 1, n); if (m === null || y.c <= m) return null; }
      const target = b.o + k * (y.h - y.l);
      if (b.h >= target && y.h > y.l) return { act: "buy", price: Math.max(b.o, target), why: `시가 ${won(b.o)} + 변동폭×${k} = ${won(target)} 돌파` };
      return null;
    },
  },
  ma: {
    name: "이동평균 골든크로스", when: "close", icon: "✕",
    desc: "짧은 평균선이 긴 평균선을 위로 뚫으면 사고(골든크로스), 아래로 뚫으면 팔아요(데드크로스).",
    params: [
      { k: "s", label: "짧은 평균 (일)", def: 5, min: 2, max: 60, step: 1 },
      { k: "l", label: "긴 평균 (일)", def: 20, min: 5, max: 120, step: 1 },
    ],
    need: P => num(P.l, 20) + 1,
    decide(bars, i, pos, P) {
      const s = num(P.s, 5), l = num(P.l, 20);
      const s0 = sma(bars, i, s), l0 = sma(bars, i, l), s1 = sma(bars, i - 1, s), l1 = sma(bars, i - 1, l);
      if ([s0, l0, s1, l1].includes(null)) return null;
      if (!pos && s1 <= l1 && s0 > l0) return { act: "buy", price: bars[i].c, why: `${s}일선이 ${l}일선 위로 (골든크로스)` };
      if (pos && s1 >= l1 && s0 < l0) return { act: "sell", price: bars[i].c, why: `${s}일선이 ${l}일선 아래로 (데드크로스)` };
      return null;
    },
  },
  rsi: {
    name: "RSI 역추세", when: "close", icon: "↺",
    desc: "많이 떨어져 RSI가 낮으면 사고, 많이 올라 RSI가 높으면 팔아요. 오르내림을 반복하는 종목에 맞아요.",
    params: [
      { k: "n", label: "기간 (일)", def: 14, min: 2, max: 60, step: 1 },
      { k: "lo", label: "이 값 아래면 사기", def: 30, min: 5, max: 50, step: 1 },
      { k: "hi", label: "이 값 위면 팔기", def: 70, min: 50, max: 95, step: 1 },
    ],
    need: P => num(P.n, 14) + 1,
    decide(bars, i, pos, P) {
      const r = rsi(bars, i, num(P.n, 14)); if (r === null) return null;
      if (!pos && r < num(P.lo, 30)) return { act: "buy", price: bars[i].c, why: `RSI ${r.toFixed(0)} (과매도)` };
      if (pos && r > num(P.hi, 70)) return { act: "sell", price: bars[i].c, why: `RSI ${r.toFixed(0)} (과매수)` };
      return null;
    },
  },
  bb: {
    name: "볼린저 밴드 반등", when: "close", icon: "≋",
    desc: "가격이 볼린저 밴드 아래 선 밑으로 떨어지면 사고, 가운데 선(평균)까지 돌아오면 팔아요.",
    params: [
      { k: "n", label: "기간 (일)", def: 20, min: 5, max: 60, step: 1 },
      { k: "k", label: "밴드 폭 (표준편차 배)", def: 2, min: 1, max: 3, step: 0.1 },
    ],
    need: P => num(P.n, 20),
    decide(bars, i, pos, P) {
      const n = num(P.n, 20), k = num(P.k, 2), m = sma(bars, i, n), sd = stdev(bars, i, n);
      if (m === null) return null;
      const c = bars[i].c, lo = m - k * sd;
      if (!pos && c < lo) return { act: "buy", price: c, why: `아래 밴드 ${won(lo)} 밑으로` };
      if (pos && c >= m) return { act: "sell", price: c, why: `가운데 선 ${won(m)} 회복` };
      return null;
    },
  },
  dc: {
    name: "신고가 돌파", when: "close", icon: "▲",
    desc: "최근 N일 최고가를 넘으면 사고(추세 따라가기), 최근 M일 최저가 아래로 내려가면 팔아요.",
    params: [
      { k: "n", label: "사는 기준: 최근 N일 최고가", def: 20, min: 5, max: 120, step: 1 },
      { k: "m", label: "파는 기준: 최근 M일 최저가", def: 10, min: 3, max: 60, step: 1 },
    ],
    need: P => Math.max(num(P.n, 20), num(P.m, 10)) + 1,
    decide(bars, i, pos, P) {
      const n = num(P.n, 20), m = num(P.m, 10), c = bars[i].c;
      if (!pos) { const h = hiN(bars, i - n, i - 1, "h"); if (c > h) return { act: "buy", price: c, why: `${n}일 최고가 ${won(h)} 돌파` }; }
      else { const l = loN(bars, i - m, i - 1, "l"); if (c < l) return { act: "sell", price: c, why: `${m}일 최저가 ${won(l)} 이탈` }; }
      return null;
    },
  },
};

export const defaults = id => Object.fromEntries((STRATS[id]?.params || []).map(p => [p.k, p.def]));

// 공통 위험 관리: 손절·익절 (risk.sl, risk.tp는 0.05 = 5%, 0이면 안 씀)
export function riskExit(bars, i, pos, risk = {}) {
  if (!pos) return null;
  const b = bars[i], sl = num(risk.sl, 0), tp = num(risk.tp, 0);
  if (sl > 0) { const stop = pos.price * (1 - sl); if (b.l <= stop) return { act: "sell", price: Math.min(b.o, stop), why: `손절 ${(sl * 100).toFixed(1)}% (${won(stop)})` }; }
  if (tp > 0) { const goal = pos.price * (1 + tp); if (b.h >= goal) return { act: "sell", price: Math.max(b.o, goal), why: `익절 ${(tp * 100).toFixed(1)}% (${won(goal)})` }; }
  return null;
}

// 하루 판단: 손절·익절 먼저, 그다음 전략. closeOnly=false면 '종가 전략'은 손절·익절만 봐요(봇이 장중일 때).
export function decide(id, P, bars, i, pos, risk, closeOnly = true) {
  const S = STRATS[id]; if (!S || i < S.need(P)) return null;
  const r = riskExit(bars, i, pos, risk); if (r) return r;
  if (S.when === "close" && !closeOnly) return null;
  return S.decide(bars, i, pos, P);
}

// 백테스트: 한 종목에 가진 돈 전부로 사고팔기. 수수료·세금·미끄러짐 반영.
export function backtest(id, P, bars, risk = {}, opt = {}) {
  const cash0 = opt.cash ?? 10_000_000, fee = opt.fee ?? 0.00015, tax = opt.tax ?? 0.002, slip = opt.slip ?? 0.0005;
  let cash = cash0, qty = 0, pos = null;
  const trades = [], curve = [], start = Math.max(1, STRATS[id].need(P));
  let peak = cash0, mdd = 0;
  for (let i = start; i < bars.length; i++) {
    const d = decide(id, P, bars, i, pos, risk, true);
    if (d && d.act === "buy" && !pos) {
      const px = d.price * (1 + slip), q = Math.floor(cash / (px * (1 + fee)));
      if (q > 0) { cash -= q * px * (1 + fee); qty = q; pos = { i, price: px, d: bars[i].d, why: d.why }; }
    } else if (d && d.act === "sell" && pos) {
      const px = d.price * (1 - slip), got = qty * px * (1 - fee - tax);
      const cost = qty * pos.price * (1 + fee);
      cash += got;
      trades.push({ in: pos.d, out: bars[i].d, pin: pos.price, pout: px, qty, ret: got / cost - 1, days: i - pos.i, whyIn: pos.why, whyOut: d.why });
      qty = 0; pos = null;
    }
    const eq = cash + qty * bars[i].c;
    peak = Math.max(peak, eq); mdd = Math.min(mdd, eq / peak - 1);
    curve.push([bars[i].d, eq]);
  }
  const last = bars[bars.length - 1], first = bars[start] || last;
  const end = curve.length ? curve[curve.length - 1][1] : cash0;
  const yrs = Math.max(1 / 365, (Date.parse(last.d) - Date.parse(first.d)) / 365.25 / 864e5);
  const wins = trades.filter(t => t.ret > 0);
  let bhPeak = first.c, bhMdd = 0; for (let i = start; i < bars.length; i++) { bhPeak = Math.max(bhPeak, bars[i].c); bhMdd = Math.min(bhMdd, bars[i].c / bhPeak - 1); }
  const held = trades.reduce((s, t) => s + t.days, 0) + (pos ? bars.length - 1 - pos.i : 0);
  return {
    ret: end / cash0 - 1, cagr: Math.pow(end / cash0, 1 / yrs) - 1, mdd, end,
    trades, open: pos ? { in: pos.d, pin: pos.price, qty, now: last.c, ret: (last.c * (1 - fee - tax)) / (pos.price * (1 + fee)) - 1 } : null,
    win: trades.length ? wins.length / trades.length : 0,
    avg: trades.length ? trades.reduce((s, t) => s + t.ret, 0) / trades.length : 0,
    bh: last.c / first.c - 1, bhMdd, exposure: (held) / Math.max(1, bars.length - start),
    curve, from: first.d, to: last.d,
  };
}
