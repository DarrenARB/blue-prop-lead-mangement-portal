// lemlist-webhook: receives lemlist events for the portal's own webhook (registered from lemlist & numbers).
// - Checks the shared secret lemlist echoes in every payload (lemlist has no signature).
// - Ignores events for campaigns the portal didn't create (the workspace has other campaigns).
// - Moves lead progress on (sent → delivered → read → replied / failed).
// - On a reply: fetches the conversation from lemlist's inbox, stores the messages, marks it unread and asks the AI to score it.
// Never answers 404/410: lemlist switches a webhook off when it sees those.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ENV_KEY = Deno.env.get("LEMLIST_API_KEY") ?? "";
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const ok = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ ok: true, ...extra }), { headers: { "Content-Type": "application/json" } });

const STATE_OF: Record<string, string> = {
  whatsappMessageSent: "sent", whatsappMessageDelivered: "delivered", whatsappMessageOpened: "read",
  whatsappReplied: "replied", whatsappMessageFailed: "failed",
};
const RANK: Record<string, number> = { ready: 0, queued: 1, sent: 2, delivered: 3, read: 4, failed: 4, replied: 5, stopped: 6, removed: 6 };

async function lemlistKey() {
  const { data } = await db.rpc("get_lemlist_api_key");
  return (data as string | null) || ENV_KEY;
}

// lemlist's inbox format isn't documented in detail, so read it loosely.
function inboxItems(body: any): any[] {
  const arr = Array.isArray(body) ? body : body?.messages ?? body?.activities ?? body?.data ?? body?.items ?? [];
  return Array.isArray(arr) ? arr : [];
}
function itemText(m: any) { return String(m?.message ?? m?.text ?? m?.body ?? m?.content ?? "").trim(); }
function itemIn(m: any) {
  const t = String(m?.type ?? m?.direction ?? "").toLowerCase();
  return /repl|receiv|inbound|^in$|incoming/.test(t) || m?.fromLead === true || m?.isFromLead === true;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return ok();
  let payload: any;
  try { payload = await req.json(); } catch { return new Response("bad json", { status: 400 }); }

  const { data: good } = await db.rpc("check_hook_secret", { k: String(payload?.secret ?? "") });
  if (good !== true) return new Response("unauthorised", { status: 401 });
  delete payload.secret;

  const type = String(payload?.type ?? "");
  const camId = payload?.campaignId ? String(payload.campaignId) : null;
  if (!camId) return ok({ ignored: "no campaign" });
  const { data: c } = await db.from("campaigns").select("id, agent_id, number_id, name").eq("lemlist_campaign_id", camId).maybeSingle();
  if (!c) return ok({ ignored: "not a portal campaign" });

  const { data: ev } = await db.from("lemlist_events").insert({ type, payload }).select("id").single();
  const done = async (error?: string) => { if (ev) await db.from("lemlist_events").update({ processed_at: new Date().toISOString(), error: error ?? null }).eq("id", ev.id); };

  try {
    const now = payload?.createdAt ?? new Date().toISOString();
    // lead progress
    const { data: lead } = payload?.leadId
      ? await db.from("leads").select("id, state, contact_id, agent_id, current_step").eq("campaign_id", c.id).eq("lemlist_lead_id", String(payload.leadId)).maybeSingle()
      : { data: null };
    const next = STATE_OF[type];
    if (lead && next) {
      const patch: Record<string, unknown> = { last_event_at: now };
      if ((RANK[next] ?? 0) >= (RANK[lead.state] ?? 0) && !["stopped", "removed"].includes(lead.state)) patch.state = next;
      const step = Number(payload?.sequenceStep ?? payload?.stepIndex);
      if (Number.isFinite(step) && type === "whatsappMessageSent") patch.current_step = step + 1;
      await db.from("leads").update(patch).eq("id", lead.id);
    }

    if (type !== "whatsappReplied" || !lead) { await done(); return ok(); }

    // a reply: make sure there's a conversation, then bring in the messages
    const { data: cv } = await db.from("conversations").upsert(
      { contact_id: lead.contact_id, agent_id: c.agent_id, campaign_id: c.id, number_id: payload?.sendUserWhatsappAccountId ?? c.number_id },
      { onConflict: "contact_id,agent_id" },
    ).select("id").single();
    if (!cv) throw new Error("Couldn’t open the conversation.");

    let stored = 0;
    const contactId = payload?.contactId ? String(payload.contactId) : null;
    const key = await lemlistKey();
    if (contactId && key) {
      const r = await fetch(`https://api.lemlist.com/api/inbox/${contactId}`, { headers: { Authorization: "Basic " + btoa(":" + key) } });
      const body = r.ok ? await r.json().catch(() => null) : null;
      await db.from("lemlist_events").insert({ type: "inbox_fetch", payload: { status: r.status, contactId, body }, processed_at: new Date().toISOString() });
      const items = inboxItems(body).filter((m) => !m?.channel || String(m.channel).toLowerCase().includes("whatsapp") || String(m?.type ?? "").toLowerCase().includes("whatsapp"));
      for (const m of items) {
        const text = itemText(m);
        const aid = String(m?._id ?? m?.id ?? m?.activityId ?? "");
        if (!text || !aid) continue;
        const inbound = itemIn(m);
        const { error } = await db.from("messages").upsert({
          conversation_id: cv.id, agent_id: c.agent_id, campaign_id: c.id, direction: inbound ? "in" : "out", body: text,
          status: inbound ? null : "sent", sent_at: m?.createdAt ?? m?.date ?? m?.sentAt ?? now, lemlist_activity_id: aid,
        }, { onConflict: "lemlist_activity_id", ignoreDuplicates: true });
        if (!error) stored++;
      }
    }
    if (!stored) {
      // couldn't read the text: still show that they replied, so nobody misses it
      await db.from("messages").upsert({
        conversation_id: cv.id, agent_id: c.agent_id, campaign_id: c.id, direction: "in", body: "(They replied on WhatsApp. Open WhatsApp to read it.)",
        sent_at: now, lemlist_activity_id: String(payload?._id ?? payload?.activityId ?? `reply-${lead.id}-${now}`),
      }, { onConflict: "lemlist_activity_id", ignoreDuplicates: true });
    }
    const { data: last } = await db.from("messages").select("body, direction, sent_at").eq("conversation_id", cv.id).order("sent_at", { ascending: false }).limit(1).maybeSingle();
    await db.from("conversations").update({
      unread: true, archived: false, last_message_at: last?.sent_at ?? now, last_preview: String(last?.body ?? "").slice(0, 140), last_direction: last?.direction ?? "in",
    }).eq("id", cv.id);

    // AI score (hot lead / opt-out). A failure here never loses the reply.
    const { data: ik } = await db.rpc("internal_key_value").then((r) => r, () => ({ data: null }));
    if (ik) {
      await fetch(`${SUPABASE_URL}/functions/v1/campaigns`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-internal-key": String(ik) },
        body: JSON.stringify({ action: "score_conversation", conversation_id: cv.id }),
      }).catch(() => null);
    }
    await done();
    return ok({ conversation_id: cv.id });
  } catch (e) {
    await done((e as Error).message);
    return ok({ error: (e as Error).message }); // 200 so lemlist keeps the webhook on; the error is kept with the event
  }
});
