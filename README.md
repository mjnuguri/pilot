# Pilot ✈︎ — 국내주식 모의투자 자동매매 연구실

규칙(전략)을 만들고, 과거 시세로 백테스트하고, 한국투자증권 **모의투자 계좌**로 자동 주문을 내는 개인용 웹앱(PWA)이에요.
Money·Pulse와 같은 Supabase 계정으로 로그인해요. 종목 추천이나 투자 조언을 하지 않고, 결과는 실제 수익을 보장하지 않아요.

## 화면
- **홈**: 모의계좌 총평가·평가손익·예수금, 보유 종목, 자산 추이, 자동매매 봇 켜기/끄기, '지금 점검(주문 안 함)', 오늘 주문
- **전략**: 종목 하나에 전략 하나로 규칙을 만들고 켜고 끄기
- **백테스트**: 1~10년 일봉으로 계산. 총수익·연 환산·최대 낙폭·승률, '그냥 들고 있기'와 비교, 가격 차트에 매수·매도 표시, '전략 5개 비교'. 로그인 없이도 써 볼 수 있어요
- **주문**: 모의계좌 직접 주문(시장가·지정가), 주문 기록
- **설정**: 1회 매수 금액, 최대 보유 종목 수, 하루 최대 자동 주문, 손절·익절 %

## 전략 (`supabase/functions/kis-bot/strategies.js` — 앱과 서버 봇이 같은 파일을 씀)
| 전략 | 판단 시점 | 규칙 |
|---|---|---|
| ⚡ 변동성 돌파 | 장중 | 시가 + 전날 변동폭×k 돌파 시 매수, 다음 날 시가에 매도 (추세 필터: N일 평균 위) |
| ✕ 이동평균 골든크로스 | 종가(15:00~) | 짧은 평균이 긴 평균을 위로 뚫으면 매수, 아래로 뚫으면 매도 |
| ↺ RSI 역추세 | 종가 | RSI가 기준 아래면 매수, 위면 매도 |
| ≋ 볼린저 밴드 반등 | 종가 | 아래 밴드 밑이면 매수, 가운데 선 회복 시 매도 |
| ▲ 신고가 돌파 | 종가 | N일 최고가 돌파 시 매수, M일 최저가 이탈 시 매도 |

공통: 손절·익절(설정), 수수료 0.015%·매도세 0.2%·미끄러짐 0.05%(백테스트).

## 서버
- 표: `supabase/pilot.sql` — `pilot_settings`·`pilot_rules`·`pilot_orders`·`pilot_equity`(본인 행만, RLS), `pilot_kv`(서버 전용: 증권사 토큰·주인 계정·마지막 실행) **적용됨**
- Edge Function `kis-bot`: 한국투자증권 **모의투자 서버(openapivts)만** 접속. 실전 주소는 코드에 없어요
  - 배포: `npx supabase@2 functions deploy kis-bot --project-ref qydxvhydponohecpkfks --use-api --no-verify-jwt --workdir pilot`
  - 비밀값: `KIS_APP_KEY`, `KIS_APP_SECRET`(모의투자용), `KIS_ACCOUNT`(모의계좌 `12345678-01`), `PUSH_CRON_SECRET`(공용)
  - 처음 로그인한 계정이 '봇 주인'으로 등록돼요. 그 계정만 잔고·주문을 볼 수 있어요
- pg_cron `pilot-bot`: 평일 `*/5 0-6 * * 1-5`(UTC) = 한국 09:00~15:55, 함수가 09:00~15:20만 주문
  - 장중 전략(변동성 돌파)은 바로, 종가 전략은 15:00 이후에만 판단. 그 전에는 손절·익절만 봐요
  - 한 종목은 하루에 한 번만 사고 한 번만 팔아요. 오늘 일봉이 없으면(휴장일) 건너뛰어요
- 백테스트 시세: Yahoo Finance 일봉(키 불필요), 봇 시세: 한국투자증권 일봉

## 증권사 연결
1. 한국투자증권 계좌 개설 → KIS Developers(apiportal.koreainvestment.com)에서 **모의투자 신청**
2. **모의투자용** 앱키·앱시크릿 발급
3. 터미널에서 직접:
   `npx supabase@2 secrets set --project-ref qydxvhydponohecpkfks KIS_APP_KEY=… KIS_APP_SECRET=… KIS_ACCOUNT=12345678-01`

## 배포
GitHub Pages (`main` 브랜치 루트). 파일을 바꾸면 `sw.js`의 `VERSION`과 `index.html`의 `?v=`(그리고 `app.js`의 `strategies.js?v=`)를 올려 주세요.
