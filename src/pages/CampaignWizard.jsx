import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { callFn, must, supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { ADDRESS_FALLBACK, NUMBER_STATUS, contactAddress, fmtDateTime, fmtPhone } from "../lib/format";
import { downloadCsv, guessField, parseCsv, readFile } from "../lib/csv";
import { Badge, ErrorNote, Icon, ICONS, Spinner, useToast } from "../components/ui";
import { CAMPAIGN_STATUS, DuplicateCampaign, GOALS, GOAL_ICON, NoNumberNote, agentsWithNumbers, canDuplicate, goalLabel, myNumber, suggestName, viewOf } from "./Campaigns";
import { Avatar } from "../components/Avatar";
import bgCoast from "../assets/campaign/coast.webp";
import bgCoastWide from "../assets/campaign/coast-wide.webp";
import bgCity from "../assets/campaign/city.webp";
import bgCityWide from "../assets/campaign/city-wide.webp";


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

const daysSummary = (days = []) => {
  const d = [...days].sort((a, b) => a - b);
  const name = (n) => DAYS.find((x) => x[0] === n)?.[1];
  const run = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  return run ? `${name(d[0])}–${name(d[d.length - 1])}` : d.map(name).join(", ");
};

// ============================================================================================
// Full-screen guided setup (Dec 2026): one step per screen, a photo with what's happening and
// why on the left, one to three big questions on the right. Agents aren't asked who it's for;
// they see that it's theirs. Admins choose the agent (with their number) on step 1.
// Launched campaigns open as a normal page with their progress and details.
// ============================================================================================
const FSTEPS = ["For", "Goal", "Audience", "Leads", "Messages", "Timing", "Launch"];
const PICS = { coast: [bgCoast, bgCoastWide], city: [bgCity, bgCityWide] };

export default function CampaignWizard() {
  const { id } = useParams();
  if (id === "new") return <NewCampaignFlow />;
  return <Wizard key={id} id={id} />; // a fresh wizard per campaign (e.g. after duplicating)
}

// The screen frame: photo + chapter text, progress, the questions, and the action bar.
function Focus({ n, chapter, reached = 0, go, onExit, onDelete, foot, children, wide }) {
  const [img, imgWide] = PICS[chapter.pic ?? "coast"];
  useEffect(() => {
    document.body.classList.add("fz-open");
    return () => document.body.classList.remove("fz-open");
  }, []);
  const body = useRef(null);
  useEffect(() => { body.current?.scrollTo?.(0, 0); }, [n, chapter.title]);
  return (
    <div className="fz" role="dialog" aria-modal="true" aria-label="Campaign setup">
      <aside className="fz-pic" style={{ "--fz-img": `url(${img})`, "--fz-img-wide": `url(${imgWide})`, "--fz-pos": chapter.pos ?? "50% 50%" }}>
        <div className="fz-wash" />
        <div className="fz-in">
          <div className="fz-brand"><img src="./brand/blue-property-group-logo.png" alt="Blue Property Group" /><span>{chapter.brand ?? "New campaign"}</span></div>
          <div className="fz-chap">
            <p className="fz-kick">{chapter.kick}</p>
            <h2>{chapter.title}</h2>
            {chapter.text && <p className="fz-text">{chapter.text}</p>}
            {chapter.why && <div className="fz-why">{chapter.why}</div>}
          </div>
        </div>
      </aside>
      <main className="fz-q">
        {n ? (
          <div className="fz-top">
            <span className="fz-stepn"><b>Step {n}</b> of {FSTEPS.length}</span>
            <ol className="fz-prog" aria-label="Progress">
              {FSTEPS.map((s, i) => {
                const k = i + 1;
                const st = k === n ? "c" : k < n || k <= reached ? "d" : "";
                return (
                  <li key={s}>
                    <button type="button" className={st} disabled={!go || !st || k === n} onClick={() => go(k)} aria-current={k === n ? "step" : undefined}
                      title={`${k}. ${s}`} aria-label={`Step ${k}: ${s}${st === "d" ? " (done)" : ""}`} />
                  </li>
                );
              })}
            </ol>
            {onDelete && <button type="button" className="fz-link" onClick={onDelete}>Delete draft</button>}
            <button type="button" className="fz-exit" onClick={onExit}>{onDelete === undefined && !go ? "Cancel" : "Save and finish later"}</button>
          </div>
        ) : null}
        <div className="fz-body" ref={body}><div className={`fz-col ${wide ? "wide" : ""}`}>{children}</div></div>
        {foot && <div className="fz-foot">{foot}</div>}
      </main>
    </div>
  );
}
function Foot({ back, auto, next, nextLabel, disabled, note, primary = "btn-primary" }) {
  return (
    <>
      {back && <button type="button" className="btn fz-back" onClick={back}><span aria-hidden="true">←</span> Back</button>}
      <span className="fz-sp">{note}</span>
      {auto && <SaveDraft auto={auto} />}
      {next && <button type="button" className={`btn ${primary} fz-next`} onClick={next} disabled={disabled}>{nextLabel}</button>}
    </>
  );
}
function Ask({ q, title, sub, children }) {
  return (
    <section className="fz-ask">
      {q && <p className="fz-qn">{q}</p>}
      <h1>{title}</h1>
      {sub && <p className="fz-sub">{sub}</p>}
      {children}
    </section>
  );
}

// ---------- the wizard for an existing draft ----------
function Wizard({ id }) {
  const { profile, isAdmin } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [c, setC] = useState(null);
  const [msgs, setMsgs] = useState(null);
  const [ctx, setCtx] = useState(null);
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
        supabase.from("profiles").select("id, full_name, avatar_url, branch_id").eq("id", camp.agent_id).maybeSingle().then(must),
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
        sample: (sample ?? []).map((l) => l.contact).find((x) => x && contactAddress(x)) ?? sample?.[0]?.contact ?? null,
        withAddress: (sample ?? []).filter((l) => contactAddress(l.contact)).length, checked: (sample ?? []).length,
        withComplex: (sample ?? []).filter((l) => l.contact?.complex).length,
      });
      setC(camp);
      if (!started.current) { started.current = true; setStep(Math.min(7, Math.max(1, camp.wizard_step))); }
    } catch (e) { setError(e); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <ErrorNote error={error} />;
  if (!c || !msgs || !ctx) return <Spinner />;

  if (c.status !== "draft") return <CampaignPage c={c} ctx={ctx} msgs={msgs} reload={load} dup={dup} setDup={setDup} />;

  const editable = isAdmin || c.agent_id === profile.id;
  if (!editable) return <CampaignPage c={c} ctx={ctx} msgs={msgs} reload={load} dup={dup} setDup={setDup} readOnlyDraft />;

  async function save(fields, quiet = true) {
    const { error } = await supabase.from("campaigns").update(fields).eq("id", c.id);
    if (error) { toast(error.message, "bad"); return false; }
    setC((x) => ({ ...x, ...fields }));
    if (!quiet) toast("Saved");
    return true;
  }
  async function saveMessages(list = msgs) {
    const { error } = await supabase.from("campaign_messages").upsert(list.map((m) => ({ campaign_id: c.id, position: m.position, body: m.body, delay_days: Number(m.delay_days) || 0 })), { onConflict: "campaign_id,position" });
    if (error) { toast(error.message, "bad"); return false; }
    return true;
  }
  function go(n) {
    setStep(n);
    if (n > c.wizard_step) save({ wizard_step: n });
  }
  const exit = () => nav("/campaigns?view=draft");
  const onDelete = async () => {
    if (!window.confirm(`Delete the draft “${c.name}” and its leads? This can’t be undone.`)) return;
    const { error } = await supabase.from("campaigns").delete().eq("id", c.id);
    if (error) return toast(error.message, "bad");
    toast("Draft deleted"); nav("/campaigns?view=draft");
  };
  const frame = { n: step, reached: c.wizard_step, go, onExit: exit, onDelete };
  const common = { c, ctx, msgs, frame, go, save, reload: load };

  if (launched) return <Launched c={c} ctx={ctx} result={launched} onWatch={() => { setLaunched(null); load(); }} />;
  if (step === 1) return <StepFor {...common} />;
  if (step === 2) return <StepGoal {...common} />;
  if (step === 3) return <StepAudience {...common} />;
  if (step === 4) return <StepLeads {...common} />;
  if (step === 5) return <StepMessages {...common} setMsgs={setMsgs} saveMessages={saveMessages} />;
  if (step === 6) return <StepTiming {...common} />;
  return <StepLaunch {...common} onLaunched={setLaunched} />;
}

