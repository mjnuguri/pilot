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
const won = x => x % 1 && Math.abs(x) < 1000 ? (+x).toFixed(2) : Math.round(x).toLocaleString("ko-KR");   // 미국주식은 소수점 둘째 자리까지

export const STRATS = {
  vb: {
    name: "변동성 돌파", when: "intraday", icon: "⚡", group: "break",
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
    name: "이동평균 골든크로스", when: "close", icon: "✕", group: "trend",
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
    name: "RSI 역추세", when: "close", icon: "↺", group: "revert",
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
    name: "볼린저 밴드 반등", when: "close", icon: "≋", group: "revert",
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
    name: "신고가 돌파", when: "close", icon: "▲", group: "break",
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

// ---------- 지표 배열 (같은 봉 배열에서는 한 번만 계산) ----------
const MEMO = new WeakMap();
function memo(bars, key, fn) { let m = MEMO.get(bars); if (!m) { m = new Map(); MEMO.set(bars, m); } if (!m.has(key)) m.set(key, fn()); return m.get(key); }
export const ema = (bars, n, f = "c") => memo(bars, `ema${n}${f}`, () => { const k = 2 / (n + 1), e = []; bars.forEach((b, i) => e.push(i ? b[f] * k + e[i - 1] * (1 - k) : b[f])); return e; });
const emaOf = (arr, n) => { const k = 2 / (n + 1), e = []; arr.forEach((v, i) => e.push(i ? v * k + e[i - 1] * (1 - k) : v)); return e; };
export const macd = (bars, f, sl, sg) => memo(bars, `macd${f}/${sl}/${sg}`, () => { const a = ema(bars, f), b = ema(bars, sl), m = a.map((x, i) => x - b[i]); return { m, s: emaOf(m, sg) }; });
export const atr = (bars, n) => memo(bars, `atr${n}`, () => { const out = []; let a = 0; bars.forEach((b, i) => { const tr = i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l; a = i < n ? (a * i + tr) / (i + 1) : (a * (n - 1) + tr) / n; out.push(a); }); return out; });
export const stochK = (bars, n) => memo(bars, `stk${n}`, () => bars.map((b, i) => { if (i < n - 1) return null; const h = hiN(bars, i - n + 1, i, "h"), l = loN(bars, i - n + 1, i, "l"); return h > l ? (b.c - l) / (h - l) * 100 : 50; }));
const stochD = (bars, n, d) => memo(bars, `std${n}/${d}`, () => { const K = stochK(bars, n); return K.map((_, i) => { if (i < n + d - 2) return null; let s = 0; for (let k = i - d + 1; k <= i; k++) s += K[k]; return s / d; }); });

Object.assign(STRATS, {
  // ── 추세 따라가기 ──
  ma1: {
    name: "평균선 위에서만 보유", when: "close", icon: "∿", group: "trend",
    desc: "종가가 N일 평균선 위로 올라서면 사고, 아래로 내려가면 팔아요. 큰 하락을 피하는 가장 단순한 추세 규칙이에요.",
    params: [{ k: "n", label: "평균 기간 (일)", def: 60, min: 5, max: 250, step: 1 }],
    need: P => num(P.n, 60) + 1,
    decide(bars, i, pos, P) {
      const n = num(P.n, 60), m0 = sma(bars, i, n), m1 = sma(bars, i - 1, n); if (m0 === null || m1 === null) return null;
      const c0 = bars[i].c, c1 = bars[i - 1].c;
      if (!pos && c1 <= m1 && c0 > m0) return { act: "buy", price: c0, why: `${n}일 평균 ${won(m0)} 위로` };
      if (pos && c0 < m0) return { act: "sell", price: c0, why: `${n}일 평균 ${won(m0)} 아래로` };
      return null;
    },
  },
  align: {
    name: "평균선 정배열", when: "close", icon: "≡", group: "trend",
    desc: "짧은·중간·긴 평균선이 위에서부터 차례로 놓이는 '정배열'이 처음 생기면 사고, 짧은 선이 중간 선 아래로 내려가면 팔아요.",
    params: [
      { k: "a", label: "짧은 평균 (일)", def: 5, min: 2, max: 30, step: 1 },
      { k: "b", label: "중간 평균 (일)", def: 20, min: 5, max: 60, step: 1 },
      { k: "c", label: "긴 평균 (일)", def: 60, min: 20, max: 250, step: 1 },
    ],
    need: P => num(P.c, 60) + 1,
    decide(bars, i, pos, P) {
      const a = num(P.a, 5), b = num(P.b, 20), c = num(P.c, 60);
      const A0 = sma(bars, i, a), B0 = sma(bars, i, b), C0 = sma(bars, i, c), A1 = sma(bars, i - 1, a), B1 = sma(bars, i - 1, b), C1 = sma(bars, i - 1, c);
      if ([A0, B0, C0, A1, B1, C1].includes(null)) return null;
      const now = A0 > B0 && B0 > C0, before = A1 > B1 && B1 > C1;
      if (!pos && now && !before) return { act: "buy", price: bars[i].c, why: `${a}>${b}>${c}일선 정배열 시작` };
      if (pos && A0 < B0) return { act: "sell", price: bars[i].c, why: `${a}일선이 ${b}일선 아래로` };
      return null;
    },
  },
  macd: {
    name: "MACD 교차", when: "close", icon: "⫽", group: "trend",
    desc: "MACD선(빠른·느린 지수평균의 차이)이 시그널선을 위로 뚫으면 사고, 아래로 뚫으면 팔아요.",
    params: [
      { k: "f", label: "빠른 평균 (일)", def: 12, min: 3, max: 30, step: 1 },
      { k: "s", label: "느린 평균 (일)", def: 26, min: 10, max: 60, step: 1 },
      { k: "g", label: "시그널 (일)", def: 9, min: 3, max: 20, step: 1 },
    ],
    need: P => num(P.s, 26) + num(P.g, 9),
    decide(bars, i, pos, P) {
      const { m, s } = macd(bars, num(P.f, 12), num(P.s, 26), num(P.g, 9));
      if (!pos && m[i - 1] <= s[i - 1] && m[i] > s[i]) return { act: "buy", price: bars[i].c, why: `MACD가 시그널 위로 (${m[i].toFixed(0)})` };
      if (pos && m[i - 1] >= s[i - 1] && m[i] < s[i]) return { act: "sell", price: bars[i].c, why: `MACD가 시그널 아래로` };
      return null;
    },
  },
  mom: {
    name: "모멘텀", when: "close", icon: "➚", group: "trend",
    desc: "최근 N일 동안 일정 % 넘게 올랐으면 사고(오르는 건 더 오른다), N일 수익률이 0 아래로 내려가면 팔아요.",
    params: [
      { k: "n", label: "기간 (일)", def: 60, min: 10, max: 250, step: 1 },
      { k: "th", label: "사는 기준 수익률 %", def: 10, min: 0, max: 100, step: 1 },
    ],
    need: P => num(P.n, 60) + 1,
    decide(bars, i, pos, P) {
      const n = num(P.n, 60), th = num(P.th, 10) / 100, r0 = bars[i].c / bars[i - n].c - 1, r1 = bars[i - 1].c / bars[i - 1 - n]?.c - 1;
      if (!pos && r0 > th && !(r1 > th)) return { act: "buy", price: bars[i].c, why: `${n}일 수익률 ${(r0 * 100).toFixed(1)}%` };
      if (pos && r0 < 0) return { act: "sell", price: bars[i].c, why: `${n}일 수익률 ${(r0 * 100).toFixed(1)}%로 꺾임` };
      return null;
    },
  },
  // ── 돌파 ──
  high52: {
    name: "52주 신고가 근처", when: "close", icon: "⛰", group: "break",
    desc: "1년(250일) 최고가에 바짝 붙으면 사고, N일 평균선 아래로 내려가면 팔아요. 강한 종목만 따라가요.",
    params: [
      { k: "near", label: "최고가와의 거리 % 이내", def: 2, min: 0, max: 10, step: 0.5 },
      { k: "n", label: "파는 기준 평균 (일)", def: 50, min: 10, max: 120, step: 1 },
    ],
    need: () => 251,
    decide(bars, i, pos, P) {
      const near = num(P.near, 2) / 100, n = num(P.n, 50), c = bars[i].c;
      const h = hiN(bars, i - 250, i - 1, "h"), hp = hiN(bars, i - 251, i - 2, "h");
      if (!pos && c >= h * (1 - near) && bars[i - 1].c < hp * (1 - near)) return { act: "buy", price: c, why: `1년 최고가 ${won(h)}에 ${((1 - c / h) * 100).toFixed(1)}% 차이` };
      const m = sma(bars, i, n);
      if (pos && m !== null && c < m) return { act: "sell", price: c, why: `${n}일 평균 ${won(m)} 아래로` };
      return null;
    },
  },
  bbbrk: {
    name: "볼린저 상단 돌파", when: "close", icon: "⇡", group: "break",
    desc: "가격이 볼린저 밴드 위 선을 뚫고 올라가면 사고(힘이 세다고 봄), 가운데 선 아래로 내려오면 팔아요.",
    params: [
      { k: "n", label: "기간 (일)", def: 20, min: 5, max: 60, step: 1 },
      { k: "k", label: "밴드 폭 (표준편차 배)", def: 2, min: 1, max: 3, step: 0.1 },
    ],
    need: P => num(P.n, 20) + 1,
    decide(bars, i, pos, P) {
      const n = num(P.n, 20), k = num(P.k, 2), m = sma(bars, i, n), sd = stdev(bars, i, n), m1 = sma(bars, i - 1, n), sd1 = stdev(bars, i - 1, n);
      if (m === null || m1 === null) return null;
      const c = bars[i].c, up = m + k * sd;
      if (!pos && c > up && bars[i - 1].c <= m1 + k * sd1) return { act: "buy", price: c, why: `위 밴드 ${won(up)} 돌파` };
      if (pos && c < m) return { act: "sell", price: c, why: `가운데 선 ${won(m)} 아래로` };
      return null;
    },
  },
  kelt: {
    name: "ATR 채널 돌파", when: "close", icon: "⇈", group: "break",
    desc: "평균선 + 평균 변동폭(ATR)×k 위로 올라가면 사고, 평균선 아래로 내려가면 팔아요. 변동성이 큰 종목은 기준도 넓어져요.",
    params: [
      { k: "n", label: "평균·ATR 기간 (일)", def: 20, min: 5, max: 60, step: 1 },
      { k: "k", label: "ATR 배수", def: 2, min: 0.5, max: 4, step: 0.1 },
    ],
    need: P => num(P.n, 20) + 1,
    decide(bars, i, pos, P) {
      const n = num(P.n, 20), k = num(P.k, 2), m = ema(bars, n), A = atr(bars, n), c = bars[i].c;
      const up = m[i] + k * A[i], up1 = m[i - 1] + k * A[i - 1];
      if (!pos && c > up && bars[i - 1].c <= up1) return { act: "buy", price: c, why: `채널 위 ${won(up)} 돌파` };
      if (pos && c < m[i]) return { act: "sell", price: c, why: `${n}일 평균 ${won(m[i])} 아래로` };
      return null;
    },
  },
  vol: {
    name: "거래량 급증 양봉", when: "close", icon: "▮", group: "break",
    desc: "거래량이 평소의 k배 넘게 터지면서 크게 오른 날 사고, N일 평균선 아래로 내려가면 팔아요.",
    params: [
      { k: "k", label: "거래량 배수 (20일 평균 대비)", def: 2.5, min: 1.2, max: 10, step: 0.1 },
      { k: "up", label: "그날 상승률 % 이상", def: 3, min: 0, max: 20, step: 0.5 },
      { k: "n", label: "파는 기준 평균 (일)", def: 10, min: 3, max: 60, step: 1 },
    ],
    need: P => Math.max(21, num(P.n, 10) + 1),
    decide(bars, i, pos, P) {
      const b = bars[i], v20 = sma(bars, i - 1, 20, "v"), chg = b.c / bars[i - 1].c - 1, n = num(P.n, 10);
      if (!pos && v20 && b.v > v20 * num(P.k, 2.5) && chg >= num(P.up, 3) / 100 && b.c > b.o) return { act: "buy", price: b.c, why: `거래량 ${(b.v / v20).toFixed(1)}배 · ${(chg * 100).toFixed(1)}% 상승` };
      const m = sma(bars, i, n);
      if (pos && m !== null && b.c < m) return { act: "sell", price: b.c, why: `${n}일 평균 ${won(m)} 아래로` };
      return null;
    },
  },
  // ── 되돌림 (떨어지면 사기) ──
  stoch: {
    name: "스토캐스틱", when: "close", icon: "∽", group: "revert",
    desc: "최근 N일 범위에서 가격 위치(%K)가 바닥권(20 아래)에서 %D를 위로 뚫으면 사고, 천장권(80 위)에서 아래로 뚫으면 팔아요.",
    params: [
      { k: "n", label: "기간 (일)", def: 14, min: 5, max: 40, step: 1 },
      { k: "d", label: "%D 평균 (일)", def: 3, min: 2, max: 10, step: 1 },
      { k: "lo", label: "바닥권 기준", def: 20, min: 5, max: 40, step: 1 },
      { k: "hi", label: "천장권 기준", def: 80, min: 60, max: 95, step: 1 },
    ],
    need: P => num(P.n, 14) + num(P.d, 3),
    decide(bars, i, pos, P) {
      const n = num(P.n, 14), d = num(P.d, 3), K = stochK(bars, n), D = stochD(bars, n, d);
      if (D[i] == null || D[i - 1] == null) return null;
      if (!pos && K[i - 1] <= D[i - 1] && K[i] > D[i] && D[i] < num(P.lo, 20)) return { act: "buy", price: bars[i].c, why: `바닥권 %K ${K[i].toFixed(0)}가 %D 위로` };
      if (pos && K[i - 1] >= D[i - 1] && K[i] < D[i] && D[i] > num(P.hi, 80)) return { act: "sell", price: bars[i].c, why: `천장권 %K ${K[i].toFixed(0)}가 %D 아래로` };
      return null;
    },
  },
  env: {
    name: "이격도 반등", when: "close", icon: "↕", group: "revert",
    desc: "가격이 N일 평균보다 일정 % 넘게 떨어지면 사고, 평균선까지 돌아오면 팔아요.",
    params: [
      { k: "n", label: "평균 기간 (일)", def: 20, min: 5, max: 120, step: 1 },
      { k: "gap", label: "평균보다 몇 % 아래면 사기", def: 8, min: 2, max: 30, step: 0.5 },
    ],
    need: P => num(P.n, 20),
    decide(bars, i, pos, P) {
      const n = num(P.n, 20), m = sma(bars, i, n); if (m === null) return null;
      const c = bars[i].c, lo = m * (1 - num(P.gap, 8) / 100);
      if (!pos && c < lo) return { act: "buy", price: c, why: `${n}일 평균보다 ${((1 - c / m) * 100).toFixed(1)}% 아래` };
      if (pos && c >= m) return { act: "sell", price: c, why: `${n}일 평균 ${won(m)} 회복` };
      return null;
    },
  },
  rsi2: {
    name: "단기 눌림 (RSI 2)", when: "close", icon: "↯", group: "revert",
    desc: "긴 평균선 위(상승장)에 있는 종목이 2~3일 급하게 빠져 RSI(2)가 아주 낮아지면 사고, 짧은 평균선 위로 올라오면 팔아요.",
    params: [
      { k: "trend", label: "추세 기준 평균 (일)", def: 200, min: 50, max: 250, step: 10 },
      { k: "lo", label: "RSI(2)가 이 값 아래면 사기", def: 10, min: 1, max: 30, step: 1 },
      { k: "exit", label: "파는 기준 짧은 평균 (일)", def: 5, min: 2, max: 20, step: 1 },
    ],
    need: P => num(P.trend, 200) + 1,
    decide(bars, i, pos, P) {
      const c = bars[i].c, T = sma(bars, i, num(P.trend, 200)), r = rsi(bars, i, 2), x = sma(bars, i, num(P.exit, 5));
      if (T === null || r === null) return null;
      if (!pos && c > T && r < num(P.lo, 10)) return { act: "buy", price: c, why: `상승장 속 RSI(2) ${r.toFixed(0)}` };
      if (pos && x !== null && c > x) return { act: "sell", price: c, why: `${num(P.exit, 5)}일 평균 ${won(x)} 위로` };
      return null;
    },
  },
  down: {
    name: "연속 하락 후 반등", when: "close", icon: "⤴", group: "revert",
    desc: "N일 연속으로 떨어진 뒤 양봉(시가보다 종가가 높음)이 나오면 사고, 정한 날수만큼 들고 있다가 팔아요.",
    params: [
      { k: "n", label: "연속 하락 일수", def: 3, min: 2, max: 7, step: 1 },
      { k: "hold", label: "들고 있을 날 (거래일)", def: 5, min: 1, max: 30, step: 1 },
    ],
    need: P => num(P.n, 3) + 2,
    decide(bars, i, pos, P) {
      const n = num(P.n, 3), hold = num(P.hold, 5);
      if (pos) return i - pos.i >= hold ? { act: "sell", price: bars[i].c, why: `${hold}거래일 보유 후 정리` } : null;
      for (let k = i - n; k < i; k++) if (!(bars[k].c < bars[k - 1].c)) return null;
      if (bars[i].c > bars[i].o) return { act: "buy", price: bars[i].c, why: `${n}일 연속 하락 뒤 양봉` };
      return null;
    },
  },
  // ── 조합 (두 조건 함께) ──
  ma_vol: {
    name: "골든크로스 + 거래량", when: "close", icon: "✕▮", group: "combo",
    desc: "골든크로스가 나온 날 거래량도 평소보다 많을 때만 사요(가짜 신호 거르기). 데드크로스가 나면 팔아요.",
    params: [
      { k: "s", label: "짧은 평균 (일)", def: 5, min: 2, max: 60, step: 1 },
      { k: "l", label: "긴 평균 (일)", def: 20, min: 5, max: 120, step: 1 },
      { k: "k", label: "거래량 배수 (20일 평균 대비)", def: 1.5, min: 1, max: 5, step: 0.1 },
    ],
    need: P => Math.max(num(P.l, 20) + 1, 21),
    decide(bars, i, pos, P) {
      const d = STRATS.ma.decide(bars, i, pos, P); if (!d) return null;
      if (d.act === "sell") return d;
      const v20 = sma(bars, i - 1, 20, "v"), k = num(P.k, 1.5);
      if (v20 && bars[i].v >= v20 * k) return { ...d, why: `${d.why} · 거래량 ${(bars[i].v / v20).toFixed(1)}배` };
      return null;
    },
  },
  macd_rsi: {
    name: "MACD + RSI 과열 거르기", when: "close", icon: "⫽↺", group: "combo",
    desc: "MACD가 시그널을 위로 뚫어도 RSI가 이미 높으면(과열) 사지 않아요. 팔 때는 MACD 하락 교차나 RSI 과열 중 먼저 오는 것.",
    params: [
      { k: "f", label: "빠른 평균 (일)", def: 12, min: 3, max: 30, step: 1 },
      { k: "s", label: "느린 평균 (일)", def: 26, min: 10, max: 60, step: 1 },
      { k: "g", label: "시그널 (일)", def: 9, min: 3, max: 20, step: 1 },
      { k: "rmax", label: "살 때 RSI(14) 상한", def: 60, min: 40, max: 80, step: 1 },
      { k: "rout", label: "팔 때 RSI(14) 과열", def: 75, min: 60, max: 95, step: 1 },
    ],
    need: P => num(P.s, 26) + num(P.g, 9),
    decide(bars, i, pos, P) {
      const r = rsi(bars, i, 14); if (r === null) return null;
      if (pos && r > num(P.rout, 75)) return { act: "sell", price: bars[i].c, why: `RSI ${r.toFixed(0)} 과열` };
      const d = STRATS.macd.decide(bars, i, pos, P); if (!d) return null;
      if (d.act === "buy" && r > num(P.rmax, 60)) return null;
      return d.act === "buy" ? { ...d, why: `${d.why} · RSI ${r.toFixed(0)}` } : d;
    },
  },
  dc_trend: {
    name: "신고가 돌파 + 추세 확인", when: "close", icon: "▲∿", group: "combo",
    desc: "N일 최고가를 넘더라도 긴 평균선 위(상승장)일 때만 사요. 하락장 속 반짝 돌파를 걸러요. 팔기는 M일 최저가 이탈.",
    params: [
      { k: "n", label: "사는 기준: 최근 N일 최고가", def: 20, min: 5, max: 120, step: 1 },
      { k: "m", label: "파는 기준: 최근 M일 최저가", def: 10, min: 3, max: 60, step: 1 },
      { k: "t", label: "추세 기준 평균 (일)", def: 120, min: 20, max: 250, step: 10 },
    ],
    need: P => Math.max(num(P.n, 20), num(P.m, 10), num(P.t, 120)) + 1,
    decide(bars, i, pos, P) {
      const d = STRATS.dc.decide(bars, i, pos, P); if (!d) return null;
      if (d.act === "sell") return d;
      const T = sma(bars, i, num(P.t, 120));
      return T !== null && bars[i].c > T ? { ...d, why: `${d.why} · ${num(P.t, 120)}일 평균 위` } : null;
    },
  },
});


// ---------- 전략 10개 더 (성격이 다른 것만) ----------
const arrSma = (arr, i, n) => { if (i - n + 1 < 0) return null; let t = 0; for (let k = i - n + 1; k <= i; k++) { if (arr[k] == null) return null; t += arr[k]; } return t / n; };
// 슈퍼트렌드: ATR로 만든 추세선 위/아래
const superT = (bars, n, m) => memo(bars, `st${n}/${m}`, () => {
  const A = atr(bars, n), up = [], dn = [], dir = [];
  bars.forEach((b, i) => {
    const mid = (b.h + b.l) / 2, bu = mid + m * A[i], bl = mid - m * A[i];
    if (!i) { up.push(bu); dn.push(bl); dir.push(1); return; }
    const pc = bars[i - 1].c;
    up.push(bu < up[i - 1] || pc > up[i - 1] ? bu : up[i - 1]);
    dn.push(bl > dn[i - 1] || pc < dn[i - 1] ? bl : dn[i - 1]);
    const d0 = dir[i - 1];
    dir.push(d0 === 1 ? (b.c < dn[i] ? -1 : 1) : (b.c > up[i] ? 1 : -1));
  });
  return { dir, line: dir.map((d, i) => d === 1 ? dn[i] : up[i]) };
});
// DMI·ADX (와일더 방식)
const dmi = (bars, n) => memo(bars, `dmi${n}`, () => {
  const P = [], M = [], X = [];
  let tr = 0, pd = 0, md = 0, adx = 0;
  bars.forEach((b, i) => {
    if (!i) { P.push(null); M.push(null); X.push(null); return; }
    const y = bars[i - 1], u = b.h - y.h, d = y.l - b.l;
    const t = Math.max(b.h - b.l, Math.abs(b.h - y.c), Math.abs(b.l - y.c));
    const p1 = u > d && u > 0 ? u : 0, m1 = d > u && d > 0 ? d : 0;
    if (i <= n) { tr += t; pd += p1; md += m1; } else { tr = tr - tr / n + t; pd = pd - pd / n + p1; md = md - md / n + m1; }
    if (i < n) { P.push(null); M.push(null); X.push(null); return; }
    const pi = tr ? 100 * pd / tr : 0, mi = tr ? 100 * md / tr : 0, dx = pi + mi ? 100 * Math.abs(pi - mi) / (pi + mi) : 0;
    adx = i < 2 * n ? (adx * (i - n) + dx) / (i - n + 1) : (adx * (n - 1) + dx) / n;
    P.push(pi); M.push(mi); X.push(i >= 2 * n - 1 ? adx : null);
  });
  return { P, M, X };
});
// 파라볼릭 SAR
const psarA = (bars, af0, afMax) => memo(bars, `sar${af0}/${afMax}`, () => {
  const sar = [], up = [];
  let isUp = true, af = af0, ep = bars[0].h, s0 = bars[0].l;
  bars.forEach((b, i) => {
    if (!i) { sar.push(s0); up.push(true); return; }
    let s1 = s0 + af * (ep - s0);
    if (isUp) {
      s1 = Math.min(s1, bars[i - 1].l, i > 1 ? bars[i - 2].l : bars[i - 1].l);
      if (b.l < s1) { isUp = false; s1 = ep; ep = b.l; af = af0; }
      else if (b.h > ep) { ep = b.h; af = Math.min(afMax, af + af0); }
    } else {
      s1 = Math.max(s1, bars[i - 1].h, i > 1 ? bars[i - 2].h : bars[i - 1].h);
      if (b.h > s1) { isUp = true; s1 = ep; ep = b.h; af = af0; }
      else if (b.l < ep) { ep = b.l; af = Math.min(afMax, af + af0); }
    }
    s0 = s1; sar.push(s1); up.push(isUp);
  });
  return { sar, up };
});
const mid = (bars, a, b) => (hiN(bars, a, b, "h") + loN(bars, a, b, "l")) / 2;
const bbw = (bars, n, k) => memo(bars, `bbw${n}/${k}`, () => bars.map((_, i) => { const m = sma(bars, i, n); return m ? 2 * k * stdev(bars, i, n) / m : null; }));
const obvA = bars => memo(bars, "obv", () => { const o = []; bars.forEach((b, i) => o.push(i ? o[i - 1] + (b.c > bars[i - 1].c ? b.v : b.c < bars[i - 1].c ? -b.v : 0) : 0)); return o; });
function mfi(bars, i, n) {
  if (i - n < 0) return null;
  let p = 0, q = 0;
  for (let k = i - n + 1; k <= i; k++) { const t = (bars[k].h + bars[k].l + bars[k].c) / 3, t0 = (bars[k - 1].h + bars[k - 1].l + bars[k - 1].c) / 3, f = t * (bars[k].v || 0); if (t > t0) p += f; else if (t < t0) q += f; }
  return p + q ? 100 * p / (p + q) : 50;
}

Object.assign(STRATS, {
  // ── 추세 따라가기 ──
  super: {
    name: "슈퍼트렌드", when: "close", icon: "⤴", group: "trend",
    desc: "가격의 출렁임(ATR)만큼 떨어진 곳에 추세선을 그려요. 종가가 선 위로 올라서면 사고, 선 아래로 깨지면 팔아요. 선이 가격을 따라 올라가서 이익을 지키며 따라가요.",
    params: [
      { k: "n", label: "ATR 기간 (일)", def: 10, min: 5, max: 30, step: 1 },
      { k: "m", label: "선까지 거리 (ATR 배)", def: 3, min: 1, max: 5, step: 0.5 },
    ],
    need: P => num(P.n, 10) + 2,
    decide(bars, i, pos, P) {
      const T = superT(bars, num(P.n, 10), num(P.m, 3)), d0 = T.dir[i], d1 = T.dir[i - 1];
      if (!pos && d1 === -1 && d0 === 1) return { act: "buy", price: bars[i].c, why: `슈퍼트렌드 위로 전환 (선 ${won(T.line[i])})` };
      if (pos && d0 === -1) return { act: "sell", price: bars[i].c, why: `슈퍼트렌드 아래로 (선 ${won(T.line[i])} 이탈)` };
      return null;
    },
  },
  adx: {
    name: "ADX 추세 강도", when: "close", icon: "⇗", group: "trend",
    desc: "오르는 힘(+DI)이 내리는 힘(−DI)을 앞서고, 추세의 세기(ADX)가 기준보다 강할 때만 사요. 오르는 힘이 밀리면 팔아요. 옆으로 기는 장에서 헛매매를 줄여요.",
    params: [
      { k: "n", label: "기간 (일)", def: 14, min: 7, max: 30, step: 1 },
      { k: "th", label: "추세가 이 값보다 강할 때만", def: 20, min: 10, max: 40, step: 1 },
    ],
    need: P => num(P.n, 14) * 2 + 1,
    decide(bars, i, pos, P) {
      const D = dmi(bars, num(P.n, 14)), th = num(P.th, 20), p = D.P[i], m = D.M[i], x = D.X[i];
      if (p == null || x == null || D.P[i - 1] == null) return null;
      if (!pos && p > m && x > th && (D.P[i - 1] <= D.M[i - 1] || D.X[i - 1] <= th)) return { act: "buy", price: bars[i].c, why: `+DI ${p.toFixed(0)} > −DI ${m.toFixed(0)}, ADX ${x.toFixed(0)}` };
      if (pos && p < m) return { act: "sell", price: bars[i].c, why: `+DI ${p.toFixed(0)} < −DI ${m.toFixed(0)} (내리는 힘이 앞섬)` };
      return null;
    },
  },
  psar: {
    name: "파라볼릭 SAR", when: "close", icon: "⋰", group: "trend",
    desc: "가격 아래(또는 위)에 점을 찍어 따라가다가, 가격이 점을 넘어서면 방향이 바뀐 것으로 봐요. 위로 바뀌면 사고 아래로 바뀌면 팔아요. 오래 갈수록 점이 빠르게 따라붙어요.",
    params: [
      { k: "af", label: "가속 시작값", def: 0.02, min: 0.01, max: 0.05, step: 0.01 },
      { k: "max", label: "가속 최대값", def: 0.2, min: 0.1, max: 0.4, step: 0.05 },
    ],
    need: () => 5,
    decide(bars, i, pos, P) {
      const S = psarA(bars, num(P.af, 0.02), num(P.max, 0.2));
      if (!pos && S.up[i] && !S.up[i - 1]) return { act: "buy", price: bars[i].c, why: `SAR 위로 전환 (점 ${won(S.sar[i])})` };
      if (pos && !S.up[i]) return { act: "sell", price: bars[i].c, why: `SAR 아래로 전환 (점 ${won(S.sar[i])})` };
      return null;
    },
  },
  ichi: {
    name: "일목균형표 구름 돌파", when: "close", icon: "☁", group: "trend",
    desc: "가격이 구름(과거 고가·저가로 만든 띠) 위로 올라서고 전환선이 기준선 위일 때 사요. 기준선 아래로 내려가면 팔아요.",
    params: [
      { k: "t", label: "전환선 (일)", def: 9, min: 5, max: 20, step: 1 },
      { k: "k", label: "기준선 (일)", def: 26, min: 15, max: 60, step: 1 },
    ],
    need: P => num(P.k, 26) * 3 + 1,
    decide(bars, i, pos, P) {
      const t = num(P.t, 9), k = num(P.k, 26), b = k * 2, c = bars[i].c, j = i - k;
      const ten = mid(bars, i - t + 1, i), kij = mid(bars, i - k + 1, i);
      const cloud = (x) => Math.max((mid(bars, x - t + 1, x) + mid(bars, x - k + 1, x)) / 2, mid(bars, x - b + 1, x));
      const top = cloud(j), top1 = cloud(j - 1);
      if (!pos && c > top && ten > kij && bars[i - 1].c <= top1) return { act: "buy", price: c, why: `구름 윗선 ${won(top)} 돌파, 전환선 > 기준선` };
      if (pos && c < kij) return { act: "sell", price: c, why: `기준선 ${won(kij)} 아래로` };
      return null;
    },
  },
  // ── 돌파 ──
  nr7: {
    name: "좁은 하루 뒤 돌파 (NR7)", when: "close", icon: "⇥", group: "break",
    desc: "최근 N일 중 하루 등락폭이 가장 좁았던 다음 날, 그 날의 고가를 넘어 마치면 사요. 조용하다가 터지는 움직임을 노려요. 전날 저가를 깨거나 정한 날수가 지나면 팔아요.",
    params: [
      { k: "n", label: "비교 기간 (일)", def: 7, min: 4, max: 20, step: 1 },
      { k: "hold", label: "최대 보유 (일)", def: 5, min: 1, max: 20, step: 1 },
    ],
    need: P => num(P.n, 7) + 2,
    decide(bars, i, pos, P) {
      const n = num(P.n, 7), y = bars[i - 1], c = bars[i].c;
      if (pos) {
        if (c < y.l) return { act: "sell", price: c, why: `전날 저가 ${won(y.l)} 이탈` };
        if (i - pos.i >= num(P.hold, 5)) return { act: "sell", price: c, why: `${num(P.hold, 5)}일 보유 끝` };
        return null;
      }
      let narrow = true; for (let k = i - n; k < i - 1; k++) if (bars[k].h - bars[k].l <= y.h - y.l) { narrow = false; break; }
      if (narrow && c > y.h) return { act: "buy", price: c, why: `${n}일 중 가장 좁던 어제 고가 ${won(y.h)} 돌파` };
      return null;
    },
  },
  squeeze: {
    name: "볼린저 수축 뒤 돌파", when: "close", icon: "◇", group: "break",
    desc: "볼린저 밴드 폭이 최근 몇 달 중 가장 좁아진(수축) 뒤, 가격이 위 밴드를 뚫으면 사요. 가운데 선 아래로 내려오면 팔아요.",
    params: [
      { k: "n", label: "밴드 기간 (일)", def: 20, min: 10, max: 40, step: 1 },
      { k: "look", label: "수축 비교 기간 (일)", def: 120, min: 40, max: 250, step: 10 },
    ],
    need: P => num(P.n, 20) + num(P.look, 120),
    decide(bars, i, pos, P) {
      const n = num(P.n, 20), look = num(P.look, 120), m = sma(bars, i, n), sd = stdev(bars, i, n), c = bars[i].c;
      if (m === null) return null;
      if (pos) return c < m ? { act: "sell", price: c, why: `가운데 선 ${won(m)} 아래로` } : null;
      const W = bbw(bars, n, 2); let lo = Infinity; for (let k = i - look; k < i - 5; k++) if (W[k] != null) lo = Math.min(lo, W[k]);
      let sq = false; for (let k = i - 5; k < i; k++) if (W[k] != null && W[k] <= lo) sq = true;
      if (sq && c > m + 2 * sd) return { act: "buy", price: c, why: `밴드 수축 뒤 위 밴드 ${won(m + 2 * sd)} 돌파` };
      return null;
    },
  },
  // ── 되돌림 ──
  ibs: {
    name: "아래 꼬리 마감 (IBS)", when: "close", icon: "⊥", group: "revert",
    desc: "하루 범위에서 종가가 거의 바닥(IBS가 낮음)에 마친 날 사고, 꼭대기 근처에 마친 날 팔아요. 장기 평균 위(상승 추세)일 때만 사요. 하루이틀짜리 짧은 반등을 노려요.",
    params: [
      { k: "lo", label: "IBS가 이 값 아래면 사기 (0~1)", def: 0.2, min: 0.05, max: 0.4, step: 0.05 },
      { k: "hi", label: "IBS가 이 값 위면 팔기 (0~1)", def: 0.8, min: 0.5, max: 0.95, step: 0.05 },
      { k: "trend", label: "추세 확인: N일 평균 위일 때만 (0 = 안 씀)", def: 200, min: 0, max: 250, step: 10 },
    ],
    need: P => Math.max(2, num(P.trend, 200) + 1),
    decide(bars, i, pos, P) {
      const b = bars[i]; if (b.h <= b.l) return null;
      const x = (b.c - b.l) / (b.h - b.l), t = num(P.trend, 200);
      if (!pos) { if (t > 0) { const m = sma(bars, i, t); if (m === null || b.c < m) return null; } return x < num(P.lo, 0.2) ? { act: "buy", price: b.c, why: `IBS ${x.toFixed(2)} (바닥 근처 마감)` } : null; }
      if (x > num(P.hi, 0.8)) return { act: "sell", price: b.c, why: `IBS ${x.toFixed(2)} (꼭대기 근처 마감)` };
      return null;
    },
  },
  mfi: {
    name: "자금 흐름 지수 (MFI)", when: "close", icon: "₩", group: "revert",
    desc: "RSI에 거래량을 더한 지표예요. 거래량을 실은 매도가 몰려 MFI가 낮으면 사고, 매수가 몰려 높으면 팔아요.",
    params: [
      { k: "n", label: "기간 (일)", def: 14, min: 5, max: 30, step: 1 },
      { k: "lo", label: "이 값 아래면 사기", def: 20, min: 5, max: 40, step: 1 },
      { k: "hi", label: "이 값 위면 팔기", def: 80, min: 60, max: 95, step: 1 },
    ],
    need: P => num(P.n, 14) + 1,
    decide(bars, i, pos, P) {
      const r = mfi(bars, i, num(P.n, 14)); if (r === null) return null;
      if (!pos && r < num(P.lo, 20)) return { act: "buy", price: bars[i].c, why: `MFI ${r.toFixed(0)} (돈이 많이 빠짐)` };
      if (pos && r > num(P.hi, 80)) return { act: "sell", price: bars[i].c, why: `MFI ${r.toFixed(0)} (돈이 많이 들어옴)` };
      return null;
    },
  },
  // ── 조합 ──
  dip: {
    name: "상승 추세 속 눌림목", when: "close", icon: "⌄", group: "combo",
    desc: "장기 평균 위(상승 추세)인데 단기 평균보다 몇 % 아래로 밀렸을 때 사요. 단기 평균 위로 돌아오면 팔고, 장기 평균을 깨면 바로 팔아요.",
    params: [
      { k: "s", label: "단기 평균 (일)", def: 20, min: 5, max: 60, step: 1 },
      { k: "l", label: "장기 평균 (일)", def: 120, min: 60, max: 250, step: 10 },
      { k: "gap", label: "단기 평균보다 이만큼 아래면 사기 (%)", def: 3, min: 1, max: 15, step: 0.5 },
    ],
    need: P => num(P.l, 120) + 1,
    decide(bars, i, pos, P) {
      const ms = sma(bars, i, num(P.s, 20)), ml = sma(bars, i, num(P.l, 120)), c = bars[i].c, g = num(P.gap, 3) / 100;
      if (ms === null || ml === null) return null;
      if (!pos && c > ml && c < ms * (1 - g)) return { act: "buy", price: c, why: `${num(P.l, 120)}일 평균 위에서 ${num(P.s, 20)}일 평균보다 ${(100 * (1 - c / ms)).toFixed(1)}% 아래` };
      if (pos && c < ml) return { act: "sell", price: c, why: `${num(P.l, 120)}일 평균 ${won(ml)} 이탈` };
      if (pos && c > ms) return { act: "sell", price: c, why: `${num(P.s, 20)}일 평균 ${won(ms)} 회복` };
      return null;
    },
  },
  obv: {
    name: "거래량 누적 (OBV) 추세", when: "close", icon: "≣", group: "combo",
    desc: "오른 날 거래량은 더하고 내린 날은 빼서 쌓은 OBV가 자기 평균 위로 올라서고, 가격도 평균선 위일 때 사요. OBV가 평균 아래로 내려가면 팔아요. 돈이 먼저 움직이는 걸 따라가요.",
    params: [
      { k: "n", label: "OBV 평균 (일)", def: 20, min: 5, max: 60, step: 1 },
      { k: "ma", label: "가격 평균선 (일)", def: 60, min: 10, max: 200, step: 5 },
    ],
    need: P => Math.max(num(P.n, 20), num(P.ma, 60)) + 1,
    decide(bars, i, pos, P) {
      const O = obvA(bars), n = num(P.n, 20), a0 = arrSma(O, i, n), a1 = arrSma(O, i - 1, n), m = sma(bars, i, num(P.ma, 60));
      if (a0 === null || a1 === null || m === null) return null;
      if (!pos && O[i - 1] <= a1 && O[i] > a0 && bars[i].c > m) return { act: "buy", price: bars[i].c, why: `OBV가 ${n}일 평균 위로, 가격도 ${num(P.ma, 60)}일선 위` };
      if (pos && O[i] < a0) return { act: "sell", price: bars[i].c, why: `OBV가 ${n}일 평균 아래로 (돈이 빠짐)` };
      return null;
    },
  },
});

export const GROUPS = [["trend", "추세 따라가기"], ["break", "돌파"], ["revert", "되돌림 (떨어지면 사기)"], ["combo", "조합 (두 조건 함께)"]];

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
// 거래 비용: 국내(수수료 0.015%, 매도세 0.2%) · 미국(수수료 0.25%, 세금 없음)
export const COST = { KR: { fee: 0.00015, tax: 0.002, slip: 0.0005 }, US: { fee: 0.0025, tax: 0, slip: 0.0005 } };
export function backtest(id, P, bars, risk = {}, opt = {}) {
  const c = risk.cost || {};   // 미국주식은 COST.US
  const cash0 = opt.cash ?? 10_000_000, fee = opt.fee ?? c.fee ?? 0.00015, tax = opt.tax ?? c.tax ?? 0.002, slip = opt.slip ?? c.slip ?? 0.0005;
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

// ---------- 지표 요약 (AI 차트팀에 주는 숫자) ----------
export function indicators(bars) {
  const i = bars.length - 1, b = bars[i]; if (i < 21) return null;
  const ret = n => i - n >= 0 ? b.c / bars[i - n].c - 1 : null;
  let vs = 0; for (let k = i - 19; k <= i; k++) vs += (bars[k].c / bars[k - 1].c - 1) ** 2;
  const hi = hiN(bars, Math.max(0, i - 59), i, "h"), lo = loN(bars, Math.max(0, i - 59), i, "l");
  const v20 = sma(bars, i, 20, "v");
  return {
    date: b.d, close: b.c, chg1: ret(1), chg5: ret(5), chg20: ret(20), chg60: ret(60),
    ma5: sma(bars, i, 5), ma20: sma(bars, i, 20), ma60: sma(bars, i, 60), rsi14: rsi(bars, i, 14),
    vol20: Math.sqrt(vs / 20) * Math.sqrt(252), hi60: hi, lo60: lo, fromHi60: b.c / hi - 1, volRatio: v20 ? b.v / v20 : null,
  };
}

// ---------- 전략 자동 튜닝 (자가학습) ----------
// 과거의 앞 70%(학습)에서 가장 좋은 숫자를 고르고, 뒤 30%(검증)에서도 지금 숫자보다 나을 때만 제안해요.
export const GRID = {
  vb: { k: [0.3, 0.4, 0.5, 0.6, 0.7], ma: [0, 3, 5, 10] },
  ma: { s: [3, 5, 10], l: [20, 30, 60] },
  rsi: { n: [7, 14], lo: [25, 30, 35], hi: [65, 70, 75] },
  bb: { n: [15, 20, 30], k: [1.5, 2, 2.5] },
  dc: { n: [10, 20, 40], m: [5, 10, 20] },
  ma1: { n: [20, 40, 60, 120, 200] },
  align: { a: [3, 5, 10], b: [20, 30], c: [60, 120] },
  macd: { f: [8, 12], s: [21, 26, 34], g: [5, 9] },
  mom: { n: [20, 60, 120], th: [0, 5, 10, 20] },
  high52: { near: [1, 2, 5], n: [20, 50, 100] },
  bbbrk: { n: [15, 20, 30], k: [1.5, 2, 2.5] },
  kelt: { n: [10, 20, 40], k: [1, 1.5, 2, 2.5] },
  vol: { k: [1.5, 2, 3], up: [2, 3, 5], n: [5, 10, 20] },
  stoch: { n: [9, 14, 21], lo: [20, 30], hi: [70, 80] },
  env: { n: [10, 20, 60], gap: [5, 8, 12] },
  rsi2: { trend: [100, 200], lo: [5, 10, 20], exit: [3, 5, 10] },
  down: { n: [2, 3, 4], hold: [3, 5, 10] },
  ma_vol: { s: [3, 5, 10], l: [20, 60], k: [1.2, 1.5, 2] },
  macd_rsi: { rmax: [50, 60, 70], rout: [70, 75, 80] },
  dc_trend: { n: [10, 20, 40], m: [5, 10, 20], t: [60, 120] },
  super: { n: [7, 10, 14, 20], m: [2, 2.5, 3, 4] },
  adx: { n: [10, 14, 20], th: [15, 20, 25, 30] },
  psar: { af: [0.01, 0.02, 0.03], max: [0.1, 0.2, 0.3] },
  ichi: { t: [7, 9, 12], k: [22, 26, 34] },
  nr7: { n: [4, 7, 10], hold: [2, 5, 10] },
  squeeze: { n: [15, 20, 30], look: [60, 120, 200] },
  ibs: { lo: [0.1, 0.2, 0.3], hi: [0.7, 0.8], trend: [0, 100, 200] },
  mfi: { n: [10, 14, 20], lo: [15, 20, 30], hi: [70, 80, 85] },
  dip: { s: [10, 20], l: [60, 120, 200], gap: [2, 3, 5, 8] },
  obv: { n: [10, 20, 40], ma: [20, 60, 120] },
};
function combos(g) {
  return Object.entries(g).reduce((acc, [k, vs]) => acc.flatMap(a => vs.map(v => ({ ...a, [k]: v }))), [{}]);
}
// 점수: 수익을 내되 크게 빠지지 않는 쪽 (수익 + 최대 낙폭의 절반), 거래가 너무 적으면 감점
const score = r => r.ret + r.mdd * 0.5 - (r.trades.length < 2 ? 0.05 : 0);
export function optimize(id, cur, bars, risk = {}) {
  const S = STRATS[id]; if (!S) return null;
  const cut = Math.floor(bars.length * 0.7);
  const warm = 130;   // 검증 구간도 지표를 계산할 수 있게 앞부분을 붙여요
  const train = bars.slice(0, cut), test = bars.slice(Math.max(0, cut - warm));
  if (train.length < 120 || bars.length - cut < 40) return null;
  const testFrom = bars[cut].d;
  const evalTest = P => { const r = backtest(id, P, test, risk); const k = r.curve.findIndex(c => c[0] >= testFrom); const base = k > 0 ? r.curve[k - 1][1] : r.curve[0]?.[1]; const end = r.end; let peak = base, mdd = 0; r.curve.slice(Math.max(0, k)).forEach(c => { peak = Math.max(peak, c[1]); mdd = Math.min(mdd, c[1] / peak - 1); }); return { ret: end / base - 1, mdd, trades: r.trades.filter(t => t.in >= testFrom) }; };
  const P0 = { ...defaults(id), ...cur };
  const all = combos(GRID[id] || {}).map(P => ({ P, r: backtest(id, P, train, risk) })).filter(x => !(id === "ma" && x.P.s >= x.P.l));
  all.sort((a, b) => score(b.r) - score(a.r));
  const best = all[0]; if (!best) return null;
  const curTrain = backtest(id, P0, train, risk), curTest = evalTest(P0), bestTest = evalTest(best.P);
  const same = Object.keys(best.P).every(k => +best.P[k] === +P0[k]);
  const better = !same && score(best.r) > score(curTrain) && score(bestTest) > score(curTest) + 0.01;
  return {
    id, from: bars[0].d, cut: testFrom, to: bars[bars.length - 1].d, tried: all.length,
    cur: { P: P0, train: { ret: curTrain.ret, mdd: curTrain.mdd, n: curTrain.trades.length }, test: { ret: curTest.ret, mdd: curTest.mdd, n: curTest.trades.length } },
    best: { P: best.P, train: { ret: best.r.ret, mdd: best.r.mdd, n: best.r.trades.length }, test: { ret: bestTest.ret, mdd: bestTest.mdd, n: bestTest.trades.length } },
    suggest: better,
  };
}

// ---------- 자동 자가학습: 규칙 하나를 어떻게 할지 ----------
// 모두 같은 '학습 70% / 검증 30%' 나눔에서 비교해요. 검증 구간에서 확실히 나을 때만 바꿔요.
export const scoreOf = x => x.ret + x.mdd * 0.5 - (x.n < 2 ? 0.05 : 0);
export function learnPlan(cur, bars, risk, opt = {}) {
  const own = optimize(cur.strategy, cur.params || {}, bars, risk);
  if (!own) return { act: null, why: "데이터가 부족해요" };
  const curTr = scoreOf(own.cur.train), curTe = scoreOf(own.cur.test);
  const tune = own.suggest && own.best.test.n >= 2 && scoreOf(own.best.test) - curTe >= 0.02 ? { strategy: cur.strategy, P: own.best.P, train: own.best.train, test: own.best.test } : null;
  const now = tune ? tune.test : own.cur.test;
  let sw = null;
  if (opt.allowSwitch) {
    for (const id of Object.keys(STRATS)) {
      if (id === cur.strategy) continue;
      const o = optimize(id, {}, bars, risk); if (!o) continue;
      const c = o.best;
      if (c.test.n < 2 || c.test.ret <= 0 || scoreOf(c.train) <= curTr || scoreOf(c.test) <= scoreOf(now) + 0.05) continue;
      if (!sw || scoreOf(c.test) > scoreOf(sw.test)) sw = { strategy: id, P: c.P, train: c.train, test: c.test };
    }
  }
  const ev = { cut: own.cut, cur: { strategy: cur.strategy, P: own.cur.P, train: own.cur.train, test: own.cur.test }, tune, sw };
  const p1 = v => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
  if (opt.active === false) {   // 자가학습이 꺼 둔 규칙: 회복하면 다시 켜요
    if (sw && sw.test.ret > 0) return { act: "switch_on", to: sw, ev, why: `'${STRATS[sw.strategy].name}' 전략으로 바꾸면 검증 구간 ${p1(sw.test.ret)}라서 다시 켜요` };
    if (now.ret > 0 && scoreOf(now) > 0) return { act: "on", to: tune || { strategy: cur.strategy, P: own.cur.P, test: own.cur.test }, ev, why: `검증 구간 성적이 ${p1(now.ret)}로 회복해서 다시 켜요` };
    return { act: null, ev, why: "아직 회복하지 않았어요" };
  }
  if (sw && scoreOf(now) < 0) return { act: "switch", to: sw, ev, why: `검증 구간에서 지금 전략은 ${p1(now.ret)}, '${STRATS[sw.strategy].name}' 전략은 ${p1(sw.test.ret)}예요 (학습 구간도 더 나아요)` };
  if (tune) return { act: "tune", to: tune, ev, why: `검증 구간 ${p1(own.cur.test.ret)} → ${p1(tune.test.ret)}, 낙폭 ${p1(own.cur.test.mdd)} → ${p1(tune.test.mdd)}` };
  if (now.ret < -0.15 && now.n >= 2) return { act: "off", ev, why: `검증 구간 ${p1(now.ret)}로 계속 나쁘고, 더 나은 대안이 없어요` };
  return { act: null, ev, why: "지금 그대로가 나아요" };
}
