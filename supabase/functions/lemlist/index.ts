// lemlist: API key, connection test, lemlist users, number sync + health, linking numbers to agents,
// launching portal campaigns (create → steps → sender → schedule → leads → start), pause / resume / stop,
// the every-minute tick (continue launches, start dates, public-holiday pauses) and registering the portal's webhook.
// SCOPE GUARD: only campaigns whose lemlist id is stored on a portal campaign are ever changed, and only the portal's
// own webhook is created; the workspace's other campaigns and webhooks are never touched.
// Phone numbers are encrypted in Postgres (set_number_phone); this function never stores or logs them in plain text.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { bearerOf, basicAuth } from "./auth.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ENV_KEY = Deno.env.get("LEMLIST_API_KEY") ?? "";
let LEMLIST_KEY = ""; let KEY_SOURCE: "portal" | "server" | "none" = "none";
function useKey(k: string, source: "portal" | "server" | "none") { LEMLIST_KEY = k; KEY_SOURCE = source; }
async function loadKey() {
  const { data } = await db.rpc("get_lemlist_api_key");
  if (data) useKey(String(data), "portal");
  else if (ENV_KEY) useKey(ENV_KEY, "server");
  else useKey("", "none");
}
const BASE = "https://api.lemlist.com/api";
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
class LemlistError extends HttpError { constructor(public lemlistStatus: number, msg: string) { super(502, msg); } }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Diag = { scope?: string; type?: string; code?: string; message?: string; channelType?: string };
type Channel = { type: string; id: string; label?: string; diagnostics?: Diag[] };
type Sender = { userId: string; name?: string; email?: string; channels?: Channel[]; diagnostics?: Diag[] };

