import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { must, supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { NUMBER_STATUS, ago, contactAddress } from "../lib/format";
import { Badge, Empty, ErrorNote, Field, Icon, ICONS, Modal, Spinner, useToast } from "../components/ui";
import AgentFilter, { useAgentFilter } from "../components/AgentFilter";

export const CAMPAIGN_STATUS = {
  draft: ["Draft", "muted"], launching: ["Launching", "brand"], running: ["Running", "ok"], paused: ["Paused", "warn"],
  stopped: ["Stopped", "bad"], ended: ["Ended", "muted"], blocked: ["Blocked", "bad"],
};
export const GOALS = [
  ["valuation", "Free valuations", "Offer homeowners a free, no-obligation valuation"],
  ["listings", "New listings", "Win listings from owners thinking of selling"],
  ["buyers", "Buyers", "Find people looking to buy"],
  ["rental", "Rentals", "Help landlords and tenants"],
  ["other", "Something else", "Start a conversation about their property needs"],
];
// Drafts and live campaigns are kept in separate views so nobody mistakes one for the other.
const VIEWS = [["live", "Live"], ["draft", "Drafts"], ["finished", "Finished"]];
export const viewOf = (status) => (status === "draft" ? "draft" : ["stopped", "ended"].includes(status) ? "finished" : "live");
const VIEW_HELP = {
  live: "Campaigns that have been launched and are sending, paused or need attention.",
  draft: "Campaigns still being set up. Nothing is sent to anyone until a draft is launched.",
  finished: "Campaigns that have ended or were stopped.",
};
const EMPTY = {
  live: ["No live campaigns", "Launched campaigns show here. Finish a draft and launch it once launching is switched on."],
  draft: ["No drafts", "A campaign takes about five minutes: name it, upload your leads, let AI draft the three messages, pick when they send."],
  finished: ["Nothing finished yet", "Campaigns move here once they end or are stopped."],
};
const STEP_NAMES = ["Basics", "Leads", "Messages", "Schedule", "Review"];
export const goalLabel = (g) => GOALS.find((x) => x[0] === g)?.[1] ?? "—";

export default function Campaigns() {
  const { profile, isAdmin } = useAuth();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [dup, setDup] = useState(null);
  const [sel, setSel] = useState(() => new Set()); // ticked campaigns; actions only appear once something is ticked
  const [busy, setBusy] = useState("");
  const toast = useToast();
  const nav = useNavigate();
  const [agentF, setAgentF] = useAgentFilter();
  const canCreate = isAdmin || profile.role === "agent";

  useEffect(() => {
    (async () => {
      try {
        const [camps, leads, people] = await Promise.all([
          supabase.from("campaigns").select("id, name, goal, status, wizard_step, agent_id, number_id, branch_id, updated_at, launched_at, brief, schedule, is_demo").order("updated_at", { ascending: false }).then(must),
          supabase.from("leads").select("campaign_id").then(must),
          supabase.from("profiles").select("id, full_name").then(must),
        ]);
        const counts = {};
        for (const l of leads ?? []) counts[l.campaign_id] = (counts[l.campaign_id] ?? 0) + 1;
        const names = Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name]));
        setRows((camps ?? []).map((c) => ({ ...c, leads: counts[c.id] ?? 0, agent: names[c.agent_id] ?? "—" })));
      } catch (e) { setError(e); }
    })();
  }, []);

  const mineRows = useMemo(() => (rows ?? []).filter((r) => !agentF || r.agent_id === agentF), [rows, agentF]);
  const groups = useMemo(() => {
    const g = { live: [], draft: [], finished: [] };
    for (const r of mineRows) g[viewOf(r.status)].push(r);
    return g;
  }, [mineRows]);
  // Default: Live if anything is live, otherwise Drafts. ?view= keeps the choice in the link.
  const view = VIEWS.some((v) => v[0] === params.get("view")) ? params.get("view") : rows && groups.live.length === 0 ? "draft" : "live";
  const shown = groups[view];
  const setView = (v) => { setSel(new Set()); setParams({ view: v }, { replace: true }); };
  const picked = shown.filter((c) => sel.has(c.id));
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = shown.length > 0 && shown.every((c) => sel.has(c.id));
  const toggleAll = () => setSel(allOn ? new Set() : new Set(shown.map((c) => c.id)));
  const canDupAll = picked.length > 0 && picked.every((c) => canDuplicate(c, profile, isAdmin));
  const canDeleteAll = picked.length > 0 && picked.every((c) => c.status === "draft" && canDuplicate(c, profile, isAdmin));

  async function reload() {
    const camps = await supabase.from("campaigns").select("id, name, goal, status, wizard_step, agent_id, number_id, branch_id, updated_at, launched_at, brief, schedule, is_demo").order("updated_at", { ascending: false }).then(must);
    setRows((prev) => (camps ?? []).map((c) => ({ ...c, leads: prev?.find((p) => p.id === c.id)?.leads ?? 0, agent: prev?.find((p) => p.agent_id === c.agent_id)?.agent ?? "—" })));
  }
  async function duplicateMany() {
    if (picked.length === 1) return setDup(picked[0]);
    if (!window.confirm(`Make a draft copy of each of the ${picked.length} campaigns? Leads aren’t copied.`)) return;
    setBusy("dup");
    try {
      for (const c of picked) await copyCampaign(c, { name: `Copy of ${c.name}`.slice(0, 120), agentId: c.agent_id, numberId: c.number_id });
      toast(`${picked.length} draft copies made. They’re in Drafts.`);
      setSel(new Set()); await reload(); setView("draft");
    } catch (e) { toast(e.message, "bad"); }
    finally { setBusy(""); }
  }
  async function deleteDrafts() {
    if (!window.confirm(`Delete ${picked.length === 1 ? "this draft" : `these ${picked.length} drafts`}? Their uploaded leads go with them. This can’t be undone.`)) return;
    setBusy("del");
    const { error } = await supabase.from("campaigns").delete().in("id", picked.map((c) => c.id));
    setBusy("");
    if (error) return toast(error.message, "bad");
    toast(picked.length === 1 ? "Draft deleted" : `${picked.length} drafts deleted`);
    setRows((r) => r.filter((c) => !sel.has(c.id))); setSel(new Set());
  }
  async function exportLeads() {
    setBusy("export");
    try {
      const n = await exportCampaignLeads(picked, rows);
      toast(n ? `Exported ${n.toLocaleString("en-ZA")} lead${n === 1 ? "" : "s"}.` : "Those campaigns have no leads yet.", n ? undefined : "warn");
    } catch (e) { toast(e.message, "bad"); }
    finally { setBusy(""); }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">{isAdmin ? "All branches" : profile.role === "owner" ? "Your branches" : "Your campaigns"}</p>
          <h1>Campaigns</h1>
          <p className="muted">Three WhatsApp messages sent from the agent’s own number. Old lemlist campaigns aren’t shown; only campaigns created here.</p>
        </div>
        {canCreate && <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon d={ICONS.plus} />New campaign</button>}
      </div>

      <div className="list-tools"><span /><AgentFilter value={agentF} onChange={setAgentF} /></div>
      <div className="tabs camp-views" role="tablist" aria-label="Campaign views">
        {VIEWS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} className={`tab ${view === k ? "active" : ""}`} onClick={() => setView(k)}>{l} <span className="tab-n">{groups[k].length}</span></button>
        ))}
      </div>
      <p className="muted small view-help">{VIEW_HELP[view]}</p>
      {picked.length > 0 && (
        <div className="sel-bar" role="toolbar" aria-label="Actions for the ticked campaigns">
          <strong>{picked.length} selected</strong>
          <button className="btn btn-sm" onClick={exportLeads} disabled={busy === "export"}><Icon d={ICONS.archive} />{busy === "export" ? "Exporting…" : "Export leads to Excel"}</button>
          {canDupAll && <button className="btn btn-sm" onClick={duplicateMany} disabled={busy === "dup"}><Icon d={ICONS.copy} />{busy === "dup" ? "Copying…" : picked.length === 1 ? "Duplicate" : "Duplicate each"}</button>}
          {canDeleteAll && <button className="btn btn-sm btn-danger" onClick={deleteDrafts} disabled={busy === "del"}>{picked.length === 1 ? "Delete draft" : "Delete drafts"}</button>}
          <span style={{ flex: 1 }} />
          <button className="btn btn-sm btn-link" onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}
      {view === "draft" && <div className="note note-info">Launching is switched on once the first lemlist test is approved. Until then campaigns can be built end to end (leads, AI messages, schedule) and wait here as drafts.</div>}

      <ErrorNote error={error} />
      {!rows && !error ? <Spinner /> : rows && shown.length === 0 ? (
        <div className="card"><Empty title={EMPTY[view][0]} action={canCreate && view === "draft" ? <button className="btn btn-primary" onClick={() => setCreating(true)}>Start a campaign</button> : null}>
          {EMPTY[view][1]}
        </Empty></div>
      ) : rows && view === "draft" ? (
        <div className="draft-list">
          <label className="row small muted" style={{ gap: 8, paddingLeft: 4 }}><input type="checkbox" className="pick" checked={allOn} onChange={toggleAll} /> Select all drafts</label>
          {shown.map((c) => {
            const step = Math.min(Math.max(c.wizard_step ?? 1, 1), 5);
            return (
              <div key={c.id} className={`draft-card ${sel.has(c.id) ? "is-picked" : ""}`}>
                <input type="checkbox" className="pick" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.name}`} />
                <div className="draft-main">
                  <Link to={`/campaigns/${c.id}`} className="cell-title">{c.name}</Link>
                  <div className="cell-sub">{goalLabel(c.goal)}{profile.role !== "agent" ? ` · ${c.agent}` : ""} · {c.leads.toLocaleString("en-ZA")} lead{c.leads === 1 ? "" : "s"}</div>
                  <div className="draft-progress" aria-label={`Step ${step} of 5: ${STEP_NAMES[step - 1]}`}>
                    {STEP_NAMES.map((nm, i) => <span key={nm} className={i < step ? "on" : ""} title={nm} />)}
                  </div>
                  <div className="small muted">Step {step} of 5 · {STEP_NAMES[step - 1]} · saved {ago(c.updated_at)}</div>
                </div>
                <Link to={`/campaigns/${c.id}`} className="btn btn-primary btn-sm">Continue editing</Link>
              </div>
            );
          })}
        </div>
      ) : rows && (
        <div className="table-wrap">
          <table>
            <thead><tr><th className="pick-col"><input type="checkbox" className="pick" checked={allOn} onChange={toggleAll} aria-label="Select all" /></th><th>Campaign</th>{profile.role !== "agent" && <th>Agent</th>}<th>Status</th><th className="num">Leads</th><th>{view === "live" ? "Launched" : "Last change"}</th></tr></thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className={sel.has(c.id) ? "is-picked" : ""}>
                  <td className="pick-col"><input type="checkbox" className="pick" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.name}`} /></td>
                  <td><Link to={`/campaigns/${c.id}`} className="cell-title">{c.name}</Link><div className="cell-sub">{goalLabel(c.goal)}</div></td>
                  {profile.role !== "agent" && <td>{c.agent}</td>}
                  <td><Badge tone={CAMPAIGN_STATUS[c.status]?.[1]}>{CAMPAIGN_STATUS[c.status]?.[0] ?? c.status}</Badge></td>
                  <td className="num">{c.leads.toLocaleString("en-ZA")}</td>
                  <td className="small">{ago(view === "live" ? c.launched_at ?? c.updated_at : c.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <NewCampaign onClose={() => setCreating(false)} />}
      {dup && <DuplicateCampaign campaign={dup} onClose={() => setDup(null)} />}
    </>
  );
}

// Only agents with a WhatsApp number linked on lemlist & numbers can have campaigns: the number is what it sends from.
// The sending number is chosen per campaign, and only that number sends. Each option is a WhatsApp number linked to
// an agent (the agent gets the replies). While "Test without WhatsApp" is on (Super Admins), agents without a number
// are offered too, marked test only.
async function agentsWithNumbers(isSuperAdmin) {
  const [a, nums, st] = await Promise.all([
    supabase.from("profiles").select("id, full_name, branch_id").eq("role", "agent").eq("status", "active").order("full_name").then(must),
    supabase.rpc("list_whatsapp_numbers").then(must),
    supabase.from("settings").select("test_without_whatsapp").eq("id", 1).single().then(must),
  ]);
  const live = (nums ?? []).filter((n) => n.agent_id && n.status !== "removed");
  const agentsById = Object.fromEntries((a ?? []).map((x) => [x.id, x]));
  const test = !!st?.test_without_whatsapp && isSuperAdmin;
  const options = live.filter((n) => agentsById[n.agent_id]).map((n) => ({
    key: n.id, number_id: n.id, agent_id: n.agent_id, agent: agentsById[n.agent_id].full_name, last4: n.phone_last4, status: n.status,
    label: `${n.phone_last4 ? `Number ending ${n.phone_last4}` : n.profile_label || n.id} · ${agentsById[n.agent_id].full_name}${n.status === "ok" ? "" : ` (${NUMBER_STATUS[n.status]?.[0] ?? n.status})`}`,
  })).sort((x, y) => x.label.localeCompare(y.label));
  const without = (a ?? []).filter((x) => !live.some((n) => n.agent_id === x.id));
  if (test) options.push(...without.map((x) => ({ key: `agent:${x.id}`, number_id: null, agent_id: x.id, agent: x.full_name, label: `${x.full_name} · no number (test only)` })));
  return { options, without, test };
}
async function myNumber(id) {
  const nums = await supabase.rpc("list_whatsapp_numbers").then(must);
  return (nums ?? []).find((n) => n.agent_id === id && n.status !== "removed") ?? null;
}
function NoNumberNote({ isAdmin, without, self }) {
  return (
    <div className="note note-warn">
      {self
        ? <>You don’t have a WhatsApp number linked yet, so you can’t start a campaign. Ask an admin to link your number on lemlist &amp; numbers.</>
        : <>No agent has a WhatsApp number linked yet. {isAdmin ? <>Link one on <Link to="/lemlist">lemlist &amp; numbers</Link> first.</> : "Ask an admin to link one."}</>}
      {!self && without?.length > 0 && <div className="small" style={{ marginTop: 4 }}>Without a number: {without.map((x) => x.full_name).join(", ")}.</div>}
    </div>
  );
}

// New campaign: three taps and you're into the wizard. Goal first (cards), then the sending number (cards with
// its health), and a name we suggest from the goal and month that updates until you type your own.
// Creating it counts as finishing Basics, so the wizard opens on Leads. (uxpeak: smart defaults, tap don't type,
// buttons that name the outcome, endowed progress)
const GOAL_ICON = { valuation: "🏡", listings: "📍", buyers: "🤝", rental: "🔑", other: "✎" };
const monthName = () => new Date().toLocaleDateString("en-ZA", { month: "long", timeZone: "Africa/Johannesburg" });
const suggestName = (goal) => `${GOALS.find((g) => g[0] === goal)?.[1] ?? "Campaign"} – ${monthName()}`;

function NewCampaign({ onClose }) {
  const { profile, isAdmin, isFinLink } = useAuth();
  const nav = useNavigate();
  const [opts, setOpts] = useState(null); // admins: { options, without, test }; agents: { mine }
  const [f, setF] = useState({ name: suggestName("valuation"), goal: "valuation", key: "", custom: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    (isAdmin ? agentsWithNumbers(isFinLink) : myNumber(profile.id).then((n) => ({ mine: n })))
      .then((r) => { setOpts(r); if (isAdmin && r.options.length === 1) setF((x) => ({ ...x, key: r.options[0].key })); })
      .catch(setError);
  }, [isAdmin, isFinLink, profile.id]);

  const canCreate = opts && (isAdmin ? opts.options.length > 0 : !!opts.mine);
  const pick = isAdmin ? opts?.options.find((o) => o.key === f.key) : opts?.mine ? { number_id: opts.mine.id, agent_id: profile.id } : null;
  function chooseGoal(goal) { setF((x) => ({ ...x, goal, name: x.custom ? x.name : suggestName(goal) })); }
  async function submit(e) {
    e.preventDefault();
    setTried(true);
    if (!f.name.trim() || !pick) return;
    setBusy(true); setError(null);
    try {
      const c = await supabase.from("campaigns").insert({ name: f.name.trim(), goal: f.goal, agent_id: pick.agent_id, number_id: pick.number_id, wizard_step: 2, brief: { goal: f.goal, tone: "friendly" } }).select("id").single().then(must);
      await supabase.from("campaign_messages").insert([1, 2, 3].map((p) => ({ campaign_id: c.id, position: p, delay_days: p === 1 ? 0 : p === 2 ? 2 : 4 })));
      nav(`/campaigns/${c.id}`);
    } catch (err) { setError(err); setBusy(false); }
  }

  return (
    <Modal wide title="Start a new campaign" sub="Three quick choices. Everything can be changed in the next steps." onClose={onClose}
      footer={<>
        <span className="nc-next small muted">Next: upload your leads</span>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" form="new-camp" disabled={busy || !canCreate}>{busy ? "Creating…" : "Create and add leads →"}</button>
      </>}>
      <form id="new-camp" className="nc" onSubmit={submit} noValidate>
        <ErrorNote error={error} />
        {!opts ? <Spinner /> : !canCreate ? <NoNumberNote isAdmin={isAdmin} without={opts.without} self={!isAdmin} /> : (
          <>
            <div className="field">
              <span className="wz-label" id="nc-goal"><span className="nc-n">1</span>What’s it for?</span>
              <div className="wz-opts g3 nc-goals" role="radiogroup" aria-labelledby="nc-goal">
                {GOALS.map(([k, l, d]) => (
                  <button type="button" key={k} role="radio" aria-checked={f.goal === k} className={`wz-opt ${f.goal === k ? "on" : ""}`} onClick={() => chooseGoal(k)}>
                    <span className="wz-ic" aria-hidden="true">{GOAL_ICON[k] ?? "•"}</span><b>{l}</b><small>{d}</small>
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span className="wz-label" id="nc-num"><span className="nc-n">2</span>Which number sends it?</span>
              {isAdmin ? (
                opts.options.length > 6 ? (
                  <select className="select" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} aria-labelledby="nc-num">
                    <option value="">Choose a WhatsApp number…</option>
                    {opts.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                ) : (
                  <div className={`wz-opts g2 ${tried && !pick ? "nc-missing" : ""}`} role="radiogroup" aria-labelledby="nc-num">
                    {opts.options.map((o) => (
                      <button type="button" key={o.key} role="radio" aria-checked={f.key === o.key} className={`wz-opt ${f.key === o.key ? "on" : ""}`} onClick={() => setF({ ...f, key: o.key })}>
                        <b>{o.testOnly ? `${o.agent} · no number` : `Number ending ${o.last4 ?? "?"}`}</b>
                        <small>{o.testOnly ? "Test campaign only: it won’t send" : <>{o.agent}{o.status ? <> · <span className={o.status === "ok" ? "t-okc" : "t-warnc"}>● {NUMBER_STATUS[o.status]?.[0] ?? o.status}</span></> : null}</>}</small>
                      </button>
                    ))}
                  </div>
                )
              ) : (
                <div className="wz-fixed"><b>Your number ending {opts.mine.phone_last4 ?? "?"}</b><span className="muted small"><span className={opts.mine.status === "ok" ? "t-okc" : "t-warnc"}>● {NUMBER_STATUS[opts.mine.status]?.[0] ?? opts.mine.status}</span></span></div>
              )}
              {tried && !pick ? <span className="hint wf-bad">Choose the number this campaign sends from.</span>
                : <span className="hint">Every message goes from this one number, and replies go to its agent.{isAdmin && opts.without.length && !opts.test ? ` Not listed (no number yet): ${opts.without.map((x) => x.full_name).join(", ")}.` : ""}</span>}
            </div>
            <Field label={<><span className="nc-n">3</span>Campaign name</>} id="nc-name" hint={f.custom ? "Only you and your admins see this." : "We’ve suggested one; type over it if you like. Only you and your admins see it."}>
              <input id="nc-name" className={`input ${tried && !f.name.trim() ? "input-bad" : ""}`} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, custom: true })} placeholder="e.g. Durbanville valuations – March" />
            </Field>
          </>
        )}
      </form>
    </Modal>
  );
}

// ---------- Duplicate (AGT-11) ----------
// Agents duplicate their own campaigns; admins any. Branch Owners can't create campaigns, so they can't duplicate.
export const canDuplicate = (c, profile, isAdmin) => isAdmin || (profile.role === "agent" && c.agent_id === profile.id);

// Copies the name, goal, brief, the three messages with their delays, and the sending days and hours into a new
// draft. Leads aren't copied: upload a fresh list so every person goes through the Do Not Contact and Shotgun checks.
export async function copyCampaign(campaign, { name, agentId, numberId = null }) {
  const msgs = await supabase.from("campaign_messages").select("position, body, delay_days").eq("campaign_id", campaign.id).order("position").then(must);
  const { start_date, ...schedule } = campaign.schedule ?? {}; // a start date belongs to the old campaign
  const copy = await supabase.from("campaigns").insert({
    name, goal: campaign.goal, agent_id: agentId, number_id: numberId, brief: campaign.brief ?? {}, schedule,
    wizard_step: 2, is_demo: !!campaign.is_demo, // demo copies are cleared with the demo data
  }).select("id").single().then(must);
  const rows = [1, 2, 3].map((p) => {
    const m = (msgs ?? []).find((x) => x.position === p);
    return { campaign_id: copy.id, position: p, body: m?.body ?? "", delay_days: m?.delay_days ?? (p === 1 ? 0 : p === 2 ? 2 : 4) };
  });
  const { error } = await supabase.from("campaign_messages").insert(rows);
  if (error) throw error;
  return copy.id;
}

// Excel of every lead in the chosen campaigns (ADM-09, AGT-20, BRO-08). Each person only gets what RLS lets them see.
const LEAD_STATE = { ready: "Waiting to send", queued: "Queued", sent: "Sent", delivered: "Delivered", read: "Read", replied: "Replied", failed: "Failed", stopped: "Stopped", removed: "Removed" };
export async function exportCampaignLeads(campaigns, allRows) {
  const ids = campaigns.map((c) => c.id);
  const leads = [];
  for (let from = 0; ; from += 1000) {
    const page = await supabase.from("leads")
      .select("campaign_id, agent_id, contact_id, state, created_at, contact:contacts(first_name, last_name, phone_e164, email, suburb, unit, complex, street_number, street)")
      .in("campaign_id", ids).order("created_at").range(from, from + 999).then(must);
    leads.push(...(page ?? []));
    if (!page || page.length < 1000) break;
  }
  if (!leads.length) return 0;
  const contactIds = [...new Set(leads.map((l) => l.contact_id))];
  const conv = new Map();
  for (let i = 0; i < contactIds.length; i += 300) {
    const part = await supabase.from("conversations").select("contact_id, agent_id, score, last_message_at, hot:hot_leads(active)").in("contact_id", contactIds.slice(i, i + 300)).then(must);
    for (const v of part ?? []) conv.set(`${v.contact_id}|${v.agent_id}`, v);
  }
  const byId = Object.fromEntries((allRows ?? []).map((c) => [c.id, c]));
  const { default: writeXlsxFile } = await import("write-excel-file");
  const v = (l) => conv.get(`${l.contact_id}|${l.agent_id}`);
  await writeXlsxFile(leads, {
    fileName: `blue-prop-campaign-leads-${new Date().toISOString().slice(0, 10)}.xlsx`,
    schema: [
      { column: "Campaign", type: String, width: 28, value: (l) => byId[l.campaign_id]?.name ?? "" },
      { column: "Agent", type: String, width: 20, value: (l) => byId[l.campaign_id]?.agent ?? "" },
      { column: "First name", type: String, width: 16, value: (l) => l.contact?.first_name ?? "" },
      { column: "Surname", type: String, width: 16, value: (l) => l.contact?.last_name ?? "" },
      { column: "Phone", type: String, width: 18, value: (l) => l.contact?.phone_e164 ?? "" },
      { column: "Email", type: String, width: 26, value: (l) => l.contact?.email ?? "" },
      { column: "Suburb", type: String, width: 16, value: (l) => l.contact?.suburb ?? "" },
      { column: "Address", type: String, width: 28, value: (l) => (l.contact ? contactAddress(l.contact) ?? "" : "") },
      { column: "Status", type: String, width: 16, value: (l) => LEAD_STATE[l.state] ?? l.state },
      { column: "AI score", type: Number, value: (l) => v(l)?.score ?? null },
      { column: "Hot lead", type: String, value: (l) => ((Array.isArray(v(l)?.hot) ? v(l).hot[0]?.active : v(l)?.hot?.active) ? "Yes" : "") },
      { column: "Last message", type: Date, format: "yyyy-mm-dd hh:mm", width: 18, value: (l) => (v(l)?.last_message_at ? new Date(v(l).last_message_at) : null) },
      { column: "Added", type: Date, format: "yyyy-mm-dd", width: 12, value: (l) => new Date(l.created_at) },
    ],
  });
  return leads.length;
}

export function DuplicateCampaign({ campaign, onClose }) {
  const { profile, isAdmin } = useAuth();
  const nav = useNavigate();
  const [name, setName] = useState(`Copy of ${campaign.name}`.slice(0, 120));
  const [key, setKey] = useState(isAdmin ? (campaign.number_id ?? "") : "");
  const [agents, setAgents] = useState(isAdmin ? null : []); // sending options for admins
  const [mine, setMine] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isAdmin) { myNumber(profile.id).then(setMine).catch(setError); return; }
    agentsWithNumbers(profile.role === "superadmin")
      .then(({ options }) => {
        setAgents(options);
        // keep the original number if it's still linked; otherwise the agent's current number; otherwise choose
        const same = options.find((o) => o.number_id && o.number_id === campaign.number_id) ?? options.find((o) => o.agent_id === campaign.agent_id);
        setKey(same?.key ?? "");
      })
      .catch(setError);
  }, [isAdmin, campaign.agent_id]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (!name.trim()) throw new Error("Give the copy a name.");
      const o = isAdmin ? agents?.find((x) => x.key === key) : mine ? { agent_id: profile.id, number_id: mine.id } : null;
      if (!o) throw new Error(isAdmin ? "Choose the WhatsApp number it sends from." : "You don’t have a WhatsApp number linked yet.");
      const id = await copyCampaign(campaign, { name: name.trim(), agentId: o.agent_id, numberId: o.number_id });
      nav(`/campaigns/${id}`);
    } catch (err) { setError(err); setBusy(false); }
  }

  return (
    <Modal title="Duplicate campaign" sub="Copies the goal, the three messages and the sending days and hours into a new draft. Leads aren’t copied: upload a fresh list so everyone is checked against Do Not Contact and the Shotgun list." onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="dup-camp" disabled={busy}>{busy ? "Copying…" : "Create copy"}</button></>}>
      <form id="dup-camp" className="stack" onSubmit={submit}>
        <ErrorNote error={error} />
        <Field label="Name of the copy" id="dup-name">
          <input id="dup-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
        </Field>
        {isAdmin && (
          <Field label="Sends from" id="dup-agent" hint="Only this number sends; replies go to its agent.">
            {!agents ? <Spinner /> : agents.length === 0 ? <NoNumberNote isAdmin /> : (
              <select id="dup-agent" className="select" value={key} onChange={(e) => setKey(e.target.value)}>
                <option value="">Choose a WhatsApp number…</option>
                {agents.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            )}
          </Field>
        )}
      </form>
    </Modal>
  );
}
