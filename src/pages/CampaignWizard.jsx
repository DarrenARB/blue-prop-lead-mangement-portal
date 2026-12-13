import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { callFn, must, supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { ADDRESS_FALLBACK, NUMBER_STATUS, contactAddress, fmtDateTime, fmtPhone } from "../lib/format";
import { downloadCsv, guessField, parseCsv, readFile } from "../lib/csv";
import { Badge, ErrorNote, Field, Icon, ICONS, Spinner, useToast } from "../components/ui";
import { CAMPAIGN_STATUS, DuplicateCampaign, GOALS, canDuplicate, goalLabel, viewOf } from "./Campaigns";

const STEPS = ["Basics", "Leads", "Messages", "Schedule", "Review"];

// Saves a draft step automatically shortly after you stop typing, and straight away if you leave the step or the page,
// so nothing is lost when a campaign is finished later.
function useAutosave(value, saveFn, enabled, delay = 800) {
  const [state, setState] = useState("idle"); // idle | pending | saving | saved | error
  const [savedAt, setSavedAt] = useState(null);
  const latest = useRef({ value, saveFn, dirty: false });
  latest.current.value = value; latest.current.saveFn = saveFn;
  const first = useRef(true);
  const flush = useCallback(async (force) => {
    if (!latest.current.dirty && !force) return true;
    latest.current.dirty = false;
    setState("saving");
    const ok = await latest.current.saveFn(latest.current.value);
    if (ok === "invalid") { latest.current.dirty = true; setState("invalid"); return false; }
    setState(ok === false ? "error" : "saved");
    if (ok !== false) setSavedAt(new Date());
    return ok !== false;
  }, []);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!enabled) return;
    latest.current.dirty = true; setState("pending");
    const t = setTimeout(flush, delay);
    return () => clearTimeout(t);
  }, [JSON.stringify(value), enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onLeave = () => { if (latest.current.dirty) latest.current.saveFn(latest.current.value); };
    window.addEventListener("beforeunload", onLeave);
    return () => { window.removeEventListener("beforeunload", onLeave); flush(); }; // leaving the step saves too
  }, [flush]);
  return { state, savedAt, saveNow: () => flush(true) };
}

// Steps whose changes are already stored the moment they happen (leads, review):
// the button just confirms the draft is safe.
function useStoredDraft() {
  const [savedAt, setSavedAt] = useState(null);
  return { state: savedAt ? "saved" : "idle", savedAt, saveNow: async () => { setSavedAt(new Date()); return true; } };
}

// "✓ Saved 09:42" with a small Save button, for the bottom action bar.
function SaveDraft({ auto }) {
  const toast = useToast();
  const { state, savedAt, saveNow } = auto;
  const time = savedAt ? savedAt.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" }) : null;
  const text = state === "pending" ? "Unsaved changes…" : state === "saving" ? "Saving…" : state === "error" ? "Couldn’t save. Check your connection."
    : state === "invalid" ? "Not saved: fix the problem above" : time ? `✓ Saved ${time}` : "✓ Saved as you go";
  async function click() { if (await saveNow()) toast("Draft saved. You can finish it later from Campaigns → Drafts."); }
  return (
    <span className="wf-save">
      <span className={`small ${state === "error" || state === "invalid" ? "wf-bad" : "muted"}`} role="status">{text}</span>
      <button type="button" className="btn btn-sm wf-savebtn" onClick={click} disabled={state === "saving"} title="Save the draft now"><Icon d={ICONS.save} /><span>Save</span></button>
    </span>
  );
}
const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]];
const TONES = [["friendly", "Friendly"], ["professional", "Professional"], ["casual", "Casual"]];
const LIMITS = { 1: 320, 2: 260, 3: 260 };
// Insert buttons above each message. {{address}} picks "unit 12 in Red Complex" or "14 Oak Street" automatically;
// the single fields are there for anyone who wants to word it themselves.
const PLACEHOLDERS = [
  ["{{firstName}}", "First name"], ["{{lastName}}", "Surname"], ["{{suburb}}", "Suburb"], ["{{address}}", "Full address"],
  ["{{unit}}", "Unit"], ["{{complex}}", "Complex"], ["{{streetNumber}}", "Street number"], ["{{street}}", "Street"],
];
const REJECT_LABEL = {
  invalid_number: "Not a valid mobile number", duplicate: "Repeated in the file", dnc: "On Do Not Contact",
  shotgun: "Already a lead of another agent in Blue PROP", already_in_campaign: "Already in this campaign",
};
const FIELD_OPTIONS = [["", "Don’t use"], ["phone", "Mobile number"], ["first_name", "First name"], ["last_name", "Surname"], ["full_name", "Full name"], ["suburb", "Suburb"], ["email", "Email"], ["unit", "Unit number"], ["complex", "Complex / estate"], ["street_number", "Street number"], ["street", "Street"]];

export default function CampaignWizard() {
  const { id } = useParams();
  return <Wizard key={id} id={id} />; // a fresh wizard per campaign (e.g. after duplicating)
}