// New campaign: only step 1 exists until "Let's start" creates the draft.
function NewCampaignFlow() {
  const nav = useNavigate();
  return <StepFor c={null} frame={{ n: 1, reached: 0, go: null, onExit: () => nav("/campaigns?view=draft") }} />;
}

// ---------- 1. Who it's for ----------
function StepFor({ c, ctx, frame, go, save, reload }) {
  const { profile, isAdmin, isFinLink } = useAuth();
  const nav = useNavigate();
  const [opts, setOpts] = useState(null);
  const [key, setKey] = useState(null);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState(null);
  const locked = !!c && ctx.leads > 0; // the agent/number can't change once leads are in (leads belong to the agent)

  useEffect(() => {
    (isAdmin ? agentsWithNumbers(isFinLink) : myNumber(profile.id).then((mine) => ({ mine })))
      .then((r) => {
        setOpts(r);
        if (!isAdmin) return;
        const cur = c && (r.options.find((o) => o.number_id && o.number_id === c.number_id) ?? r.options.find((o) => o.agent_id === c.agent_id && !c.number_id));
        setKey(cur?.key ?? (r.options.length === 1 ? r.options[0].key : null));
      })
      .catch(setError);
  }, [isAdmin, isFinLink, profile.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = isAdmin ? opts?.options.find((o) => o.key === key)
    : opts?.mine ? { number_id: opts.mine.id, agent_id: profile.id, person: profile, last4: opts.mine.phone_last4, status: opts.mine.status } : null;
  const self = !isAdmin || (c && c.agent_id === profile.id && locked);
  const first = profile.full_name?.split(" ")[0] ?? "";

  async function next() {
    setTried(true);
    if (locked) return go(2);
    if (!pick) return;
    setBusy(true); setError(null);
    try {
      if (!c) {
        const goal = "valuation";
        const row = await supabase.from("campaigns").insert({ name: suggestName(goal), goal, agent_id: pick.agent_id, number_id: pick.number_id, wizard_step: 2, brief: { goal, tone: "friendly" } }).select("id").single().then(must);
        await supabase.from("campaign_messages").insert([1, 2, 3].map((p) => ({ campaign_id: row.id, position: p, delay_days: p === 1 ? 0 : p === 2 ? 2 : 4 })));
        nav(`/campaigns/${row.id}`, { replace: true });
        return;
      }
      if (pick.agent_id !== c.agent_id || pick.number_id !== c.number_id) {
        if (!(await save({ agent_id: pick.agent_id, number_id: pick.number_id }))) { setBusy(false); return; }
        await reload();
      }
      go(2);
    } catch (e) { setError(e); setBusy(false); }
  }

  const chapter = isAdmin
    ? { pic: "coast", pos: "50% 62%", kick: "Let’s get started", title: "Who is this campaign for?",
        text: "Every campaign belongs to one agent. Messages go from their WhatsApp number, and replies land in their Inbox.",
        why: <><b>Why we ask:</b> each person on a list can only be one agent’s lead, so nobody at Blue PROP contacts the same person twice.</> }
    : { pic: "coast", pos: "50% 62%", kick: "Let’s get started", title: "Your next campaign, in about 5 minutes",
        text: "We’ll ask a few simple questions, help you write three WhatsApp messages, and check your list before anything is sent.",
        why: <><b>Nothing is sent until you press Launch</b> on the last step. You can stop at any point; we save as you go.</> };

  const howItWorks = (
    <Ask q="How it works" title="">
      <div className="fz-checks">
        <div><i>1</i><span><b>Tell us what you want</b> and who you’re messaging</span></div>
        <div><i>2</i><span><b>Upload your list.</b> We check every number for you</span></div>
        <div><i>3</i><span><b>Check your messages.</b> AI writes them, you approve them</span></div>
        <div><i>4</i><span><b>Pick when they go out</b>, then launch</span></div>
      </div>
    </Ask>
  );
  const canGo = locked || !!pick;
  return (
    <Focus {...frame} chapter={chapter}
      foot={<Foot next={opts ? next : null} disabled={busy || (opts && !canGo && !isAdmin)} nextLabel={busy ? "Setting up…" : c ? "Continue →" : "Let’s start →"}
        note={tried && !pick && isAdmin && !locked ? <span className="small wf-bad">Choose who it’s for.</span> : <span className="small muted">✓ Saved as you go</span>} />}>
      <ErrorNote error={error} />
      {!opts ? <Spinner /> : locked ? (
        <Ask q="This campaign is for" title={c.agent_id === profile.id ? `You, ${first}` : ctx.agent?.full_name ?? "The agent"}
          sub="It can’t move to another agent now that leads have been added: those people are this agent’s leads.">
          <ForCard person={ctx.agent} last4={ctx.number?.phone_last4} status={ctx.number?.status} self={c.agent_id === profile.id} />
        </Ask>
      ) : !isAdmin ? (
        opts.mine ? (
          <>
            <Ask q="This campaign is for" title={`You, ${first}`}>
              <ForCard person={profile} last4={opts.mine.phone_last4} status={opts.mine.status} self />
              <p className="fz-sub">Replies come straight to your Inbox, and the people on your list become your leads.</p>
            </Ask>
            {howItWorks}
          </>
        ) : <Ask title="You need a WhatsApp number first"><NoNumberNote self /></Ask>
      ) : opts.options.length === 0 ? (
        <Ask title="No agent can send yet"><NoNumberNote isAdmin without={opts.without} /></Ask>
      ) : (
        <>
          <Ask q="Question 1 of 1" title="Which agent is it for?" sub="Only agents with a WhatsApp number linked are shown. The campaign sends from that number.">
            <div className={`fz-opts g2 ${tried && !pick ? "fz-missing" : ""}`} role="radiogroup" aria-label="Agent">
              {opts.options.map((o) => (
                <button type="button" key={o.key} role="radio" aria-checked={key === o.key} className={`fz-opt fz-person ${key === o.key ? "on" : ""}`} onClick={() => setKey(o.key)}>
                  <Avatar person={o.person} size={46} />
                  <span className="fz-pt">
                    <b>{o.agent}{o.person?.id === profile.id ? " (you)" : ""}</b>
                    <small>{o.branch ? `${o.branch} · ` : ""}{o.number_id ? <>number ending {o.last4 ?? "?"} <span className={o.status === "ok" ? "t-okc" : "t-warnc"} title={NUMBER_STATUS[o.status]?.[0]}>●</span></> : "no number · test only, won’t send"}</small>
                  </span>
                </button>
              ))}
            </div>
            {opts.without.length > 0 && !opts.test && <p className="fz-sub small">Not listed (no WhatsApp number yet): {opts.without.map((x) => x.full_name).join(", ")}. Link one on <Link to="/lemlist">lemlist &amp; numbers</Link>.</p>}
          </Ask>
          {howItWorks}
        </>
      )}
    </Focus>
  );
}
function ForCard({ person, last4, status, self }) {
  return (
    <div className="fz-forme">
      <Avatar person={person} size={58} ring />
      <div>
        <b>{person?.full_name ?? "Agent"}{self ? "" : ""}</b>
        <div className={status === "ok" ? "t-okc small" : "t-warnc small"}>● Sends from {self ? "your" : "their"} WhatsApp number ending {last4 ?? "?"} · {NUMBER_STATUS[status]?.[0] ?? status ?? "no number"}</div>
      </div>
    </div>
  );
}

// ---------- 2. Goal ----------
function StepGoal({ c, frame, go, save }) {
  const [goal, setGoal] = useState(c.goal ?? "valuation");
  const stored = useStoredDraft();
  async function pick(k) {
    setGoal(k);
    const fields = { goal: k, brief: { ...c.brief, goal: k } };
    if (!c.brief?.custom_name) fields.name = suggestName(k); // the suggested name follows the goal until someone types their own
    if (await save(fields)) stored.saveNow();
  }
  return (
    <Focus {...frame} chapter={{ pic: "city", pos: "70% 60%", kick: "Step 2 · Your goal", title: "What do you want this campaign to do?",
      text: "Your goal shapes the messages AI writes for you, and how replies are scored.",
      why: <><b>Tip:</b> one clear goal per campaign gets more replies than trying to do everything at once.</> }}
      foot={<Foot back={() => go(1)} auto={stored} next={() => go(3)} nextLabel="Continue →" />}>
      <Ask q="Question 1 of 1" title="What’s it for?">
        <div className="fz-opts g2" role="radiogroup" aria-label="Goal">
          {GOALS.map(([k, l, d]) => (
            <button type="button" key={k} role="radio" aria-checked={goal === k} className={`fz-opt ${goal === k ? "on" : ""}`} onClick={() => pick(k)}>
              <span className="fz-ic" aria-hidden="true">{GOAL_ICON[k] ?? "•"}</span><b>{l}</b><small>{d}</small>
            </button>
          ))}
        </div>
      </Ask>
    </Focus>
  );
}

// ---------- 3. Who you're messaging, and the offer (feeds the AI) ----------
const AUD_EX = ["Homeowners in my area", "Past clients", "Landlords with rentals", "People who enquired online"];
const OFFER_EX = { valuation: ["A free valuation", "What similar homes nearby sold for", "A quick chat, no pressure"], listings: ["Buyers waiting for homes like theirs", "A free valuation", "Marketing that sells fast"], buyers: ["New listings before they go online", "Help finding the right home", "Bond pre-approval help"], rental: ["Reliable, vetted tenants", "Full rental management", "A free rental valuation"], other: ["A quick chat, no pressure", "Local market news", "A free valuation"] };
function StepAudience({ c, frame, go, save }) {
  const [f, setF] = useState({ audience: c.brief?.audience ?? "", offer: c.brief?.offer ?? "", tone: c.brief?.tone ?? "friendly" });
  const auto = useAutosave(f, (v) => save({ brief: { ...c.brief, goal: c.goal, audience: v.audience.trim(), offer: v.offer.trim(), tone: v.tone } }), true);
  const add = (k, ex) => setF((x) => ({ ...x, [k]: x[k].trim() ? x[k] : ex }));
  async function next() { await auto.saveNow(); go(4); }
  return (
    <Focus {...frame} chapter={{ pic: "coast", pos: "88% 25%", kick: "Step 3 · Your audience", title: "Tell us who you’re talking to",
      text: "A sentence or two in your own words. AI uses them to write messages that sound like you, not like a mass mailing.",
      why: <><b>Don’t overthink it.</b> Tap an example to start from it. You can also leave these blank and get general messages.</> }}
      foot={<Foot back={() => go(2)} auto={auto} next={next} nextLabel="Continue →" />}>
      <Ask q="Question 1 of 3" title="Who are you messaging?">
        <textarea className="textarea fz-ta" rows={2} value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })} placeholder="e.g. Homeowners in Durbanville who bought 5 or more years ago" aria-label="Who are you messaging?" />
        <div className="fz-ex">{AUD_EX.map((x) => <button type="button" key={x} onClick={() => add("audience", x)}>{x}</button>)}</div>
      </Ask>
      <Ask q="Question 2 of 3" title="What can you offer them?">
        <textarea className="textarea fz-ta" rows={2} value={f.offer} onChange={(e) => setF({ ...f, offer: e.target.value })} placeholder="e.g. A free valuation, and what similar homes nearby sold for this year" aria-label="What can you offer them?" />
        <div className="fz-ex">{(OFFER_EX[c.goal] ?? OFFER_EX.other).map((x) => <button type="button" key={x} onClick={() => add("offer", x)}>{x}</button>)}</div>
      </Ask>
      <Ask q="Question 3 of 3" title="How should it sound?">
        <div className="fz-opts g3" role="radiogroup" aria-label="Tone">
          {[["friendly", "Friendly", "Warm and personal, like a neighbour"], ["professional", "Professional", "Polished and to the point"], ["casual", "Casual", "Relaxed and chatty"]].map(([k, l, d]) => (
            <button type="button" key={k} role="radio" aria-checked={f.tone === k} className={`fz-opt ${f.tone === k ? "on" : ""}`} onClick={() => setF({ ...f, tone: k })}><b>{l}</b><small>{d}</small></button>
          ))}
        </div>
      </Ask>
    </Focus>
  );
}

