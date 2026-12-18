import { useCallback, useEffect, useMemo, useState } from "react";
import { must, supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { usePresentMode } from "../lib/present";
import { downloadJobCardPdf } from "../lib/jobCardPdf";
import { downloadValuePdf, loadValueData } from "../lib/valuePdf";
import Showcases from "./Showcases";
import { GROUP_LABEL, PLAN_STATUS, fmtDate, fmtR } from "../lib/format";
import { Badge, CopyButton, ErrorNote, Field, Icon, ICONS, Modal, Spinner, useToast } from "../components/ui";

const GROUP_ORDER = ["foundation", "agent", "admin", "owner", "support"];
const STATUS_FILTERS = [["all", "All"], ["not_started", "Not started"], ["in_progress", "In progress"], ["built", "Awaiting sign-off"], ["signed_off", "Signed off"]];

function readBasis() { try { return localStorage.getItem("plan-earned-basis") || "built"; } catch { return "built"; } }

export default function Plan() {
  const { isFinLink, profile } = useAuth();
  const [present] = usePresentMode(profile);
  // Values (prices, totals, money) are for Super Admins only, and hidden from them too in present mode
  const showMoney = isFinLink && !present;
  const toast = useToast();
  const [pdfBusy, setPdfBusy] = useState(false);
  const [items, setItems] = useState(null);
  const [payments, setPayments] = useState([]);
  const [draws, setDraws] = useState([]);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("all");
  const [group, setGroup] = useState("all");
  const [edit, setEdit] = useState(null);
  const [money, setMoney] = useState(null); // 'payment' | 'drawdown'
  const [update, setUpdate] = useState(false);
  const [basis, setBasis] = useState(readBasis);
  const [projectValue, setProjectValue] = useState(null);
  const [editValue, setEditValue] = useState(false);
  const [extras, setExtras] = useState([]);
  const [tab, setTab] = useState(() => (window.location.hash.includes("tab=showcases") ? "showcases" : "scope")); // scope | extras | showcases

  const load = useCallback(async () => {
    try {
      const it = await supabase.from("plan_items").select("*").order("sort").then(must);
      const st = await supabase.from("settings").select("project_value").eq("id", 1).maybeSingle().then(must);
      setProjectValue(Number(st?.project_value ?? 0));
      setItems(it.filter((i) => i.scope !== "extra"));
      setExtras(it.filter((i) => i.scope === "extra"));
      if (isFinLink) {
        setPayments(await supabase.from("plan_payments").select("*").order("received_on", { ascending: false }).then(must));
        setDraws(await supabase.from("plan_drawdowns").select("*").order("taken_on", { ascending: false }).then(must));
      }
    } catch (e) { setError(e); }
  }, [isFinLink]);
  useEffect(() => { load(); }, [load]);

  const t = useMemo(() => {
    if (!items) return null;
    const sum = (arr) => arr.reduce((s, i) => s + Number(i.price), 0);
    const by = (st) => items.filter((i) => i.status === st);
    const total = sum(items);
    const signed = sum(by("signed_off"));
    const built = sum(by("built"));
    const inProg = by("in_progress");
    const progValue = inProg.reduce((s, i) => s + Number(i.price) * (i.progress / 100), 0);
    const earned = basis === "signed" ? signed : signed + built;
    const paid = payments.reduce((s, p) => s + Number(p.amount), 0);
    const drawn = draws.reduce((s, d) => s + Number(d.amount), 0);
    const available = Math.max(0, Math.min(paid, earned) - drawn);
    return {
      total, signed, built, progValue, earned, paid, drawn, available,
      unpaidEarned: Math.max(0, earned - paid),
      paidAhead: Math.max(0, paid - earned),
      remaining: total - signed - built,
      counts: { all: items.length, not_started: by("not_started").length, in_progress: inProg.length, built: by("built").length, signed_off: by("signed_off").length },
      unpriced: items.filter((i) => Number(i.price) === 0).length,
    };
  }, [items, payments, draws, basis]);

  if (error) return <ErrorNote error={error} />;
  if (!items || !t) return <Spinner />;

  const gap = Math.round((projectValue ?? t.total) - t.total);
  const pct = (v) => (t.total ? (v / t.total) * 100 : 0);
  const shown = items.filter((i) => (filter === "all" || i.status === filter) && (group === "all" || i.grp === group));

  function setBasisSaved(v) { setBasis(v); try { localStorage.setItem("plan-earned-basis", v); } catch { /* ignore */ } }

  async function deleteMoney(table, row) {
    const { error } = await supabase.from(table).delete().eq("id", row.id);
    if (error) return toast(error.message, "bad");
    toast("Removed"); load();
  }

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Job card</p>
          <h1>{showMoney ? `${Math.round(pct(t.signed + t.built))}% of the build delivered` : `${t.counts.signed_off + t.counts.built} of ${t.counts.all} items delivered`}</h1>
          <p className="muted">
            {showMoney ? "The project value is split across every foundation and user story from the signed-off prototype (excl. VAT). Values are visible to Super Admins only." : "Every foundation and user story from the signed-off prototype, with where each one stands."}
            {isFinLink && !present ? " Only Fin-Link can change statuses and see the money panel." : " Fin-Link updates statuses as work is delivered."}
          </p>
        </div>
        <div className="row">
          <button className="btn" disabled={!!pdfBusy} onClick={async () => {
            setPdfBusy(true);
            try { await downloadJobCardPdf(items, extras); } catch (e) { toast(e.message, "bad"); } finally { setPdfBusy(false); }
          }}><Icon d={ICONS.download} />{pdfBusy === true ? "Making PDF…" : "Download PDF"}</button>
          {showMoney && <button className="btn" disabled={pdfBusy === "value"} title="Every signed-off item with its value, for sending to the client" onClick={async () => {
            setPdfBusy("value");
            try { await downloadValuePdf(await loadValueData(supabase)); } catch (e) { toast(e.message, "bad"); } finally { setPdfBusy(false); }
          }}><Icon d={ICONS.download} />{pdfBusy === "value" ? "Making PDF…" : "Signed-off work with values"}</button>}
          {showMoney && <button className="btn" onClick={() => setEditValue(true)}>Project value</button>}
          {showMoney && <button className="btn" onClick={() => setUpdate(true)}>Client update</button>}
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Job card sections">
        <button role="tab" aria-selected={tab === "scope"} className={`tab ${tab === "scope" ? "on" : ""}`} onClick={() => setTab("scope")}>
          Agreed scope <span className="tab-n">{items.length}</span>
        </button>
        <button role="tab" aria-selected={tab === "extras"} className={`tab ${tab === "extras" ? "on" : ""}`} onClick={() => setTab("extras")}>
          Out of scope extras <span className="tab-n">{extras.length}</span>
        </button>
        <button role="tab" aria-selected={tab === "showcases"} className={`tab ${tab === "showcases" ? "on" : ""}`} onClick={() => setTab("showcases")}>
          Showcases &amp; sign-off
        </button>
      </div>

      {tab === "showcases" && <Showcases items={items} extras={extras} canEdit={isFinLink && !present} onChanged={load} />}
      {tab === "extras" && <Extras extras={extras} scopeItems={items} isFinLink={isFinLink && !present} showMoney={showMoney} onChanged={load} />}

      {tab === "scope" && (<>

      {showMoney && gap !== 0 && (
        <div className="banner" role="alert" style={{ alignItems: "center" }}>
          <Icon d={ICONS.alert} />
          <div className="banner-text">
            <strong>The line items add up to {fmtR(t.total)}, which is {fmtR(Math.abs(gap))} {gap > 0 ? "less" : "more"} than the {fmtR(projectValue)} project value.</strong>
            <div className="small">Every story and component gets a share of the project value. Adjust item prices until nothing is left over{t.unpriced ? `; ${t.unpriced} item${t.unpriced > 1 ? "s have" : " has"} no price yet` : ""}.</div>
          </div>
          {isFinLink && <button className="btn btn-sm" onClick={() => setEditValue(true)}>Change project value</button>}
        </div>
      )}

      {/* ---------- progress ---------- */}
      <section className="card">
        {showMoney ? (
          <div className="grid g4">
            <div className="kpi hero">
              <div className="kpi-label">Project value</div>
              <div className="kpi-value">{fmtR(projectValue)}</div>
              <div className="kpi-sub">{gap === 0 ? `Fully allocated across ${t.counts.all} items` : `${fmtR(t.total)} allocated to ${t.counts.all} items`}</div>
            </div>
            <div className="kpi"><div className="kpi-label">Signed off</div><div className="kpi-value" style={{ color: "var(--ok)" }}>{fmtR(t.signed)}</div><div className="kpi-sub">{t.counts.signed_off} items</div></div>
            <div className="kpi"><div className="kpi-label">Built, awaiting sign-off</div><div className="kpi-value" style={{ color: "var(--warn)" }}>{fmtR(t.built)}</div><div className="kpi-sub">{t.counts.built} items</div></div>
            <div className="kpi"><div className="kpi-label">Still to deliver</div><div className="kpi-value">{fmtR(t.remaining)}</div><div className="kpi-sub">{t.counts.in_progress} in progress · {t.counts.not_started} not started</div></div>
          </div>
        ) : (
          <div className="grid g4">
            <div className="kpi hero">
              <div className="kpi-label">Agreed items</div>
              <div className="kpi-value">{t.counts.all}</div>
              <div className="kpi-sub">{t.counts.signed_off + t.counts.built} delivered so far</div>
            </div>
            <div className="kpi"><div className="kpi-label">Signed off</div><div className="kpi-value" style={{ color: "var(--ok)" }}>{t.counts.signed_off}</div><div className="kpi-sub">items</div></div>
            <div className="kpi"><div className="kpi-label">Built, awaiting sign-off</div><div className="kpi-value" style={{ color: "var(--warn)" }}>{t.counts.built}</div><div className="kpi-sub">items</div></div>
            <div className="kpi"><div className="kpi-label">Still to deliver</div><div className="kpi-value">{t.counts.in_progress + t.counts.not_started}</div><div className="kpi-sub">{t.counts.in_progress} in progress · {t.counts.not_started} not started</div></div>
          </div>
        )}
        {(() => {
          // the bar shares out by value for Super Admins, by number of items for everyone else
          const w = showMoney ? { s: pct(t.signed), b: pct(t.built), p: pct(t.progValue) }
            : { s: (t.counts.signed_off / t.counts.all) * 100, b: (t.counts.built / t.counts.all) * 100, p: (items.filter((i) => i.status === "in_progress").reduce((a, i) => a + i.progress / 100, 0) / t.counts.all) * 100 };
          return (
            <div className="bar" style={{ marginTop: 18, height: 14 }} aria-label="Build delivered">
              <span className="s-signed" style={{ width: `${w.s}%` }} />
              <span className="s-built" style={{ width: `${w.b}%` }} />
              <span className="s-prog" style={{ width: `${w.p}%` }} />
            </div>
          );
        })()}
        <div className="legend" style={{ marginTop: 8 }}>
          <span><i style={{ background: "var(--ok)" }} />Signed off</span>
          <span><i style={{ background: "#E2A33A" }} />Built, awaiting sign-off</span>
          <span><i style={{ background: "var(--brand)", opacity: .55 }} />In progress{showMoney ? ` (by % done, ${fmtR(t.progValue)})` : " (by % done)"}</span>
        </div>
      </section>

      {/* ---------- money (Fin-Link only) ---------- */}
      {showMoney && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>What you can draw</h2>
              <p className="muted small">You can draw what Blue PROP has paid, up to the value of the work delivered, minus what you’ve already drawn. Visible to Fin-Link only.</p>
            </div>
            <div className="row">
              <label className="small muted" htmlFor="basis">Count as earned</label>
              <select id="basis" className="select" style={{ width: "auto", minHeight: 36, fontSize: 14 }} value={basis} onChange={(e) => setBasisSaved(e.target.value)}>
                <option value="built">Built + signed off</option>
                <option value="signed">Signed off only</option>
              </select>
            </div>
          </div>
          <div className="grid g2">
            <div>
              <div className="money-row"><span>Paid by Blue PROP</span><strong>{fmtR(t.paid)}</strong></div>
              <div className="money-row"><span>Earned (work {basis === "signed" ? "signed off" : "built or signed off"})</span><strong>{fmtR(t.earned)}</strong></div>
              <div className="money-row"><span>Drawn so far</span><strong>− {fmtR(t.drawn)}</strong></div>
              <div className="money-row money-total"><span><strong>Available to draw now</strong></span><strong style={{ color: "var(--ok)" }}>{fmtR(t.available)}</strong></div>
              {t.paidAhead > 0 && <p className="note note-info" style={{ marginTop: 10 }}>{fmtR(t.paidAhead)} has been paid ahead of delivery. It becomes available as more items are {basis === "signed" ? "signed off" : "built"}.</p>}
              {t.unpaidEarned > 0 && <p className="note note-warn" style={{ marginTop: 10 }}>{fmtR(t.unpaidEarned)} of delivered work hasn’t been paid yet. Worth invoicing.</p>}
            </div>
            <div className="stack">
              <div>
                <div className="row spread"><h3>Client payments</h3><button className="btn btn-sm" onClick={() => setMoney("payment")}><Icon d={ICONS.plus} className="ic ic-s" />Add</button></div>
                {payments.length === 0 ? <p className="muted small" style={{ marginTop: 6 }}>No payments recorded yet.</p> : payments.map((p) => (
                  <div key={p.id} className="money-row small"><span>{fmtDate(p.received_on)}{p.note ? ` · ${p.note}` : ""}</span><span className="row"><strong>{fmtR(p.amount)}</strong><button className="btn-link small" onClick={() => deleteMoney("plan_payments", p)} aria-label="Remove payment">Remove</button></span></div>
                ))}
              </div>
              <div>
                <div className="row spread"><h3>Your drawdowns</h3><button className="btn btn-sm" onClick={() => setMoney("drawdown")}><Icon d={ICONS.plus} className="ic ic-s" />Add</button></div>
                {draws.length === 0 ? <p className="muted small" style={{ marginTop: 6 }}>Nothing drawn yet.</p> : draws.map((d) => (
                  <div key={d.id} className="money-row small"><span>{fmtDate(d.taken_on)}{d.note ? ` · ${d.note}` : ""}</span><span className="row"><strong>{fmtR(d.amount)}</strong><button className="btn-link small" onClick={() => deleteMoney("plan_drawdowns", d)} aria-label="Remove drawdown">Remove</button></span></div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ---------- items ---------- */}
      <section className="card">
        <div className="card-head">
          <div className="filters" role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map(([k, l]) => (
              <button key={k} className={`chip ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{l} · {t.counts[k]}</button>
            ))}
          </div>
          <select className="select" style={{ width: "auto", minHeight: 36, fontSize: 14 }} value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Filter by area">
            <option value="all">All areas</option>
            {GROUP_ORDER.map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}
          </select>
        </div>

        {GROUP_ORDER.filter((g) => group === "all" || g === group).map((g) => {
          const rows = shown.filter((i) => i.grp === g);
          if (!rows.length) return null;
          const all = items.filter((i) => i.grp === g);
          const done = all.filter((i) => i.status === "built" || i.status === "signed_off");
          return (
            <div key={g}>
              <div className="group-head">
                <h3>{GROUP_LABEL[g]}</h3>
                <span className="muted small">{done.length} of {all.length} delivered{showMoney ? ` · ${fmtR(done.reduce((s, i) => s + Number(i.price), 0))} of ${fmtR(all.reduce((s, i) => s + Number(i.price), 0))}` : ""}</span>
              </div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th style={{ width: 84 }}>ID</th><th>What we build</th>{showMoney && <th className="num">Value</th>}<th>Status</th>{isFinLink && !present && <th></th>}</tr></thead>
                  <tbody>
                    {rows.map((i) => (
                      <tr key={i.code}>
                        <td className="code">{i.code}</td>
                        <td>
                          <div className="cell-title">{i.title}</div>
                          <div className="cell-sub">{i.detail}</div>
                          {i.notes && <div className="cell-sub" style={{ color: "var(--brand)", marginTop: 2 }}>Note: {i.notes}</div>}
                          {i.remaining && !DONE.includes(i.status) && <div className="left-todo"><strong>Still to do:</strong> {i.remaining}</div>}
                        </td>
                        {showMoney && <td className="num">{Number(i.price) ? fmtR(i.price) : <span className="muted">Not priced</span>}</td>}
                        <td>
                          <Badge tone={PLAN_STATUS[i.status][1]}>{PLAN_STATUS[i.status][0]}{i.status === "in_progress" ? ` · ${i.progress}%` : ""}</Badge>
                          {i.signed_off_at ? <div className="cell-sub">Signed off {fmtDate(i.signed_off_at)}</div> : i.built_at ? <div className="cell-sub">Built {fmtDate(i.built_at)}</div> : null}
                        </td>
                        {isFinLink && !present && <td className="num"><button className="btn btn-sm" onClick={() => setEdit(i)}>Update</button></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
        {shown.length === 0 && <p className="muted" style={{ padding: 16 }}>Nothing matches this filter.</p>}
      </section>

      </>)}

      {editValue && <ProjectValueModal value={projectValue} allocated={t.total} onClose={() => setEditValue(false)} onSaved={() => { setEditValue(false); load(); toast("Project value saved"); }} />}
      {edit && <EditItem item={edit} projectValue={projectValue} allocated={t.total} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); toast("Saved"); }} />}
      {money && <MoneyModal kind={money} onClose={() => setMoney(null)} onSaved={() => { setMoney(null); load(); toast(money === "payment" ? "Payment recorded" : "Drawdown recorded"); }} />}
      {update && <ClientUpdate items={items} extras={extras} totals={t} onClose={() => setUpdate(false)} />}
    </>
  );
}

const DONE = ["built", "signed_off"];

function EditItem({ item, projectValue, allocated, onClose, onSaved }) {
  const [f, setF] = useState({ status: item.status, progress: item.progress, price: item.price, notes: item.notes ?? "", remaining: item.remaining ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    const { error } = await supabase.from("plan_items").update({
      status: f.status,
      progress: f.status === "in_progress" ? Math.max(0, Math.min(99, Number(f.progress) || 0)) : f.progress,
      price: Number(f.price) || 0,
      notes: f.notes.trim() || null,
      remaining: DONE.includes(f.status) ? null : f.remaining.trim() || null, // nothing left once built
    }).eq("code", item.code);
    setBusy(false);
    if (error) return setError(error);
    onSaved();
  }
  return (
    <Modal title={`${item.code} · ${item.title}`} sub={item.detail} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="item-form" disabled={busy}>{busy ? "Saving…" : "Save"}</button></>}>
      <form id="item-form" className="stack" onSubmit={submit}>
        <div className="seg">
          {Object.entries(PLAN_STATUS).map(([k, [l]]) => (
            <label key={k} className={f.status === k ? "on" : ""}>
              <input type="radio" name="st" value={k} checked={f.status === k} onChange={() => setF({ ...f, status: k })} />
              <span className="t">{l}</span>
            </label>
          ))}
        </div>
        {f.status === "in_progress" && (
          <Field label="How far along?" id="it-prog">
            <span className="row" style={{ gap: 8 }}><input id="it-prog" className="input" type="number" inputMode="numeric" min="0" max="99" step="1" value={f.progress} onChange={(e) => setF({ ...f, progress: e.target.value })} style={{ width: 100 }} /><span className="muted">%</span></span>
          </Field>
        )}
        <Field label="Value (R, excl. VAT)" id="it-price" hint={(() => {
          const after = allocated - Number(item.price) + (Number(f.price) || 0);
          const left = projectValue - after;
          return left === 0 ? `Items will total ${fmtR(after)}, exactly the project value.` : `Items will total ${fmtR(after)}: ${fmtR(Math.abs(left))} ${left > 0 ? "left to allocate" : "over the project value"}. Balance it on another item.`;
        })()}>
          <input id="it-price" className="input" type="number" min="0" step="50" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        </Field>
        <Field label="Note" id="it-notes" hint="Shown to the client on this page and in client updates.">
          <textarea id="it-notes" className="textarea" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
        {!DONE.includes(f.status) && (
          <Field label="Still to do" id="it-left" hint="Shown in red on the job card. Cleared automatically when the item is built.">
            <textarea id="it-left" className="textarea" value={f.remaining} onChange={(e) => setF({ ...f, remaining: e.target.value })} />
          </Field>
        )}
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}

function ProjectValueModal({ value, allocated, onClose, onSaved }) {
  const [v, setV] = useState(String(value ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault();
    const n = Number(String(v).replace(/[^\d.]/g, ""));
    if (!n) return setError("Enter the project value.");
    setBusy(true); setError(null);
    const { error } = await supabase.from("settings").update({ project_value: n }).eq("id", 1);
    setBusy(false);
    if (error) return setError(error);
    onSaved();
  }
  return (
    <Modal title="Project value" sub="The total the project is worth. Every story and component is a share of it." onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="pv-form" disabled={busy}>Save</button></>}>
      <form id="pv-form" className="stack" onSubmit={submit}>
        <Field label="Project value (R, excl. VAT)" id="pv" hint={`Items currently total ${fmtR(allocated)}.`}>
          <input id="pv" className="input" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} required />
        </Field>
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}

function MoneyModal({ kind, onClose, onSaved }) {
  const [f, setF] = useState({ date: new Date().toISOString().slice(0, 10), amount: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault();
    const amount = Number(String(f.amount).replace(/[^\d.]/g, ""));
    if (!amount) return setError("Enter an amount.");
    setBusy(true); setError(null);
    const row = kind === "payment"
      ? { received_on: f.date, amount, note: f.note.trim() || null }
      : { taken_on: f.date, amount, note: f.note.trim() || null };
    const { error } = await supabase.from(kind === "payment" ? "plan_payments" : "plan_drawdowns").insert(row);
    setBusy(false);
    if (error) return setError(error);
    onSaved();
  }
  return (
    <Modal title={kind === "payment" ? "Record a client payment" : "Record a drawdown"} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="money-form" disabled={busy}>Save</button></>}>
      <form id="money-form" className="stack" onSubmit={submit}>
        <div className="grid g2">
          <Field label="Date" id="m-date"><input id="m-date" className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
          <Field label="Amount (R)" id="m-amt"><input id="m-amt" className="input" inputMode="decimal" placeholder="50 000" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
        </div>
        <Field label="Note (optional)" id="m-note"><input id="m-note" className="input" placeholder={kind === "payment" ? "Deposit, invoice INV-001" : "Transferred to personal account"} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}

function ClientUpdate({ items, extras = [], totals, onClose }) {
  const [since, setSince] = useState("");
  const inRange = (iso) => !since || (iso && iso.slice(0, 10) >= since);
  const line = (i) => `• ${i.code}  ${i.title}${Number(i.price) ? ` (${fmtR(i.price)})` : ""}`;
  const signed = items.filter((i) => i.status === "signed_off" && inRange(i.signed_off_at));
  const built = items.filter((i) => i.status === "built" && inRange(i.built_at));
  const prog = items.filter((i) => i.status === "in_progress");
  const delivered = totals.signed + totals.built;
  const text = [
    `Blue PROP WhatsApp Portal: progress update, ${fmtDate(new Date().toISOString())}`,
    "",
    `Delivered so far: ${fmtR(delivered)} of ${fmtR(totals.total)} (${Math.round((delivered / totals.total) * 100)}%).`,
    "",
    built.length ? `Built and ready for your sign-off${since ? " (since " + fmtDate(since) + ")" : ""}:\n${built.map(line).join("\n")}` : null,
    signed.length ? `Signed off${since ? " (since " + fmtDate(since) + ")" : ""}:\n${signed.map(line).join("\n")}` : null,
    prog.length ? `In progress:\n${prog.map((i) => `${line(i)}, about ${i.progress}% done`).join("\n")}` : null,
    (() => {
      const ex = extras.filter((e) => e.billing !== "internal" && (e.status === "built" || e.status === "signed_off") && inRange(e.built_at));
      if (!ex.length) return null;
      return `Extra improvements added outside the agreed scope${since ? " (since " + fmtDate(since) + ")" : ""}:\n${ex.map((e) => `• ${e.code}  ${e.title}${e.billing === "chargeable" && Number(e.price) ? ` (${fmtR(e.price)}, quoted separately)` : " (no extra cost)"}`).join("\n")}`;
    })(),
    "",
    "Please test the items awaiting sign-off and let us know if they can be signed off.",
  ].filter((x) => x !== null).join("\n\n").replace(/\n{3,}/g, "\n\n");
  return (
    <Modal title="Client update" sub="A ready-to-send summary of delivered stories. Prices are as quoted." onClose={onClose} wide
      footer={<><CopyButton text={text} label="Copy update" className="btn btn-primary" /><button className="btn" onClick={onClose}>Close</button></>}>
      <Field label="Only include items delivered since (optional)" id="cu-since">
        <input id="cu-since" className="input" type="date" value={since} onChange={(e) => setSince(e.target.value)} style={{ maxWidth: 220 }} />
      </Field>
      <pre className="update">{text}</pre>
    </Modal>
  );
}


const BILLING = {
  not_charged: ["No extra cost", "ok"],
  chargeable: ["Chargeable", "warn"],
  internal: ["Internal (Fin-Link)", "muted"],
};

// Out-of-scope extras: work added beyond the agreed stories. Same statuses; not part of the project value.
function Extras({ extras, scopeItems, isFinLink, showMoney, onChanged }) {
  const toast = useToast();
  const [edit, setEdit] = useState(null); // item or {} for new
  const [filter, setFilter] = useState("all");
  const by = (st) => extras.filter((e) => e.status === st);
  const delivered = extras.filter((e) => e.status === "built" || e.status === "signed_off");
  const chargeable = extras.filter((e) => e.billing === "chargeable");
  const chargeableValue = chargeable.reduce((s, e) => s + Number(e.price || 0), 0);
  const shown = extras.filter((e) => filter === "all" || e.status === filter);
  const counts = { all: extras.length, not_started: by("not_started").length, in_progress: by("in_progress").length, built: by("built").length, signed_off: by("signed_off").length };

  return (
    <>
      <section className="card">
        <p className="muted" style={{ marginBottom: 14 }}>
          Improvements added beyond the {scopeItems.length} agreed stories to make the portal easier to use or more robust. They’re tracked with the same statuses but sit outside the project value. Fin-Link logs each one as it’s built.
        </p>
        <div className="grid g4">
          <div className="kpi hero"><div className="kpi-label">Extras</div><div className="kpi-value">{extras.length}</div><div className="kpi-sub">Outside the agreed scope</div></div>
          <div className="kpi"><div className="kpi-label">Delivered</div><div className="kpi-value" style={{ color: "var(--ok)" }}>{delivered.length}</div><div className="kpi-sub">{counts.signed_off} signed off · {counts.built} awaiting sign-off</div></div>
          <div className="kpi"><div className="kpi-label">In progress or planned</div><div className="kpi-value">{counts.in_progress + counts.not_started}</div><div className="kpi-sub">{counts.in_progress} in progress · {counts.not_started} planned</div></div>
          <div className="kpi"><div className="kpi-label">Chargeable</div><div className="kpi-value">{showMoney ? fmtR(chargeableValue) : chargeable.length}</div><div className="kpi-sub">{chargeable.length} item{chargeable.length === 1 ? "" : "s"} · quoted separately</div></div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="filters" role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map(([k, l]) => (
              <button key={k} className={`chip ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{l} · {counts[k]}</button>
            ))}
          </div>
          {isFinLink && <button className="btn btn-primary btn-sm" onClick={() => setEdit({})}><Icon d={ICONS.plus} className="ic ic-s" />Add extra</button>}
        </div>
        {shown.length === 0 ? <p className="muted" style={{ padding: 16 }}>{extras.length ? "Nothing matches this filter." : "No extras yet."}</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th style={{ width: 84 }}>ID</th><th>What it adds</th><th>Builds on</th><th>Cost</th><th>Status</th>{isFinLink && <th></th>}</tr></thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e.code}>
                    <td className="code">{e.code}</td>
                    <td>
                      <div className="cell-title">{e.title}</div>
                      <div className="cell-sub">{e.detail}</div>
                      {e.benefit && <div className="cell-sub" style={{ marginTop: 3 }}><strong style={{ fontWeight: 500, color: "var(--ink)" }}>Why:</strong> {e.benefit}</div>}
                      {e.notes && <div className="cell-sub" style={{ color: "var(--brand)", marginTop: 2 }}>Note: {e.notes}</div>}
                      {e.remaining && !DONE.includes(e.status) && <div className="left-todo"><strong>Still to do:</strong> {e.remaining}</div>}
                      <div className="cell-sub" style={{ marginTop: 3 }}>Added {fmtDate(e.added_at)}{e.added_by ? ` by ${e.added_by}` : ""}</div>
                    </td>
                    <td className="code">{e.related_code || "—"}</td>
                    <td><Badge tone={BILLING[e.billing]?.[1]}>{BILLING[e.billing]?.[0]}</Badge>{showMoney && e.billing === "chargeable" && Number(e.price) > 0 && <div className="cell-sub">{fmtR(e.price)}</div>}</td>
                    <td>
                      <Badge tone={PLAN_STATUS[e.status][1]}>{PLAN_STATUS[e.status][0]}{e.status === "in_progress" ? ` · ${e.progress}%` : ""}</Badge>
                      {e.signed_off_at ? <div className="cell-sub">Signed off {fmtDate(e.signed_off_at)}</div> : e.built_at ? <div className="cell-sub">Built {fmtDate(e.built_at)}</div> : null}
                    </td>
                    {isFinLink && <td className="num"><button className="btn btn-sm" onClick={() => setEdit(e)}>Update</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {edit && <ExtraModal item={edit} scopeItems={scopeItems} onClose={() => setEdit(null)} onSaved={(msg) => { setEdit(null); onChanged(); toast(msg); }} />}
    </>
  );
}

function ExtraModal({ item, scopeItems, onClose, onSaved }) {
  const isNew = !item.code;
  const [f, setF] = useState({
    title: item.title ?? "", detail: item.detail ?? "", benefit: item.benefit ?? "",
    related_code: item.related_code ?? "", billing: item.billing ?? "not_charged", price: item.price ?? 0,
    status: item.status ?? "not_started", progress: item.progress ?? 0, notes: item.notes ?? "", remaining: item.remaining ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (!f.title.trim() || !f.detail.trim()) return setError("Give it a name and say what it does.");
    setBusy(true);
    const row = {
      title: f.title.trim(), detail: f.detail.trim(), benefit: f.benefit.trim() || null,
      related_code: f.related_code || null, billing: f.billing,
      price: f.billing === "chargeable" ? Number(f.price) || 0 : 0,
      status: f.status,
      progress: f.status === "in_progress" ? Math.max(0, Math.min(99, Number(f.progress) || 0)) : f.status === "not_started" ? 0 : 100,
      notes: f.notes.trim() || null,
      remaining: DONE.includes(f.status) ? null : f.remaining.trim() || null,
    };
    const q = isNew
      ? supabase.from("plan_items").insert({ ...row, scope: "extra", grp: "extra" })
      : supabase.from("plan_items").update(row).eq("code", item.code);
    const { error } = await q;
    setBusy(false);
    if (error) return setError(error);
    onSaved(isNew ? "Extra added" : "Saved");
  }

  async function remove() {
    const { error } = await supabase.from("plan_items").delete().eq("code", item.code);
    if (error) return setError(error);
    onSaved("Extra removed");
  }

  return (
    <Modal wide title={isNew ? "Add an out-of-scope extra" : `${item.code} · ${item.title}`} sub="Something added beyond the agreed stories. It gets the next EXT number automatically." onClose={onClose}
      footer={<>
        {!isNew && <button className="btn btn-danger" style={{ marginRight: "auto" }} onClick={remove}>Remove</button>}
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" form="extra-form" disabled={busy}>{busy ? "Saving…" : isNew ? "Add extra" : "Save"}</button>
      </>}>
      <form id="extra-form" className="stack" onSubmit={submit}>
        <Field label="Name" id="x-title"><input id="x-title" className="input" value={f.title} onChange={set("title")} placeholder="Bulk import of agents from CSV" required /></Field>
        <Field label="What it does" id="x-detail"><textarea id="x-detail" className="textarea" value={f.detail} onChange={set("detail")} required /></Field>
        <Field label="Why it was added" id="x-benefit" hint="The value to Blue PROP: easier to use, faster, safer…"><textarea id="x-benefit" className="textarea" style={{ minHeight: 64 }} value={f.benefit} onChange={set("benefit")} /></Field>
        <div className="grid g2">
          <Field label="Builds on story (optional)" id="x-rel">
            <select id="x-rel" className="select" value={f.related_code} onChange={set("related_code")}>
              <option value="">None</option>
              {scopeItems.map((i) => <option key={i.code} value={i.code}>{i.code} · {i.title}</option>)}
            </select>
          </Field>
          <Field label="Cost to the client" id="x-bill">
            <select id="x-bill" className="select" value={f.billing} onChange={set("billing")}>
              <option value="not_charged">No extra cost</option>
              <option value="chargeable">Chargeable (quoted separately)</option>
              <option value="internal">Internal (Fin-Link only)</option>
            </select>
          </Field>
        </div>
        {f.billing === "chargeable" && (
          <Field label="Value (R, excl. VAT)" id="x-price" hint="Not part of the project value. Shown in client updates as quoted separately.">
            <input id="x-price" className="input" type="number" min="0" step="50" value={f.price} onChange={set("price")} />
          </Field>
        )}
        <div className="seg">
          {Object.entries(PLAN_STATUS).map(([k, [l]]) => (
            <label key={k} className={f.status === k ? "on" : ""}>
              <input type="radio" name="x-st" value={k} checked={f.status === k} onChange={() => setF({ ...f, status: k })} />
              <span className="t">{l}</span>
            </label>
          ))}
        </div>
        {f.status === "in_progress" && (
          <Field label="How far along?" id="x-prog">
            <span className="row" style={{ gap: 8 }}><input id="x-prog" className="input" type="number" inputMode="numeric" min="0" max="99" step="1" value={f.progress} onChange={set("progress")} style={{ width: 100 }} /><span className="muted">%</span></span>
          </Field>
        )}
        <Field label="Note (optional)" id="x-notes"><input id="x-notes" className="input" value={f.notes} onChange={set("notes")} /></Field>
        {!DONE.includes(f.status) && <Field label="Still to do" id="x-left" hint="Shown in red on the job card."><input id="x-left" className="input" value={f.remaining} onChange={set("remaining")} /></Field>}
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}
