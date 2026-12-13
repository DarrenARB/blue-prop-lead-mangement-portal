import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { must, supabase } from "../lib/supabase";
import { GROUP_LABEL, PLAN_STATUS } from "../lib/format";
import { Badge, Empty, ErrorNote, Field, Icon, ICONS, Modal, Spinner, useToast } from "../components/ui";
import { downloadShowcasePdf, loadShowcaseHistory } from "../lib/showcasePdf";

// Showcases: each time the client is shown progress, a dated list of what was shown, an Impulsivity-branded PDF for
// the client (Gerrit Nel) to sign, and, once signed, everything on it moves to "Signed off".
// Admins can see them; only Super Admins create, change and record signatures.
const GROUP_ORDER = ["foundation", "agent", "admin", "owner", "support"];
const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-ZA", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = (d) => (d ? new Date(d).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "");
const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });

export default function Showcases({ items, extras, canEdit, onChanged }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [edit, setEdit] = useState(null); // showcase or {} for new
  const [sign, setSign] = useState(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const [sc, si] = await Promise.all([
        supabase.from("showcases").select("*").order("held_on").order("created_at").then(must),
        supabase.from("showcase_items").select("*").then(must),
      ]);
      setList((sc ?? []).map((s, i) => { const mine = (si ?? []).filter((x) => x.showcase_id === s.id); return { ...s, number: i + 1, codes: mine.map((x) => x.code), shownCodes: mine.filter((x) => x.shown).map((x) => x.code) }; }));
    } catch (e) { setError(e); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function pdf(s) {
    if (!s.shownCodes.length) return toast("Nothing is ticked as shown yet. Run the showcase and tick each item as you show it.", "warn");
    setBusy(s.id);
    try { await downloadShowcasePdf({ ...s, codes: s.shownCodes }, items, extras, { number: s.number, history: await loadShowcaseHistory(supabase) }); }
    catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
  }
  async function remove(s) {
    if (!window.confirm(`Delete the showcase of ${longDate(s.held_on)}? The items keep their status.`)) return;
    const { error } = await supabase.from("showcases").delete().eq("id", s.id);
    if (error) return toast(error.message, "bad");
    toast("Showcase deleted"); load();
  }

  if (error) return <ErrorNote error={error} />;
  if (!list) return <Spinner />;
  const all = [...items, ...extras];
  const byCode = Object.fromEntries(all.map((i) => [i.code, i]));
  return (
    <div className="sc">
      <div className="sc-intro">
        <div>
          <h2>Showcases</h2>
          <p className="muted small">Each time Blue PROP is shown progress: what was shown, a sign-off PDF in Impulsivity’s branding for {list[list.length - 1]?.client_name ?? "Gerrit Nel"} to sign, and once it’s signed, those items move to Signed off.</p>
        </div>
        {canEdit && <button className="btn btn-primary" onClick={() => setEdit({})}><Icon d={ICONS.plus} />New showcase</button>}
      </div>
      {list.length === 0 ? (
        <div className="card"><Empty title="No showcases yet" action={canEdit ? <button className="btn btn-primary" onClick={() => setEdit({})}>Plan the first showcase</button> : null}>Pick a date and the items you’ll show, then download the sign-off PDF.</Empty></div>
      ) : (
        <ol className="sc-list">
          {[...list].reverse().map((s) => {
            const shown = s.codes.map((c) => byCode[c]).filter(Boolean);
            const agreed = shown.filter((i) => i.scope !== "extra"), ex = shown.filter((i) => i.scope === "extra");
            return (
              <li key={s.id} className={`sc-card ${s.status}`}>
                <div className="sc-date"><span>{new Date(`${s.held_on}T12:00:00Z`).toLocaleDateString("en-ZA", { month: "short", timeZone: "UTC" })}</span><b>{Number(s.held_on.slice(8))}</b><span>{s.held_on.slice(0, 4)}</span></div>
                <div className="sc-main">
                  <div className="sc-top">
                    <span className="small muted">Showcase {s.number}</span>
                    {s.status === "signed" ? <Badge tone="ok">✓ Signed by {s.signed_by} · {shortDate(s.signed_at)}</Badge> : <Badge tone="warn">Waiting for signature</Badge>}
                  </div>
                  <h3>{s.title}</h3>
                  <p className="small muted" style={{ margin: 0 }}>{longDate(s.held_on)} · for {s.client_name}, {s.client_company} · presented by {s.presenter_name}</p>
                  <div className="sc-chips">
                    {agreed.slice(0, 14).map((i) => <span key={i.code} title={i.title}>{i.code}</span>)}
                    {agreed.length > 14 && <span>+{agreed.length - 14}</span>}
                    {ex.length > 0 && <span className="ex">+ {ex.length} extra{ex.length === 1 ? "" : "s"}</span>}
                  </div>
                  <p className="small" style={{ margin: 0 }}><b>{s.shownCodes.length}</b> of {s.codes.length} ticked as shown · {agreed.length} agreed item{agreed.length === 1 ? "" : "s"}{ex.length ? ` and ${ex.length} extra${ex.length === 1 ? "" : "s"}` : ""} planned</p>
                  <span className="sc-meter"><span style={{ width: `${s.codes.length ? (s.shownCodes.length / s.codes.length) * 100 : 0}%` }} /></span>
                </div>
                <div className="sc-actions">
                  {canEdit && <Link className="btn btn-primary" to={`/showcase/${s.id}`}>{s.status === "signed" ? "Open" : s.shownCodes.length ? "Carry on showing" : "Run the showcase"}</Link>}
                  <button className="btn" onClick={() => pdf(s)} disabled={busy === s.id}><Icon d={ICONS.download} />{busy === s.id ? "Making PDF…" : "Sign-off PDF"}</button>
                  {canEdit && s.status !== "signed" && <button className="btn" onClick={() => setSign(s)}>Record signature</button>}
                  {canEdit && s.status !== "signed" && <button className="btn btn-sm btn-link" onClick={() => setEdit(s)}>Edit</button>}
                  {canEdit && s.status !== "signed" && <button className="btn btn-sm btn-link" onClick={() => remove(s)}>Delete</button>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {edit && <ShowcaseModal showcase={edit} items={items} extras={extras} others={list.filter((x) => x.id !== edit.id)} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); toast("Showcase saved"); }} />}
      {sign && <SignModal showcase={sign} onClose={() => setSign(null)} onSaved={(n) => { setSign(null); load(); onChanged?.(); toast(`Signed. ${n} item${n === 1 ? "" : "s"} moved to Signed off.`); }} />}
    </div>
  );
}

// Pick the date and what's being shown. Only built items can be shown and signed off; items already signed off at an
// earlier showcase aren't offered again.
function ShowcaseModal({ showcase, items, extras, others, onClose, onSaved }) {
  const isNew = !showcase.id;
  const last = others[others.length - 1];
  const [f, setF] = useState({
    held_on: showcase.held_on ?? todayIso(), title: showcase.title ?? "Progress showcase", summary: showcase.summary ?? "",
    client_name: showcase.client_name ?? last?.client_name ?? "Gerrit Nel", client_company: showcase.client_company ?? last?.client_company ?? "Blue Property Group",
    presenter_name: showcase.presenter_name ?? last?.presenter_name ?? "Darren Arbuckle",
  });
  const elsewhere = new Set(others.flatMap((o) => o.codes));
  const can = (i) => i.status === "built" || (showcase.codes ?? []).includes(i.code);
  const [picked, setPicked] = useState(() => new Set(showcase.codes ?? [...items, ...extras].filter((i) => i.status === "built" && !elsewhere.has(i.code) && i.billing !== "internal").map((i) => i.code)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggle = (c) => setPicked((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });
  const groups = useMemo(() => [...GROUP_ORDER.map((g) => [GROUP_LABEL[g] ?? g, items.filter((i) => i.grp === g)]), ["Out-of-scope extras", extras.filter((e) => e.billing !== "internal")]].filter(([, r]) => r.length), [items, extras]);

  async function save() {
    setError(null);
    if (!f.held_on) return setError(new Error("Pick the date of the showcase."));
    if (!picked.size) return setError(new Error("Tick at least one item that you’re showing."));
    setBusy(true);
    try {
      const row = { ...f, summary: f.summary.trim() || null, title: f.title.trim() || "Progress showcase" };
      const id = isNew ? (await supabase.from("showcases").insert(row).select("id").single().then(must)).id
        : (await supabase.from("showcases").update({ ...row, updated_at: new Date().toISOString() }).eq("id", showcase.id).then(must), showcase.id);
      // keep the ticks of items that stay; add new ones unticked; drop the ones taken off
      const keep = (showcase.codes ?? []).filter((c) => picked.has(c));
      const gone = (showcase.codes ?? []).filter((c) => !picked.has(c));
      if (gone.length) await supabase.from("showcase_items").delete().eq("showcase_id", id).in("code", gone).then(must);
      const add = [...picked].filter((c) => !keep.includes(c));
      if (add.length) await supabase.from("showcase_items").insert(add.map((code) => ({ showcase_id: id, code }))).then(must);
      onSaved();
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Modal wide title={isNew ? "New showcase" : "Edit showcase"} sub="The date, who signs, and the items you’re showing. Only built items can be shown and signed off." onClose={onClose}
      footer={<><span className="small muted" style={{ marginRight: "auto" }}>{picked.size} item{picked.size === 1 ? "" : "s"} ticked</span><button className="btn" onClick={onClose} disabled={busy}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save showcase"}</button></>}>
      <div className="stack">
        <ErrorNote error={error} />
        <div className="sc-form">
          <Field label="Date" id="sc-date"><input id="sc-date" className="input" type="date" value={f.held_on} onChange={set("held_on")} /></Field>
          <Field label="Title" id="sc-title"><input id="sc-title" className="input" value={f.title} onChange={set("title")} placeholder="e.g. lemlist connection and campaigns" /></Field>
          <Field label="Signed by (client)" id="sc-client"><input id="sc-client" className="input" value={f.client_name} onChange={set("client_name")} /></Field>
          <Field label="Client company" id="sc-co"><input id="sc-co" className="input" value={f.client_company} onChange={set("client_company")} /></Field>
          <Field label="Presented by" id="sc-pres"><input id="sc-pres" className="input" value={f.presenter_name} onChange={set("presenter_name")} /></Field>
        </div>
        <Field label="Short summary (optional, printed at the top)" id="sc-sum"><textarea id="sc-sum" className="textarea" rows={2} value={f.summary} onChange={set("summary")} placeholder="e.g. We showed the portal connected to Blue PROP’s lemlist account and a campaign created in the portal appearing in lemlist." /></Field>
        <div className="sc-pick">
          {groups.map(([label, rows]) => (
            <fieldset key={label}>
              <legend>{label}</legend>
              {rows.map((i) => {
                const ok = can(i);
                const why = i.status === "signed_off" ? `Signed off ${shortDate(i.signed_off_at)}` : !ok ? (PLAN_STATUS[i.status]?.[0] ?? i.status) + (i.status === "in_progress" ? ` ${i.progress}%` : "") : elsewhere.has(i.code) ? "On another showcase too" : "Built";
                return (
                  <label key={i.code} className={`sc-row ${ok ? "" : "off"}`}>
                    <input type="checkbox" checked={picked.has(i.code)} disabled={!ok} onChange={() => toggle(i.code)} />
                    <span className="sc-code">{i.code}</span><span className="sc-t">{i.title}</span><span className="sc-why small muted">{why}</span>
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
      </div>
    </Modal>
  );
}

export function SignModal({ showcase, onClose, onSaved }) {
  const [by, setBy] = useState(showcase.client_name);
  const [on, setOn] = useState(showcase.held_on);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function save() {
    setBusy(true); setError(null);
    const { data, error } = await supabase.rpc("sign_showcase", { p_id: showcase.id, p_signed_by: by, p_signed_on: on });
    if (error) { setError(error); setBusy(false); return; }
    onSaved(data ?? 0);
  }
  return (
    <Modal title="Record the signature" sub="Do this once the client has signed the PDF. Every built item on this showcase moves to Signed off." onClose={onClose}
      footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !by.trim()}>{busy ? "Saving…" : "Mark as signed"}</button></>}>
      <div className="stack">
        <ErrorNote error={error} />
        <Field label="Signed by" id="sg-by"><input id="sg-by" className="input" value={by} onChange={(e) => setBy(e.target.value)} /></Field>
        <Field label="Signed on" id="sg-on"><input id="sg-on" className="input" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
        <p className="hint" style={{ margin: 0 }}>Keep the signed PDF with your records; the portal notes who signed and when.</p>
      </div>
    </Modal>
  );
}