const lemlistGet = (path: string) => lemlist("GET", path);
async function lemlist(method: string, path: string, payload?: unknown, key = LEMLIST_KEY) {
  if (!key) throw new HttpError(500, "No lemlist API key yet. A Super Admin adds it on lemlist integration.");
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(BASE + path, {
      method,
      headers: { Authorization: basicAuth(key), ...(payload !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    if (r.status === 429) {
      const wait = Number(r.headers.get("retry-after") ?? "2");
      await new Promise((res) => setTimeout(res, Math.min(10, Math.max(1, wait)) * 1000));
      continue;
    }
    const text = await r.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* keep text */ }
    if (r.status === 401) throw new HttpError(502, "lemlist rejected the API key. Check it on lemlist integration.");
    if (!r.ok) {
      const why = typeof body === "string" ? body : (body as any)?.message ?? (body as any)?.error ?? JSON.stringify(body);
      throw new LemlistError(r.status, `lemlist said ${r.status} to ${method} ${path.split("?")[0].replace(/(cam|seq|skd|lea|usr|uwa|ctc|hoo)_[A-Za-z0-9]+/g, "$1_…")}: ${String(why).slice(0, 200)}`);
    }
    return body;
  }
  throw new HttpError(503, "lemlist is rate-limiting us. Try again in a few seconds.");
}

async function getSenders(): Promise<Sender[]> {
  const b: any = await lemlistGet("/senders");
  return (b?.data?.senders ?? b?.senders ?? []) as Sender[];
}

function statusOf(ch: Channel, userDiags: Diag[] = []) {
  const errs = [
    ...(ch.diagnostics ?? []).filter((d) => d.type === "error"),
    ...userDiags.filter((d) => d.type === "error" && (!d.channelType || d.channelType === "whatsapp")),
  ].map((d) => d.code);
  if (errs.includes("channel_disconnected")) return "disconnected";
  if (errs.includes("channel_linked_elsewhere")) return "linked_elsewhere";
  if (errs.includes("license_missing")) return "licence_missing";
  if (errs.length) return "issue";
  return "ok";
}

function normalisePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = String(raw).trim().replace(/[\s\-()]/g, "");
  if (d.startsWith("00")) d = "+" + d.slice(2);
  if (/^0\d{9}$/.test(d)) d = "+27" + d.slice(1);
  else if (/^27\d{9}$/.test(d)) d = "+" + d;
  if (!/^\+\d{8,15}$/.test(d)) throw new HttpError(400, `“${raw}” isn’t a valid mobile number. Use a format like 082 555 0141 or +27 82 555 0141.`);
  return d;
}

type Actor = { id: string | null; full_name: string; role: string; is_fin_link: boolean };
async function audit(actor: Actor, type: string, summary: string, data?: unknown) {
  await db.from("audit_log").insert({ actor_id: actor.id, actor_name: actor.full_name, type, summary, data: data ?? null });
}

async function whoIsCalling(req: Request): Promise<Actor> {
  const internal = req.headers.get("x-internal-key");
  if (internal) {
    const { data } = await db.rpc("check_internal_key", { k: internal });
    if (data === true) return { id: null, full_name: "Scheduled sync", role: "system", is_fin_link: false };
    throw new HttpError(401, "Bad internal key.");
  }
  const token = bearerOf(req);
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Please sign in again.");
  const { data: p } = await db.from("profiles").select("id, full_name, role, is_fin_link, status").eq("id", data.user.id).single();
  if (!p || p.status !== "active") throw new HttpError(403, "Your account is not active.");
  return p as Actor;
}
const label = (last4: string | null | undefined, id: string) => (last4 ? `number ending ${last4}` : id);
const isAdmin = (a: Actor) => a.role === "admin" || a.is_fin_link || a.role === "system";
const canSeeNumbers = (a: Actor) => isAdmin(a) || a.role === "superadmin";

const STATUS_TEXT: Record<string, string> = {
  ok: "is sending normally again", disconnected: "has disconnected", linked_elsewhere: "is linked on another device or account",
  licence_missing: "has no lemlist WhatsApp licence", issue: "needs attention", removed: "was removed from lemlist",
};

// Raises a support alert to the active recipients. Delivery (email / WhatsApp) is switched on in a later stage,
// so alerts are queued and shown in the portal for now.
async function raiseAlert(numberId: string, last4: string | null | undefined, profile: string | null | undefined, from: string | null, to: string) {
  if (from === to) return;
  if (to === "ok" && (!from || from === "unknown")) return; // a healthy new number isn't news
  const { data: contacts } = await db.from("support_contacts").select("name, email, whatsapp, priority").eq("active", true).eq("receives_alerts", true).order("priority");
  const recips = (contacts ?? []).flatMap((c) => [
    ...(c.email ? [{ channel: "email", value: c.email, label: c.name, priority: c.priority }] : []),
    ...(c.whatsapp ? [{ channel: "whatsapp", value: c.whatsapp, label: c.name, priority: c.priority }] : []),
  ]);
  const who = last4 ? `WhatsApp number ending ${last4}` : `WhatsApp account “${profile ?? numberId}”`;
  await db.from("alerts").insert({
    number_id: numberId,
    kind: to === "ok" ? "recovered" : to,
    summary: `${who} ${STATUS_TEXT[to] ?? `changed to ${to}`}.`,
    recipients: recips ?? [],
    delivery: (recips ?? []).length ? "queued" : "not_needed",
  });
}

async function sync(actor: Actor) {
  const now = new Date().toISOString();
  let senders: Sender[];
  try {
    senders = await getSenders();
  } catch (e) {
    await db.from("lemlist_connection").update({ status: "error", last_error: (e as Error).message, checked_at: now }).eq("id", 1);
    throw e;
  }
  const { data: connected } = await db.from("lemlist_users").select("id").eq("connected", true);
  const ids = new Set((connected ?? []).map((u) => u.id));
  const changes: string[] = [];
  let numbers = 0;

  for (const s of senders) {
    if (!ids.has(s.userId)) continue; // only lemlist users connected to the portal are brought in
    await db.from("lemlist_users").update({ name: s.name ?? null, email: s.email ?? null, diagnostics: s.diagnostics ?? [], synced_at: now }).eq("id", s.userId);
    const wa = (s.channels ?? []).filter((c) => c.type === "whatsapp");
    const { data: existing } = await db.from("whatsapp_numbers").select("id, status, phone_last4, profile_label").eq("lemlist_user_id", s.userId);
    const prev = new Map((existing ?? []).map((n) => [n.id, n]));
    for (const ch of wa) {
      numbers++;
      const st = statusOf(ch, s.diagnostics);
      const before = prev.get(ch.id);
      const row: Record<string, unknown> = {
        id: ch.id, lemlist_user_id: s.userId, profile_label: ch.label ?? null, status: st,
        diagnostics: ch.diagnostics ?? [], last_checked_at: now,
      };
      if (!before || before.status !== st) row.status_changed_at = now;
      await db.from("whatsapp_numbers").upsert(row, { onConflict: "id" });
      if (before && before.status !== st) {
        await db.from("number_events").insert({ number_id: ch.id, kind: "status_change", from_status: before.status, to_status: st });
        changes.push(`${label(before.phone_last4, ch.id)}: ${before.status} → ${st}`);
        await raiseAlert(ch.id, before.phone_last4, ch.label, before.status, st);
      } else if (!before) {
        changes.push(`new number ${ch.label ?? ch.id} on ${s.name}`);
        if (st !== "ok") await raiseAlert(ch.id, null, ch.label, null, st);
      }
      prev.delete(ch.id);
    }
    // numbers no longer on this lemlist user
    for (const gone of prev.values()) {
      if (gone.status !== "removed") {
        await db.from("whatsapp_numbers").update({ status: "removed", status_changed_at: now, last_checked_at: now }).eq("id", gone.id);
        await db.from("number_events").insert({ number_id: gone.id, kind: "status_change", from_status: gone.status, to_status: "removed" });
        changes.push(`${label(gone.phone_last4, gone.id)}: removed from lemlist`);
        await raiseAlert(gone.id, gone.phone_last4, gone.profile_label, gone.status, "removed");
      }
    }
  }
  // connected lemlist users that aren't in this lemlist team any more (e.g. the API key was changed to another team):
  // their numbers can't send through this key, so mark them removed instead of leaving an old "ok" showing
  const present = new Set(senders.map((s) => s.userId));
  for (const uid of ids) {
    if (present.has(uid)) continue;
    await db.from("lemlist_users").update({ diagnostics: [{ type: "error", code: "not_in_this_lemlist_team", message: "This lemlist user isn’t in the team the API key belongs to." }], synced_at: now }).eq("id", uid);
    const { data: gone } = await db.from("whatsapp_numbers").select("id, status, phone_last4, profile_label").eq("lemlist_user_id", uid).neq("status", "removed");
    for (const g of gone ?? []) {
      await db.from("whatsapp_numbers").update({ status: "removed", status_changed_at: now, last_checked_at: now }).eq("id", g.id);
      await db.from("number_events").insert({ number_id: g.id, kind: "status_change", from_status: g.status, to_status: "removed" });
      changes.push(`${label(g.phone_last4, g.id)}: its lemlist user isn’t in this lemlist team`);
      await raiseAlert(g.id, g.phone_last4, g.profile_label, g.status, "removed");
    }
  }
  await db.from("lemlist_connection").update({ status: "ok", last_error: null, checked_at: now, last_sync_at: now }).eq("id", 1);
  if (changes.length) await audit(actor, "numbers", `lemlist sync: ${changes.join("; ")}`);
  return { numbers, changes };
}

// ---------------- Campaigns in lemlist ----------------
const TZ = "Africa/Johannesburg";
const todayLocal = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
async function isHoliday(day: string) {
  const { data } = await db.rpc("sa_public_holidays", { p_from: day, p_to: day });
  return (data ?? []).length > 0;
}
const fail = (m: string) => { throw new HttpError(400, m); };

async function loadCampaign(id: string) {
  const { data: c } = await db.from("campaigns").select("*").eq("id", id).maybeSingle();
  if (!c) throw new HttpError(404, "Campaign not found.");
  return c;
}
async function mayAct(actor: Actor, c: any) {
  if (actor.role === "system" || isAdmin(actor)) return;
  if (c.agent_id !== actor.id) throw new HttpError(403, "You can only do this to your own campaigns.");
}
// The campaign's chosen number is the only one that sends. Older drafts without one use the agent's linked number.
// A number that has since been moved to another agent is refused, so replies never reach the wrong inbox.
async function campaignNumber(c: any) {
  const q = db.from("whatsapp_numbers").select("id, lemlist_user_id, status, phone_last4, agent_id");
  const { data } = c.number_id ? await q.eq("id", c.number_id).maybeSingle() : await q.eq("agent_id", c.agent_id).maybeSingle();
  if (data && data.agent_id !== c.agent_id) return null;
  return data as any;
}

async function launch(actor: Actor, id: string) {
  const c = await loadCampaign(id);
  await mayAct(actor, c);
  if (!actor.is_fin_link) {
    const { data: st } = await db.from("settings").select("launch_enabled").eq("id", 1).single();
    if (!st?.launch_enabled) throw new HttpError(403, "Launching isn’t switched on for everyone yet.");
  }
  if (c.is_demo) fail("Demo campaigns can’t be launched. They’re only examples.");
  const { data: cfg } = await db.from("settings").select("test_without_whatsapp").eq("id", 1).single();
  const testMode = !!cfg?.test_without_whatsapp && actor.is_fin_link;
  if (!["draft", "blocked"].includes(c.status) && !(c.status === "launching" && c.launch_error)) fail("This campaign has already been launched.");
  // the same checks as the Review step, made again on the server
  const n = await campaignNumber(c);
  if (!c.name) fail("Give the campaign a name first.");
  const isTest = testMode && (!n || n.status !== "ok");
  if (!isTest) {
    if (!n) fail(c.number_id ? "The campaign’s chosen WhatsApp number isn’t linked to its agent any more. Link it again on lemlist integration." : "The agent has no WhatsApp number linked yet.");
    if (n.status !== "ok") fail("The agent’s WhatsApp number isn’t connected properly in lemlist. Fix it on lemlist integration first.");
  }
  const { data: msgs } = await db.from("campaign_messages").select("position, body, delay_days").eq("campaign_id", id).order("position");
  if ((msgs ?? []).length < 3 || msgs!.some((m: any) => !String(m.body ?? "").trim())) fail("All three messages need writing first.");
  const sch = c.schedule ?? {};
  if (!sch.days?.length || !sch.start || !sch.end) fail("Set the sending days and times first.");
  const { count } = await db.from("leads").select("id", { count: "exact", head: true }).eq("campaign_id", id).eq("state", "ready");
  if (!count) fail("There are no leads ready to send to.");

  await db.from("campaigns").update({ status: "launching", launch_stage: c.launch_stage ?? "setup", launch_error: null, launched_by: actor.id, launched_at: c.launched_at ?? new Date().toISOString(), number_id: isTest ? (n?.id ?? null) : n.id, is_test: isTest }).eq("id", id);
  try {
    await setup({ ...c, number_id: n?.id ?? null, is_test: isTest }, n, msgs!);
  } catch (e) {
    await db.from("campaigns").update({ launch_error: (e as Error).message }).eq("id", id);
    await audit(actor, "campaign", `Launch of “${c.name}” stopped: ${(e as Error).message}`, { campaign_id: id });
    throw new HttpError(502, `The campaign couldn’t be set up in lemlist: ${(e as Error).message}`);
  }
  await audit(actor, "campaign", `${isTest ? "Test-launched (no WhatsApp, not started)" : "Launched"} “${c.name}” in lemlist (${count} leads)`, { campaign_id: id });
  const pushed = await pushLeads(id, 45_000);
  const started = pushed.left === 0 ? await maybeStart(id, actor) : null;
  const fresh = await loadCampaign(id);
  return { status: fresh.status, stage: fresh.launch_stage, added: pushed.added, failed: pushed.failed, left: pushed.left, started };
}

// Creates the lemlist campaign, its 3 WhatsApp steps, the agent's number as the only sender, and the schedule.
// Each stage is recorded, so a retry carries on where it stopped instead of doubling anything.
async function setup(c: any, n: any, msgs: any[]) {
  let { lemlist_campaign_id: camId, lemlist_sequence_id: seqId, lemlist_schedule_id: skdId, launch_stage: stage } = c;
  const set = async (patch: Record<string, unknown>) => { await db.from("campaigns").update(patch).eq("id", c.id); };
  const { data: agent } = await db.from("profiles").select("full_name").eq("id", c.agent_id).single();
  if (!camId) {
    const created: any = await lemlist("POST", "/campaigns", { name: `${c.is_test ? "Portal TEST" : "Portal"} · ${c.name} · ${agent?.full_name ?? "agent"}`.slice(0, 120), timezone: TZ });
    camId = created._id; seqId = created.sequenceId; skdId = (created.scheduleIds ?? [])[0] ?? null;
    if (!camId || !seqId) throw new Error("lemlist didn’t return the new campaign’s ids.");
    stage = "created";
    await set({ lemlist_campaign_id: camId, lemlist_sequence_id: seqId, lemlist_schedule_id: skdId, launch_stage: stage });
  }
  if (c.is_test && (stage === "setup" || stage === "created" || stage === "steps")) {
    // no WhatsApp in this lemlist account: lemlist won't save WhatsApp steps, so the messages stay in the portal only
    stage = "senders"; await set({ launch_stage: stage });
  }
  if (stage === "setup" || stage === "created") {
    for (const m of msgs) {
      await lemlist("POST", `/sequences/${seqId}/steps`, { type: "whatsappMessage", message: m.body, delay: m.position === 1 ? 0 : Number(m.delay_days) || 1 });
      await sleep(150);
    }
    stage = "steps"; await set({ launch_stage: stage });
  }
  if (stage === "steps") {
    await lemlist("PUT", `/campaigns/${camId}/senders`, { senders: [{ userId: n.lemlist_user_id, channels: [{ type: "whatsapp", id: n.id }] }] });
    stage = "senders"; await set({ launch_stage: stage });
  }
  if (stage === "senders") {
    if (!skdId) {
      const list: any = await lemlistGet(`/campaigns/${camId}/schedules`);
      skdId = (Array.isArray(list) ? list : list?.schedules ?? [])[0]?._id ?? null;
      if (skdId) await set({ lemlist_schedule_id: skdId });
    }
    const s = c.schedule ?? {};
    if (skdId) await lemlist("PATCH", `/schedules/${skdId}`, { name: `Portal · ${c.name}`.slice(0, 80), timezone: TZ, start: s.start, end: s.end, weekdays: s.days });
    stage = "leads"; await set({ launch_stage: stage });
  }
}

// Adds the campaign's ready leads to lemlist, one call each (lemlist has no bulk add), at about 6 a second.
async function pushLeads(id: string, budgetMs: number) {
  const until = Date.now() + budgetMs;
  const c = await loadCampaign(id);
  let added = 0, failed = 0;
  if (c.launch_stage !== "leads" || !c.lemlist_campaign_id) return { added, failed, left: -1 };
  while (Date.now() < until) {
    const { data: batch } = await db.from("leads").select("id, contact_id, contacts(phone_e164, first_name, last_name, email, suburb, unit, complex, street_number, street)")
      .eq("campaign_id", id).eq("state", "ready").is("lemlist_lead_id", null).is("lemlist_error", null).limit(25);
    if (!batch?.length) break;
    for (const l of batch as any[]) {
      if (Date.now() >= until) break;
      const k = l.contacts ?? {};
      const { data: address } = await db.rpc("contact_address", { p_unit: k.unit, p_complex: k.complex, p_number: k.street_number, p_street: k.street });
      const v: Record<string, string> = {
        phone: k.phone_e164, firstName: k.first_name, lastName: k.last_name, email: k.email, suburb: k.suburb,
        address: address ?? "your home", complex: k.complex, unit: k.unit, streetNumber: k.street_number, street: k.street,
      };
      for (const key of Object.keys(v)) if (v[key] == null || v[key] === "") delete v[key];
      try {
        const r: any = await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/leads/`, v);
        await db.from("leads").update({ lemlist_lead_id: r?._id ?? "added", state: "queued", last_event_at: new Date().toISOString() }).eq("id", l.id);
        if (r?.contactId) await db.from("contacts").update({ lemlist_contact_id: r.contactId }).eq("id", l.contact_id);
        added++;
      } catch (e) {
        if (e instanceof LemlistError && (e.lemlistStatus === 429 || e.lemlistStatus >= 500)) { await sleep(2000); continue; }
        await db.from("leads").update({ lemlist_error: (e as Error).message.slice(0, 300), state: "failed" }).eq("id", l.id);
        failed++;
      }
      await sleep(160);
    }
  }
  const { count } = await db.from("leads").select("id", { count: "exact", head: true }).eq("campaign_id", id).eq("state", "ready").is("lemlist_lead_id", null).is("lemlist_error", null);
  return { added, failed, left: count ?? 0 };
}

// Once every lead is in lemlist: start now, or wait for the start date / the end of a public holiday.
async function maybeStart(id: string, actor: Actor) {
  const c = await loadCampaign(id);
  if (c.status !== "launching" || !["leads", "waiting_start"].includes(c.launch_stage)) return null;
  const { count: inLemlist } = await db.from("leads").select("id", { count: "exact", head: true }).eq("campaign_id", id).not("lemlist_lead_id", "is", null);
  if (!inLemlist) {
    await db.from("campaigns").update({ status: "blocked", launch_error: "lemlist didn’t accept any of the leads. Check the numbers on the Leads step." }).eq("id", id);
    return "no_leads";
  }
  if (c.is_test) {
    await db.from("campaigns").update({ status: "paused", launch_stage: "done", paused_reason: "test", launch_error: null }).eq("id", id);
    await audit(actor, "campaign", `Test campaign “${c.name}” is in lemlist with its leads; it isn’t sending (no WhatsApp)`, { campaign_id: id });
    return "test_done";
  }
  const today = todayLocal();
  const wait = (c.schedule?.start_date && c.schedule.start_date > today) || (c.schedule?.skip_holidays !== false && await isHoliday(today));
  if (wait) { if (c.launch_stage !== "waiting_start") await db.from("campaigns").update({ launch_stage: "waiting_start" }).eq("id", id); return "waiting"; }
  const n = await campaignNumber(c);
  if (!n || n.status !== "ok") {
    await db.from("campaigns").update({ status: "blocked", launch_error: "The agent’s WhatsApp number isn’t connected in lemlist, so sending hasn’t started." }).eq("id", id);
    return "blocked";
  }
  await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/start`);
  await db.from("campaigns").update({ status: "running", launch_stage: "done", launch_error: null, paused_reason: null }).eq("id", id);
  await audit(actor, "campaign", `“${c.name}” started sending in lemlist`, { campaign_id: id });
  return "started";
}

async function control(actor: Actor, what: "pause" | "resume" | "stop", id: string) {
  const c = await loadCampaign(id);
  await mayAct(actor, c);
  if (!c.lemlist_campaign_id) fail("This campaign isn’t in lemlist yet.");
  const name = `“${c.name}”`;
  if (what === "pause") {
    if (c.status !== "running") fail("Only a sending campaign can be paused.");
    await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/pause`);
    await db.from("campaigns").update({ status: "paused", paused_reason: "manual" }).eq("id", id);
    await audit(actor, "campaign", `Paused ${name}`, { campaign_id: id });
  } else if (what === "resume") {
    if (c.status !== "paused" && c.status !== "blocked") fail("Only a paused campaign can be resumed.");
    if (c.is_test) fail("This is a test campaign without WhatsApp, so it can’t send. Make a normal campaign once a WhatsApp number is linked.");
    const n = await campaignNumber(c);
    if (!n || n.status !== "ok") fail("The agent’s WhatsApp number isn’t connected in lemlist. Fix it on lemlist integration first.");
    await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/start`);
    await db.from("campaigns").update({ status: "running", paused_reason: null, launch_error: null }).eq("id", id);
    await audit(actor, "campaign", `Resumed ${name}`, { campaign_id: id });
  } else {
    if (["stopped", "ended", "draft"].includes(c.status)) fail("This campaign isn’t sending.");
    try { await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/pause`); } catch (e) { if (!(e instanceof LemlistError)) throw e; }
    await db.from("campaigns").update({ status: "stopped", launch_stage: "done", paused_reason: null }).eq("id", id);
    await db.from("leads").update({ state: "stopped" }).eq("campaign_id", id).in("state", ["ready", "queued", "sent", "delivered", "read"]);
    await audit(actor, "campaign", `Stopped ${name}; leads who hadn’t replied won’t get more messages`, { campaign_id: id });
  }
  return { status: (await loadCampaign(id)).status };
}

// Change the sending days and hours (and holiday skipping) of a launched campaign; the lemlist schedule follows.
async function updateSchedule(actor: Actor, id: string, input: any) {
  const c = await loadCampaign(id);
  await mayAct(actor, c);
  if (["stopped", "ended"].includes(c.status)) fail("This campaign has finished, so its schedule can’t change.");
  const days = Array.isArray(input?.days) ? [...new Set(input.days.map(Number).filter((d: number) => d >= 1 && d <= 7))].sort() : [];
  const start = String(input?.start ?? ""), end = String(input?.end ?? "");
  if (!days.length) fail("Pick at least one sending day.");
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start >= end) fail("The end time must be after the start time.");
  const schedule = { ...(c.schedule ?? {}), days, start, end, skip_holidays: input?.skip_holidays !== false };
  let skdId = c.lemlist_schedule_id;
  if (c.lemlist_campaign_id && !skdId) {
    const list: any = await lemlistGet(`/campaigns/${c.lemlist_campaign_id}/schedules`);
    skdId = (Array.isArray(list) ? list : list?.schedules ?? [])[0]?._id ?? null;
  }
  if (skdId) await lemlist("PATCH", `/schedules/${skdId}`, { name: `Portal · ${c.name}`.slice(0, 80), timezone: TZ, start, end, weekdays: days });
  await db.from("campaigns").update({ schedule, ...(skdId ? { lemlist_schedule_id: skdId } : {}) }).eq("id", id);
  await audit(actor, "campaign", `Changed the sending schedule of “${c.name}” to ${days.length} day(s), ${start}–${end}`, { campaign_id: id });
  return { schedule };
}

// Every minute (pg_cron): finish launches, start campaigns on their start date, pause/resume for SA public holidays.
async function tick(actor: Actor) {
  const out: string[] = [];
  // the webhook belongs to one lemlist team: if the API key now points at another team, set up ours there too
  try {
    const { data: conn } = await db.from("lemlist_connection").select("hook_id").eq("id", 1).single();
    if (conn?.hook_id) {
      const hooks: any = await lemlistGet("/hooks");
      const list: any[] = Array.isArray(hooks) ? hooks : hooks?.data ?? [];
      if (!list.some((h) => h._id === conn.hook_id)) out.push(`webhook: ${JSON.stringify(await registerWebhook(actor))}`);
    }
  } catch (e) { out.push(`webhook check: ${(e as Error).message}`); }
  const until = Date.now() + 40_000;
  const { data: launching } = await db.from("campaigns").select("id, launch_stage").eq("status", "launching").is("launch_error", null);
  for (const c of launching ?? []) {
    try {
      if (c.launch_stage === "leads") {
        const r = await pushLeads(c.id, Math.max(0, until - Date.now()));
        if (r.left === 0) out.push(`${c.id}: ${await maybeStart(c.id, actor)}`);
      } else if (c.launch_stage === "waiting_start") out.push(`${c.id}: ${await maybeStart(c.id, actor)}`);
    } catch (e) {
      await db.from("campaigns").update({ launch_error: (e as Error).message }).eq("id", c.id);
    }
  }
  const today = todayLocal();
  const holiday = await isHoliday(today);
  if (holiday) {
    const { data: running } = await db.from("campaigns").select("id, name, schedule, lemlist_campaign_id").eq("status", "running").not("lemlist_campaign_id", "is", null);
    for (const c of (running ?? []).filter((x: any) => x.schedule?.skip_holidays !== false)) {
      try {
        await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/pause`);
        await db.from("campaigns").update({ status: "paused", paused_reason: "holiday" }).eq("id", c.id);
        await audit(actor, "campaign", `Paused “${c.name}” for today’s public holiday`, { campaign_id: c.id });
      } catch (e) { out.push(`${c.id}: ${(e as Error).message}`); }
    }
  } else {
    const { data: held } = await db.from("campaigns").select("id, name, lemlist_campaign_id").eq("status", "paused").eq("paused_reason", "holiday");
    for (const c of held ?? []) {
      try {
        await lemlist("POST", `/campaigns/${c.lemlist_campaign_id}/start`);
        await db.from("campaigns").update({ status: "running", paused_reason: null }).eq("id", c.id);
        await audit(actor, "campaign", `Resumed “${c.name}” after the public holiday`, { campaign_id: c.id });
      } catch (e) { out.push(`${c.id}: ${(e as Error).message}`); }
    }
  }
  return { notes: out };
}

