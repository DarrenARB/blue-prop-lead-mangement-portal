import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { must, supabase } from "../lib/supabase";
import { Badge, Empty, ErrorNote, Icon, ICONS, Spinner, useToast } from "../components/ui";
import { downloadShowcasePdf, loadShowcaseHistory } from "../lib/showcasePdf";
import { SignModal } from "./Showcases";

// Run a showcase live with the client (Super Admins): items grouped by where in the portal you show them, an
// "Open" link to that page (new tab, so this list stays put), and a big tick for each one as it's shown. Ticks save
// straight away. The sign-off PDF lists only what was ticked; signing moves those items to Signed off.
const CHAPTERS = [
  ["/lemlist", "lemlist integration", "The connection to lemlist, the WhatsApp numbers and who sends from each"],
  ["/campaigns/new", "Creating a campaign", "The guided setup, from who it’s for to launch, and the campaign appearing in lemlist"],
  ["/campaigns", "Campaigns and results", "The campaigns overview, a campaign’s page and its people"],
  ["/team", "Signing in, people and roles", "Sign-in, roles and what each person can see"],
  ["/inbox", "Inbox and hot leads", "Replies, AI scores and hot leads"],
  ["/dates", "Dates and follow-ups", "Follow-ups, birthdays and key dates"],
  ["/dnc", "Do Not Contact and Shotgun", "Opt-outs and one agent per lead"],
  ["/branches", "Branches and admin", "Branches, rules, audit log and the job card"],
  ["", "Everything else", ""],
];
const CODE_PAGE = {
  "FND-01": "/lemlist", "ADM-04": "/lemlist", "ADM-08": "/lemlist", "AGT-15": "/lemlist", "BRO-05": "/lemlist", "SUP-01": "/lemlist", "SUP-02": "/lemlist", "SUP-03": "/lemlist", "SUP-04": "/lemlist",
  "EXT-02": "/lemlist", "EXT-25": "/lemlist", "EXT-26": "/lemlist", "EXT-38": "/lemlist", "FND-03": "/lemlist",
  "AGT-01": "/campaigns/new", "AGT-02": "/campaigns/new", "AGT-03": "/campaigns/new", "AGT-04": "/campaigns/new", "AGT-05": "/campaigns/new", "AGT-06": "/campaigns/new", "AGT-07": "/campaigns/new", "AGT-08": "/campaigns/new",
  "EXT-28": "/campaigns/new", "EXT-30": "/campaigns/new", "EXT-33": "/campaigns/new", "EXT-35": "/campaigns/new", "EXT-14": "/campaigns/new", "EXT-21": "/campaigns/new",
  "AGT-09": "/campaigns", "AGT-10": "/campaigns", "AGT-11": "/campaigns", "AGT-12": "/campaigns", "AGT-13": "/campaigns", "ADM-06": "/campaigns", "ADM-09": "/campaigns", "BRO-03": "/campaigns", "BRO-04": "/campaigns",
  "EXT-15": "/campaigns", "EXT-36": "/campaigns", "EXT-37": "/campaigns",
  "FND-02": "/team", "ADM-02": "/team", "ADM-03": "/team", "ADM-05": "/team", "EXT-03": "/team", "EXT-04": "/team", "EXT-06": "/team", "EXT-10": "/team", "EXT-32": "/team", "EXT-34": "/team",
  "AGT-14": "/inbox", "AGT-16": "/inbox", "AGT-17": "/inbox", "AGT-18": "/inbox", "AGT-19": "/inbox", "AGT-20": "/inbox", "BRO-06": "/inbox", "BRO-08": "/inbox", "EXT-16": "/inbox",
  "AGT-21": "/dates", "AGT-22": "/dates", "AGT-23": "/dates", "AGT-24": "/dates", "BRO-09": "/dates", "EXT-19": "/dates", "EXT-20": "/dates",
  "ADM-10": "/dnc", "ADM-11": "/dnc", "ADM-12": "/dnc", "BRO-07": "/dnc", "EXT-12": "/dnc", "EXT-17": "/dnc", "EXT-18": "/dnc",
  "ADM-01": "/branches", "ADM-07": "/branches", "ADM-13": "/branches", "EXT-01": "/branches",
};
const OPEN_LABEL = { "/lemlist": "Open lemlist integration", "/campaigns/new": "Start a campaign", "/campaigns": "Open Campaigns", "/team": "Open People", "/inbox": "Open Inbox", "/dates": "Open Dates", "/dnc": "Open Do Not Contact", "/branches": "Open Branches" };
const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-ZA", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export default function ShowcaseRun() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const [all, setAll] = useState(null);
  const [plan, setPlan] = useState([]);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [sign, setSign] = useState(false);
  const [hideDone, setHideDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const [sc, items] = await Promise.all([
        supabase.from("showcases").select("*").order("held_on").order("created_at").then(must),
        supabase.from("plan_items").select("*").order("sort").then(must),
      ]);
      const list = (sc ?? []).map((s, i) => ({ ...s, number: i + 1 }));
      setAll(list); setPlan(items ?? []);
      // no id: the next showcase still to be signed (today or later first), else the latest
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });
      const pick = id ? list.find((s) => s.id === id) : list.find((s) => s.status !== "signed" && s.held_on >= today) ?? [...list].reverse().find((s) => s.status !== "signed") ?? list[list.length - 1];
      if (pick && !id) nav(`/showcase/${pick.id}`, { replace: true });
      if (pick) setRows(await supabase.from("showcase_items").select("*").eq("showcase_id", pick.id).then(must));
    } catch (e) { setError(e); }
  }, [id, nav]);
  useEffect(() => { load(); }, [load]);

  const s = all?.find((x) => x.id === id);
  const byCode = useMemo(() => Object.fromEntries(plan.map((p) => [p.code, p])), [plan]);
  const chapters = useMemo(() => {
    const out = CHAPTERS.map(([path, title, sub]) => ({ path, title, sub, items: [] }));
    for (const r of rows) {
      const p = byCode[r.code]; if (!p) continue;
      const path = CODE_PAGE[r.code] ?? "";
      (out.find((c) => c.path === path) ?? out[out.length - 1]).items.push({ ...r, p });
    }
    for (const c of out) c.items.sort((a, b) => (a.p.scope === "extra") - (b.p.scope === "extra") || a.p.sort - b.p.sort);
    return out.filter((c) => c.items.length);
  }, [rows, byCode]);

  if (error) return <ErrorNote error={error} />;
  if (!all) return <Spinner />;
  if (!all.length) return <div className="card"><Empty title="No showcase planned yet" action={<Link className="btn btn-primary" to="/plan?tab=showcases">Plan one on the Job card</Link>}>Plan a showcase on the Job card: pick the date and the built items you’ll show.</Empty></div>;
  if (!s) return <Spinner />;

  const signed = s.status === "signed";
  const shown = rows.filter((r) => r.shown).length;
  const pct = rows.length ? Math.round((shown / rows.length) * 100) : 0;

  async function tick(r, on = !r.shown) {
    if (signed) return;
    setRows((list) => list.map((x) => (x.code === r.code ? { ...x, shown: on, shown_at: on ? new Date().toISOString() : null } : x)));
    const { error } = await supabase.from("showcase_items").update({ shown: on, shown_at: on ? new Date().toISOString() : null }).eq("showcase_id", s.id).eq("code", r.code);
    if (error) { toast(error.message, "bad"); load(); }
  }
  async function tickAll(c, on) { for (const r of c.items) if (r.shown !== on) await tick(r, on); }
  async function pdf() {
    if (!shown) return toast("Tick what you’ve shown first. Only ticked items go on the sign-off.", "warn");
    setBusy("pdf");
    try {
      const shownCodes = rows.filter((r) => r.shown).map((r) => r.code);
      await downloadShowcasePdf({ ...s, codes: shownCodes }, plan.filter((p) => p.scope !== "extra"), plan.filter((p) => p.scope === "extra"), { number: s.number, history: await loadShowcaseHistory(supabase) });
    } catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
  }

  return (
    <div className="sr">
      <header className="sr-head">
        <div className="sr-title">
          <p className="eyebrow"><Link to="/plan?tab=showcases">Job card · Showcases</Link></p>
          <h1>{s.title}</h1>
          <p className="muted">{longDate(s.held_on)} · for {s.client_name}, {s.client_company} · presented by {s.presenter_name}</p>
        </div>
        <div className="sr-brand"><img src="./brand/impulsivity-logo.png" alt="Impulsivity" /></div>
      </header>
      <div className="sr-bar">
        {all.length > 1 && (
          <select className="select sr-pick" value={s.id} onChange={(e) => nav(`/showcase/${e.target.value}`)} aria-label="Showcase">
            {[...all].reverse().map((x) => <option key={x.id} value={x.id}>Showcase {x.number} · {x.held_on}{x.status === "signed" ? " · signed" : ""}</option>)}
          </select>
        )}
        {signed ? <Badge tone="ok">✓ Signed by {s.signed_by}</Badge> : <Badge tone="warn">Running · not signed yet</Badge>}
        <span className="fz-sp" />
        <label className="row small muted" style={{ gap: 6 }}><input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> Hide what’s been shown</label>
        {!signed && <Link className="btn btn-sm" to="/plan?tab=showcases">Change the items</Link>}
      </div>

      <section className="sr-progress" aria-label="Progress">
        <div className="sr-ring" style={{ "--p": `${pct * 3.6}deg` }}><span><b>{shown}</b><small>of {rows.length}</small></span></div>
        <div>
          <h2>{shown === rows.length && rows.length ? "Everything has been shown" : shown ? `${shown} shown, ${rows.length - shown} to go` : "Tick each item as you show it"}</h2>
          <p className="muted small">Ticks save straight away. The sign-off PDF is the whole job card: what was signed off before, what you ticked today, and what’s still to come.</p>
        </div>
      </section>

      {chapters.map((c, ci) => {
        const done = c.items.filter((r) => r.shown).length;
        const list = hideDone ? c.items.filter((r) => !r.shown) : c.items;
        return (
          <section key={c.path || "other"} className={`sr-ch ${done === c.items.length ? "done" : ""}`}>
            <div className="sr-ch-head">
              <span className="sr-num" aria-hidden="true">{done === c.items.length ? "✓" : ci + 1}</span>
              <div className="sr-ch-t"><h3>{c.title}</h3>{c.sub && <p className="muted small">{c.sub}</p>}</div>
              <span className="small muted">{done} of {c.items.length}</span>
              {c.path && <a className="btn btn-sm" href={`#${c.path}`} target="_blank" rel="noreferrer">{OPEN_LABEL[c.path] ?? "Open"} ↗</a>}
              {!signed && <button type="button" className="btn btn-sm btn-link" onClick={() => tickAll(c, done !== c.items.length)}>{done === c.items.length ? "Untick all" : "Tick all"}</button>}
            </div>
            {list.length > 0 && (
              <ul className="sr-items">
                {list.map((r) => (
                  <li key={r.code} className={r.shown ? "on" : ""}>
                    <button type="button" className="sr-tick" role="checkbox" aria-checked={r.shown} onClick={() => tick(r)} disabled={signed} aria-label={`${r.p.title}: ${r.shown ? "shown" : "not shown yet"}`}>
                      <span aria-hidden="true">✓</span>
                    </button>
                    <div className="sr-it" onClick={() => tick(r)}>
                      <div className="sr-it-top"><span className={`sr-code ${r.p.scope === "extra" ? "ex" : ""}`}>{r.code}</span><b>{r.p.title}</b>{r.p.scope === "extra" && <span className="sr-free">Extra · no cost</span>}</div>
                      {r.p.detail && <p>{r.p.detail}</p>}
                    </div>
                    {r.shown && r.shown_at && <span className="sr-when small muted">Shown {new Date(r.shown_at).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" })}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <div className="sr-foot">
        <span><b>{shown}</b> of {rows.length} shown</span>
        <span className="sr-footbar"><span style={{ width: `${pct}%` }} /></span>
        <button className="btn btn-primary" onClick={pdf} disabled={busy === "pdf"}><Icon d={ICONS.download} />{busy === "pdf" ? "Making PDF…" : "Download sign-off PDF"}</button>
        {!signed && <button className="btn" onClick={() => (shown ? setSign(true) : toast("Tick what you’ve shown first.", "warn"))}>Record signature</button>}
      </div>
      {sign && <SignModal showcase={s} onClose={() => setSign(false)} onSaved={(n) => { setSign(false); load(); toast(`Signed. ${n} item${n === 1 ? "" : "s"} moved to Signed off.`); }} />}
    </div>
  );
}
