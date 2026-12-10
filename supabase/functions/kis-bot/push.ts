// Pilot 알림 (웹 푸시) — 앱이 닫혀 있어도 폰으로 와요
// 비밀값(공용): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY
// 종류: orders(자동 주문), fails(주문 실패), meetings(아침 회의·저녁 복기), learn(자가학습 변경), errors(봇 오류, 하루 한 번)
import webpush from "npm:web-push@3.6.7";

// deno-lint-ignore no-explicit-any
type Any = any;
export type Kind = "orders" | "fails" | "meetings" | "learn" | "errors" | "test";
export type Msg = { title: string; body: string; url?: string; tag?: string };

let ready = false;
function setup() {
  if (ready) return true;
  const pub = Deno.env.get("VAPID_PUBLIC_KEY"), prv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !prv) return false;
  webpush.setVapidDetails("https://mjnuguri.github.io/pilot/", pub, prv);
  return (ready = true);
}

export async function notify(admin: Any, user: string, kind: Kind, msg: Msg): Promise<number> {
  if (!setup()) return 0;
  const { data: subs } = await admin.from("pilot_push_subs").select("id,endpoint,p256dh,auth,prefs").eq("user_id", user);
  let sent = 0;
  for (const s of (subs || [])) {
    if (kind !== "test" && s.prefs && s.prefs[kind] === false) continue;
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: kind === "orders" || kind === "fails" ? 3600 : 6 * 3600, urgency: kind === "meetings" ? "normal" : "high" });
      await admin.from("pilot_push_subs").update({ last_ok: new Date().toISOString() }).eq("id", s.id);
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("pilot_push_subs").delete().eq("id", s.id);   // 끝난 구독
      else console.error("push fail", code, String((e as Error).message || e).slice(0, 200));
    }
  }
  return sent;
}

// 시험용: 표에 없는 구독 주소로 바로 보내기 (비밀 헤더로만 부름)
export async function probe(sub: { endpoint: string; p256dh: string; auth: string }) {
  if (!setup()) return { ok: false, error: "VAPID 키 없음" };
  try { const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ title: "probe", body: "probe" }), { TTL: 60 }); return { ok: true, status: r.statusCode }; }
  catch (e) { return { ok: false, status: (e as { statusCode?: number }).statusCode, error: String((e as Error).message || e).slice(0, 200) }; }
}