// ---------- 4. Leads ----------
const LEAD_STATE_LABEL = { ready: ["Ready", "ok"], queued: ["In lemlist", "ok"], sent: ["Sent", "ok"], delivered: ["Delivered", "ok"], read: ["Read", "ok"], replied: ["Replied", "ok"], failed: ["Failed", "bad"], stopped: ["Stopped", "muted"], removed: ["Removed", "muted"] };
const TEMPLATE_CSV = "first_name,last_name,mobile,email,unit,complex,street_number,street,suburb\r\nThandi,Mokoena,082 555 0141,thandi@example.com,12,Red Complex,,,Durbanville\r\nPieter,van Wyk,+27 83 555 0199,,,,14,Oak Street,Bellville\r\nAisha,Patel,083 555 0123,,,,,,Table View";

function StepLeads({ c, ctx, frame, go, reload }) {
  const toast = useToast();
  const stored = useStoredDraft();
  const [file, setFile] = useState(null);
  const [map, setMap] = useState([]);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [listKey, setListKey] = useState(0);
  const [adding, setAdding] = useState(false);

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
      const used = new Set();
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
      setResult({ ...out, name: file.name }); setFile(null); setReplace(false); setAdding(false);
      toast(`${out.added.toLocaleString("en-ZA")} lead${out.added === 1 ? "" : "s"} added`);
      setListKey((k) => k + 1);
      reload();
    } catch (err) { setError(err); }
    finally { setBusy(false); }
  }
  const last = result ? { added: result.added, total: result.total, rejected: result.rejected, id: result.upload_id, name: result.name } : ctx.upload ? { added: ctx.upload.added, total: ctx.upload.total_rows, rejected: ctx.upload.rejected, id: ctx.upload.id, at: ctx.upload.created_at, name: ctx.upload.filename } : null;
  const rej = last?.rejected ?? {};
  const leftOut = Object.values(rej).reduce((a, b) => a + b, 0);
  const otherProblems = (rej.dnc ?? 0) + (rej.invalid_number ?? 0) + (rej.duplicate ?? 0) + (rej.already_in_campaign ?? 0);
  const fileInput = <input type="file" accept=".csv,text/csv,.txt" onChange={pick} className="sr-only" id="lead-file" />;
  const has = ctx.leads > 0;
  const mode = file ? "map" : has && !adding ? "done" : "upload";

  const chapter = mode === "done"
    ? { pic: "city", pos: "30% 70%", kick: "Step 4 · Your list", title: "Here’s who will get your messages", text: "Have a quick look. These are exactly the people your three messages will go to.",
        why: leftOut > 0 ? <><b>{leftOut.toLocaleString("en-ZA")} {leftOut === 1 ? "person was" : "people were"} left out</b>, and that’s normal: {[rej.shotgun && `${rej.shotgun} already another agent’s lead`, rej.dnc && `${rej.dnc} on Do Not Contact`, (rej.invalid_number || rej.duplicate || rej.already_in_campaign) && `${(rej.invalid_number ?? 0) + (rej.duplicate ?? 0) + (rej.already_in_campaign ?? 0)} with a number problem`].filter(Boolean).join(", ")}.</> : <><b>Everyone in your file passed the checks.</b></> }
    : mode === "map"
      ? { pic: "city", pos: "30% 70%", kick: "Step 4 · Your list", title: "Match your columns", text: "Tell us which column is which. We’ve guessed most of them for you.", why: <><b>Only the mobile number is required.</b> Names and addresses make each message personal.</> }
      : { pic: "city", pos: "30% 70%", kick: "Step 4 · Your list", title: "Upload the people you want to reach", text: "A spreadsheet saved as CSV, with at least a mobile number. Names and addresses make each message personal.", why: <><b>We check every number for you</b> before anything is added. You’ll see exactly who’s in and who isn’t, and why.</> };

  return (
    <Focus {...frame} chapter={chapter} wide={mode !== "upload"}
      foot={mode === "map"
        ? <Foot back={() => setFile(null)} next={upload} disabled={!hasPhone || busy} nextLabel={busy ? "Checking numbers…" : `Check and add ${file.rows.length.toLocaleString("en-ZA")} people →`} />
        : <Foot back={() => go(3)} auto={has ? stored : null} next={() => go(5)} disabled={!has} nextLabel={has ? "Looks right, continue →" : "Continue →"} note={!has ? <span className="small muted">Upload a list to continue.</span> : null} />}>
      <ErrorNote error={error} />
      {mode === "upload" && (
        <>
          <Ask q="Question 1 of 1" title={has ? "Add more people, or replace your list" : "Upload your list"}>
            <div className="fz-drop">
              {fileInput}
              <span className="fz-drop-ic" aria-hidden="true">⬆</span>
              <b>Choose a CSV file</b>
              <span className="hint">Up to 5,000 people. Not sure how to set it out? <button type="button" className="link-btn" onClick={() => downloadCsv("blue-prop-leads-template.csv", TEMPLATE_CSV)}>Download our template</button></span>
              <label htmlFor="lead-file" className="btn btn-primary">Choose a file</label>
              {has && <button type="button" className="link-btn" onClick={() => setAdding(false)}>Keep my current {ctx.leads.toLocaleString("en-ZA")} people</button>}
            </div>
          </Ask>
          <Ask q="What we check for you" title="">
            <div className="fz-checks ok">
              <div><i>✓</i><span><b>Numbers are real South African mobiles.</b> We change 082… to +27 for you</span></div>
              <div><i>✓</i><span><b>Nobody on Do Not Contact</b> gets a message</span></div>
              <div><i>✓</i><span><b>Nobody who is already another agent’s lead.</b> They go to the Shotgun list instead</span></div>
              <div><i>✓</i><span><b>No one twice</b>, even if they’re in the file more than once</span></div>
            </div>
          </Ask>
        </>
      )}
      {mode === "map" && (
        <Ask q={`${file.name} · ${file.rows.length.toLocaleString("en-ZA")} rows`} title="Which column is which?">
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
          {has && (
            <label className="row small" style={{ gap: 8 }}>
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              Replace the {ctx.leads.toLocaleString("en-ZA")} people already in this campaign (otherwise these are added to them)
            </label>
          )}
        </Ask>
      )}
      {mode === "done" && (
        <Ask q="Your list is checked" title={`${ctx.leads.toLocaleString("en-ZA")} ${ctx.leads === 1 ? "person is" : "people are"} ready`}>
          <div className="fz-stats">
            <div className="ok"><b>{ctx.leads.toLocaleString("en-ZA")}</b><span>Ready to message</span></div>
            <div className={rej.shotgun ? "w" : ""}><b>{(rej.shotgun ?? 0).toLocaleString("en-ZA")}</b><span>Already another agent’s lead</span></div>
            <div><b>{otherProblems.toLocaleString("en-ZA")}</b><span>Do Not Contact or number problem</span></div>
          </div>
          <div className="fz-filerow">
            <span>📄 <b>{last?.name ?? "Your upload"}</b> <span className="muted small">{last ? `${last.total.toLocaleString("en-ZA")} rows${last.at ? ` · uploaded ${fmtDateTime(last.at)}` : " · just now"}` : ""}</span></span>
            <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}>Add or replace people</button>
          </div>
          <LeadList key={listKey} c={c} uploadId={last?.id} leftOut={leftOut} total={ctx.leads} shotgun={rej.shotgun ?? 0} />
        </Ask>
      )}
    </Focus>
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