function Wizard({ id }) {
  const { profile, isAdmin } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [c, setC] = useState(null);
  const [msgs, setMsgs] = useState(null);
  const [ctx, setCtx] = useState(null); // agent, number, settings, leads count, sample, last upload
  const [error, setError] = useState(null);
  const [step, setStep] = useState(1);
  const started = useRef(false);
  const [dup, setDup] = useState(false);
  const [launched, setLaunched] = useState(null);

  const load = useCallback(async () => {
    try {
      const camp = await supabase.from("campaigns").select("*").eq("id", id).maybeSingle().then(must);
      if (!camp) throw new Error("That campaign doesn’t exist or you can’t see it.");
      const [m, settings, agent, nums, leadCount, sample, upload] = await Promise.all([
        supabase.from("campaign_messages").select("*").eq("campaign_id", id).order("position").then(must),
        supabase.from("settings").select("window_days, window_start, window_end, timezone, skip_public_holidays").eq("id", 1).single().then(must),
        supabase.from("profiles").select("id, full_name").eq("id", camp.agent_id).maybeSingle().then(must),
        supabase.rpc("list_whatsapp_numbers").then(must),
        supabase.from("leads").select("id", { count: "exact", head: true }).eq("campaign_id", id).then((r) => { if (r.error) throw r.error; return r.count ?? 0; }),
        supabase.from("leads").select("contact:contacts(first_name, last_name, suburb, unit, complex, street_number, street)").eq("campaign_id", id).limit(200).then(must),
        supabase.from("uploads").select("*").eq("campaign_id", id).order("created_at", { ascending: false }).limit(1).then(must),
      ]);
      const byPos = Object.fromEntries((m ?? []).map((x) => [x.position, x]));
      setMsgs([1, 2, 3].map((p) => ({ position: p, body: byPos[p]?.body ?? "", delay_days: byPos[p]?.delay_days ?? (p === 1 ? 0 : p === 2 ? 2 : 4) })));
      setCtx({
        settings, agent,
        // the campaign's own chosen number; older drafts without one fall back to the agent's number
        number: (camp.number_id ? (nums ?? []).find((n) => n.id === camp.number_id) : (nums ?? []).find((n) => n.agent_id === camp.agent_id && n.status !== "removed")) ?? null,
        leads: leadCount, upload: upload?.[0] ?? null,
        // preview someone with an address if there is one, and count who has one
        sample: (sample ?? []).map((l) => l.contact).find((c) => c && contactAddress(c)) ?? sample?.[0]?.contact ?? null,
        withAddress: (sample ?? []).filter((l) => contactAddress(l.contact)).length, checked: (sample ?? []).length,
        withComplex: (sample ?? []).filter((l) => l.contact?.complex).length,
      });
      setC(camp);
      if (!started.current) { started.current = true; setStep(Math.min(5, Math.max(1, camp.wizard_step))); }
    } catch (e) { setError(e); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <ErrorNote error={error} />;
  if (!c || !msgs || !ctx) return <Spinner />;

  const editable = c.status === "draft" && (isAdmin || c.agent_id === profile.id);

  async function saveCampaign(fields, quiet) {
    if (!editable) return true;
    const { error } = await supabase.from("campaigns").update(fields).eq("id", c.id);
    if (error) { toast(error.message, "bad"); return false; }
    setC((x) => ({ ...x, ...fields }));
    if (!quiet) toast("Saved");
    return true;
  }
  async function saveMessages(list = msgs) {
    if (!editable) return true;
    const { error } = await supabase.from("campaign_messages").upsert(list.map((m) => ({ campaign_id: c.id, position: m.position, body: m.body, delay_days: Number(m.delay_days) || 0 })), { onConflict: "campaign_id,position" });
    if (error) { toast(error.message, "bad"); return false; }
    return true;
  }
  async function go(n) {
    if (step === 3 && !(await saveMessages())) return;
    setStep(n);
    if (editable && n > c.wizard_step) saveCampaign({ wizard_step: n }, true);
    window.scrollTo?.(0, 0);
  }

  const goalText = goalLabel(c.goal);
  const filled = msgs.filter((m) => m.body.trim()).length;
  const sch = c.schedule ?? {};
  const schText = sch.days?.length ? `${daysSummary(sch.days)} ${sch.start}–${sch.end}` : "";
  // what each finished step shows under its name in the progress bar (and in "Campaign so far")
  const sums = [
    `${goalText}${ctx.number?.phone_last4 ? ` · ${ctx.number.phone_last4}` : ""}`,
    ctx.leads ? `${ctx.leads.toLocaleString("en-ZA")} ready` : "",
    filled ? `${filled} of 3 written` : "",
    schText,
    "",
  ];
  const isDone = (i) => i + 1 < step || i + 1 < c.wizard_step;
  const onDelete = async () => {
    if (!window.confirm(`Delete the draft “${c.name}” and its leads? This can’t be undone.`)) return;
    const { error } = await supabase.from("campaigns").delete().eq("id", c.id);
    if (error) return toast(error.message, "bad");
    toast("Draft deleted"); nav("/campaigns?view=draft");
  };
  const common = { c, ctx, msgs, editable, go, sums, onDelete: editable ? onDelete : null };

  if (launched) return <Launched c={c} ctx={ctx} result={launched} onWatch={() => { setLaunched(null); load(); }} />;

  return (
    <div className="wiz">
      <div className="page-head">
        <div>
          <p className="eyebrow"><Link to={`/campaigns?view=${viewOf(c.status)}`}>Campaigns · {c.status === "draft" ? "Drafts" : viewOf(c.status) === "live" ? "Live" : "Finished"}</Link> / {ctx.agent?.full_name ?? "Agent"}</p>
          <h1>{c.name} <Badge tone={CAMPAIGN_STATUS[c.status]?.[1]}>{CAMPAIGN_STATUS[c.status]?.[0]}</Badge>{c.is_test && <> <Badge tone="warn">Test</Badge></>}</h1>
          {!editable && <p className="muted">{c.status === "draft" ? "You can view this draft but only its agent or an admin can change it." : "This campaign has launched, so it can’t be edited here."}</p>}
        </div>
        {canDuplicate(c, profile, isAdmin) && <button className="btn" onClick={() => setDup(true)}><Icon d={ICONS.copy} />Duplicate</button>}
      </div>
      {dup && <DuplicateCampaign campaign={c} onClose={() => setDup(false)} />}
      {(c.status !== "draft" || c.launch_error) && <LivePanel c={c} canAct={isAdmin || c.agent_id === profile.id} reload={load} />}

      <Stepper step={step} go={go} isDone={isDone} sums={sums} />

      {step === 1 && <StepBasics {...common} save={saveCampaign} next={() => go(2)} reload={load} />}
      {step === 2 && <StepLeads {...common} reload={load} next={() => go(3)} back={() => go(1)} />}
      {step === 3 && <StepMessages {...common} setMsgs={setMsgs} saveMessages={saveMessages} next={() => go(4)} back={() => go(2)} />}
      {step === 4 && <StepSchedule {...common} save={saveCampaign} next={() => go(5)} back={() => go(3)} />}
      {step === 5 && <StepReview {...common} reload={load} onLaunched={setLaunched} />}
    </div>
  );
}

const daysSummary = (days = []) => {
  const d = [...days].sort((a, b) => a - b);
  const name = (n) => DAYS.find((x) => x[0] === n)?.[1];
  const run = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  return run ? `${name(d[0])}–${name(d[d.length - 1])}` : d.map(name).join(", ");
};

// Progress: "Step 3 of 5", a bar that fills (it starts a little way in: you've already named the campaign),
// and every step by name, with what's been decided under each finished one. (uxpeak, Multi-Step Forms That Flow)
function Stepper({ step, go, isDone, sums }) {
  const pct = Math.round(((step - 1) / STEPS.length) * 100 + 8);
  return (
    <nav className="wz-stepper" aria-label="Campaign steps">
      <div className="wz-sc"><span><strong>Step {step} of {STEPS.length}</strong> · {STEPS[step - 1]}</span><span>{pct}% done</span></div>
      <div className="wz-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progress"><span style={{ width: `${pct}%` }} /></div>
      <ol className="wz-steps">
        {STEPS.map((s, i) => {
          const st = i + 1 === step ? "cur" : isDone(i) ? "done" : "todo";
          return (
            <li key={s}>
              <button type="button" className={`wz-st ${st}`} onClick={() => go(i + 1)} aria-current={st === "cur" ? "step" : undefined}>
                <span className="wz-n" aria-hidden="true">{st === "done" ? "✓" : i + 1}</span>
                <span className="wz-tx"><span className="wz-t">{s}</span><span className="wz-s">{st === "done" && sums[i] ? sums[i] : STEP_HINT[i]}</span></span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
const STEP_HINT = ["Name, goal, number", "Upload your list", "3 WhatsApp messages", "When they send", "Check and launch"];

// The action bar stays at the bottom of the screen: back, delete, saved state, and a main button that says where it goes.
function WizFoot({ back, backLabel, onDelete, auto, next, nextLabel, disabled, note, primary = "btn-primary" }) {
  return (
    <div className="wz-foot">
      {back && <button type="button" className="btn wf-back" onClick={back} aria-label={`Back to ${backLabel}`}><span aria-hidden="true">←</span><span className="wf-bl">{backLabel}</span></button>}
      {onDelete && <button type="button" className="btn wf-del" onClick={onDelete}>Delete draft</button>}
      <span className="wf-sp">{note}</span>
      {auto && <SaveDraft auto={auto} />}
      {next && <button type="button" className={`btn ${primary} wf-next`} onClick={next} disabled={disabled}>{nextLabel}</button>}
    </div>
  );
}

// "Campaign so far": fills in as the agent goes, so nothing feels lost between steps.
function SideSummary({ c, ctx, msgs, upTo }) {
  const n = ctx.number;
  const sch = c.schedule ?? {};
  const filled = msgs.filter((m) => m.body.trim()).length;
  const rows = [
    ["Sends from", n ? `Number ending ${n.phone_last4 ?? "?"} · ${ctx.agent?.full_name ?? ""}` : "No number linked yet", !!n],
    ["Goal", goalLabel(c.goal), !!c.goal],
    ["Leads", ctx.leads ? `${ctx.leads.toLocaleString("en-ZA")} ready` : "Not uploaded yet", ctx.leads > 0],
    ["Messages", filled ? `${filled} of 3 written` : "Not written yet", filled === 3],
    ["Schedule", upTo > 4 || c.wizard_step > 4 ? (sch.days?.length ? `${daysSummary(sch.days)}, ${sch.start}–${sch.end}${sch.start_date ? ` · from ${sch.start_date}` : ""}` : "Not set yet") : "Not set yet", upTo > 4 || c.wizard_step > 4],
  ];
  return (
    <aside className="wz-side">
      <div className="card wz-sum">
        <h3>Campaign so far</h3>
        {rows.map(([k, v, ok]) => (
          <div key={k} className="wz-srow"><span className={`wz-d ${ok ? "ok" : ""}`} aria-hidden="true">{ok ? "✓" : "·"}</span><div><div className="wz-k">{k}</div><div className={`wz-v ${ok ? "" : "none"}`}>{v}</div></div></div>
        ))}
      </div>
      <p className="wz-tip"><strong>Saved as you go.</strong> Close this any time; it waits for you in Campaigns → Drafts.</p>
    </aside>
  );
}

// ---------- 1. Basics ----------
const GOAL_ICON = { valuation: "🏡", listings: "📍", buyers: "🤝", rental: "🔑", other: "✎" };
function StepBasics({ c, ctx, msgs, editable, save, next, sums, onDelete, reload }) {
  const { isAdmin, isFinLink } = useAuth();
  const toast = useToast();
  const [f, setF] = useState({ name: c.name, goal: c.goal ?? "valuation", audience: c.brief?.audience ?? "", offer: c.brief?.offer ?? "", tone: c.brief?.tone ?? "friendly" });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toRow = (v) => ({ name: v.name.trim() || c.name, goal: v.goal, brief: { ...c.brief, goal: v.goal, audience: v.audience.trim(), offer: v.offer.trim(), tone: v.tone } });
  const auto = useAutosave(f, (v) => save(toRow(v), true), editable);
  // sending numbers an admin can choose (numbers linked to an agent); it can only change before leads are added,
  // because each lead belongs to the agent who sends to it
  const [options, setOptions] = useState(null);
  useEffect(() => {
    if (!isAdmin || !editable) return;
    Promise.all([supabase.rpc("list_whatsapp_numbers"), supabase.from("profiles").select("id, full_name").eq("role", "agent").eq("status", "active"),
      supabase.from("settings").select("test_without_whatsapp").eq("id", 1).single()])
      .then(([n, a, st]) => {
        const names = Object.fromEntries((a.data ?? []).map((x) => [x.id, x.full_name]));
        const opts = (n.data ?? []).filter((x) => x.agent_id && names[x.agent_id] && x.status !== "removed").map((x) => ({ number_id: x.id, agent_id: x.agent_id, last4: x.phone_last4, agent: names[x.agent_id], status: x.status }));
        if (st.data?.test_without_whatsapp && isFinLink) for (const [id, name] of Object.entries(names)) if (!opts.some((o) => o.agent_id === id)) opts.push({ number_id: null, agent_id: id, agent: name, test: true });
        setOptions(opts);
      });
  }, [isAdmin, editable, isFinLink]);
  const canChangeNumber = isAdmin && editable && ctx.leads === 0;
  async function pickNumber(o) {
    if (o.number_id === c.number_id && o.agent_id === c.agent_id) return;
    if (await save({ number_id: o.number_id, agent_id: o.agent_id }, true)) { toast(o.number_id ? `Sends from the number ending ${o.last4 ?? "?"}` : `Test campaign for ${o.agent}`); reload(); }
  }
  async function saveAndNext() {
    if (!f.name.trim()) return;
    if (await save(toRow(f), true)) next();
  }
  const n = ctx.number;
  return (
    <div className="wz-body">
      <section className="card wz-main">
        <h2>Let’s set up your campaign</h2>
        <p className="wz-lead">A name, what it’s for, and the number it sends from. You can change any of it later.</p>
        <fieldset disabled={!editable} className="wz-fs">
          <Field label="Campaign name" id="cb-name" hint="Only you and your admins see this.">
            <input id="cb-name" className="input" value={f.name} onChange={set("name")} placeholder="e.g. Durbanville valuations – March" />
          </Field>
          <div className="field">
            <span className="wz-label" id="cb-goal">What’s it for?</span>
            <div className="wz-opts g3" role="radiogroup" aria-labelledby="cb-goal">
              {GOALS.map(([k, l, d]) => (
                <button type="button" key={k} role="radio" aria-checked={f.goal === k} className={`wz-opt ${f.goal === k ? "on" : ""}`} onClick={() => setF({ ...f, goal: k })}>
                  <span className="wz-ic" aria-hidden="true">{GOAL_ICON[k] ?? "•"}</span><b>{l}</b><small>{d}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="wz-label" id="cb-num">Sends from</span>
            {canChangeNumber && options ? (
              options.length ? (
                <div className="wz-opts g2" role="radiogroup" aria-labelledby="cb-num">
                  {options.map((o) => {
                    const on = o.number_id === c.number_id && o.agent_id === c.agent_id || (!c.number_id && o.agent_id === c.agent_id && o.number_id === n?.id);
                    return (
                      <button type="button" key={`${o.number_id}-${o.agent_id}`} role="radio" aria-checked={on} className={`wz-opt ${on ? "on" : ""}`} onClick={() => pickNumber(o)}>
                        <b>{o.test ? `${o.agent} · no number` : `Number ending ${o.last4 ?? "?"}`}</b>
                        <small>{o.test ? "Test campaign only: it won’t send" : <>{o.agent} · <span className={o.status === "ok" ? "t-okc" : "t-warnc"}>● {NUMBER_STATUS[o.status]?.[0] ?? o.status}</span></>}</small>
                      </button>
                    );
                  })}
                </div>
              ) : <div className="note note-warn">No agent has a WhatsApp number linked yet. Link one on <Link to="/lemlist">lemlist &amp; numbers</Link>.</div>
            ) : (
              <div className="wz-fixed">
                <b>{n ? `Number ending ${n.phone_last4 ?? "?"}` : "No number linked yet"}</b>
                <span className="muted small">{ctx.agent?.full_name}{n ? <> · <span className={n.status === "ok" ? "t-okc" : "t-warnc"}>● {NUMBER_STATUS[n.status]?.[0] ?? n.status}</span></> : ""}{isAdmin && editable && ctx.leads > 0 ? " · fixed once leads are added" : ""}</span>
              </div>
            )}
            <span className="hint">Every message goes from this one number, and replies come to its agent.</span>
          </div>
          <details className="wz-more" open={!!(f.audience || f.offer)}>
            <summary>Help the AI write your messages <span className="muted">(optional)</span></summary>
            <div className="wz-fs" style={{ marginTop: 14 }}>
              <Field label="Who are you messaging?" id="cb-aud" hint="e.g. Homeowners in Durbanville who bought 5+ years ago">
                <textarea id="cb-aud" className="textarea" rows={2} value={f.audience} onChange={set("audience")} />
              </Field>
              <Field label="What are you offering?" id="cb-offer" hint="e.g. A free valuation and what similar homes sold for this year">
                <textarea id="cb-offer" className="textarea" rows={2} value={f.offer} onChange={set("offer")} />
              </Field>
              <div className="field">
                <span className="wz-label" id="cb-tone">Tone</span>
                <div className="wz-chips" role="radiogroup" aria-labelledby="cb-tone">
                  {TONES.map(([k, l]) => <button type="button" key={k} role="radio" aria-checked={f.tone === k} className={`wz-chip ${f.tone === k ? "on" : ""}`} onClick={() => setF({ ...f, tone: k })}>{l}</button>)}
                </div>
              </div>
            </div>
          </details>
        </fieldset>
      </section>
      <SideSummary c={{ ...c, goal: f.goal }} ctx={ctx} msgs={msgs} upTo={1} />
      <WizFoot onDelete={onDelete} auto={editable ? auto : null} next={editable ? saveAndNext : next} nextLabel="Continue to Leads →" disabled={!f.name.trim()} />
    </div>
  );
}

// ---------- 2. Leads ----------
const LEAD_STATE_LABEL = { ready: ["Ready", "ok"], queued: ["In lemlist", "ok"], sent: ["Sent", "ok"], delivered: ["Delivered", "ok"], read: ["Read", "ok"], replied: ["Replied", "ok"], failed: ["Failed", "bad"], stopped: ["Stopped", "muted"], removed: ["Removed", "muted"] };
const TEMPLATE_CSV = "first_name,last_name,mobile,email,unit,complex,street_number,street,suburb\r\nThandi,Mokoena,082 555 0141,thandi@example.com,12,Red Complex,,,Durbanville\r\nPieter,van Wyk,+27 83 555 0199,,,,14,Oak Street,Bellville\r\nAisha,Patel,083 555 0123,,,,,,Table View";

function StepLeads({ c, ctx, msgs, editable, reload, next, back, onDelete }) {
  const stored = useStoredDraft();
  const toast = useToast();
  const [file, setFile] = useState(null); // {name, headers, rows}
  const [map, setMap] = useState([]);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [listKey, setListKey] = useState(0);

  async function pick(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setError(null); setResult(null);
    try {
      if (!/\.(csv|txt)$/i.test(f.name)) throw new Error("Save the spreadsheet as CSV first (in Excel: File → Save As → CSV UTF-8).");
      const parsed = parseCsv(await readFile(f));
      if (!parsed.rows.length) throw new Error("That file has a header row but no leads.");
      if (parsed.rows.length > 5000) throw new Error(`That file has ${parsed.rows.length.toLocaleString("en-ZA")} rows. Upload up to 5,000 at a time.`);
      const guessed = parsed.headers.map(guessField);
      const used = new Set(); // only one column per field
      setMap(guessed.map((g) => (g && !used.has(g) ? (used.add(g), g) : "")));
      setFile({ name: f.name, ...parsed });
    } catch (err) { setError(err); setFile(null); }
  }
  const hasPhone = map.includes("phone");
  function buildRows() {
    return file.rows.map((r, i) => {
      const o = { row_no: i + 2 };
      map.forEach((field, col) => {
        const v = (r[col] ?? "").trim();
        if (!field || !v) return;
        if (field === "full_name") {
          const [first, ...rest] = v.split(/\s+/);
          o.first_name = o.first_name ?? first; o.last_name = o.last_name ?? (rest.join(" ") || undefined);
        } else o[field] = v;
      });
      return o;
    });
  }
  async function upload() {
    setBusy(true); setError(null);
    try {
      const out = await callFn("campaigns", { action: "process_upload", campaign_id: c.id, filename: file.name, rows: buildRows(), replace });
      setResult(out); setFile(null); setReplace(false);
      toast(`${out.added.toLocaleString("en-ZA")} lead${out.added === 1 ? "" : "s"} added`);
      setListKey((k) => k + 1);
      reload();
    } catch (err) { setError(err); }
    finally { setBusy(false); }
  }
  const last = result ? { added: result.added, total: result.total, rejected: result.rejected, id: result.upload_id, name: file?.name } : ctx.upload ? { added: ctx.upload.added, total: ctx.upload.total_rows, rejected: ctx.upload.rejected, id: ctx.upload.id, at: ctx.upload.created_at, name: ctx.upload.filename } : null;
  const rej = last?.rejected ?? {};
  const leftOut = Object.values(rej).reduce((a, b) => a + b, 0);
  const numberProblems = (rej.invalid_number ?? 0) + (rej.duplicate ?? 0) + (rej.already_in_campaign ?? 0);
  const fileInput = <input type="file" accept=".csv,text/csv,.txt" onChange={pick} className="sr-only" id="lead-file" />;

  return (
    <div className="wz-body">
      <section className="card wz-main">
        <div className="wz-headrow">
          <div>
            <h2>Who should get it?</h2>
            <p className="wz-lead">Upload a CSV with at least a mobile number. Names and addresses make the messages personal. Numbers like 082 555 0141 or +27 82 555 0141 both work.</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => downloadCsv("blue-prop-leads-template.csv", TEMPLATE_CSV)}><Icon d={ICONS.download} />CSV template</button>
        </div>
        <ErrorNote error={error} />

        {!file && (last ? (
          <div className="wz-file">
            <span className="wz-file-ic" aria-hidden="true">📄</span>
            <div className="wz-file-tx"><b>{last.name ?? "Your upload"}</b><span className="hint">{last.total.toLocaleString("en-ZA")} rows{last.at ? ` · uploaded ${fmtDateTime(last.at)}` : " · uploaded just now"}</span></div>
            {editable && <>{fileInput}<label htmlFor="lead-file" className="btn">Add or replace leads</label></>}
          </div>
        ) : editable ? (
          <div className="wz-drop">
            {fileInput}
            <span className="wz-drop-ic" aria-hidden="true">⬆</span>
            <b>Choose a CSV file with your leads</b>
            <span className="hint">Up to 5,000 rows. Every number is checked against Do Not Contact and against other agents’ leads before it’s added.</span>
            <label htmlFor="lead-file" className="btn btn-primary">Choose a CSV file</label>
          </div>
        ) : <p className="muted">No leads uploaded yet.</p>)}

        {file && (
          <div className="wz-map">
            <h3>Match your columns <span className="muted small">· {file.name} · {file.rows.length.toLocaleString("en-ZA")} rows</span></h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Your column</th><th>Use it as</th><th>First rows</th></tr></thead>
                <tbody>
                  {file.headers.map((h, i) => (
                    <tr key={i}>
                      <td className="cell-title">{h}</td>
                      <td>
                        <select className="select" aria-label={`Use ${h} as`} value={map[i]} onChange={(e) => { const v = e.target.value; setMap(map.map((m, j) => (j === i ? v : v && m === v ? "" : m))); }}>
                          {FIELD_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                        </select>
                      </td>
                      <td className="small muted">{file.rows.slice(0, 3).map((r) => r[i]).filter(Boolean).join(" · ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!hasPhone && <div className="note note-warn">Pick which column holds the mobile number.</div>}
            {ctx.leads > 0 && (
              <label className="row small" style={{ gap: 8 }}>
                <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                Replace the {ctx.leads.toLocaleString("en-ZA")} leads already in this campaign (otherwise these are added to them)
              </label>
            )}
            <div className="row">
              <button className="btn" onClick={() => setFile(null)} disabled={busy}>Cancel</button>
              <button className="btn btn-primary" onClick={upload} disabled={!hasPhone || busy}>{busy ? "Checking numbers…" : `Check and add ${file.rows.length.toLocaleString("en-ZA")} rows`}</button>
            </div>
          </div>
        )}

        {(ctx.leads > 0 || leftOut > 0) && (
          <div className="wz-stats">
            <div className="wz-stat ok"><span className="num">{ctx.leads.toLocaleString("en-ZA")}</span><span>Ready to send</span></div>
            <div className={`wz-stat ${rej.shotgun ? "warn" : ""}`}><span className="num">{(rej.shotgun ?? 0).toLocaleString("en-ZA")}</span><span>Already another agent’s lead</span></div>
            <div className="wz-stat"><span className="num">{(rej.dnc ?? 0).toLocaleString("en-ZA")}</span><span>On Do Not Contact</span></div>
            <div className="wz-stat"><span className="num">{numberProblems.toLocaleString("en-ZA")}</span><span>Number not valid or repeated</span></div>
          </div>
        )}
        {(ctx.leads > 0 || leftOut > 0) && <LeadList key={listKey} c={c} uploadId={last?.id} leftOut={leftOut} total={ctx.leads} shotgun={rej.shotgun ?? 0} />}
      </section>
      <SideSummary c={c} ctx={ctx} msgs={msgs} upTo={2} />
      <WizFoot back={back} backLabel="Basics" onDelete={onDelete} auto={editable ? stored : null} next={next} nextLabel="Continue to Messages →" disabled={!ctx.leads}
        note={!ctx.leads ? <span className="muted small">Add at least one lead to continue.</span> : null} />
    </div>
  );
}

// Everyone in the campaign, with exactly what the messages will use, so agents can trust the upload.
// Plus everyone left out, and why. Searchable, paged and downloadable.
const PAGE = 25;
function LeadList({ c, uploadId, leftOut, total, shotgun }) {
  const [tab, setTab] = useState("in");
  const [rows, setRows] = useState(null);
  const [out, setOut] = useState(null);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => {
    supabase.from("leads").select("id, state, created_at, contact:contacts(first_name, last_name, phone_e164, email, suburb, unit, complex, street_number, street)")
      .eq("campaign_id", c.id).order("created_at").limit(5000).then(({ data }) => setRows(data ?? []));
  }, [c.id]);
  useEffect(() => {
    if (!uploadId) { setOut([]); return; }
    supabase.from("upload_rejections").select("row_no, phone_raw, name, reason, detail").eq("upload_id", uploadId).order("row_no").limit(5000).then(({ data }) => setOut(data ?? []));
  }, [uploadId]);
  useEffect(() => { setPage(0); }, [q, tab]);
  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/\D/g, "");
  const match = (txt, phone) => !needle || txt.toLowerCase().includes(needle) || (digits.length >= 3 && (phone ?? "").replace(/\D/g, "").includes(digits.replace(/^0/, "")));
  const inList = (rows ?? []).filter((l) => { const k = l.contact ?? {}; return match(`${k.first_name ?? ""} ${k.last_name ?? ""} ${k.suburb ?? ""} ${contactAddress(k)}`, k.phone_e164); });
  const outList = (out ?? []).filter((r) => match(`${r.name ?? ""} ${REJECT_LABEL[r.reason] ?? ""} ${r.detail ?? ""}`, r.phone_raw));
  const list = tab === "in" ? inList : outList;
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const shown = list.slice(page * PAGE, page * PAGE + PAGE);
  function download() {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    if (tab === "in") downloadCsv(`${c.name} - leads.csv`, ["First name,Surname,WhatsApp number,Email,Suburb,Address used in messages,Status", ...(rows ?? []).map((l) => { const k = l.contact ?? {}; return [k.first_name, k.last_name, k.phone_e164, k.email, k.suburb, contactAddress(k) || ADDRESS_FALLBACK, LEAD_STATE_LABEL[l.state]?.[0] ?? l.state].map(esc).join(","); })].join("\r\n"));
    else downloadCsv(`${c.name} - left out.csv`, ["Row,Number,Name,Why it was left out,Detail", ...(out ?? []).map((r) => [r.row_no, r.phone_raw, r.name, REJECT_LABEL[r.reason] ?? r.reason, r.detail].map(esc).join(","))].join("\r\n"));
  }
  return (
    <div className="wz-list">
      <div className="wz-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "in"} className={`wz-tab ${tab === "in" ? "on" : ""}`} onClick={() => setTab("in")}>Ready to send <b>{total.toLocaleString("en-ZA")}</b></button>
        {uploadId && <button role="tab" aria-selected={tab === "out"} className={`wz-tab ${tab === "out" ? "on" : ""}`} onClick={() => setTab("out")}>Left out <b>{leftOut.toLocaleString("en-ZA")}</b></button>}
        <span className="wf-sp" />
        <input className="input wz-search" type="search" placeholder="Search name, phone or suburb" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the list" />
      </div>
      {tab === "out" && shotgun > 0 && (
        <p className="note note-info small" style={{ margin: "10px 0 0" }}>So agents never contact the same person, people who are already another agent’s lead weren’t added. They’re on the Shotgun list, where a Main Admin (or your Branch Owner, for the same branch) can move them to you.</p>
      )}
      {(tab === "in" ? rows : out) === null ? <Spinner /> : (
        <div className="table-wrap">
          {tab === "in" ? (
            <table className="wz-table">
              <thead><tr><th>Name</th><th>WhatsApp number</th><th>Suburb</th><th>Address used in messages</th><th>Status</th></tr></thead>
              <tbody>
                {shown.map((l) => { const k = l.contact ?? {}; const addr = contactAddress(k); const st = LEAD_STATE_LABEL[l.state] ?? [l.state, "muted"]; return (
                  <tr key={l.id}>
                    <td className="cell-title">{[k.first_name, k.last_name].filter(Boolean).join(" ") || <span className="muted">No name</span>}</td>
                    <td className="mono-num">{fmtPhone(k.phone_e164)}</td>
                    <td>{k.suburb || <span className="muted">—</span>}</td>
                    <td>{addr || <span className="muted">No address · gets “{ADDRESS_FALLBACK}”</span>}</td>
                    <td><span className={`wz-pill ${st[1]}`}>{st[1] === "ok" ? "✓ " : ""}{st[0]}</span></td>
                  </tr>
                ); })}
                {shown.length === 0 && <tr><td colSpan={5} className="muted">{needle ? "Nobody matches that search." : "No leads yet."}</td></tr>}
              </tbody>
            </table>
          ) : (
            <table className="wz-table">
              <thead><tr><th>Row</th><th>Name</th><th>Number in your file</th><th>Why it was left out</th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.row_no}>
                    <td className="muted">{r.row_no}</td>
                    <td className="cell-title">{r.name || <span className="muted">No name</span>}</td>
                    <td className="mono-num">{r.phone_raw ? fmtPhone(r.phone_raw) : <span className="muted">—</span>}</td>
                    <td><span className="wz-pill warn">{REJECT_LABEL[r.reason] ?? r.reason}</span>{r.detail && <div className="cell-sub">{r.detail}</div>}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={4} className="muted">{needle ? "Nobody matches that search." : "Nobody was left out."}</td></tr>}
              </tbody>
            </table>
          )}
        </div>
      )}
      <div className="wz-pager">
        <span className="hint">{list.length ? `Showing ${page * PAGE + 1}–${Math.min(list.length, (page + 1) * PAGE)} of ${list.length.toLocaleString("en-ZA")}` : ""}{tab === "in" && !needle && list.length ? " · these are exactly the people who will get the messages" : ""}</span>
        <span className="wf-sp" />
        {pages > 1 && <>
          <button type="button" className="wz-pg" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
          <span className="small muted">Page {page + 1} of {pages}</span>
          <button type="button" className="wz-pg" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
        </>}
        <button type="button" className="btn btn-sm" onClick={download}><Icon d={ICONS.download} />Download all</button>
      </div>
      {tab === "in" && <p className="hint" style={{ margin: "8px 0 0" }}>Spotted a mistake? Fix it in your spreadsheet and upload it again with “Replace”. Numbers are checked and changed to the +27 format automatically.</p>}
    </div>
  );
}

// ---------- 3. Messages ----------
export function fill(body, sample, agentFirst) {
  const has = sample && (sample.first_name || sample.suburb || sample.complex || sample.street);
  const s = has ? sample : { first_name: "Thandi", last_name: "Mokoena", suburb: "Durbanville", unit: "12", complex: "Red Complex" };
  return (body || "")
    .replace(/\{\{\s*firstName\s*\}\}/g, s.first_name || "there")
    .replace(/\{\{\s*lastName\s*\}\}/g, s.last_name || "")
    .replace(/\{\{\s*suburb\s*\}\}/g, s.suburb || "your area")
    .replace(/\{\{\s*address\s*\}\}/g, contactAddress(s) || ADDRESS_FALLBACK)
    .replace(/\{\{\s*complex\s*\}\}/g, s.complex || "your complex")
    .replace(/\{\{\s*unit\s*\}\}/g, s.unit || "")
    .replace(/\{\{\s*streetNumber\s*\}\}/g, s.street_number || "")
    .replace(/\{\{\s*street\s*\}\}/g, s.street || "your street")
    .replace(/\{\{\s*agentName\s*\}\}/g, agentFirst || "");
}
const TAGS = /^\{\{\s*(firstName|lastName|suburb|address|complex|unit|streetNumber|street)\s*\}\}$/;
const unknownTags = (body) => (body.match(/\{\{[^}]*\}\}/g) ?? []).filter((t) => !TAGS.test(t));
const usesAddress = (body) => /\{\{\s*(address|complex|unit|streetNumber|street)\s*\}\}/.test(body || "");

function StepMessages({ c, ctx, msgs, setMsgs, editable, saveMessages, next, back, onDelete }) {
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(() => Math.max(0, msgs.findIndex((m) => !m.body.trim())));
  const refs = [useRef(null), useRef(null), useRef(null)];
  const agentFirst = ctx.agent?.full_name?.split(" ")[0] ?? "";
  const auto = useAutosave(msgs, (v) => saveMessages(v), editable);

  const update = (i, fields) => setMsgs(msgs.map((m, j) => (j === i ? { ...m, ...fields } : m)));
  function insert(i, tag) {
    const el = refs[i].current;
    const body = msgs[i].body;
    const s = el?.selectionStart ?? body.length, e = el?.selectionEnd ?? body.length;
    update(i, { body: body.slice(0, s) + tag + body.slice(e) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(s + tag.length, s + tag.length); });
  }
  async function draft() {
    if (msgs.some((m) => m.body.trim()) && !window.confirm("Replace your current messages with a new AI draft?")) return;
    setBusy("draft"); setError(null);
    try {
      const out = await callFn("campaigns", { action: "draft_messages", brief: { ...c.brief, goal: c.goal }, agent_first_name: agentFirst, has_address: ctx.withAddress > 0, has_complex: ctx.withComplex > 0 });
      const list = msgs.map((m, i) => ({ ...m, body: out.messages[i] ?? m.body }));
      setMsgs(list);
      await saveMessages(list);
      setOpen(0);
      toast("Drafted by AI. Read them through and make them yours.");
    } catch (e) { setError(e); }
    finally { setBusy(""); }
  }
  async function rewrite(i, instruction) {
    setBusy(`rw${i}`); setError(null);
    try {
      const out = await callFn("campaigns", { action: "rewrite_message", body: msgs[i].body, position: i + 1, instruction });
      update(i, { body: out.body });
    } catch (e) { setError(e); }
    finally { setBusy(""); }
  }
  const allFilled = msgs.every((m) => m.body.trim());
  let day = 0;
  const NAMES = ["First message", "Follow-up", "Last message"];
  return (
    <div className="wz-body one">
      <section className="card wz-main">
        <div className="wz-headrow">
          <div>
            <h2>Your three messages</h2>
            <p className="wz-lead">Message 1 goes to everyone. 2 and 3 only go to people who haven’t replied, and anyone who replies stops getting messages.</p>
          </div>
          {editable && <button className="btn" onClick={draft} disabled={!!busy}>✨ {busy === "draft" ? "Writing…" : msgs.some((m) => m.body.trim()) ? "Redraft all with AI" : "Draft all with AI"}</button>}
        </div>
        <ErrorNote error={error} />
        <div className="wz-msgs">
          <div className="wz-tl">
            {msgs.map((m, i) => {
              if (i) day += Number(m.delay_days) || 0;
              const len = m.body.length, max = LIMITS[i + 1];
              const bad = unknownTags(m.body);
              const isOpen = open === i;
              return (
                <div key={m.position}>
                  {i > 0 && (
                    <div className="wz-wait">
                      ⏱ Wait
                      <input className="input wz-days" type="number" inputMode="numeric" min={1} max={30} disabled={!editable} value={m.delay_days}
                        onChange={(e) => update(i, { delay_days: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })} aria-label={`Days before message ${i + 1}`} />
                      {Number(m.delay_days) === 1 ? "day" : "days"}, then only if they haven’t replied
                    </div>
                  )}
                  <div className={`wz-m ${isOpen ? "on" : ""}`}>
                    <span className="wz-dot" aria-hidden="true">{i + 1}</span>
                    <div className="wz-box" onClick={() => !isOpen && setOpen(i)} role={isOpen ? undefined : "button"} tabIndex={isOpen ? undefined : 0}
                      onKeyDown={(e) => { if (!isOpen && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(i); } }}>
                      <div className="wz-mh">
                        <b>{NAMES[i]}</b><span className="wz-pill muted">{i === 0 ? "Sends on launch day" : `Day ${day}`}</span>
                        <span className={`wz-count ${len > max ? "wf-bad" : ""}`}>{isOpen ? `${len} / ${max}` : m.body.trim() ? "Click to edit" : "Not written yet"}</span>
                      </div>
                      {isOpen ? (
                        <>
                          <textarea ref={refs[i]} className="textarea wz-ta" rows={4} value={m.body} disabled={!editable} aria-label={`Message ${i + 1}`} autoFocus={i > 0}
                            onChange={(e) => update(i, { body: e.target.value })}
                            placeholder={i === 0 ? "Hi {{firstName}}, it’s … from Blue PROP …" : i === 1 ? "A friendly follow-up…" : "A polite last message…"} />
                          {editable && (
                            <div className="wz-tools">
                              <details className="wz-menu">
                                <summary className="wz-tb">+ Insert detail ▾</summary>
                                <div className="wz-menu-list">
                                  {PLACEHOLDERS.map(([t, l]) => <button key={t} type="button" onClick={(e) => { insert(i, t); e.currentTarget.closest("details").open = false; }}>{l}<span className="muted small">{t}</span></button>)}
                                </div>
                              </details>
                              {m.body.trim() && <>
                                <span className="muted small">AI:</span>
                                {[["Shorter", "make it shorter"], ["Warmer", "make it warmer"], ["More professional", "more professional"], ["Add a question", "add a clear question"]].map(([l, ins]) => (
                                  <button key={l} type="button" className="wz-tb ai" disabled={!!busy} onClick={() => rewrite(i, ins)}>{busy === `rw${i}` ? "…" : l}</button>
                                ))}
                              </>}
                            </div>
                          )}
                          {bad.length > 0 && <div className="note note-warn small">{bad.join(", ")} won’t be filled in. Use “Insert detail” to add one that works.</div>}
                          {usesAddress(m.body) && ctx.checked > 0 && ctx.withAddress < ctx.checked && (
                            <div className="note note-warn small">{ctx.checked - ctx.withAddress} of {ctx.checked} leads{ctx.checked >= 200 ? " checked" : ""} have no address, so they’ll see “{ADDRESS_FALLBACK}” instead.</div>
                          )}
                        </>
                      ) : <p className="wz-snip">{m.body.trim() ? <Tagged body={m.body} /> : <span className="muted">Click to write this message.</span>}</p>}
                    </div>
                  </div>
                </div>
              );
            })}
            <details className="wz-tips">
              <summary>Tips for messages that get replies</summary>
              <ul>
                <li>Keep it short and sound like a person, not a broadcast.</li>
                <li>Use First name so every message is personal; Full address reads as “unit 12 in Red Complex” or “14 Oak Street”.</li>
                <li>Ask one easy question, e.g. “Would a quick valuation be useful?”</li>
                <li>Make the last message easy to decline: “Reply STOP and I won’t message again.”</li>
              </ul>
            </details>
          </div>
          <WhatsAppPreview msgs={msgs} sample={ctx.sample} agent={ctx.agent?.full_name} />
        </div>
      </section>
      <WizFoot back={back} backLabel="Leads" onDelete={onDelete} auto={editable ? auto : null} next={next} nextLabel="Continue to Schedule →" disabled={!allFilled}
        note={!allFilled ? <span className="muted small">Write all three messages to continue.</span> : null} />
    </div>
  );
}

// Shows {{firstName}} etc. as readable labels ("First name") in a collapsed message.
const TAG_LABEL = Object.fromEntries(PLACEHOLDERS.map(([t, l]) => [t.replace(/[{}]/g, ""), l]));
function Tagged({ body }) {
  return body.split(/(\{\{\s*\w+\s*\}\})/g).map((part, i) => {
    const k = /^\{\{\s*(\w+)\s*\}\}$/.exec(part)?.[1];
    return k ? <span key={i} className={`wz-ph ${TAG_LABEL[k] ? "" : "bad"}`}>{TAG_LABEL[k] ?? part}</span> : <span key={i}>{part}</span>;
  });
}

function WhatsAppPreview({ msgs, sample, agent }) {
  let day = 0;
  return (
    <div className="wa-phone" aria-label="Preview of how the messages look on WhatsApp">
      <div className="wa-head">{agent ?? "Agent"} · Blue PROP</div>
      <div className="wa-body">
        <p className="wa-note">Preview for {sample?.first_name ?? "Thandi"}{contactAddress(sample) ? ` at ${contactAddress(sample)}` : sample?.suburb ? ` in ${sample.suburb}` : ""}</p>
        {msgs.map((m, i) => { if (i) day += Number(m.delay_days) || 0; return m.body.trim() ? (
          <div key={i} className="wa-step">
            <p className="wa-note">{i === 0 ? "Day 0" : `Day ${day} · if no reply`}</p>
            <div className={`wa-bubble ${i ? "dim" : ""}`}>{fill(m.body, sample)}</div>
          </div>
        ) : null; })}
        {!msgs.some((m) => m.body.trim()) && <p className="wa-note">Your messages appear here.</p>}
      </div>
    </div>
  );
}

// ---------- 4. Schedule ----------
function StepSchedule({ c, ctx, msgs, editable, save, next, back, onDelete }) {
  const d = ctx.settings;
  const [s, setS] = useState({ days: c.schedule?.days ?? d.window_days ?? [1, 2, 3, 4, 5], start: c.schedule?.start ?? d.window_start ?? "08:00", end: c.schedule?.end ?? d.window_end ?? "17:00", start_date: c.schedule?.start_date ?? "", skip_holidays: c.schedule?.skip_holidays ?? d.skip_public_holidays ?? true });
  const [onDate, setOnDate] = useState(!!c.schedule?.start_date);
  const presets = [["Business hours", "08:00", "17:00"], ["Extended", "07:30", "19:00"]];
  if (d.window_start && d.window_end && !presets.some((p) => p[1] === d.window_start && p[2] === d.window_end)) presets.unshift(["Company hours", d.window_start, d.window_end]);
  const preset = presets.find((p) => p[1] === s.start && p[2] === s.end);
  const [custom, setCustom] = useState(!preset);
  const today = localToday(d.timezone);
  const [hols, setHols] = useState([]);
  useEffect(() => {
    supabase.rpc("sa_public_holidays", { p_from: today, p_to: addDays(today, 90) }).then(({ data }) => setHols(data ?? []));
  }, [today]);
  const maxDate = addYears(today, 1);
  const dateProblem = onDate && !s.start_date ? "Pick the day sending begins." : dateIssue(s.start_date, today, maxDate);
  const ok = (v) => v.days.length > 0 && v.start < v.end && !dateIssue(v.start_date, today, maxDate);
  const valid = ok(s) && !(onDate && !s.start_date);
  const auto = useAutosave(s, (v) => (ok(v) ? save({ schedule: { ...v, timezone: d.timezone } }, true) : "invalid"), editable);
  async function saveAndNext() {
    if (!valid) return;
    if (await save({ schedule: { ...s, timezone: d.timezone } }, true)) next();
  }
  const total = msgs.reduce((a, m, i) => a + (i ? Number(m.delay_days) || 0 : 0), 0);
  const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <div className="wz-body">
      <section className="card wz-main">
        <h2>When should it send?</h2>
        <p className="wz-lead">Messages only go out inside this window, South African time.</p>
        <fieldset disabled={!editable} className="wz-fs">
          <div className="field">
            <span className="wz-label" id="sch-start-l">Start</span>
            <div className="wz-opts g2" role="radiogroup" aria-labelledby="sch-start-l">
              <button type="button" role="radio" aria-checked={!onDate} className={`wz-opt ${!onDate ? "on" : ""}`} onClick={() => { setOnDate(false); setS({ ...s, start_date: "" }); }}><b>As soon as it’s launched</b><small>The first messages go out in the next sending window</small></button>
              <button type="button" role="radio" aria-checked={onDate} className={`wz-opt ${onDate ? "on" : ""}`} onClick={() => setOnDate(true)}><b>On a date</b><small>{s.start_date ? `Starts ${fmtDay(s.start_date)}` : "Pick the day sending begins"}</small></button>
            </div>
            {onDate && (
              <div className="wz-inline">
                <label htmlFor="sch-date" className="small">Start on</label>
                <input id="sch-date" className={`input ${dateProblem ? "input-bad" : ""}`} type="date" min={today} max={maxDate} value={s.start_date} aria-invalid={!!dateProblem} onChange={(e) => setS({ ...s, start_date: e.target.value })} style={{ maxWidth: 200 }} />
              </div>
            )}
          </div>
          <div className="field">
            <span className="wz-label" id="sch-days">Days</span>
            <div className="wz-chips" role="group" aria-labelledby="sch-days">
              {DAYS.map(([n, l]) => (
                <button type="button" key={n} className={`wz-chip ${s.days.includes(n) ? "on" : ""}`} aria-pressed={s.days.includes(n)}
                  onClick={() => setS({ ...s, days: s.days.includes(n) ? s.days.filter((x) => x !== n) : [...s.days, n].sort() })}>{l}</button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="wz-label" id="sch-hours">Hours</span>
            <div className="wz-opts g3" role="radiogroup" aria-labelledby="sch-hours">
              {presets.map(([l, a, b]) => {
                const on = !custom && s.start === a && s.end === b;
                return <button type="button" key={l} role="radio" aria-checked={on} className={`wz-opt ${on ? "on" : ""}`} onClick={() => { setCustom(false); setS({ ...s, start: a, end: b }); }}><b>{l}</b><small>{a} – {b}</small></button>;
              })}
              <button type="button" role="radio" aria-checked={custom} className={`wz-opt ${custom ? "on" : ""}`} onClick={() => setCustom(true)}><b>Custom</b><small>{custom ? `${s.start} – ${s.end}` : "Choose your own"}</small></button>
            </div>
            {custom && (
              <div className="wz-inline">
                <label htmlFor="sch-a" className="small">From</label><input id="sch-a" className="input" type="time" value={s.start} onChange={(e) => setS({ ...s, start: e.target.value })} style={{ maxWidth: 140 }} />
                <label htmlFor="sch-b" className="small">until</label><input id="sch-b" className="input" type="time" value={s.end} onChange={(e) => setS({ ...s, end: e.target.value })} style={{ maxWidth: 140 }} />
              </div>
            )}
          </div>
          <div className="wz-hol">
            <button type="button" role="switch" aria-checked={!!s.skip_holidays} className={`wz-switch ${s.skip_holidays ? "on" : ""}`} onClick={() => setS({ ...s, skip_holidays: !s.skip_holidays })} aria-label="Skip South African public holidays"><span /></button>
            <div>
              <b>Skip South African public holidays</b>
              <div className="hint">{s.skip_holidays ? "Sending pauses on these days and carries on the next working day." : "Messages will also go out on public holidays."}</div>
              {s.skip_holidays && hols.length > 0 && <div className="wz-hols">{hols.slice(0, 5).map((h) => <span key={h.day}>{fmtDay(h.day)} · {h.name}</span>)}</div>}
            </div>
          </div>
        </fieldset>
        {!valid && <div className="note note-warn">{!s.days.length ? "Pick at least one day." : s.start >= s.end ? "The end time must be after the start time." : dateProblem}</div>}
        <p className="hint">If a lead doesn’t reply, message 2 follows {daysText(msgs[1]?.delay_days)} after the first and message 3 another {daysText(msgs[2]?.delay_days)} later: about {daysText(total)} from first to last.</p>
      </section>
      <SideSummary c={c} ctx={ctx} msgs={msgs} upTo={4} />
      <WizFoot back={back} backLabel="Messages" onDelete={onDelete} auto={editable ? auto : null} next={editable ? saveAndNext : next} nextLabel="Continue to Review →" disabled={!valid} />
    </div>
  );
}

// Dates are compared as YYYY-MM-DD in the company's time zone (South Africa), not the browser's or UTC.
export function localToday(tz = "Africa/Johannesburg") {
  return new Date().toLocaleDateString("en-CA", { timeZone: tz || "Africa/Johannesburg" });
}
function addDays(iso, n) { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function addYears(iso, n) { const [y, m, d] = iso.split("-"); return `${Number(y) + n}-${m}-${d}`; }
function dateIssue(date, today, max) {
  if (!date) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "That start date isn’t a valid date.";
  if (date < today) return "The start date can’t be in the past. Pick today or a later date, or clear it to start as soon as it launches.";
  if (max && date > max) return "The start date can’t be more than a year away.";
  return null;
}
const daysText = (n) => { n = Number(n) || 0; return n === 1 ? "1 day" : `${n} days`; };

// ---------- 5. Review ----------
// One screen to check everything, with an Edit link per part, then launch. (uxpeak: the review step)
function StepReview({ c, ctx, msgs, editable, go, onDelete, reload, onLaunched }) {
  const toast = useToast();
  const [canLaunch, setCanLaunch] = useState(null);
  const [testMode, setTestMode] = useState(false);
  const [launching, setLaunching] = useState(false);
  const { isFinLink, canSeeNumbers } = useAuth();
  useEffect(() => {
    supabase.rpc("can_launch").then(({ data }) => setCanLaunch(!!data));
    if (isFinLink) supabase.from("settings").select("test_without_whatsapp").eq("id", 1).single().then(({ data }) => setTestMode(!!data?.test_without_whatsapp));
  }, [isFinLink]);
  const n = ctx.number;
  const sch = c.schedule ?? {};
  const msgProblem = msgs.findIndex((m) => !m.body.trim() || unknownTags(m.body).length);
  const numbers = canSeeNumbers ? "/lemlist" : null;
  const isTest = testMode && !(n && n.status === "ok");
  const today = localToday(ctx.settings?.timezone);
  // things that stop a launch, each with where to fix it
  const problems = [
    !c.name && { label: "Give the campaign a name", step: 1 },
    !isTest && !n && { label: `${ctx.agent?.full_name ?? "The agent"} has no WhatsApp number linked yet`, to: numbers },
    !isTest && n && n.agent_id !== c.agent_id && { label: `The chosen number is no longer linked to ${ctx.agent?.full_name ?? "this agent"}`, step: 1 },
    !isTest && n && n.status !== "ok" && { label: `The number isn’t sending normally (${NUMBER_STATUS[n.status]?.[0] ?? n.status})`, to: numbers },
    !ctx.leads && { label: "No leads uploaded yet", step: 2 },
    msgProblem >= 0 && { label: !msgs[msgProblem].body.trim() ? `Message ${msgProblem + 1} is empty` : `Message ${msgProblem + 1} has a detail that won’t fill in (${unknownTags(msgs[msgProblem].body)[0]})`, step: 3 },
    !sch.days?.length && { label: "Sending days and times not set", step: 4 },
    sch.start_date && sch.start_date < today && { label: `The start date ${sch.start_date} has passed. Pick a new one or start on launch`, step: 4 },
  ].filter(Boolean);
  const ready = problems.length === 0;
  const rej = ctx.upload?.rejected ?? {};
  const leftOut = Object.values(rej).reduce((a, b) => a + b, 0);
  const sample = ctx.sample;
  const people = `${ctx.leads.toLocaleString("en-ZA")} ${ctx.leads === 1 ? "person" : "people"}`;
  let day = 0;

  async function launch() {
    if (isTest ? !window.confirm(`Test launch “${c.name}”? It goes into lemlist with its ${ctx.leads} lead(s) but nothing is sent.`) : !window.confirm(`Launch “${c.name}”? WhatsApp messages will go to ${people} from ${ctx.agent?.full_name ?? "the agent"}’s number.`)) return;
    setLaunching(true);
    try {
      const o = await callFn("lemlist", { action: "launch", campaign_id: c.id });
      window.dispatchEvent(new Event("bp:counts-changed"));
      onLaunched({ ...o, test: isTest });
    } catch (e) { toast(e.message, "bad"); reload(); }
    finally { setLaunching(false); }
  }
  const Sec = ({ title, step, ok = true, children }) => (
    <div className="wz-rv">
      <div className="wz-rvh"><span className={`wz-d ${ok ? "ok" : "w"}`} aria-hidden="true">{ok ? "✓" : "!"}</span><b>{title}</b>{editable && <button type="button" className="link-btn" onClick={() => go(step)}>Edit</button>}</div>
      <div className="wz-rvb">{children}</div>
    </div>
  );
  const blockedNote = c.is_demo ? "Demo campaigns can’t be launched. They’re only examples."
    : canLaunch === false ? "Launching isn’t open yet. Fin-Link is testing the first launches; your campaign stays a draft until then." : null;

  return (
    <div className="wz-body">
      <section className="card wz-main">
        <h2>{ready ? "Ready to launch?" : "Almost ready"}</h2>
        <p className="wz-lead">Check everything once. Fix anything with its Edit link; you don’t need to go back through the steps.</p>
        {problems.length > 0 && (
          <div className="wz-fix" role="alert">
            <b>{problems.length === 1 ? "One thing to fix before launching" : `${problems.length} things to fix before launching`}</b>
            <ul>{problems.map((p, i) => <li key={i}>{p.label}{p.step ? <> · <button type="button" className="link-btn" onClick={() => go(p.step)}>Fix in {STEPS[p.step - 1]}</button></> : p.to ? <> · <Link to={p.to}>Open lemlist &amp; numbers</Link></> : <span className="muted"> · an admin links it on lemlist &amp; numbers</span>}</li>)}</ul>
          </div>
        )}
        {leftOut > 0 && (
          <div className="wz-warnbox">⚠<div><b>{leftOut.toLocaleString("en-ZA")} {leftOut === 1 ? "person was" : "people were"} left out of your list.</b> {[rej.shotgun && `${rej.shotgun} already another agent’s lead`, rej.dnc && `${rej.dnc} on Do Not Contact`, (rej.invalid_number || rej.duplicate || rej.already_in_campaign) && `${(rej.invalid_number ?? 0) + (rej.duplicate ?? 0) + (rej.already_in_campaign ?? 0)} with a number problem`].filter(Boolean).join(", ")}. That’s fine to launch. <button type="button" className="link-btn" onClick={() => go(2)}>See who</button></div></div>
        )}
        {isTest && <div className="note note-warn small"><b>Test launch, without WhatsApp.</b> The campaign, sending window and leads go into lemlist as “Portal TEST …” so you can check them. No WhatsApp steps are added and it never starts.</div>}
        <Sec title="Basics" step={1}>
          <span className="k">Goal</span><span>{goalLabel(c.goal)}</span>
          <span className="k">Sends from</span><span>{n ? <>Number ending {n.phone_last4 ?? "?"} · {ctx.agent?.full_name} · <span className={n.status === "ok" ? "t-okc" : "t-warnc"}>● {NUMBER_STATUS[n.status]?.[0] ?? n.status}</span></> : <span className="muted">No number linked</span>}</span>
        </Sec>
        <Sec title="Leads" step={2} ok={ctx.leads > 0}>
          <span className="k">Will receive</span><span><b>{people}</b></span>
          <span className="k">With an address</span><span>{ctx.checked ? `${ctx.withAddress} of ${ctx.checked}${ctx.checked >= 200 ? " checked" : ""} (the rest see “${ADDRESS_FALLBACK}”)` : "—"}</span>
        </Sec>
        <Sec title="Messages" step={3} ok={msgProblem < 0}>
          {msgs.map((m, i) => { if (i) day += Number(m.delay_days) || 0; return [
            <span key={`k${i}`} className="k">{i + 1} · {i === 0 ? "launch day" : `day ${day}`}</span>,
            <span key={`v${i}`} className="wz-clip">{m.body.trim() ? fill(m.body, sample) : <span className="muted">Not written</span>}</span>,
          ]; })}
        </Sec>
        <Sec title="Schedule" step={4} ok={!!sch.days?.length}>
          <span className="k">Sends</span><span>{sch.days?.length ? `${daysSummary(sch.days)}, ${sch.start}–${sch.end}${sch.skip_holidays === false ? ", including public holidays" : ", skipping public holidays"}` : "Not set"}</span>
          <span className="k">Starts</span><span>{sch.start_date ? sch.start_date : "As soon as it’s launched"}</span>
        </Sec>
      </section>
      <aside className="wz-side">
        <div className="card wz-sum wz-next">
          <h3>What happens when you launch</h3>
          <div className="wz-srow"><span className="wz-d ok">1</span><div className="wz-v plain">Your {people} go into lemlist (about 6 a second).</div></div>
          <div className="wz-srow"><span className="wz-d ok">2</span><div className="wz-v plain">{isTest ? "It stays paused: test campaigns never send." : sch.start_date ? `Message 1 starts going out on ${sch.start_date}, inside the sending window.` : "Message 1 starts going out in the next sending window."}</div></div>
          <div className="wz-srow"><span className="wz-d ok">3</span><div className="wz-v plain">Replies land in the Inbox with an AI score. Hot ones go to Hot Leads.</div></div>
          <div className="wz-srow"><span className="wz-d w">!</span><div className="wz-v plain">After launch the messages can’t be changed. You can pause or stop it any time.</div></div>
        </div>
        {blockedNote && <p className="wz-tip">{blockedNote}</p>}
      </aside>
      <WizFoot back={() => go(4)} backLabel="Schedule" onDelete={onDelete}
        next={editable || c.launch_error ? launch : null} primary={isTest ? "btn-primary" : "btn-launch"}
        disabled={!ready || !canLaunch || launching || c.is_demo}
        nextLabel={launching ? "Launching…" : c.launch_error ? "Try launching again" : isTest ? "Test launch (no WhatsApp)" : `🚀 Launch to ${people}`}
        note={!ready ? <span className="muted small">Fix the items above to launch.</span> : blockedNote && !c.is_demo ? <span className="muted small">Launching isn’t open yet.</span> : null} />
    </div>
  );
}

// After a successful launch: a clear "you're live" with what happens next, instead of a small toast. (uxpeak: confirm the submit)
function Launched({ c, ctx, result, onWatch }) {
  const { profile } = useAuth();
  const first = (profile.role === "agent" ? profile.full_name : ctx.agent?.full_name)?.split(" ")[0];
  const sch = c.schedule ?? {};
  const waiting = result.stage === "waiting_start";
  return (
    <div className="wz-done">
      <div className="wz-big" aria-hidden="true">✓</div>
      <h1>{result.test ? "Test campaign is in lemlist" : waiting ? "All set" : `You’re live${first ? `, ${first}` : ""}`}</h1>
      <p className="wz-lead">
        {result.test ? `“${c.name}” and its leads are in lemlist as a paused test. Nothing will be sent.`
          : waiting ? `“${c.name}” is in lemlist and starts sending ${sch.start_date ? `on ${sch.start_date}` : "after the public holiday"}, inside the sending window.`
          : result.status === "running" ? `“${c.name}” is in lemlist and sends in the window (${daysSummary(sch.days)}, ${sch.start}–${sch.end}).`
          : `“${c.name}” is being set up in lemlist. Leads are still being added and sending starts as soon as they’re all in.`}
      </p>
      <div className="card wz-steps-done">
        <div><span className="wz-d ok">✓</span><div><b>{result.added != null ? `${Number(result.added).toLocaleString("en-ZA")} leads added to lemlist` : "Leads going into lemlist"}</b><div className="hint">{result.left > 0 ? `${result.left.toLocaleString("en-ZA")} more being added in the background` : result.failed ? `${result.failed} couldn’t be added; see the campaign page for why` : "Just now"}</div></div></div>
        {!result.test && <div><span className="wz-d">2</span><div><b>{waiting ? `Message 1 sends ${sch.start_date ? `on ${sch.start_date}` : "after the holiday"}` : "Message 1 starts sending"}</b><div className="hint">From the number ending {ctx.number?.phone_last4 ?? "?"}, a few minutes apart</div></div></div>}
        {!result.test && <div><span className="wz-d">3</span><div><b>Replies come to the Inbox</b><div className="hint">You’ll see a badge on the menu. Hot leads are picked out for you.</div></div></div>}
      </div>
      <div className="wz-done-btns">
        <button className="btn btn-primary" onClick={onWatch}>Watch it send</button>
        <Link className="btn" to="/inbox">Open the Inbox</Link>
        <Link className="btn btn-ghost" to="/campaigns?view=live">Back to Campaigns</Link>
      </div>
    </div>
  );
}

// ---------- After launch: progress and controls ----------
const LEAD_STATES = [["queued", "Waiting to send"], ["sent", "Sent"], ["delivered", "Delivered"], ["read", "Read"], ["replied", "Replied"], ["failed", "Failed"], ["stopped", "Stopped"]];
const STAGE_TEXT = { setup: "Setting up in lemlist", created: "Setting up in lemlist", steps: "Setting up in lemlist", senders: "Setting up in lemlist", leads: "Adding leads to lemlist", waiting_start: "Waiting for the start date or the end of a public holiday", done: "" };
function LivePanel({ c, canAct, reload }) {
  const toast = useToast();
  const [counts, setCounts] = useState(null);
  const [problems, setProblems] = useState([]);
  const [busy, setBusy] = useState("");
  const loadCounts = useCallback(async () => {
    const { data } = await supabase.from("leads").select("state, lemlist_error").eq("campaign_id", c.id).limit(10000);
    const k = {}; for (const l of data ?? []) k[l.state] = (k[l.state] ?? 0) + 1;
    setCounts(k);
    setProblems([...new Set((data ?? []).map((l) => l.lemlist_error).filter(Boolean))].slice(0, 3));
  }, [c.id]);
  useEffect(() => {
    loadCounts();
    const t = setInterval(() => { loadCounts(); if (c.status === "launching") reload(); }, c.status === "launching" ? 8000 : 30000);
    return () => clearInterval(t);
  }, [loadCounts, c.status, reload]);

  async function act(action) {
    const msg = { pause: "Pause sending? Leads keep their place and nothing more goes out until you resume.", resume: "Resume sending?", stop: "Stop this campaign for good? Leads who haven’t replied won’t get any more messages. This can’t be undone." }[action];
    if (!window.confirm(msg)) return;
    setBusy(action);
    try { await callFn("lemlist", { action, campaign_id: c.id }); toast({ pause: "Paused", resume: "Sending again", stop: "Stopped" }[action]); reload(); loadCounts(); }
    catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
  }
  const total = Object.values(counts ?? {}).reduce((a, b) => a + b, 0);
  const stage = c.status === "launching" ? STAGE_TEXT[c.launch_stage] : "";
  return (
    <section className="card" style={{ marginBottom: 18 }}>
      <div className="card-head">
        <div>
          <h2>{c.is_test && c.status !== "launching" ? (c.status === "stopped" ? "Test campaign (stopped)" : "Test campaign: in lemlist, not sending") : c.status === "launching" ? "Launching" : c.status === "running" ? "Sending" : c.status === "paused" ? (c.paused_reason === "holiday" ? "Paused for a public holiday" : "Paused") : c.status === "blocked" ? "Blocked" : c.status === "stopped" ? "Stopped" : c.status === "draft" ? "Launch didn’t finish" : "Finished"}</h2>
          <p className="muted small">
            {c.is_test && !stage ? "Created in lemlist without WhatsApp steps, with its leads and sending window. Open lemlist to check them. It can’t send." : stage || (c.status === "running" ? "lemlist sends inside the sending window. Anyone who replies stops getting messages and shows up in the Inbox." : c.paused_reason === "holiday" ? "It carries on by itself on the next working day." : "")}
            {c.launched_at && <> · Launched {fmtDateTime(c.launched_at)}</>}
          </p>
        </div>
        {canAct && (
          <div className="row">
            {c.status === "running" && <button className="btn btn-sm" onClick={() => act("pause")} disabled={!!busy}>{busy === "pause" ? "Pausing…" : "Pause"}</button>}
            {(c.status === "paused" || c.status === "blocked") && c.lemlist_campaign_id && !c.is_test && <button className="btn btn-sm btn-primary" onClick={() => act("resume")} disabled={!!busy}>{busy === "resume" ? "Resuming…" : "Resume"}</button>}
            {["running", "paused", "blocked", "launching"].includes(c.status) && c.lemlist_campaign_id && <button className="btn btn-sm btn-danger" onClick={() => act("stop")} disabled={!!busy}>{busy === "stop" ? "Stopping…" : "Stop"}</button>}
          </div>
        )}
      </div>
      {c.launch_error && <div className="note note-bad" style={{ marginBottom: 12 }}><strong>Something went wrong:</strong> {c.launch_error}{c.status === "draft" || c.status === "launching" ? " Fix it and use “Try launching again” on the Review step; nothing is sent twice." : ""}</div>}
      {counts && total > 0 && (
        <div className="lead-states">
          {[["ready", "Not in lemlist yet"], ...LEAD_STATES].filter(([k]) => counts[k]).map(([k, l]) => (
            <div key={k} className={`ls ls-${k}`}><span className="ls-n">{counts[k].toLocaleString("en-ZA")}</span><span className="ls-l">{l}</span></div>
          ))}
        </div>
      )}
      {problems.length > 0 && <p className="small muted" style={{ marginTop: 10 }}>Why some leads failed: {problems.join(" · ")}</p>}
    </section>
  );
}
