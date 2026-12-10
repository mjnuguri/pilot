-- Pilot (국내주식 모의투자 자동매매 연구실)
-- 로그인한 본인 행만 읽고 써요(RLS). 증권사 토큰 같은 서버 값(pilot_kv)은 서버 함수만 봐요.

create table if not exists public.pilot_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  bot_on boolean not null default false,
  budget integer not null default 1000000,        -- 1회 매수 금액(원)
  max_positions integer not null default 5,       -- 최대 보유 종목 수
  max_orders integer not null default 10,         -- 하루 최대 자동 주문 수
  stop_loss numeric not null default 0.05,        -- 손절 (5%)
  take_profit numeric not null default 0,         -- 익절 (0 = 안 씀)
  updated_at timestamptz not null default now()
);

create table if not exists public.pilot_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code text not null,
  name text not null,
  strategy text not null,
  params jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists pilot_rules_user on public.pilot_rules(user_id);

create table if not exists public.pilot_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  at timestamptz not null default now(),
  day date not null default (now() at time zone 'Asia/Seoul')::date,
  code text not null,
  name text,
  side text not null,            -- buy | sell
  qty integer not null,
  price numeric,                 -- 주문 당시 가격(시장가면 현재가)
  kind text not null default 'auto',   -- auto | manual
  strategy text,
  reason text,
  ok boolean not null default false,
  odno text,                     -- 증권사 주문번호
  msg text
);
create index if not exists pilot_orders_user on public.pilot_orders(user_id, at desc);

create table if not exists public.pilot_equity (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  total numeric not null,
  cash numeric,
  stock numeric,
  primary key (user_id, day)
);

create table if not exists public.pilot_kv (
  key text primary key,
  value jsonb,
  updated_at timestamptz not null default now()
);

alter table public.pilot_settings enable row level security;
alter table public.pilot_rules enable row level security;
alter table public.pilot_orders enable row level security;
alter table public.pilot_equity enable row level security;
alter table public.pilot_kv enable row level security;

drop policy if exists "own settings" on public.pilot_settings;
create policy "own settings" on public.pilot_settings for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "own rules" on public.pilot_rules;
create policy "own rules" on public.pilot_rules for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "own orders read" on public.pilot_orders;
create policy "own orders read" on public.pilot_orders for select to authenticated using (auth.uid() = user_id);
drop policy if exists "own equity read" on public.pilot_equity;
create policy "own equity read" on public.pilot_equity for select to authenticated using (auth.uid() = user_id);

revoke all on public.pilot_kv from anon, authenticated;
revoke all on public.pilot_settings, public.pilot_rules, public.pilot_orders, public.pilot_equity from anon;
grant select, insert, update, delete on public.pilot_settings, public.pilot_rules to authenticated;
grant select on public.pilot_orders, public.pilot_equity to authenticated;

-- 이 프로젝트는 새 표에 service_role 권한이 자동으로 안 붙어요
grant select, insert, update, delete on public.pilot_settings, public.pilot_rules, public.pilot_orders, public.pilot_equity, public.pilot_kv to service_role;

-- ---------- AI 부서 (아침 회의 · 저녁 복기) ----------
alter table public.pilot_settings add column if not exists ai_gate boolean not null default false;   -- AI 운용위원회가 '보류'한 종목은 매수 안 함

create table if not exists public.pilot_ai (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  kind text not null,             -- morning | evening
  at timestamptz not null default now(),
  manual boolean not null default false,
  depts jsonb not null default '[]'::jsonb,     -- 부서별 보고
  verdicts jsonb not null default '[]'::jsonb,  -- 종목별 진행/보류
  summary jsonb,                                -- 운용위원회 총평 / 복기 일지
  tuning jsonb,                                 -- 전략 튜닝 결과
  model text
);
create index if not exists pilot_ai_user on public.pilot_ai(user_id, day desc, at desc);
alter table public.pilot_ai enable row level security;
drop policy if exists "own ai read" on public.pilot_ai;
create policy "own ai read" on public.pilot_ai for select to authenticated using (auth.uid() = user_id);
revoke all on public.pilot_ai from anon;
grant select on public.pilot_ai to authenticated;
grant select, insert, update, delete on public.pilot_ai to service_role;

-- ---------- 알림 (웹 푸시) ----------
create table if not exists public.pilot_push_subs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  prefs jsonb not null default '{}'::jsonb,   -- { orders, fails, meetings, errors } false면 끔
  created_at timestamptz not null default now(),
  last_ok timestamptz
);
alter table public.pilot_push_subs enable row level security;
drop policy if exists "own push" on public.pilot_push_subs;
create policy "own push" on public.pilot_push_subs for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
revoke all on public.pilot_push_subs from anon;
grant select, insert, update, delete on public.pilot_push_subs to authenticated;
grant select, insert, update, delete on public.pilot_push_subs to service_role;

-- ---------- 자동 자가학습 ----------
alter table public.pilot_settings add column if not exists auto_learn boolean not null default false;   -- 저녁 복기 때 검증된 변경을 자동 적용
alter table public.pilot_settings add column if not exists learn_switch boolean not null default true;  -- 전략 갈아타기까지 허용
alter table public.pilot_settings add column if not exists learn_max integer not null default 3;        -- 하루 최대 변경 수
alter table public.pilot_rules add column if not exists off_by text;                                    -- 'learn'이면 자가학습이 끈 규칙

create table if not exists public.pilot_learn (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  rule_id uuid references public.pilot_rules(id) on delete cascade,
  at timestamptz not null default now(),
  day date not null default (now() at time zone 'Asia/Seoul')::date,
  name text,
  action text not null,          -- tune | switch | off | on
  before jsonb not null,         -- { strategy, params, active }
  after jsonb not null,
  why text,
  evidence jsonb,
  undone boolean not null default false
);
create index if not exists pilot_learn_user on public.pilot_learn(user_id, at desc);
alter table public.pilot_learn enable row level security;
drop policy if exists "own learn read" on public.pilot_learn;
create policy "own learn read" on public.pilot_learn for select to authenticated using (auth.uid() = user_id);
drop policy if exists "own learn undo" on public.pilot_learn;
create policy "own learn undo" on public.pilot_learn for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
revoke all on public.pilot_learn from anon;
grant select, update on public.pilot_learn to authenticated;
grant select, insert, update, delete on public.pilot_learn to service_role;
alter table public.pilot_ai add column if not exists learn jsonb;   -- 그날 자가학습이 바꾼 것

-- ---------- 미국주식 ----------
alter table public.pilot_rules add column if not exists mkt text not null default 'KR';    -- KR | US
alter table public.pilot_rules add column if not exists excd text;                          -- 미국 거래소 NAS | NYS | AMS
alter table public.pilot_orders add column if not exists mkt text not null default 'KR';   -- US면 가격은 달러, day는 뉴욕 날짜
alter table public.pilot_settings add column if not exists us_on boolean not null default false;     -- 미국장 봇
alter table public.pilot_settings add column if not exists us_budget numeric not null default 1000;  -- 1회 매수 금액 (달러)