// ---------- 5. Messages: AI writes all three from steps 2–3, the agent approves them one at a time ----------
const MSG_Q = ["Happy with your first message?", "And your follow-up?", "And your last message?"];
const MSG_NAME = ["First message", "Follow-up", "Last message"];
function StepMessages({ c, ctx, msgs, setMsgs, saveMessages, frame, go }) {
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(null);
  const [idx, setIdx] = useState(() => { const i = msgs.findIndex((m) => !m.body.trim()); return i < 0 ? 0 : i; });
  const ta = useRef(null);
  const tried = useRef(false);
  const agentFirst = ctx.agent?.full_name?.split(" ")[0] ?? "";
  const auto = useAutosave(msgs, (v) => saveMessages(v), true);

  const update = (i, fields) => setMsgs((list) => list.map((m, j) => (j === i ? { ...m, ...fields } : m)));
  function insert(tag) {
    const el = ta.current; const body = msgs[idx].body;
    const s = el?.selectionStart ?? body.length, e = el?.selectionEnd ?? body.length;
    update(idx, { body: body.slice(0, s) + tag + body.slice(e) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(s + tag.length, s + tag.length); });
  }
  async function draft(ask) {
    if (ask && !window.confirm("Write all three messages again? Your current wording will be replaced.")) return;
    setBusy("draft"); setError(null);
    try {
      const out = await callFn("campaigns", { action: "draft_messages", brief: { ...c.brief, goal: c.goal }, agent_first_name: agentFirst, has_address: ctx.withAddress > 0, has_complex: ctx.withComplex > 0 });
      const list = msgs.map((m, i) => ({ ...m, body: out.messages[i] ?? m.body }));
      setMsgs(list); await saveMessages(list); setIdx(0);
    } catch (e) { setError(e); }
    finally { setBusy(""); }
  }
  // arriving with nothing written: AI drafts straight away, from the goal and the answers on step 3
  useEffect(() => { if (!tried.current && msgs.every((m) => !m.body.trim())) { tried.current = true; draft(false); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function rewrite(instruction) {
    setBusy("rw"); setError(null);
    try { const out = await callFn("campaigns", { action: "rewrite_message", body: msgs[idx].body, position: idx + 1, instruction }); update(idx, { body: out.body }); }
    catch (e) { setError(e); } finally { setBusy(""); }
  }
  async function approve() {
    if (!(await saveMessages())) return;
    if (idx < 2) setIdx(idx + 1);
    else go(6);
  }
  const m = msgs[idx];
  const bad = unknownTags(m.body);
  const len = m.body.length, max = LIMITS[idx + 1];
  const daysBefore = msgs.slice(1, idx + 1).reduce((a, x) => a + (Number(x.delay_days) || 0), 0);
  const writing = busy === "draft";
  return (
    <Focus {...frame} wide chapter={{ pic: "coast", pos: "40% 78%", kick: "Step 5 · Your messages", title: writing ? "Writing your messages…" : "We’ve written your three messages",
      text: "Based on your goal and your answers. Read each one, change anything you like, then approve it.",
      why: <><b>Message 1</b> goes to everyone. <b>2 and 3</b> only go to people who haven’t replied yet, and anyone who replies stops getting messages.</> }}
      foot={<Foot back={() => (idx > 0 ? setIdx(idx - 1) : go(4))} auto={auto} next={approve} disabled={writing || !m.body.trim() || bad.length > 0}
        nextLabel={idx < 2 ? `Approve, see message ${idx + 2} →` : "Approve, continue →"} />}>
      <ErrorNote error={error} />
      <div className="fz-dots" aria-label="Messages">
        {msgs.map((x, i) => (
          <span key={i} className="fz-dotwrap">
            {i > 0 && <span className="fz-arrow" aria-hidden="true">→</span>}
            <button type="button" className={`fz-dot ${i === idx ? "c" : i < idx ? "d" : ""}`} onClick={() => setIdx(i)} aria-current={i === idx ? "step" : undefined}>{i < idx ? "✓" : i + 1}</button>
            <span className="small muted">{i === 0 ? "Launch day" : `${daysText(x.delay_days)} later`}</span>
          </span>
        ))}
        <span className="fz-sp" />
        <button type="button" className="link-btn small" onClick={() => draft(true)} disabled={!!busy}>✨ Write all three again</button>
      </div>
      {writing ? (
        <div className="fz-writing"><Spinner label="Writing" /><p><b>AI is writing your messages</b><br /><span className="muted">Using your goal{c.brief?.audience ? ", who you’re messaging" : ""}{c.brief?.offer ? " and your offer" : ""}. This takes a few seconds.</span></p></div>
      ) : (
        <div className="fz-msg">
          <Ask q={`Message ${idx + 1} of 3 · ${idx === 0 ? "sends on launch day" : `day ${daysBefore}, only if they haven’t replied`}`} title={MSG_Q[idx]}>
            <textarea ref={ta} className="textarea fz-ta big" rows={6} value={m.body} onChange={(e) => update(idx, { body: e.target.value })} aria-label={`Message ${idx + 1}`}
              placeholder={idx === 0 ? "Hi {{firstName}}, it’s … from Blue PROP …" : idx === 1 ? "A friendly follow-up…" : "A polite last message…"} />
            <div className="fz-tools">
              <details className="wz-menu">
                <summary className="wz-tb">+ Add a detail ▾</summary>
                <div className="wz-menu-list">
                  {PLACEHOLDERS.map(([t, l]) => <button key={t} type="button" onClick={(e) => { insert(t); e.currentTarget.closest("details").open = false; }}>{l}<span className="muted small">{t}</span></button>)}
                </div>
              </details>
              {m.body.trim() && [["Shorter", "make it shorter"], ["Warmer", "make it warmer"], ["More professional", "more professional"], ["✨ Write another", "write a fresh alternative with the same purpose"]].map(([l, ins]) => (
                <button key={l} type="button" className="wz-tb ai" disabled={!!busy} onClick={() => rewrite(ins)}>{busy === "rw" ? "…" : l}</button>
              ))}
              <span className={`fz-count ${len > max ? "wf-bad" : ""}`}>{len} / {max}</span>
            </div>
            <p className="fz-sub small">Words in {"{{ }}"} fill in for each person: {"{{firstName}}"} becomes {ctx.sample?.first_name ?? "Thandi"}. The preview shows exactly what they’ll see.</p>
            {bad.length > 0 && <div className="note note-warn small">{bad.join(", ")} won’t be filled in. Use “Add a detail” to add one that works.</div>}
            {usesAddress(m.body) && ctx.checked > 0 && ctx.withAddress < ctx.checked && <div className="note note-warn small">{ctx.checked - ctx.withAddress} of {ctx.checked} people{ctx.checked >= 200 ? " checked" : ""} have no address, so they’ll see “{ADDRESS_FALLBACK}” instead.</div>}
            {idx > 0 && (
              <div className="fz-wait">⏱ Send it
                <input className="input wz-days" type="number" inputMode="numeric" min={1} max={30} value={m.delay_days} onFocus={(e) => e.target.select()}
                  onChange={(e) => update(idx, { delay_days: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })} aria-label={`Days before message ${idx + 1}`} />
                {Number(m.delay_days) === 1 ? "day" : "days"} after message {idx}, only to people who haven’t replied
              </div>
            )}
          </Ask>
          <div className="wa-phone fz-phone" aria-label="Preview on WhatsApp">
            <div className="wa-head">{ctx.agent?.full_name ?? "Agent"} · Blue PROP</div>
            <div className="wa-body">
              <p className="wa-note">Preview for {ctx.sample?.first_name ?? "Thandi"}{contactAddress(ctx.sample) ? ` at ${contactAddress(ctx.sample)}` : ""}</p>
              {m.body.trim() ? <div className="wa-bubble">{fill(m.body, ctx.sample)}</div> : <p className="wa-note">Your message appears here.</p>}
            </div>
          </div>
        </div>
      )}
    </Focus>
  );
}

// ---------- 6. Timing ----------
function StepTiming({ c, ctx, msgs, frame, go, save }) {
  const d = ctx.settings;
  const [s, setS] = useState({ days: c.schedule?.days ?? d.window_days ?? [1, 2, 3, 4, 5], start: c.schedule?.start ?? d.window_start ?? "08:00", end: c.schedule?.end ?? d.window_end ?? "17:00", start_date: c.schedule?.start_date ?? "", skip_holidays: c.schedule?.skip_holidays ?? d.skip_public_holidays ?? true });
  const [onDate, setOnDate] = useState(!!c.schedule?.start_date);
  const combos = [["Working hours", [1, 2, 3, 4, 5], "08:00", "17:00", "Most popular"], ["Longer days", [1, 2, 3, 4, 5, 6], "07:30", "19:00", ""]];
  const companyDays = d.window_days ?? [1, 2, 3, 4, 5];
  if (d.window_start && d.window_end && !combos.some((p) => p[2] === d.window_start && p[3] === d.window_end && same(p[1], companyDays))) combos.unshift(["Company hours", companyDays, d.window_start, d.window_end, "Set by your admin"]);
  const combo = combos.find((p) => same(p[1], s.days) && p[2] === s.start && p[3] === s.end);
  const [custom, setCustom] = useState(!combo);
  const today = localToday(d.timezone);
  const [hols, setHols] = useState([]);
  useEffect(() => { supabase.rpc("sa_public_holidays", { p_from: today, p_to: addDays(today, 90) }).then(({ data }) => setHols(data ?? [])); }, [today]);
  const maxDate = addYears(today, 1);
  const dateProblem = onDate && !s.start_date ? "Pick the day sending begins." : dateIssue(s.start_date, today, maxDate);
  const ok = (v) => v.days.length > 0 && v.start < v.end && !dateIssue(v.start_date, today, maxDate);
  const valid = ok(s) && !(onDate && !s.start_date);
  const auto = useAutosave(s, (v) => (ok(v) ? save({ schedule: { ...v, timezone: d.timezone } }) : "invalid"), true);
  async function next() { if (valid && (await save({ schedule: { ...s, timezone: d.timezone } }))) go(7); }
  const total = msgs.reduce((a, m, i) => a + (i ? Number(m.delay_days) || 0 : 0), 0);
  const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const nextHol = hols[0];
  return (
    <Focus {...frame} chapter={{ pic: "city", pos: "75% 30%", kick: "Step 6 · Timing", title: "When should your messages go out?",
      text: "Only inside the hours you choose, South African time. People reply more when messages arrive during the working day.",
      why: s.skip_holidays ? <><b>Public holidays are skipped</b> automatically.{nextHol ? <> Next one: {fmtDay(nextHol.day)}, {nextHol.name}.</> : null}</> : <><b>Holidays aren’t skipped</b> for this campaign.</> }}
      foot={<Foot back={() => go(5)} auto={auto} next={next} disabled={!valid} nextLabel="Continue →" note={!valid ? <span className="small wf-bad">{!s.days.length ? "Pick at least one day." : s.start >= s.end ? "The end time must be after the start time." : dateProblem}</span> : null} />}>
      <Ask q="Question 1 of 2" title="When should it start?">
        <div className="fz-opts g2" role="radiogroup" aria-label="Start">
          <button type="button" role="radio" aria-checked={!onDate} className={`fz-opt ${!onDate ? "on" : ""}`} onClick={() => { setOnDate(false); setS({ ...s, start_date: "" }); }}><b>As soon as I launch</b><small>The first messages go out in the next sending window</small></button>
          <button type="button" role="radio" aria-checked={onDate} className={`fz-opt ${onDate ? "on" : ""}`} onClick={() => setOnDate(true)}><b>On a date I choose</b><small>{s.start_date ? `Starts ${fmtDay(s.start_date)}` : "Good for planning around a show day"}</small></button>
        </div>
        {onDate && (
          <div className="wz-inline">
            <label htmlFor="sch-date" className="small">Start on</label>
            <input id="sch-date" className={`input ${dateProblem ? "input-bad" : ""}`} type="date" min={today} max={maxDate} value={s.start_date} aria-invalid={!!dateProblem} onChange={(e) => setS({ ...s, start_date: e.target.value })} style={{ maxWidth: 200 }} />
          </div>
        )}
      </Ask>
      <Ask q="Question 2 of 2" title="Which days and hours?">
        <div className="fz-opts g3" role="radiogroup" aria-label="Sending hours">
          {combos.map(([l, days, a, b, tag]) => {
            const on = !custom && same(days, s.days) && s.start === a && s.end === b;
            return <button type="button" key={l} role="radio" aria-checked={on} className={`fz-opt ${on ? "on" : ""}`} onClick={() => { setCustom(false); setS({ ...s, days, start: a, end: b }); }}><b>{l}</b><small>{daysSummary(days)} · {a}–{b}{tag ? <><br /><span className="t-okc">{tag}</span></> : null}</small></button>;
          })}
          <button type="button" role="radio" aria-checked={custom} className={`fz-opt ${custom ? "on" : ""}`} onClick={() => setCustom(true)}><b>Let me choose</b><small>{custom ? `${daysSummary(s.days) || "No days"} · ${s.start}–${s.end}` : "Pick days and times yourself"}</small></button>
        </div>
        {custom && (
          <div className="fz-custom">
            <div className="wz-chips" role="group" aria-label="Days">
              {DAYS.map(([n, l]) => <button type="button" key={n} className={`wz-chip ${s.days.includes(n) ? "on" : ""}`} aria-pressed={s.days.includes(n)} onClick={() => setS({ ...s, days: s.days.includes(n) ? s.days.filter((x) => x !== n) : [...s.days, n].sort() })}>{l}</button>)}
            </div>
            <div className="wz-inline">
              <label htmlFor="sch-a" className="small">From</label><input id="sch-a" className="input" type="time" value={s.start} onChange={(e) => setS({ ...s, start: e.target.value })} style={{ maxWidth: 140 }} />
              <label htmlFor="sch-b" className="small">until</label><input id="sch-b" className="input" type="time" value={s.end} onChange={(e) => setS({ ...s, end: e.target.value })} style={{ maxWidth: 140 }} />
            </div>
          </div>
        )}
        <div className="wz-hol">
          <button type="button" role="switch" aria-checked={!!s.skip_holidays} className={`wz-switch ${s.skip_holidays ? "on" : ""}`} onClick={() => setS({ ...s, skip_holidays: !s.skip_holidays })} aria-label="Skip South African public holidays"><span /></button>
          <div><b>Skip South African public holidays</b><div className="hint">{s.skip_holidays ? "Sending pauses on those days and carries on the next working day." : "Messages will also go out on public holidays."}</div></div>
        </div>
        <p className="fz-sub small">If someone doesn’t reply, message 2 follows {daysText(msgs[1]?.delay_days)} after the first and message 3 another {daysText(msgs[2]?.delay_days)} later: about {daysText(total)} from first to last.</p>
      </Ask>
    </Focus>
  );
}
const same = (a = [], b = []) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

// ---------- 7. Name, last check, launch ----------
function useLaunchCheck(c, ctx, msgs) {
  const { isFinLink, canSeeNumbers } = useAuth();
  const [canLaunch, setCanLaunch] = useState(null);
  const [testMode, setTestMode] = useState(false);
  useEffect(() => {
    supabase.rpc("can_launch").then(({ data }) => setCanLaunch(!!data));
    if (isFinLink) supabase.from("settings").select("test_without_whatsapp").eq("id", 1).single().then(({ data }) => setTestMode(!!data?.test_without_whatsapp));
  }, [isFinLink]);
  const n = ctx.number;
  const sch = c.schedule ?? {};
  const msgProblem = msgs.findIndex((m) => !m.body.trim() || unknownTags(m.body).length);
  const isTest = testMode && !(n && n.status === "ok");
  const today = localToday(ctx.settings?.timezone);
  const numbers = canSeeNumbers ? "/lemlist" : null;
  const problems = [
    !c.name?.trim() && { label: "Give the campaign a name", step: 7 },
    !isTest && !n && { label: `${ctx.agent?.full_name ?? "The agent"} has no WhatsApp number linked yet`, to: numbers },
    !isTest && n && n.agent_id !== c.agent_id && { label: `The chosen number is no longer linked to ${ctx.agent?.full_name ?? "this agent"}`, step: 1 },
    !isTest && n && n.status !== "ok" && { label: `The number isn’t sending normally (${NUMBER_STATUS[n.status]?.[0] ?? n.status})`, to: numbers },
    !ctx.leads && { label: "No people uploaded yet", step: 4 },
    msgProblem >= 0 && { label: !msgs[msgProblem].body.trim() ? `Message ${msgProblem + 1} is empty` : `Message ${msgProblem + 1} has a detail that won’t fill in (${unknownTags(msgs[msgProblem].body)[0]})`, step: 5 },
    !sch.days?.length && { label: "Sending days and times not set", step: 6 },
    sch.start_date && sch.start_date < today && { label: `The start date ${sch.start_date} has passed. Pick a new one or start on launch`, step: 6 },
  ].filter(Boolean);
  return { canLaunch, isTest, problems };
}

// Everything about the campaign in one list, with an Edit link per part when it's still a draft.
function Summary({ c, ctx, msgs, edit }) {
  const n = ctx.number; const sch = c.schedule ?? {};
  const rej = ctx.upload?.rejected ?? {};
  const leftOut = Object.values(rej).reduce((a, b) => a + b, 0);
  let day = 0;
  const Row = ({ k, step, children }) => <div className="fz-rvr"><span className="k">{k}</span><div className="v">{children}</div>{edit && <button type="button" className="link-btn" onClick={() => edit(step)}>Edit</button>}</div>;
  return (
    <div className="fz-rv">
      <Row k="For" step={1}><span className="fz-inline-person"><Avatar person={ctx.agent} size={26} />{ctx.agent?.full_name ?? "Agent"}{n ? ` · number ending ${n.phone_last4 ?? "?"}` : " · no number"}</span></Row>
      <Row k="Goal" step={2}>{goalLabel(c.goal)}{c.brief?.audience ? <div className="cell-sub">{c.brief.audience}{c.brief.offer ? ` · ${c.brief.offer}` : ""}</div> : null}</Row>
      <Row k="People" step={4}><span><b>{ctx.leads.toLocaleString("en-ZA")} ready</b>{leftOut ? <span className="muted"> · {leftOut.toLocaleString("en-ZA")} left out</span> : null}</span></Row>
      <Row k="Messages" step={5}>
        {msgs.map((m, i) => { if (i) day += Number(m.delay_days) || 0; return <div key={i} className="fz-rvmsg"><span className="muted small">{i === 0 ? "Launch day" : `Day ${day}, if no reply`}</span><span className="wz-clip">{m.body.trim() ? fill(m.body, ctx.sample) : <span className="muted">Not written</span>}</span></div>; })}
      </Row>
      <Row k="Timing" step={6}>{sch.days?.length ? `${sch.start_date ? `Starts ${sch.start_date}` : "Starts on launch"} · ${daysSummary(sch.days)} ${sch.start}–${sch.end}${sch.skip_holidays === false ? " · includes public holidays" : " · skips public holidays"}` : <span className="muted">Not set</span>}</Row>
    </div>
  );
}

function StepLaunch({ c, ctx, msgs, frame, go, save, reload, onLaunched }) {
  const toast = useToast();
  const [name, setName] = useState(c.name);
  const auto = useAutosave(name, (v) => (v.trim() ? save({ name: v.trim(), brief: { ...c.brief, custom_name: true } }) : "invalid"), true);
  const { canLaunch, isTest, problems } = useLaunchCheck({ ...c, name }, ctx, msgs);
  const [launching, setLaunching] = useState(false);
  const ready = problems.length === 0;
  const people = `${ctx.leads.toLocaleString("en-ZA")} ${ctx.leads === 1 ? "person" : "people"}`;
  const blockedNote = c.is_demo ? "Demo campaigns can’t be launched. They’re only examples."
    : canLaunch === false ? "Launching isn’t open yet. Fin-Link is testing the first launches; your campaign waits in Drafts until then." : null;
  async function launch() {
    if (!(await auto.saveNow())) return;
    if (isTest ? !window.confirm(`Test launch “${name}”? It goes into lemlist with its ${ctx.leads} lead(s) but nothing is sent.`) : !window.confirm(`Launch “${name}”? WhatsApp messages will go to ${people} from ${ctx.agent?.full_name ?? "the agent"}’s number.`)) return;
    setLaunching(true);
    try {
      const o = await callFn("lemlist", { action: "launch", campaign_id: c.id });
      window.dispatchEvent(new Event("bp:counts-changed"));
      onLaunched({ ...o, test: isTest });
    } catch (e) { toast(e.message, "bad"); reload(); setLaunching(false); }
  }
  return (
    <Focus {...frame} wide chapter={{ pic: "coast", pos: "50% 55%", kick: "Step 7 · Last check", title: ready ? "Ready when you are" : "Almost there",
      text: "Here’s everything in one place. Change anything with its Edit link, then launch.",
      why: isTest ? <><b>Test launch:</b> it goes into lemlist as “Portal TEST …” with its leads, without WhatsApp steps, and never sends.</>
        : <><b>When you launch:</b> your {people} go into lemlist, message 1 starts {c.schedule?.start_date ? `on ${c.schedule.start_date}` : "in the next sending window"}, and replies land in the Inbox with an AI score. After launch the messages can’t be changed, but you can pause or stop any time.</> }}
      foot={<Foot back={() => go(6)} auto={auto} next={launch} primary={isTest ? "btn-primary" : "btn-launch"}
        disabled={!ready || !canLaunch || launching || c.is_demo}
        nextLabel={launching ? "Launching…" : c.launch_error ? "Try launching again" : isTest ? "Test launch (no WhatsApp)" : `🚀 Launch to ${people}`}
        note={!ready ? <span className="small wf-bad">Fix the items above to launch.</span> : blockedNote ? <span className="small muted">{blockedNote}</span> : null} />}>
      {c.launch_error && <LivePanel c={c} canAct reload={reload} />}
      <Ask q="Question 1 of 1" title="Give it a name you’ll recognise" sub="We suggested one. Only you and your admins see it.">
        <input className={`input fz-name ${!name.trim() ? "input-bad" : ""}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-label="Campaign name" />
      </Ask>
      {problems.length > 0 && (
        <div className="wz-fix" role="alert">
          <b>{problems.length === 1 ? "One thing to fix before launching" : `${problems.length} things to fix before launching`}</b>
          <ul>{problems.map((p, i) => <li key={i}>{p.label}{p.step && p.step !== 7 ? <> · <button type="button" className="link-btn" onClick={() => go(p.step)}>Fix it</button></> : p.to ? <> · <Link to={p.to}>Open lemlist &amp; numbers</Link></> : p.step ? null : <span className="muted"> · an admin links it on lemlist &amp; numbers</span>}</li>)}</ul>
        </div>
      )}
      <Ask q="Your campaign" title="">
        <Summary c={c} ctx={ctx} msgs={msgs} edit={go} />
      </Ask>
    </Focus>
  );
}

// After launch: a full-screen "you're live" with what happens next.
function Launched({ c, ctx, result, onWatch }) {
  const { profile } = useAuth();
  const first = (c.agent_id === profile.id ? profile.full_name : ctx.agent?.full_name)?.split(" ")[0];
  const sch = c.schedule ?? {};
  const waiting = result.stage === "waiting_start";
  const title = result.test ? "Test campaign is in lemlist" : waiting ? "All set" : `You’re live${first ? `, ${first}` : ""}`;
  return (
    <Focus chapter={{ pic: "coast", pos: "50% 45%", kick: result.test ? "Test launch" : "Launched", title: c.agent_id === profile.id ? `Nice work, ${first}` : "Nice work", text: "Your campaign is on its way. Here’s what happens next.", brand: "Campaign launched" }}>
      <div className="fz-done">
        <div className="wz-big" aria-hidden="true">✓</div>
        <h1>{title}</h1>
        <p className="fz-sub">
          {result.test ? `“${c.name}” and its leads are in lemlist as a paused test. Nothing will be sent.`
            : waiting ? `“${c.name}” starts sending ${sch.start_date ? `on ${sch.start_date}` : "after the public holiday"}, inside the sending window.`
            : result.status === "running" ? `“${c.name}” sends ${daysSummary(sch.days)}, ${sch.start}–${sch.end}.`
            : `“${c.name}” is being set up. People are still being added and sending starts as soon as they’re all in.`}
        </p>
        <div className="fz-checks">
          <div><i>✓</i><span><b>{result.added != null ? `${Number(result.added).toLocaleString("en-ZA")} people added` : "People going into lemlist"}</b>{result.left > 0 ? ` · ${result.left.toLocaleString("en-ZA")} more being added` : ""}</span></div>
          {!result.test && <div><i>2</i><span><b>{waiting ? `Message 1 sends ${sch.start_date ? `on ${sch.start_date}` : "after the holiday"}` : "Message 1 starts going out"}</b> from the number ending {ctx.number?.phone_last4 ?? "?"}, a few minutes apart</span></div>}
          {!result.test && <div><i>3</i><span><b>Replies land in the Inbox.</b> You’ll see a badge, and hot leads are picked out for you</span></div>}
        </div>
        <div className="fz-done-btns">
          <button className="btn btn-primary" onClick={onWatch}>Watch it send</button>
          <Link className="btn" to="/inbox">Open the Inbox</Link>
          <Link className="btn btn-ghost" to="/campaigns?view=live">Back to Campaigns</Link>
        </div>
      </div>
    </Focus>
  );
}

// Launched (or someone else's) campaign: a normal page with its progress, controls and details.
function CampaignPage({ c, ctx, msgs, reload, dup, setDup, readOnlyDraft }) {
  const { profile, isAdmin } = useAuth();
  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow"><Link to={`/campaigns?view=${viewOf(c.status)}`}>Campaigns · {c.status === "draft" ? "Drafts" : viewOf(c.status) === "live" ? "Live" : "Finished"}</Link></p>
          <h1>{c.name} <Badge tone={CAMPAIGN_STATUS[c.status]?.[1]}>{CAMPAIGN_STATUS[c.status]?.[0]}</Badge>{c.is_test && <> <Badge tone="warn">Test</Badge></>}</h1>
          {readOnlyDraft && <p className="muted">You can view this draft, but only its agent or an admin can change it.</p>}
        </div>
        {canDuplicate(c, profile, isAdmin) && <button className="btn" onClick={() => setDup(true)}><Icon d={ICONS.copy} />Duplicate</button>}
      </div>
      {dup && <DuplicateCampaign campaign={c} onClose={() => setDup(false)} />}
      {c.status !== "draft" && <LivePanel c={c} canAct={isAdmin || c.agent_id === profile.id} reload={reload} />}
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Campaign details</h2>
        <Summary c={c} ctx={ctx} msgs={msgs} />
      </section>
      {ctx.leads > 0 && (
        <section className="card" style={{ marginTop: 18 }}>
          <h2 style={{ marginTop: 0 }}>People in this campaign</h2>
          <LeadList c={c} uploadId={ctx.upload?.id} leftOut={Object.values(ctx.upload?.rejected ?? {}).reduce((a, b) => a + b, 0)} total={ctx.leads} shotgun={ctx.upload?.rejected?.shotgun ?? 0} />
        </section>
      )}
    </>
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