// Creates the portal's own webhook (all events). The workspace's existing webhooks are never changed.
async function registerWebhook(actor: Actor) {
  const target = `${SUPABASE_URL}/functions/v1/lemlist-webhook`;
  const hooks: any = await lemlistGet("/hooks");
  const list: any[] = Array.isArray(hooks) ? hooks : hooks?.data ?? [];
  const mine = list.find((h) => h.targetUrl === target);
  if (mine) {
    await db.from("lemlist_connection").update({ hook_id: mine._id, hook_registered_at: mine.createdAt ?? new Date().toISOString() }).eq("id", 1);
    return { hook_id: mine._id, already: true };
  }
  const { data: secret } = await db.rpc("lemlist_hook_secret");
  if (!secret) throw new HttpError(500, "The webhook secret is missing.");
  const made: any = await lemlist("POST", "/hooks", { targetUrl: target, secret });
  await db.from("lemlist_connection").update({ hook_id: made?._id ?? null, hook_registered_at: new Date().toISOString() }).eq("id", 1);
  await audit(actor, "lemlist", "Set up the portal’s lemlist webhook (replies and delivery updates)");
  return { hook_id: made?._id ?? null, already: false };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action as string;
    const actor = await whoIsCalling(req);
    await loadKey();

    if (action === "sync") {
      if (!canSeeNumbers(actor)) throw new HttpError(403, "Not allowed.");
      return json({ ok: true, ...(await sync(actor)) });
    }

    if (action === "tick") {
      if (actor.role !== "system" && !actor.is_fin_link) throw new HttpError(403, "Not allowed.");
      return json({ ok: true, ...(await tick(actor)) });
    }

    if (action === "launch") return json({ ok: true, ...(await launch(actor, String(body.campaign_id ?? ""))) });
    if (action === "pause" || action === "resume" || action === "stop") return json({ ok: true, ...(await control(actor, action, String(body.campaign_id ?? ""))) });
    if (action === "update_schedule") return json({ ok: true, ...(await updateSchedule(actor, String(body.campaign_id ?? ""), body.schedule)) });

    if (action === "set_key") {
      if (!actor.is_fin_link) throw new HttpError(403, "Only a Super Admin can change the lemlist API key.");
      const key = String(body.key ?? "").trim();
      if (key.length < 20 || /\s/.test(key)) throw new HttpError(400, "That doesn’t look like a lemlist API key. Copy it again from lemlist → Settings → Integrations → API.");
      let team: any;
      try { team = await lemlist("GET", "/team", undefined, key); }
      catch (e) { throw new HttpError(400, e instanceof LemlistError && e.lemlistStatus === 401 ? "lemlist didn’t accept that key. Check you copied all of it." : (e as Error).message); }
      const { data: last4, error } = await db.rpc("set_lemlist_api_key", { p_key: key, p_by: actor.id });
      if (error) throw new HttpError(500, error.message);
      await db.from("lemlist_connection").update({ team_name: team?.name ?? null, status: "ok", last_error: null, checked_at: new Date().toISOString() }).eq("id", 1);
      await audit(actor, "lemlist", `Saved a new lemlist API key (ending ${last4}) for team ${team?.name ?? "?"}`);
      useKey(key, "portal");
      let synced = null;
      try { synced = await sync(actor); } catch { /* shown on the page */ }
      return json({ ok: true, team_name: team?.name ?? null, key_last4: last4, synced });
    }

    if (action === "connection_info") {
      if (!canSeeNumbers(actor)) throw new HttpError(403, "Not allowed.");
      const { data: conn } = await db.from("lemlist_connection").select("hook_id, hook_registered_at, key_last4, key_set_at").eq("id", 1).single();
      let hook: "registered" | "missing" | "not_set" | "unknown" = conn?.hook_id ? "unknown" : "not_set";
      if (conn?.hook_id && LEMLIST_KEY) {
        try { const hooks: any = await lemlistGet("/hooks"); hook = (Array.isArray(hooks) ? hooks : hooks?.data ?? []).some((h: any) => h._id === conn.hook_id) ? "registered" : "missing"; } catch { /* stays unknown */ }
      }
      const { data: lastEv } = await db.from("lemlist_events").select("received_at, type").neq("type", "inbox_fetch").order("received_at", { ascending: false }).limit(1).maybeSingle();
      const { count: events24 } = await db.from("lemlist_events").select("id", { count: "exact", head: true }).neq("type", "inbox_fetch").gte("received_at", new Date(Date.now() - 86400000).toISOString());
      return json({ ok: true, key_source: KEY_SOURCE, key_last4: KEY_SOURCE === "portal" ? conn?.key_last4 : KEY_SOURCE === "server" ? ENV_KEY.slice(-4) : null, key_set_at: conn?.key_set_at ?? null, hook, hook_registered_at: conn?.hook_registered_at ?? null, last_event_at: lastEv?.received_at ?? null, last_event_type: lastEv?.type ?? null, events_24h: events24 ?? 0 });
    }

    if (action === "register_webhook") {
      if (!actor.is_fin_link && actor.role !== "system") throw new HttpError(403, "Only a Super Admin can set up the lemlist webhook.");
      return json({ ok: true, ...(await registerWebhook(actor)) });
    }

    if (action === "record_reconnection") {
      const numberId = String(body.number_id ?? "");
      const note = String(body.note ?? "").trim();
      if (!canSeeNumbers(actor) || actor.role === "system") throw new HttpError(403, "Not allowed.");
      if (!note) throw new HttpError(400, "Say what you did.");
      await db.from("number_events").insert({ number_id: numberId, kind: "reconnected", note, by_user: actor.id });
      await audit(actor, "numbers", `Recorded reconnection on ${numberId}: ${note}`);
      return json({ ok: true });
    }

    // Read-only look at lemlist for Fin-Link (internal key or Super Admin). GET only, limited paths.
    if (action === "probe") {
      if (!(actor.role === "system" || actor.is_fin_link)) throw new HttpError(403, "Not allowed.");
      const path = String(body.path ?? "");
      if (!/^\/(campaigns|hooks|schedules|sequences|team|senders|inbox|activities|leads|unsubscribes)(\/|\?|$)/.test(path)) throw new HttpError(400, "Path not allowed.");
      return json({ ok: true, body: await lemlistGet(path) });
    }

    if (!isAdmin(actor) || actor.role === "system") throw new HttpError(403, "Only a Main Admin can manage the lemlist connection.");

    if (action === "test") {
      const now = new Date().toISOString();
      try {
        const t: any = await lemlistGet("/team");
        await db.from("lemlist_connection").update({ team_name: t?.name ?? null, status: "ok", last_error: null, checked_at: now }).eq("id", 1);
        return json({ ok: true, team_name: t?.name ?? null, users: Array.isArray(t?.userIds) ? t.userIds.length : null });
      } catch (e) {
        await db.from("lemlist_connection").update({ status: "error", last_error: (e as Error).message, checked_at: now }).eq("id", 1);
        throw e;
      }
    }

    if (action === "available_users") {
      const senders = await getSenders();
      const { data: connected } = await db.from("lemlist_users").select("id").eq("connected", true);
      const ids = new Set((connected ?? []).map((u) => u.id));
      return json({
        ok: true,
        users: senders.map((s) => ({
          id: s.userId, name: s.name ?? s.userId,
          whatsapp: (s.channels ?? []).filter((c) => c.type === "whatsapp").length,
          connected: ids.has(s.userId),
        })),
      });
    }

    if (action === "connect") {
      const userId = String(body.user_id ?? "");
      const s = (await getSenders()).find((x) => x.userId === userId);
      if (!s) throw new HttpError(404, "That lemlist user wasn’t found in the lemlist team.");
      await db.from("lemlist_users").upsert({ id: s.userId, name: s.name ?? null, email: s.email ?? null, connected: true, diagnostics: s.diagnostics ?? [], connected_at: new Date().toISOString() }, { onConflict: "id" });
      await audit(actor, "lemlist", `Connected lemlist user ${s.name ?? s.userId} to the portal`);
      const result = await sync(actor);
      return json({ ok: true, ...result });
    }

    if (action === "disconnect") {
      const userId = String(body.user_id ?? "");
      const { data: held } = await db.from("whatsapp_numbers").select("id").eq("lemlist_user_id", userId).not("agent_id", "is", null);
      if (held?.length) throw new HttpError(409, "Unlink the agents from this lemlist user’s numbers first.");
      const { data: u } = await db.from("lemlist_users").select("name").eq("id", userId).maybeSingle();
      await db.from("lemlist_users").delete().eq("id", userId);
      await audit(actor, "lemlist", `Disconnected lemlist user ${u?.name ?? userId} from the portal`);
      return json({ ok: true });
    }

    if (action === "assign") {
      const numberId = String(body.number_id ?? "");
      const agentId = body.agent_id ? String(body.agent_id) : null;
      const { data: n } = await db.from("whatsapp_numbers").select("id, agent_id, phone_hash, phone_last4").eq("id", numberId).maybeSingle();
      if (!n) throw new HttpError(404, "Number not found.");
      let last4 = n.phone_last4 as string | null;
      let hasPhone = !!n.phone_hash;
      const changed: string[] = [];
      if (typeof body.phone === "string" && body.phone.trim()) {
        const e164 = normalisePhone(body.phone)!;
        const { data, error } = await db.rpc("set_number_phone", { p_id: numberId, p_phone: e164, p_by: actor.id });
        if (error) throw new HttpError(error.code === "23505" ? 409 : 400, error.code === "23505" ? "That phone number is already saved on another WhatsApp account." : error.message);
        last4 = data as string; hasPhone = true;
        changed.push(`saved phone ending ${last4}`);
      }
      let agentName: string | null = null;
      if (agentId) {
        const { data: a } = await db.from("profiles").select("id, full_name, role, status").eq("id", agentId).maybeSingle();
        if (!a || a.role !== "agent" || a.status !== "active") throw new HttpError(400, "Pick an active agent.");
        if (!hasPhone) throw new HttpError(400, "Enter the phone number first (lemlist doesn’t share it).");
        agentName = a.full_name;
        await db.from("whatsapp_numbers").update({ agent_id: null }).eq("agent_id", agentId).neq("id", numberId);
      }
      if (agentId !== n.agent_id) {
        const { error } = await db.from("whatsapp_numbers").update({ agent_id: agentId }).eq("id", numberId);
        if (error) throw new HttpError(400, error.code === "23505" ? "That agent already has a number." : error.message);
        changed.push(agentId ? `linked to ${agentName}` : "unlinked its agent");
      }
      if (changed.length) await audit(actor, "numbers", `WhatsApp ${label(last4, numberId)}: ${changed.join(", ")}`, { number_id: numberId, agent_id: agentId });
      return json({ ok: true });
    }

    throw new HttpError(400, "Unknown action.");
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return json({ error: e instanceof Error ? e.message : String(e) }, status);
  }
});
