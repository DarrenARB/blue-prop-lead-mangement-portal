import { useCallback, useEffect, useState } from "react";
import { callFn, must, supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { usePresentMode } from "../lib/present";
import { NUMBER_STATUS, ago, fmtDateTime, fmtPhone } from "../lib/format";
import { Badge, Empty, ErrorNote, Field, Icon, ICONS, Modal, Spinner, useToast } from "../components/ui";

const SLOTS_PER_USER = 5;

export default function Lemlist() {
  const { isAdmin, isFinLink, canManageNumbers, profile } = useAuth();
  const isOwnerView = !canManageNumbers;
  const [present] = usePresentMode(profile);
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [manage, setManage] = useState(false);
  const [editNumber, setEditNumber] = useState(null);
  const [reconnect, setReconnect] = useState(null);

  const load = useCallback(async () => {
    try {
      const [conn, users, numbers, agents, branches, events] = await Promise.all([
        supabase.from("lemlist_connection").select("*").maybeSingle().then(must),
        supabase.from("lemlist_users").select("*").order("name").then(must),
        supabase.rpc("list_whatsapp_numbers").then(must),
        supabase.from("profiles").select("id, full_name, role, status, branch_id").eq("role", "agent").eq("status", "active").order("full_name").then(must),
        supabase.from("branches").select("id, name").then(must),
        supabase.from("number_events").select("*").order("at", { ascending: false }).limit(12).then(must),
      ]);
      setData({ conn, users, numbers, agents, branches, events });
    } catch (e) { setError(e); }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  async function run(action, label) {
    setBusy(action);
    try {
      const out = await callFn("lemlist", { action });
      if (action === "test") toast(`Connected to lemlist team “${out.team_name}”`);
      if (action === "sync") toast(out.changes?.length ? `Synced: ${out.changes.length} change(s)` : `Synced ${out.numbers} number(s), no changes`);
      load();
    } catch (e) { toast(e.message, "bad"); }
    finally { setBusy(""); }
  }

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Spinner />;

  const { conn, users, numbers, agents, branches, events } = data;
  const agentName = (id) => agents.find((a) => a.id === id)?.full_name;
  const agentBranch = (id) => branches.find((b) => b.id === agents.find((a) => a.id === id)?.branch_id)?.name;
  const userName = (id) => users.find((u) => u.id === id)?.name ?? id;
  const live = numbers.filter((n) => n.status !== "removed");
  const okCount = live.filter((n) => n.status === "ok").length;
  const bad = live.filter((n) => n.status !== "ok");
  const needPhone = live.filter((n) => !n.has_phone);

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">{isAdmin ? "Main Admin" : isOwnerView ? "Branch Owner" : "Support"}</p>
          <h1>{isAdmin ? "lemlist & WhatsApp numbers" : isOwnerView ? "Your branches’ WhatsApp numbers" : "WhatsApp numbers"}</h1>
          <p className="muted">{isOwnerView
            ? "The numbers your agents send from, checked with lemlist every 5 minutes. If one drops, Fin-Link Support is alerted automatically and the agent’s campaigns can’t send until it’s fixed."
            : "Numbers are checked with lemlist every 5 minutes. Only the lemlist users connected here are brought into the portal, and the portal only changes lemlist campaigns it created itself."}</p>
        </div>
        {!isOwnerView && <button className="btn" onClick={() => run("sync")} disabled={!!busy}><Icon d={ICONS.refresh} />{busy === "sync" ? "Syncing…" : "Sync now"}</button>}
      </div>

      {!isOwnerView && needPhone.length > 0 && (
        <div className="banner" role="alert" style={{ alignItems: "center" }}>
          <Icon d={ICONS.alert} />
          <div className="banner-text">
            <strong>{needPhone.length === 1 ? "1 WhatsApp number needs its phone number" : `${needPhone.length} WhatsApp numbers need their phone numbers`}.</strong>
            <div className="small">lemlist only shares the profile name, so enter each number once. It can’t be linked to an agent until you do. Numbers are stored encrypted.</div>
          </div>
          {isAdmin && <button className="btn btn-primary btn-sm" onClick={() => setEditNumber(needPhone[0])}>Add phone number</button>}
        </div>
      )}

      {bad.length > 0 && (
        <div className="banner" role="alert">
          <Icon d={ICONS.alert} />
          <div>
            <strong>{bad.length} number{bad.length > 1 ? "s need" : " needs"} attention.</strong>
            <div className="small">{bad.map((n) => `${n.has_phone ? fmtPhone(n.phone_e164) : n.profile_label || n.id}: ${NUMBER_STATUS[n.status]?.[0]}`).join(" · ")}</div>
          </div>
        </div>
      )}

      <div className={`grid ${isOwnerView ? "g3" : "g4"}`} style={{ marginBottom: 18 }}>
        {!isOwnerView && <div className="kpi">
          <div className="kpi-label">lemlist connection</div>
          <div className="kpi-value" style={{ fontSize: 20 }}>
            <Badge tone={conn?.status === "ok" ? "ok" : conn?.status === "error" ? "bad" : "muted"}>{conn?.status === "ok" ? "Connected" : conn?.status === "error" ? "Error" : "Not checked"}</Badge>
          </div>
          <div className="kpi-sub">{conn?.team_name ? `Team “${conn.team_name}”` : "Run a connection test"}</div>
        </div>}
        <div className="kpi"><div className="kpi-label">Sending normally</div><div className="kpi-value">{okCount}<span className="muted" style={{ fontSize: 16, fontWeight: 400 }}> of {live.length}</span></div><div className="kpi-sub">Last check {ago(live.map((n) => n.last_checked_at).sort().pop())}</div></div>
        <div className="kpi"><div className="kpi-label">Need attention</div><div className="kpi-value" style={{ color: bad.length ? "var(--bad)" : undefined }}>{bad.length}</div><div className="kpi-sub">Disconnected, linked elsewhere or unlicensed</div></div>
        <div className="kpi"><div className="kpi-label">Linked to agents</div><div className="kpi-value">{live.filter((n) => n.agent_id).length}</div><div className="kpi-sub">{live.filter((n) => !n.agent_id).length} free</div></div>
      </div>

      {conn?.status === "error" && conn.last_error && <div className="note note-bad" style={{ marginBottom: 18 }}>{conn.last_error}</div>}

      {isFinLink && !present && <GoLive conn={conn} users={users} live={live} onChanged={load} />}

      {/* ---------- lemlist users ---------- */}
      {!isOwnerView && <section className="card">
        <div className="card-head">
          <div>
            <h2>lemlist accounts holding the numbers</h2>
            <p className="muted small">One card per lemlist account (licence). Each account can hold up to {SLOTS_PER_USER} WhatsApp numbers. The account holder doesn’t have to use them: which agent sends from each number is set in the numbers list below.</p>
          </div>
          {isAdmin && (
            <div className="row">
              <button className="btn btn-sm" onClick={() => run("test")} disabled={!!busy}>{busy === "test" ? "Testing…" : "Test connection"}</button>
              <button className="btn btn-sm" onClick={() => setManage(true)}>Connect lemlist users</button>
            </div>
          )}
        </div>
        {users.length === 0 ? (
          <Empty title="No lemlist users connected">Connect the lemlist user that holds Blue PROP’s WhatsApp numbers.</Empty>
        ) : (
          <div className="grid g3">
            {users.map((u) => {
              const used = live.filter((n) => n.lemlist_user_id === u.id).length;
              const warnings = (u.diagnostics ?? []).filter((d) => d.type === "error" || d.type === "warning");
              return (
                <div key={u.id} className="kpi">
                  <div className="row spread"><strong>{u.name}</strong><span className="mono muted">{u.id}</span></div>
                  {u.email && <div className="small muted">{u.email}</div>}
                  <div className="kpi-value" style={{ fontSize: 22 }}>{used} of {SLOTS_PER_USER}<span className="muted" style={{ fontSize: 14, fontWeight: 400 }}> numbers on this account</span></div>
                  <div className="bar" style={{ marginTop: 8 }}><span className="s-prog" style={{ width: `${(used / SLOTS_PER_USER) * 100}%`, opacity: 1 }} /></div>
                  <div className="kpi-sub" style={{ marginTop: 8 }}>
                    {SLOTS_PER_USER - used > 0 ? `${SLOTS_PER_USER - used} free slot${SLOTS_PER_USER - used > 1 ? "s" : ""}` : "Full: buy another licence for more numbers"}
                    {warnings.length > 0 && <> · <span style={{ color: "var(--warn)" }}>{warnings.map((d) => d.code.replace(/_/g, " ")).join(", ")}</span></>}
                  </div>
                  {used === 0 && <div className="note note-warn small" style={{ marginTop: 8 }}>lemlist shows no WhatsApp number on this user yet. Connect WhatsApp to this user inside lemlist (lemlist → this user’s channels → WhatsApp, scan with the phone). It appears here within 5 minutes, or press Sync now.</div>}
                  <div className="kpi-sub">Synced {ago(u.synced_at)}</div>
                </div>
              );
            })}
          </div>
        )}
      </section>}

      {/* ---------- numbers ---------- */}
      <section className="card">
        <div className="card-head">
          <div><h2>WhatsApp numbers</h2><p className="muted small">{isOwnerView ? "One number per agent. Numbers are stored encrypted." : "lemlist shows the WhatsApp profile name, not the number, so enter each phone number once. Numbers are encrypted in the database and only shown to admins, Support, the agent who sends from it and their Branch Owner."}</p></div>
        </div>
        {numbers.length === 0 ? (
          <Empty title="No numbers yet">{isOwnerView ? "None of your agents has a WhatsApp number linked yet." : "Connect a lemlist user, then sync."}</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Number</th>{!isOwnerView && <th>lemlist user</th>}<th>Agent</th><th>Status</th><th>Checked</th>{!isOwnerView && <th></th>}</tr></thead>
              <tbody>
                {numbers.map((n) => (
                  <tr key={n.id} className={n.status === "removed" ? "dim" : ""}>
                    <td>
                      <div className="cell-title">{n.has_phone ? fmtPhone(n.phone_e164) : <Badge tone="bad">Phone number needed</Badge>}</div>
                      <div className="cell-sub">Profile “{n.profile_label || "—"}” · <span className="mono">{n.id}</span></div>
                    </td>
                    {!isOwnerView && <td>{userName(n.lemlist_user_id)}</td>}
                    <td>{agentName(n.agent_id) ? <><div>{agentName(n.agent_id)}</div>{agentBranch(n.agent_id) && <div className="cell-sub">{agentBranch(n.agent_id)}</div>}</> : <span className="muted">Not linked</span>}</td>
                    <td><Badge tone={NUMBER_STATUS[n.status]?.[1]}>{NUMBER_STATUS[n.status]?.[0] ?? n.status}</Badge><div className="cell-sub">since {ago(n.status_changed_at)}</div></td>
                    <td className="small muted">{ago(n.last_checked_at)}</td>
                    {!isOwnerView && <td className="num">
                      <div className="row" style={{ justifyContent: "flex-end" }}>
                        {isAdmin && (n.has_phone
                          ? <button className="btn btn-sm" onClick={() => setEditNumber(n)}>Edit</button>
                          : <button className="btn btn-sm btn-primary" onClick={() => setEditNumber(n)}>Add phone number</button>)}
                        <button className="btn btn-sm" onClick={() => setReconnect(n)}>Record reconnection</button>
                      </div>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ---------- recent events ---------- */}
      {!isOwnerView && <section className="card">
        <h2 style={{ marginBottom: 10 }}>Recent number activity</h2>
        {events.length === 0 ? <p className="muted">No status changes or reconnections yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th><th>Number</th><th>What happened</th></tr></thead>
              <tbody>
                {events.map((e) => {
                  const n = numbers.find((x) => x.id === e.number_id);
                  return (
                    <tr key={e.id}>
                      <td className="small" style={{ whiteSpace: "nowrap" }}>{fmtDateTime(e.at)}</td>
                      <td>{n?.has_phone ? fmtPhone(n.phone_e164) : n?.profile_label || e.number_id}</td>
                      <td>{e.kind === "reconnected" ? <>Reconnection recorded: {e.note}</> : <>{NUMBER_STATUS[e.from_status]?.[0] ?? e.from_status} → <strong>{NUMBER_STATUS[e.to_status]?.[0] ?? e.to_status}</strong></>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>}

      {isFinLink && !present && <SupportAlerts />}

      {manage && <ManageUsers onClose={() => setManage(false)} onChanged={load} />}
      {editNumber && <EditNumber number={editNumber} agents={agents} numbers={numbers} onClose={() => setEditNumber(null)} onSaved={() => { setEditNumber(null); load(); toast("Number saved"); }} />}
      {reconnect && <Reconnect number={reconnect} onClose={() => setReconnect(null)} onSaved={() => { setReconnect(null); load(); toast("Reconnection recorded"); }} />}
    </>
  );
}

const ALERT_KIND = {
  disconnected: ["Disconnected", "bad"], linked_elsewhere: ["Linked elsewhere", "bad"], licence_missing: ["Licence missing", "warn"],
  issue: ["Needs attention", "warn"], removed: ["Removed", "muted"], recovered: ["Back to normal", "ok"],
};

// Super Admin only: who supports the portal (in priority order), who gets alerts, and the alerts raised so far.
function SupportAlerts() {
  const toast = useToast();
  const [contacts, setContacts] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [showToUsers, setShowToUsers] = useState(false);
  const [edit, setEdit] = useState(null); // contact or {} for new
  const load = useCallback(async () => {
    try {
      setContacts(await supabase.from("support_contacts").select("*").order("priority").order("created_at").then(must));
      setAlerts(await supabase.from("alerts").select("*").order("created_at", { ascending: false }).limit(10).then(must));
      const s = await supabase.from("settings").select("show_support_contact").eq("id", 1).single().then(must);
      setShowToUsers(!!s?.show_support_contact);
    } catch (e) { toast(e.message, "bad"); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function patch(c, fields) {
    const { error } = await supabase.from("support_contacts").update(fields).eq("id", c.id);
    if (error) return toast(error.message, "bad");
    load();
  }
  async function remove(c) {
    const { error } = await supabase.from("support_contacts").delete().eq("id", c.id);
    if (error) return toast(error.message, "bad");
    toast(`${c.name} removed`); load();
  }
  async function move(c, dir) {
    const list = contacts.filter((x) => x.active);
    const i = list.findIndex((x) => x.id === c.id);
    const other = list[i + dir];
    if (!other) return;
    await supabase.from("support_contacts").update({ priority: other.priority }).eq("id", c.id);
    await supabase.from("support_contacts").update({ priority: c.priority === other.priority ? c.priority + dir : c.priority }).eq("id", other.id);
    load();
  }
  async function toggleShow() {
    const { error } = await supabase.from("settings").update({ show_support_contact: !showToUsers }).eq("id", 1);
    if (error) return toast(error.message, "bad");
    toast(!showToUsers ? "First-line contact now shown to everyone" : "First-line contact hidden from users");
    load();
  }
  const rank = (i) => (i === 0 ? "Primary" : i === 1 ? "Secondary" : `Backup ${i - 1}`);
  const active = (contacts ?? []).filter((c) => c.active);
  const paused = (contacts ?? []).filter((c) => !c.active);

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Support contacts &amp; alerts</h2>
          <p className="muted small">Super Admins only; the client doesn’t see this. Everyone below with alerts on is told when a number disconnects, is linked elsewhere, loses its licence or is removed. Sending by email and WhatsApp is switched on in a later stage, so for now alerts are listed here.</p>
        </div>
        <button className="btn" onClick={() => setEdit({})}>Add contact</button>
      </div>
      <div className="grid g2">
        <div className="stack">
          <h3>Who supports the portal</h3>
          {!contacts ? <Spinner /> : active.length === 0 ? <p className="muted small">Nobody yet. Add a contact so alerts reach someone.</p> : (
            <div className="table-wrap">
              <table>
                <tbody>
                  {active.map((c, i) => (
                    <tr key={c.id}>
                      <td>
                        <div className="cell-title">{c.name} <Badge tone={i === 0 ? "brand" : "muted"}>{rank(i)}</Badge></div>
                        <div className="cell-sub">{[c.email, c.whatsapp && fmtPhone(c.whatsapp)].filter(Boolean).join(" · ") || "No email or WhatsApp yet"}</div>
                        <div className="cell-sub">{c.receives_alerts ? "Gets alerts" : "Alerts off"}</div>
                      </td>
                      <td className="num">
                        <div className="row" style={{ justifyContent: "flex-end" }}>
                          <button className="btn btn-sm" disabled={i === 0} onClick={() => move(c, -1)} aria-label={`Move ${c.name} up`}>↑</button>
                          <button className="btn btn-sm" disabled={i === active.length - 1} onClick={() => move(c, 1)} aria-label={`Move ${c.name} down`}>↓</button>
                          <button className="btn btn-sm" onClick={() => setEdit(c)}>Edit</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {paused.length > 0 && (
            <p className="muted small">Paused: {paused.map((c, i) => <span key={c.id}>{i ? ", " : ""}{c.name} <button className="link-btn" onClick={() => patch(c, { active: true })}>resume</button></span>)}</p>
          )}
          <label className="row small" style={{ gap: 8, alignItems: "flex-start" }}>
            <input type="checkbox" checked={showToUsers} onChange={toggleShow} style={{ marginTop: 3 }} />
            <span><strong>Show the primary contact to all users</strong><br /><span className="muted">When on, everyone in the portal sees {active[0]?.name ?? "the primary contact"} as their first line of support. Off for now: Blue PROP contacts Fin-Link through Darren.</span></span>
          </label>
        </div>
        <div className="stack">
          <h3>Recent alerts</h3>
          {alerts.length === 0 ? <p className="muted small">No alerts yet. Every number has been healthy since alerts were switched on.</p> : alerts.map((a) => (
            <div key={a.id} className="money-row small">
              <span><Badge tone={ALERT_KIND[a.kind]?.[1] ?? "muted"}>{ALERT_KIND[a.kind]?.[0] ?? a.kind}</Badge> {a.summary}<div className="cell-sub">{fmtDateTime(a.created_at)} · {a.delivery === "queued" ? `Queued for ${(a.recipients ?? []).map((r) => r.label).filter((v, i, x) => v && x.indexOf(v) === i).join(" and ") || "support"}: sending switched on later` : a.delivery}</div></span>
            </div>
          ))}
        </div>
      </div>
      {edit && <ContactModal contact={edit} nextPriority={(contacts ?? []).reduce((m, c) => Math.max(m, c.priority), 0) + 1}
        onClose={() => setEdit(null)} onRemove={async (c) => { setEdit(null); await remove(c); }}
        onSaved={() => { setEdit(null); load(); toast("Contact saved"); }} />}
    </section>
  );
}

function ContactModal({ contact, nextPriority, onClose, onSaved, onRemove }) {
  const isEdit = !!contact.id;
  const [f, setF] = useState({
    name: contact.name ?? "", email: contact.email ?? "", whatsapp: contact.whatsapp ? fmtPhone(contact.whatsapp) : "",
    receives_alerts: contact.receives_alerts ?? true, active: contact.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  function normalise(raw) {
    let d = raw.trim().replace(/[\s\-()]/g, "");
    if (!d) return null;
    if (d.startsWith("00")) d = "+" + d.slice(2);
    if (/^0\d{9}$/.test(d)) d = "+27" + d.slice(1);
    else if (/^27\d{9}$/.test(d)) d = "+" + d;
    if (!/^\+\d{8,15}$/.test(d)) throw new Error(`“${raw}” isn’t a valid mobile number. Use a format like 082 555 0141 or +27 82 555 0141.`);
    return d;
  }
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (!f.name.trim()) throw new Error("Enter a name.");
      const email = f.email.trim() || null;
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That email address doesn’t look right.");
      const row = { name: f.name.trim(), email, whatsapp: normalise(f.whatsapp), receives_alerts: f.receives_alerts, active: f.active };
      const q = isEdit ? supabase.from("support_contacts").update(row).eq("id", contact.id) : supabase.from("support_contacts").insert({ ...row, priority: nextPriority });
      const { error } = await q;
      if (error) throw error;
      onSaved();
    } catch (err) { setError(err); setBusy(false); }
  }
  return (
    <Modal title={isEdit ? `Edit ${contact.name}` : "Add support contact"} sub="New contacts go to the bottom of the list; use the arrows to change who is primary." onClose={onClose}
      footer={<>
        {isEdit && <button type="button" className="btn btn-danger" style={{ marginRight: "auto" }} onClick={() => onRemove(contact)}>Remove</button>}
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" form="contact-form" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </>}>
      <form id="contact-form" className="stack" onSubmit={submit}>
        <ErrorNote error={error} />
        <Field label="Name" id="sc-name"><input id="sc-name" className="input" value={f.name} onChange={set("name")} required /></Field>
        <Field label="Email" id="sc-email"><input id="sc-email" className="input" type="email" value={f.email} onChange={set("email")} placeholder="name@company.com" /></Field>
        <Field label="WhatsApp" id="sc-whatsapp"><input id="sc-whatsapp" className="input" value={f.whatsapp} onChange={set("whatsapp")} placeholder="+27 82 555 0141" /></Field>
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.receives_alerts} onChange={set("receives_alerts")} /> Gets number alerts</label>
        {isEdit && <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.active} onChange={set("active")} /> Active (untick to pause without removing)</label>}
      </form>
    </Modal>
  );
}

function ManageUsers({ onClose, onChanged }) {
  const toast = useToast();
  const [users, setUsers] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    callFn("lemlist", { action: "available_users" }).then((o) => setUsers(o.users)).catch(setError);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function toggle(u) {
    setBusy(u.id);
    try {
      await callFn("lemlist", { action: u.connected ? "disconnect" : "connect", user_id: u.id });
      toast(u.connected ? `${u.name} disconnected` : `${u.name} connected and synced`);
      load(); onChanged();
    } catch (e) { toast(e.message, "bad"); }
    finally { setBusy(""); }
  }

  return (
    <Modal title="Connect lemlist users" sub="Live list from your lemlist team. Only connected users’ WhatsApp numbers come into the portal." onClose={onClose}
      footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <ErrorNote error={error} />
      {!users && !error && <Spinner />}
      {users && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>lemlist user</th><th className="num">WhatsApp numbers</th><th></th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td><div className="cell-title">{u.name}</div><div className="cell-sub mono">{u.id}</div></td>
                  <td className="num">{u.whatsapp}</td>
                  <td className="num">
                    <button className={`btn btn-sm ${u.connected ? "" : "btn-primary"}`} onClick={() => toggle(u)} disabled={!!busy}>
                      {busy === u.id ? "Working…" : u.connected ? "Disconnect" : "Connect"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function EditNumber({ number, agents, numbers, onClose, onSaved }) {
  const saved = number.has_phone ? fmtPhone(number.phone_e164) : "";
  const [phone, setPhone] = useState(saved);
  const [agentId, setAgentId] = useState(number.agent_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const taken = new Set(numbers.filter((n) => n.agent_id && n.id !== number.id).map((n) => n.agent_id));
  const needsPhone = !number.has_phone;

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (needsPhone && !phone.trim()) return setError("Enter the phone number.");
    setBusy(true);
    try {
      const changedPhone = phone.trim() && phone.trim() !== saved ? phone : undefined;
      await callFn("lemlist", { action: "assign", number_id: number.id, agent_id: agentId || null, phone: changedPhone });
      onSaved();
    } catch (err) { setError(err); }
    finally { setBusy(false); }
  }

  return (
    <Modal title={needsPhone ? "Add phone number" : "Edit WhatsApp number"} sub={`lemlist profile “${number.profile_label || "—"}” on ${number.lemlist_user_name ?? number.lemlist_user_id}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="num-form" disabled={busy}>{busy ? "Saving…" : "Save"}</button></>}>
      <form id="num-form" className="stack" onSubmit={submit}>
        {needsPhone && <div className="note note-warn">lemlist doesn’t share the number itself. Enter the number on the phone that scanned this account’s QR code in lemlist. You only do this once.</div>}
        <Field label={needsPhone ? "Phone number (required)" : "Phone number"} id="n-phone" hint="For example 082 555 0141 or +27 82 555 0141. Stored encrypted; the same number can’t be saved on two accounts.">
          <input id="n-phone" className="input" inputMode="tel" autoComplete="off" placeholder="082 555 0141" value={phone} onChange={(e) => setPhone(e.target.value)} required={needsPhone} />
        </Field>
        <Field label="Agent" id="n-agent" hint="Agents who already have a number aren’t listed.">
          <select id="n-agent" className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Not linked</option>
            {agents.filter((a) => !taken.has(a.id)).map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
          </select>
        </Field>
        {agents.length === 0 && <p className="note note-info">No agents yet. Invite one on Branches & people.</p>}
        {number.phone_set_at && <p className="hint">Phone last saved {ago(number.phone_set_at)}.</p>}
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}

function Reconnect({ number, onClose, onSaved }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await callFn("lemlist", { action: "record_reconnection", number_id: number.id, note }); onSaved(); }
    catch (err) { setError(err); }
    finally { setBusy(false); }
  }
  return (
    <Modal title="Record reconnection" sub={number.has_phone ? fmtPhone(number.phone_e164) : number.profile_label || number.id} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="rc-form" disabled={busy}>Save</button></>}>
      <form id="rc-form" className="stack" onSubmit={submit}>
        <Field label="What did you do?" id="rc-note" hint="Saved with today’s date and time, so Admins can see it was handled.">
          <textarea id="rc-note" className="textarea" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Called the agent, re-scanned the QR code in lemlist." required />
        </Field>
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}

// ---------- Go-live checklist (Super Admins) ----------
// Everything needed to run real campaigns through lemlist, in order, each with its own action.
function GoLive({ conn, users, live, onChanged }) {
  const toast = useToast();
  const [info, setInfo] = useState(null);
  const [launchOn, setLaunchOn] = useState(null);
  const [testOn, setTestOn] = useState(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const refresh = useCallback(() => {
    callFn("lemlist", { action: "connection_info" }).then(setInfo).catch(() => setInfo({ key_source: "unknown" }));
    supabase.from("settings").select("launch_enabled, test_without_whatsapp").eq("id", 1).single().then(({ data }) => { setLaunchOn(!!data?.launch_enabled); setTestOn(!!data?.test_without_whatsapp); });
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  async function hook() {
    setBusy("hook");
    try { const o = await callFn("lemlist", { action: "register_webhook" }); toast(o.already ? "The webhook was already set up" : "Webhook set up: replies will now come into the Inbox"); refresh(); }
    catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
  }
  async function toggleLaunch() {
    setBusy("launch");
    const { error } = await supabase.from("settings").update({ launch_enabled: !launchOn }).eq("id", 1);
    if (error) toast(error.message, "bad"); else { toast(!launchOn ? "Everyone with a campaign can now launch" : "Only Super Admins can launch now"); refresh(); }
    setBusy("");
  }

  async function toggleTest() {
    setBusy("test");
    const { error } = await supabase.from("settings").update({ test_without_whatsapp: !testOn }).eq("id", 1);
    if (error) toast(error.message, "bad"); else { toast(!testOn ? "Testing without WhatsApp is on" : "Testing without WhatsApp is off"); refresh(); }
    setBusy("");
  }
  const hasKey = info && ["portal", "server"].includes(info.key_source);
  const withPhone = live.filter((n) => n.has_phone).length;
  const linked = live.filter((n) => n.agent_id).length;
  const steps = [
    { done: hasKey, title: "lemlist API key",
      text: !info ? "Checking…" : hasKey ? `Saved${info.key_last4 ? ` (ends …${info.key_last4})` : ""}${info.key_source === "server" ? ", set on the server" : info.key_set_at ? `, ${ago(info.key_set_at)}` : ""}. Stored encrypted; nobody can read it back.` : "Add the API key from the lemlist account that holds Blue PROP’s WhatsApp numbers.",
      action: <button className="btn btn-sm" onClick={() => setKeyOpen(true)}>{hasKey ? "Replace key" : "Add API key"}</button> },
    { done: conn?.status === "ok", title: "Connection to lemlist",
      text: conn?.status === "ok" ? `Connected to team “${conn.team_name ?? "?"}”${conn.last_sync_at ? `, synced ${ago(conn.last_sync_at)}` : ""}.` : conn?.last_error ?? "Not checked yet." },
    { done: users.length > 0, title: "lemlist account with the numbers",
      text: users.length ? `${users.map((u) => u.name).join(", ")} connected.` : "Use “Connect lemlist users” below to pick the account that holds the WhatsApp numbers." },
    { done: live.length > 0 && withPhone === live.length, title: "Phone numbers entered",
      text: live.length ? `${withPhone} of ${live.length} WhatsApp numbers have their phone number.` : "No WhatsApp numbers found yet." },
    { done: linked > 0, title: "Numbers linked to agents",
      text: `${linked} of ${live.length} numbers have an agent. An agent can only launch once their number is linked and sending normally.` },
    { done: info?.hook === "registered", title: "Replies and delivery updates (webhook)",
      text: info?.hook === "registered" ? `Set up ${ago(info.hook_registered_at)}. Replies land in the Inbox and get an AI score.` : info?.hook === "missing" ? "The webhook was removed in lemlist. Set it up again." : "Not set up yet. Without it, sending works but replies won’t show in the Inbox. Your other lemlist webhooks aren’t touched.",
      action: <button className="btn btn-sm" onClick={hook} disabled={!hasKey || !!busy}>{busy === "hook" ? "Setting up…" : info?.hook === "registered" ? "Check again" : "Set up webhook"}</button> },
    { done: !!testOn, optional: true, title: "Test without WhatsApp",
      text: testOn ? "On. Super Admins can make campaigns for agents without a number and “test launch” them: the campaign, schedule and leads go into lemlist, but no WhatsApp steps and it never sends. For lemlist accounts without the WhatsApp add-on." : "Off. Switch on to test the lemlist connection with an account that has no WhatsApp (like a lemlist trial).",
      action: <button className="btn btn-sm" onClick={toggleTest} disabled={testOn === null || !!busy}>{testOn ? "Switch off" : "Switch on"}</button> },
    { done: !!launchOn, optional: true, title: "Launching for everyone",
      text: launchOn ? "Agents and admins can launch their campaigns." : "Super Admins can launch now (for testing). Switch this on when Blue PROP is ready to launch their own.",
      action: <button className={`btn btn-sm ${launchOn ? "" : "btn-primary"}`} onClick={toggleLaunch} disabled={launchOn === null || !!busy}>{launchOn ? "Limit to Super Admins" : "Open to everyone"}</button> },
  ];
  const ready = steps.filter((x) => !x.optional).every((x) => x.done);
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Going live with lemlist</h2>
          <p className="muted small">{ready ? "Everything is in place. Launch a campaign from its Review step. For the first test, use a campaign with one lead: your own phone." : "Work through these in order. Only Super Admins see this."}</p>
        </div>
        <Badge tone={ready ? "ok" : "warn"}>{ready ? "Ready" : `${steps.filter((x) => !x.optional && x.done).length} of ${steps.filter((x) => !x.optional).length} done`}</Badge>
      </div>
      <ol className="golive">
        {steps.map((x, i) => (
          <li key={i} className={x.done ? "ok" : x.optional ? "opt" : "todo"}>
            <span className="golive-ic" aria-hidden="true">{x.done ? "✓" : i + 1}</span>
            <div className="golive-text"><strong>{x.title}</strong><span className="muted small">{x.text}</span></div>
            {x.action}
          </li>
        ))}
      </ol>
      {keyOpen && <ApiKeyModal onClose={() => setKeyOpen(false)} onSaved={() => { setKeyOpen(false); refresh(); onChanged(); }} />}
    </section>
  );
}

function ApiKeyModal({ onClose, onSaved }) {
  const toast = useToast();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function save(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const o = await callFn("lemlist", { action: "set_key", key: key.trim() });
      toast(`Key saved. Connected to team “${o.team_name ?? "?"}”`);
      onSaved();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Modal title="lemlist API key" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <ol className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Sign in to lemlist with the account that holds Blue PROP’s WhatsApp numbers.</li>
          <li>Go to Settings → Integrations → API (or the API section) and create a key. Name it “Blue PROP portal”.</li>
          <li>Copy it and paste it here. The portal checks it with lemlist before saving.</li>
        </ol>
        <Field label="API key" id="lk">
          <input id="lk" className="input mono" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the key" autoFocus />
        </Field>
        <p className="small muted" style={{ margin: 0 }}>Saved encrypted on the server. It’s never shown again or sent to anyone’s browser; only its last 4 characters are displayed. Replacing it takes effect straight away.</p>
        {error && <ErrorNote error={error} />}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || key.trim().length < 20}>{busy ? "Checking with lemlist…" : "Check and save"}</button>
        </div>
      </form>
    </Modal>
  );
}
