import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { must, supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { NUMBER_STATUS, ago, contactAddress } from "../lib/format";
import { Badge, Empty, ErrorNote, Field, Icon, ICONS, Modal, Spinner, useToast } from "../components/ui";
import { Avatar } from "../components/Avatar";
import { useAgentFilter } from "../components/AgentFilter";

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
const STEP_NAMES = ["Who it’s for", "Goal", "Audience", "Leads", "Messages", "Timing", "Launch"];
export const goalLabel = (g) => GOALS.find((x) => x[0] === g)?.[1] ?? "—";

// ============================================================================================
// Campaigns overview (redesigned 13 Dec 2026, uxpeak "Design Filters Like a Senior" + "Make Any UI Look Premium"):
// one filter bar for the whole page (who, goal, when, search) with the applied filters shown as chips and a count,
// headline numbers for whatever is filtered, campaigns that need attention pulled to the top, a card per live
// campaign showing its health, who it's for, its goal, how far it is (sent / waiting / replied / failed) and the
// leads it has produced, and a sortable results table for finished campaigns.
// ============================================================================================
const PERIODS = [["", "Any time"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["365", "Last 12 months"]];
const ZERO = { total: 0, waiting: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, stopped: 0, on_step1: 0, on_step2: 0, on_step3: 0, hot: 0, opt_outs: 0 };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const nf = (n) => Number(n ?? 0).toLocaleString("en-ZA");
const dayMs = 86400000;
// the date a campaign is filtered by: when it launched, or (drafts) when it was last changed
const dateOf = (c) => new Date(c.status === "draft" ? c.updated_at : c.launched_at ?? c.created_at ?? c.updated_at);

// One word on how a campaign is doing, the colour for it, and why.
export function healthOf(c) {
  const s = c.s ?? ZERO;
  const live = ["running", "launching", "paused", "blocked"].includes(c.status);
  if (c.status === "draft") return c.launch_error
    ? { k: "bad", label: "Launch didn’t finish", why: c.launch_error, rank: 0 }
    : { k: "draft", label: "Draft", why: `Step ${Math.min(Math.max(c.wizard_step ?? 1, 1), 7)} of 7`, rank: 5 };
  if (c.status === "blocked" || (live && c.launch_error)) return { k: "bad", label: "Needs attention", why: c.launch_error || "Its WhatsApp number can’t send", rank: 0 };
  if (live && !c.is_test && c.number && c.number.status !== "ok") return { k: "bad", label: "Needs attention", why: `Number ending ${c.number.phone_last4 ?? "?"}: ${NUMBER_STATUS[c.number.status]?.[0] ?? c.number.status}`, rank: 0 };
  if (c.status === "launching") return c.launch_stage === "waiting_start"
    ? { k: "start", label: "Starts soon", why: c.schedule?.start_date ? `Starts ${fmtShort(c.schedule.start_date)}` : "Waiting for the next working day", rank: 3 }
    : { k: "start", label: "Setting up", why: "Adding people to lemlist", rank: 3 };
  if (c.status === "paused") return c.is_test
    ? { k: "paused", label: "Test only", why: "Test campaigns never send", rank: 4 }
    : { k: "paused", label: "Paused", why: c.paused_reason === "holiday" ? "Public holiday: carries on the next working day" : "Paused by hand", rank: 2 };
  if (c.status === "running") {
    const tried = s.sent + s.failed;
    if (s.failed >= 3 && pct(s.failed, tried) >= 10) return { k: "risk", label: "At risk", why: `${nf(s.failed)} messages failed (${pct(s.failed, tried)}%)`, rank: 1 };
    if (s.sent >= 20 && s.replied === 0 && c.launched_at && Date.now() - new Date(c.launched_at) > 3 * dayMs) return { k: "risk", label: "Quiet", why: "No replies yet after 3 days: check the first message", rank: 1 };
    return { k: "ok", label: "Healthy", why: s.replied ? `${pct(s.replied, s.sent)}% have replied` : s.sent ? "Sending normally" : "Waiting for the sending window", rank: 3 };
  }
  return { k: "done", label: c.status === "stopped" ? "Stopped" : "Finished", why: s.sent ? `${pct(s.replied, s.sent)}% replied · ${nf(s.hot)} hot` : "Nothing was sent", rank: 6 };
}
const fmtShort = (iso) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short" }) : "");

// Where it's up to, in words: "Message 2 of 3 going out · day 4".
function stageText(c) {
  const s = c.s ?? ZERO;
  const day = c.launched_at ? Math.max(1, Math.floor((Date.now() - new Date(c.launched_at)) / dayMs) + 1) : null;
  if (!s.sent && c.status === "launching") return c.launch_stage === "waiting_start" ? `Not started · starts ${c.schedule?.start_date ? fmtShort(c.schedule.start_date) : "soon"}` : "Getting ready to send";
  if (!s.sent && c.status === "paused") return c.is_test ? "Test: never sends" : "Paused before sending";
  const msg = s.waiting > 0 && s.sent ? "Message 1 going out" : s.on_step3 > 0 ? "Message 3 sent" : s.on_step2 > 0 ? "Message 2 sent" : s.sent > 0 ? "Message 1 sent" : "Nothing sent yet";
  return [msg, day && s.sent && c.status !== "ended" && c.status !== "stopped" ? `day ${day}` : null].filter(Boolean).join(" · ");
}

export default function Campaigns() {
  const { profile, isAdmin } = useAuth();
  const [rows, setRows] = useState(null);
  const [agents, setAgents] = useState([]);
  const [branches, setBranches] = useState([]);
  const [error, setError] = useState(null);
  const [params, setParams] = useSearchParams();
  const [dup, setDup] = useState(null);
  const [sel, setSel] = useState(() => new Set());
  const [busy, setBusy] = useState("");
  const toast = useToast();
  const nav = useNavigate();
  const [sessionAgent] = useAgentFilter();
  const canCreate = isAdmin || profile.role === "agent";
  const seeAgents = profile.role !== "agent";

  const load = async () => {
    try {
      const [camps, stats, people, nums, brs] = await Promise.all([
        supabase.from("campaigns").select("id, name, goal, status, wizard_step, agent_id, number_id, branch_id, created_at, updated_at, launched_at, brief, schedule, is_demo, is_test, launch_stage, launch_error, paused_reason").order("updated_at", { ascending: false }).then(must),
        supabase.rpc("campaign_stats").then(must),
        supabase.from("profiles").select("id, full_name, avatar_url, role").then(must),
        supabase.rpc("list_whatsapp_numbers").then((r) => r.data ?? []),
        supabase.from("branches").select("id, name").order("name").then((r) => r.data ?? []),
      ]);
      setBranches(brs);
      const st = Object.fromEntries((stats ?? []).map((x) => [x.campaign_id, x]));
      const byId = Object.fromEntries((people ?? []).map((p) => [p.id, p]));
      const numById = Object.fromEntries(nums.map((n) => [n.id, n]));
      const list = (camps ?? []).map((c) => {
        const number = c.number_id ? numById[c.number_id] : nums.find((n) => n.agent_id === c.agent_id && n.status !== "removed");
        const row = { ...c, s: st[c.id] ?? ZERO, person: byId[c.agent_id], agent: byId[c.agent_id]?.full_name ?? "—", number };
        return { ...row, health: healthOf(row) };
      });
      setRows(list);
      setAgents([...new Map(list.map((c) => [c.agent_id, c.person ?? { id: c.agent_id, full_name: c.agent }])).values()].sort((a, b) => (a.full_name ?? "").localeCompare(b.full_name ?? "")));
    } catch (e) { setError(e); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- filters live in the address, so a filtered view can be bookmarked or shared ----
  const list = (k) => (params.get(k) ? params.get(k).split(",").filter(Boolean) : []);
  const fAgents = params.has("agents") ? list("agents") : sessionAgent && seeAgents ? [sessionAgent] : [];
  const fGoals = list("goals");
  const fBranches = list("branches");
  const fPeriod = params.get("period") ?? "";
  const q = params.get("q") ?? "";
  const setParam = (k, v) => {
    const next = new URLSearchParams(params);
    if (Array.isArray(v) ? v.length : v) next.set(k, Array.isArray(v) ? v.join(",") : v); else if (k === "agents") next.set(k, ""); else next.delete(k);
    setSel(new Set()); setParams(next, { replace: true });
  };
  const clearAll = () => { const next = new URLSearchParams(); if (params.get("view")) next.set("view", params.get("view")); next.set("agents", ""); setParams(next, { replace: true }); };

  const inPeriod = (c, days, offset = 0) => {
    if (!days) return true;
    const t = dateOf(c).getTime(), end = Date.now() - offset * days * dayMs;
    return t <= end && t > end - days * dayMs;
  };
  const needle = q.trim().toLowerCase();
  const filtered = useMemo(() => (rows ?? []).filter((c) =>
    (!fAgents.length || fAgents.includes(c.agent_id)) && (!fGoals.length || fGoals.includes(c.goal)) && (!fBranches.length || fBranches.includes(c.branch_id)) && inPeriod(c, Number(fPeriod)) &&
    (!needle || `${c.name} ${c.agent} ${goalLabel(c.goal)}`.toLowerCase().includes(needle))), [rows, fAgents.join(), fGoals.join(), fBranches.join(), fPeriod, needle]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => { const g = { live: [], draft: [], finished: [] }; for (const r of filtered) g[viewOf(r.status)].push(r); return g; }, [filtered]);
  const view = VIEWS.some((v) => v[0] === params.get("view")) ? params.get("view") : rows && groups.live.length === 0 && groups.draft.length > 0 ? "draft" : "live";
  const setView = (v) => { const next = new URLSearchParams(params); next.set("view", v); setSel(new Set()); setParams(next, { replace: true }); };
  const [sort, setSort] = useState("attention");
  const shown = useMemo(() => {
    const g = [...groups[view]];
    if (view === "live") g.sort(sort === "hot" ? (a, b) => b.s.hot - a.s.hot : sort === "new" ? (a, b) => dateOf(b) - dateOf(a) : (a, b) => a.health.rank - b.health.rank || dateOf(b) - dateOf(a));
    return g;
  }, [groups, view, sort]);

  // ---- headline numbers for what's filtered (all views except drafts) ----
  const sent = filtered.filter((c) => c.status !== "draft");
  const sum = (arr, k) => arr.reduce((a, c) => a + (c.s?.[k] ?? 0), 0);
  const prev = fPeriod ? (rows ?? []).filter((c) => c.status !== "draft" && (!fAgents.length || fAgents.includes(c.agent_id)) && (!fGoals.length || fGoals.includes(c.goal)) && (!fBranches.length || fBranches.includes(c.branch_id)) && inPeriod(c, Number(fPeriod), 1)) : null;
  const attention = filtered.filter((c) => c.health.k === "bad" || c.health.k === "risk");
  const k = {
    live: groups.live.length, attention: attention.length,
    sent: sum(sent, "sent"), total: sum(sent, "total"), waiting: sum(sent, "waiting"), replied: sum(sent, "replied"), hot: sum(sent, "hot"),
  };
  const delta = (key) => (prev ? sum(filtered.filter((c) => c.status !== "draft"), key) - sum(prev, key) : null);
  const periodName = PERIODS.find((p) => p[0] === fPeriod)?.[1]?.replace("Last ", "previous ") ?? "";

  // ---- ticked campaigns ----
  const picked = shown.filter((c) => sel.has(c.id));
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = shown.length > 0 && shown.every((c) => sel.has(c.id));
  const toggleAll = () => setSel(allOn ? new Set() : new Set(shown.map((c) => c.id)));
  const canDupAll = picked.length > 0 && picked.every((c) => canDuplicate(c, profile, isAdmin));
  const canDeleteAll = picked.length > 0 && picked.every((c) => c.status === "draft" && canDuplicate(c, profile, isAdmin));
  async function duplicateMany() {
    if (picked.length === 1) return setDup(picked[0]);
    if (!window.confirm(`Make a draft copy of each of the ${picked.length} campaigns? Leads aren’t copied.`)) return;
    setBusy("dup");
    try {
      for (const c of picked) await copyCampaign(c, { name: `Copy of ${c.name}`.slice(0, 120), agentId: c.agent_id, numberId: c.number_id });
      toast(`${picked.length} draft copies made. They’re in Drafts.`); setSel(new Set()); await load(); setView("draft");
    } catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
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
    try { const n = await exportCampaignLeads(picked, rows); toast(n ? `Exported ${nf(n)} lead${n === 1 ? "" : "s"}.` : "Those campaigns have no leads yet.", n ? undefined : "warn"); }
    catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
  }

  const goalCount = (g) => (rows ?? []).filter((c) => c.goal === g).length;
  const agentCount = (id) => (rows ?? []).filter((c) => c.agent_id === id).length;
  const applied = [
    ...fAgents.map((id) => ({ key: `a${id}`, label: agents.find((a) => a.id === id)?.full_name ?? "Agent", off: () => setParam("agents", fAgents.filter((x) => x !== id)) })),
    ...fBranches.map((b) => ({ key: `b${b}`, label: branches.find((x) => x.id === b)?.name ?? "Branch", off: () => setParam("branches", fBranches.filter((x) => x !== b)) })),
    ...fGoals.map((g) => ({ key: `g${g}`, label: goalLabel(g), off: () => setParam("goals", fGoals.filter((x) => x !== g)) })),
    ...(fPeriod ? [{ key: "p", label: `Launched: ${PERIODS.find((p) => p[0] === fPeriod)?.[1]}`, off: () => setParam("period", "") }] : []),
    ...(q ? [{ key: "q", label: `“${q}”`, off: () => setParam("q", "") }] : []),
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">{isAdmin ? "All branches" : profile.role === "owner" ? "Your branches" : "Your campaigns"}</p>
          <h1>Campaigns</h1>
          <p className="muted">How every campaign is doing at a glance: who it’s for, what it’s for, how far it is and the leads it has brought in.</p>
        </div>
        {canCreate && <button className="btn btn-primary" onClick={() => nav("/campaigns/new")}><Icon d={ICONS.plus} />New campaign</button>}
      </div>

      {/* one filter bar for the whole page */}
      <div className="cv-filters" role="search">
        <label className="cv-search">
          <svg viewBox="0 0 24 24" className="ic" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
          <input type="search" placeholder="Search campaigns" value={q} onChange={(e) => setParam("q", e.target.value)} aria-label="Search campaigns" />
        </label>
        {seeAgents && agents.length > 1 && (
          <Pop label="Agent" count={fAgents.length} summary={fAgents.length === 1 ? agents.find((a) => a.id === fAgents[0])?.full_name : null}>
            {agents.map((a) => (
              <PopItem key={a.id} on={fAgents.includes(a.id)} onClick={() => setParam("agents", fAgents.includes(a.id) ? fAgents.filter((x) => x !== a.id) : [...fAgents, a.id])} n={agentCount(a.id)}>
                <Avatar person={a} size={26} />{a.full_name}
              </PopItem>
            ))}
          </Pop>
        )}
        {seeAgents && branches.length > 1 && (
          <Pop label="Branch" count={fBranches.length} summary={fBranches.length === 1 ? branches.find((b) => b.id === fBranches[0])?.name : null}>
            {branches.map((b) => (
              <PopItem key={b.id} on={fBranches.includes(b.id)} onClick={() => setParam("branches", fBranches.includes(b.id) ? fBranches.filter((x) => x !== b.id) : [...fBranches, b.id])} n={(rows ?? []).filter((c) => c.branch_id === b.id).length}>{b.name}</PopItem>
            ))}
          </Pop>
        )}
        <Pop label="Goal" count={fGoals.length} summary={fGoals.length === 1 ? goalLabel(fGoals[0]) : null}>
          {GOALS.map(([g, l]) => (
            <PopItem key={g} on={fGoals.includes(g)} onClick={() => setParam("goals", fGoals.includes(g) ? fGoals.filter((x) => x !== g) : [...fGoals, g])} n={goalCount(g)}>
              <span className="cv-gi" aria-hidden="true">{GOAL_ICON[g]}</span>{l}
            </PopItem>
          ))}
        </Pop>
        <Pop label="Launched" count={fPeriod ? 1 : 0} summary={fPeriod ? PERIODS.find((p) => p[0] === fPeriod)?.[1] : null} single>
          {PERIODS.map(([v, l]) => <PopItem key={v || "all"} radio on={fPeriod === v} onClick={(e) => { setParam("period", v); e.currentTarget.closest("details").open = false; }}>{l}</PopItem>)}
        </Pop>
      </div>
      {applied.length > 0 && (
        <div className="cv-applied" aria-label="Filters on">
          {applied.map((a) => <button key={a.key} type="button" className="cv-chip" onClick={a.off} aria-label={`Remove filter ${a.label}`}>{a.label}<span aria-hidden="true">×</span></button>)}
          <button type="button" className="link-btn small" onClick={clearAll}>Clear all</button>
          <span className="small muted">Showing {nf(filtered.length)} of {nf(rows?.length ?? 0)} campaigns</span>
        </div>
      )}

      <ErrorNote error={error} />
      {!rows && !error ? <Spinner /> : rows && (
        <>
          {/* headline numbers */}
          <div className="cv-kpis">
            <Kpi label="Live campaigns" value={nf(k.live)} sub={k.attention ? <span className="cv-bad">{k.attention} need{k.attention === 1 ? "s" : ""} attention</span> : <span className="cv-ok">All healthy</span>} />
            <Kpi label="People messaged" value={nf(k.sent)} sub={k.total ? `${pct(k.sent, k.total)}% of ${nf(k.total)} people` : "No one yet"} bar={pct(k.sent, k.total)} />
            <Kpi label="Waiting to send" value={nf(k.waiting)} sub={k.waiting ? "Go out in the next sending windows" : "Nothing waiting"} />
            <Kpi label="Replies" value={nf(k.replied)} sub={`${pct(k.replied, k.sent)}% reply rate`} delta={delta("replied")} period={periodName} />
            <Kpi label="Hot leads" value={nf(k.hot)} accent sub={k.sent ? `${pct(k.hot, k.sent)}% of people messaged` : "From replies scored hot"} delta={delta("hot")} period={periodName} />
          </div>

          {attention.length > 0 && view !== "draft" && (
            <div className="cv-attn" role="status">
              <span className="cv-attn-ic" aria-hidden="true">!</span>
              <div>
                <b>{attention.length === 1 ? "1 campaign needs a look" : `${attention.length} campaigns need a look`}</b>
                <ul>{attention.slice(0, 3).map((c) => <li key={c.id}><Link to={`/campaigns/${c.id}`}>{c.name}</Link> <span className="muted">· {c.agent} · {c.health.why}</span></li>)}</ul>
              </div>
            </div>
          )}

          <div className="cv-bar">
            <div className="tabs camp-views" role="tablist" aria-label="Campaign views">
              {VIEWS.map(([key, l]) => <button key={key} role="tab" aria-selected={view === key} className={`tab ${view === key ? "active" : ""}`} onClick={() => setView(key)}>{l} <span className="tab-n">{groups[key].length}</span></button>)}
            </div>
            {view === "live" && shown.length > 1 && (
              <label className="cv-sort small">Sort
                <select className="select" value={sort} onChange={(e) => setSort(e.target.value)}>
                  <option value="attention">Needs attention first</option><option value="hot">Most hot leads</option><option value="new">Newest first</option>
                </select>
              </label>
            )}
          </div>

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

          {shown.length === 0 ? (
            <div className="card"><Empty title={applied.length ? "No campaigns match these filters" : EMPTY[view][0]}
              action={applied.length ? <button className="btn" onClick={clearAll}>Clear filters</button> : canCreate && view !== "finished" ? <button className="btn btn-primary" onClick={() => nav("/campaigns/new")}>Start a campaign</button> : null}>
              {applied.length ? "Try removing a filter above." : EMPTY[view][1]}
            </Empty></div>
          ) : view === "live" ? (
            <div className="cv-list">
              <label className="row small muted cv-all"><input type="checkbox" className="pick" checked={allOn} onChange={toggleAll} /> Select all</label>
              {shown.map((c) => <LiveCard key={c.id} c={c} picked={sel.has(c.id)} onPick={() => toggle(c.id)} showAgent={seeAgents} />)}
            </div>
          ) : view === "draft" ? (
            <div className="draft-list">
              <label className="row small muted" style={{ gap: 8, paddingLeft: 4 }}><input type="checkbox" className="pick" checked={allOn} onChange={toggleAll} /> Select all drafts</label>
              {shown.map((c) => {
                const step = Math.min(Math.max(c.wizard_step ?? 1, 1), 7);
                return (
                  <div key={c.id} className={`draft-card ${sel.has(c.id) ? "is-picked" : ""}`}>
                    <input type="checkbox" className="pick" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.name}`} />
                    <Avatar person={c.person ?? { full_name: c.agent }} size={36} />
                    <div className="draft-main">
                      <Link to={`/campaigns/${c.id}`} className="cell-title">{c.name}</Link>
                      <div className="cell-sub">{GOAL_ICON[c.goal]} {goalLabel(c.goal)}{seeAgents ? ` · ${c.agent}` : ""} · {nf(c.s.total)} {c.s.total === 1 ? "person" : "people"}</div>
                      <div className="draft-progress" aria-label={`Step ${step} of 7: ${STEP_NAMES[step - 1]}`}>{STEP_NAMES.map((nm, i) => <span key={nm} className={i < step ? "on" : ""} title={nm} />)}</div>
                      <div className="small muted">Step {step} of 7 · {STEP_NAMES[step - 1]} · saved {ago(c.updated_at)}</div>
                    </div>
                    <Link to={`/campaigns/${c.id}`} className="btn btn-primary btn-sm">Continue</Link>
                  </div>
                );
              })}
            </div>
          ) : (
            <Results rows={shown} sel={sel} toggle={toggle} allOn={allOn} toggleAll={toggleAll} showAgent={seeAgents} />
          )}
        </>
      )}
      {dup && <DuplicateCampaign campaign={dup} onClose={() => setDup(null)} />}
    </>
  );
}

// A dropdown in the filter bar. Shows the choice in its label when one is picked, or a count when several are.
function Pop({ label, count, summary, single, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => { if (ref.current?.open && !ref.current.contains(e.target)) ref.current.open = false; };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  return (
    <details className={`cv-pop ${count ? "on" : ""}`} ref={ref}>
      <summary>{summary ? <><span className="muted">{label}:</span> {summary}</> : label}{count > 1 && <span className="cv-n">{count}</span>}<span className="cv-caret" aria-hidden="true">▾</span></summary>
      <div className="cv-menu" role={single ? "radiogroup" : "group"} aria-label={label}>{children}</div>
    </details>
  );
}
function PopItem({ on, onClick, n, radio, children }) {
  return (
    <button type="button" role={radio ? "radio" : "checkbox"} aria-checked={on} className={`cv-item ${on ? "on" : ""}`} onClick={onClick}>
      <span className={`cv-box ${radio ? "r" : ""}`} aria-hidden="true">{on ? (radio ? "" : "✓") : ""}</span>
      <span className="cv-il">{children}</span>
      {n != null && <span className="cv-in">{n}</span>}
    </button>
  );
}
function Kpi({ label, value, sub, delta, period, bar, accent }) {
  return (
    <div className={`cv-kpi ${accent ? "accent" : ""}`}>
      <span className="cv-kl">{label}</span>
      <span className="cv-kv">{value}{delta != null && delta !== 0 && <span className={`cv-d ${delta > 0 ? "up" : "down"}`} title={`Compared with the ${period}`}>{delta > 0 ? "▲" : "▼"} {nf(Math.abs(delta))}</span>}</span>
      {bar != null && <span className="cv-kbar"><span style={{ width: `${bar}%` }} /></span>}
      <span className="cv-ks">{sub}{delta != null && delta !== 0 ? <span className="muted"> · vs {period}</span> : null}</span>
    </div>
  );
}

// One live campaign: health, name and goal, who it's for, how far it is, and what it has produced.
function LiveCard({ c, picked, onPick, showAgent }) {
  const s = c.s; const h = c.health;
  const base = Math.max(s.total, 1);
  const seg = [["replied", s.replied, "Replied"], ["sent", s.sent - s.replied, "Sent, no reply yet"], ["failed", s.failed, "Failed"], ["waiting", s.waiting, "Waiting to send"], ["stopped", s.stopped, "Stopped"]];
  return (
    <article className={`cv-card h-${h.k} ${picked ? "is-picked" : ""}`}>
      <input type="checkbox" className="pick" checked={picked} onChange={onPick} aria-label={`Select ${c.name}`} />
      <div className="cv-who">
        <span className={`cv-health h-${h.k}`}><span className="cv-dot" aria-hidden="true" />{h.label}</span>
        <Link to={`/campaigns/${c.id}`} className="cv-name">{c.name}</Link>
        <div className="cv-meta">
          <span className="cv-goal">{GOAL_ICON[c.goal]} {goalLabel(c.goal)}</span>
          {showAgent && <span className="fz-inline-person"><Avatar person={c.person ?? { full_name: c.agent }} size={22} />{c.agent}</span>}
          {c.is_demo && <Badge>Demo</Badge>}{c.is_test && <Badge tone="warn">Test</Badge>}
        </div>
        <div className="cv-why">{h.why}</div>
      </div>
      <div className="cv-prog">
        <div className="cv-pl"><b>{stageText(c)}</b><span className="muted">{pct(s.sent, s.total)}% messaged</span></div>
        <div className="cv-stack" role="img" aria-label={seg.filter((x) => x[1] > 0).map((x) => `${x[1]} ${x[2].toLowerCase()}`).join(", ") || "No people yet"}>
          {seg.map(([k, v, l]) => v > 0 && <span key={k} className={`s-${k}`} style={{ width: `${(v / base) * 100}%` }} title={`${l}: ${nf(v)}`} />)}
        </div>
        <div className="cv-legend">
          <span><i className="s-sent" />{nf(s.sent)} sent</span>
          <span><i className="s-waiting" />{nf(s.waiting)} not sent yet</span>
          {s.failed > 0 && <span><i className="s-failed" />{nf(s.failed)} failed</span>}
          <span className="muted">of {nf(s.total)}</span>
        </div>
      </div>
      <div className="cv-out">
        <div><b>{nf(s.replied)}</b><span>Replies</span><small>{pct(s.replied, s.sent)}%</small></div>
        <div className="hot"><b>{nf(s.hot)}</b><span>Hot leads</span><small>{s.sent ? `${pct(s.hot, s.sent)}%` : "—"}</small></div>
      </div>
      <Link to={`/campaigns/${c.id}`} className="cv-go" aria-label={`Open ${c.name}`}>›</Link>
    </article>
  );
}

// Finished campaigns: what each one achieved, sortable, best result marked.
function Results({ rows, sel, toggle, allOn, toggleAll, showAgent }) {
  const [sort, setSort] = useState(["hot", -1]);
  const val = { name: (c) => c.name.toLowerCase(), agent: (c) => c.agent, when: (c) => dateOf(c).getTime(), people: (c) => c.s.sent, reply: (c) => (c.s.sent ? c.s.replied / c.s.sent : -1), hot: (c) => c.s.hot, hotrate: (c) => (c.s.sent ? c.s.hot / c.s.sent : -1) };
  const list = [...rows].sort((a, b) => { const x = val[sort[0]](a), y = val[sort[0]](b); return (x > y ? 1 : x < y ? -1 : 0) * sort[1]; });
  const best = [...rows].filter((c) => c.s.sent >= 5 && c.s.hot > 0).sort((a, b) => b.s.hot / b.s.sent - a.s.hot / a.s.sent)[0];
  const tot = rows.reduce((a, c) => ({ sent: a.sent + c.s.sent, replied: a.replied + c.s.replied, hot: a.hot + c.s.hot }), { sent: 0, replied: 0, hot: 0 });
  const Th = ({ k, children, num }) => (
    <th className={num ? "num" : ""} aria-sort={sort[0] === k ? (sort[1] > 0 ? "ascending" : "descending") : "none"}>
      <button type="button" className="cv-th" onClick={() => setSort([k, sort[0] === k ? -sort[1] : -1])}>{children}<span aria-hidden="true">{sort[0] === k ? (sort[1] > 0 ? "▲" : "▼") : "↕"}</span></button>
    </th>
  );
  return (
    <>
      {best && <div className="cv-best">🏆 <span><b>Best result:</b> <Link to={`/campaigns/${best.id}`}>{best.name}</Link> turned {pct(best.s.hot, best.s.sent)}% of the people it messaged into hot leads ({nf(best.s.hot)} of {nf(best.s.sent)}). Duplicate it to reuse its messages.</span></div>}
      <div className="table-wrap">
        <table className="cv-table">
          <thead><tr>
            <th className="pick-col"><input type="checkbox" className="pick" checked={allOn} onChange={toggleAll} aria-label="Select all" /></th>
            <Th k="name">Campaign</Th>{showAgent && <Th k="agent">Agent</Th>}<Th k="when">Launched</Th><Th k="people" num>Messaged</Th><Th k="reply">Reply rate</Th><Th k="hot" num>Hot leads</Th><Th k="hotrate" num>Hot rate</Th>
          </tr></thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id} className={sel.has(c.id) ? "is-picked" : ""}>
                <td className="pick-col"><input type="checkbox" className="pick" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.name}`} /></td>
                <td><Link to={`/campaigns/${c.id}`} className="cell-title">{c.name}</Link><div className="cell-sub">{GOAL_ICON[c.goal]} {goalLabel(c.goal)} · {c.status === "stopped" ? "Stopped" : "Finished"}{c.is_demo ? " · Demo" : ""}</div></td>
                {showAgent && <td><span className="fz-inline-person"><Avatar person={c.person ?? { full_name: c.agent }} size={24} />{c.agent}</span></td>}
                <td className="small">{c.launched_at ? fmtShort(c.launched_at) : "—"}</td>
                <td className="num">{nf(c.s.sent)}</td>
                <td><span className="cv-rate"><span className="cv-ratebar"><span style={{ width: `${pct(c.s.replied, c.s.sent)}%` }} /></span>{c.s.sent ? `${pct(c.s.replied, c.s.sent)}%` : "—"}</span></td>
                <td className="num"><b>{nf(c.s.hot)}</b></td>
                <td className="num">{c.s.sent ? `${pct(c.s.hot, c.s.sent)}%` : "—"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td /><td colSpan={showAgent ? 3 : 2} className="small muted">Total for {rows.length} campaign{rows.length === 1 ? "" : "s"}</td><td className="num">{nf(tot.sent)}</td><td className="small">{pct(tot.replied, tot.sent)}% replied</td><td className="num"><b>{nf(tot.hot)}</b></td><td className="num">{pct(tot.hot, tot.sent)}%</td></tr></tfoot>
        </table>
      </div>
    </>
  );
}

// Only agents with a WhatsApp number linked on lemlist integration can have campaigns: the number is what it sends from.
// The sending number is chosen per campaign, and only that number sends. Each option is a WhatsApp number linked to
// an agent (the agent gets the replies). While "Test without WhatsApp" is on (Super Admins), agents without a number
// are offered too, marked test only.
export async function agentsWithNumbers(isSuperAdmin) {
  const [a, nums, st, br] = await Promise.all([
    supabase.from("profiles").select("id, full_name, branch_id, avatar_url").eq("role", "agent").eq("status", "active").order("full_name").then(must),
    supabase.rpc("list_whatsapp_numbers").then(must),
    supabase.from("settings").select("test_without_whatsapp").eq("id", 1).single().then(must),
    supabase.from("branches").select("id, name").then((r) => r.data ?? []),
  ]);
  const branch = Object.fromEntries(br.map((b) => [b.id, b.name]));
  const live = (nums ?? []).filter((n) => n.agent_id && n.status !== "removed");
  const agentsById = Object.fromEntries((a ?? []).map((x) => [x.id, x]));
  const test = !!st?.test_without_whatsapp && isSuperAdmin;
  const options = live.filter((n) => agentsById[n.agent_id]).map((n) => ({
    key: n.id, number_id: n.id, agent_id: n.agent_id, agent: agentsById[n.agent_id].full_name, person: agentsById[n.agent_id], branch: branch[agentsById[n.agent_id].branch_id], last4: n.phone_last4, status: n.status,
    label: `${n.phone_last4 ? `Number ending ${n.phone_last4}` : n.profile_label || n.id} · ${agentsById[n.agent_id].full_name}${n.status === "ok" ? "" : ` (${NUMBER_STATUS[n.status]?.[0] ?? n.status})`}`,
  })).sort((x, y) => x.label.localeCompare(y.label));
  const without = (a ?? []).filter((x) => !live.some((n) => n.agent_id === x.id));
  if (test) options.push(...without.map((x) => ({ key: `agent:${x.id}`, number_id: null, agent_id: x.id, agent: x.full_name, person: x, branch: branch[x.branch_id], label: `${x.full_name} · no number (test only)` })));
  return { options, without, test };
}
export async function myNumber(id) {
  const nums = await supabase.rpc("list_whatsapp_numbers").then(must);
  return (nums ?? []).find((n) => n.agent_id === id && n.status !== "removed") ?? null;
}
export function NoNumberNote({ isAdmin, without, self }) {
  return (
    <div className="note note-warn">
      {self
        ? <>You don’t have a WhatsApp number linked yet, so you can’t start a campaign. Ask an admin to link your number on lemlist integration.</>
        : <>No agent has a WhatsApp number linked yet. {isAdmin ? <>Link one on <Link to="/lemlist">lemlist integration</Link> first.</> : "Ask an admin to link one."}</>}
      {!self && without?.length > 0 && <div className="small" style={{ marginTop: 4 }}>Without a number: {without.map((x) => x.full_name).join(", ")}.</div>}
    </div>
  );
}

// New campaign opens the full-screen guided setup at /campaigns/new (CampaignWizard.jsx).
export const GOAL_ICON = { valuation: "🏡", listings: "📍", buyers: "🤝", rental: "🔑", other: "✎" };
const monthName = () => new Date().toLocaleDateString("en-ZA", { month: "long", timeZone: "Africa/Johannesburg" });
export const suggestName = (goal) => `${GOALS.find((g) => g[0] === goal)?.[1] ?? "Campaign"} – ${monthName()}`;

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
    wizard_step: 4, is_demo: !!campaign.is_demo, // goal, audience and messages come with the copy: next is a fresh list // demo copies are cleared with the demo data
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
