import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { shownInPresent, useDeliveredCodes, usePresentMode } from "../lib/present";
import { supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { ROLE_LABEL } from "../lib/format";
import { Avatar, AvatarEditor } from "./Avatar";
import { Icon, ICONS } from "./ui";

export default function Layout() {
  const { profile, isAdmin, isFinLink, canSeeNumbers, signOut, refreshProfile } = useAuth();
  const [editPic, setEditPic] = useState(false);
  const [present, setPresent, canPresent] = usePresentMode(profile);
  const delivered = useDeliveredCodes(present);
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);

  // Live count of numbers that need attention, shown as a badge on the menu so it's seen from any page.
  const [attention, setAttention] = useState({ bad: 0, phone: 0 });
  useEffect(() => {
    if (!canSeeNumbers) return;
    let alive = true;
    const check = () => supabase.rpc("list_whatsapp_numbers").then(({ data }) => {
      if (!alive || !data) return;
      const live = data.filter((n) => n.status !== "removed");
      setAttention({ bad: live.filter((n) => n.status !== "ok").length, phone: isAdmin ? live.filter((n) => !n.has_phone).length : 0 });
    });
    check();
    const t = setInterval(check, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [canSeeNumbers, isAdmin, loc.pathname]);

  // Which menu sections are collapsed: saved on the user's account so it follows them to every sign-in and device.
  const prefKey = `bp-nav-collapsed-${profile.id}`;
  const [collapsed, setCollapsed] = useState(() => {
    const fromAccount = profile.ui_prefs?.nav_collapsed;
    if (Array.isArray(fromAccount)) return fromAccount;
    try { return JSON.parse(localStorage.getItem(prefKey) ?? "[]"); } catch { return []; }
  });
  function toggleSection(key) {
    setCollapsed((cur) => {
      const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
      try { localStorage.setItem(prefKey, JSON.stringify(next)); } catch { /* private mode */ }
      supabase.rpc("set_ui_pref", { p_key: "nav_collapsed", p_value: next }).then(() => {});
      return next;
    });
  }

  // Unread conversations and dates due, refreshed with the page
  const [unread, setUnread] = useState(0);
  const [due, setDue] = useState(0);
  const [pwHelp, setPwHelp] = useState(0);
  const [shotgun, setShotgun] = useState(0);   // Shotgun entries this person can decide
  const [dncCheck, setDncCheck] = useState(0); // AI Do Not Contact entries waiting for this person's check
  const [hotNew, setHotNew] = useState(0);     // hot leads not yet exported to the CRM
  const [blocked, setBlocked] = useState(0);   // campaigns that can't send (e.g. number disconnected)
  const [showcaseLeft, setShowcaseLeft] = useState(0); // items not yet ticked on the next unsigned showcase (Super Admins)
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      const today = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
      supabase.from("conversations").select("id", { count: "exact", head: true }).eq("unread", true).eq("archived", false).then(({ count }) => alive && setUnread(count ?? 0));
      if (isAdmin) supabase.from("password_help_requests").select("id", { count: "exact", head: true }).is("resolved_at", null).then(({ count }) => alive && setPwHelp(count ?? 0));
      if (isAdmin || profile.role === "owner") supabase.rpc("shotgun_waiting_count").then(({ data }) => alive && setShotgun(data ?? 0));
      supabase.rpc("dnc_review_count").then(({ data }) => alive && setDncCheck(data ?? 0));
      supabase.from("hot_leads").select("id", { count: "exact", head: true }).eq("active", true).is("exported_at", null).then(({ count }) => alive && setHotNew(count ?? 0));
      if (isFinLink) supabase.from("showcases").select("id, showcase_items(shown)").eq("status", "draft").gte("held_on", today).order("held_on").limit(1).then(({ data }) => alive && setShowcaseLeft((data?.[0]?.showcase_items ?? []).filter((x) => !x.shown).length));
      supabase.from("campaigns").select("id", { count: "exact", head: true }).eq("status", "blocked").then(({ count }) => alive && setBlocked(count ?? 0));
      if (profile.role !== "owner") supabase.from("key_dates").select("id", { count: "exact", head: true }).is("done_at", null).eq("yearly", false).eq("agent_id", profile.id).lte("due_on", today).then(({ count }) => alive && setDue(count ?? 0));
    };
    refresh();
    const t = setInterval(refresh, 30000); // new replies show up without reloading
    window.addEventListener("bp:counts-changed", refresh); // e.g. a conversation was just read
    return () => { alive = false; clearInterval(t); window.removeEventListener("bp:counts-changed", refresh); };
  }, [loc.pathname, profile.id, profile.role, isAdmin, isFinLink]);

  const sections = [
    { key: "main", items: [
      { to: "/", label: "Home", icon: ICONS.home, show: true },
      // Super Admins run client showcases from here (also in present mode)
      { to: "/showcase", label: "Showcase", icon: ICONS.present, show: isFinLink, badge: showcaseLeft ? { n: showcaseLeft, tone: "brand", label: `${showcaseLeft} item${showcaseLeft > 1 ? "s" : ""} still to show` } : null },
    ] },
    { key: "work", title: "Work", items: [
      { to: "/campaigns", label: "Campaigns", icon: ICONS.send, show: true, badge: blocked ? { n: blocked, tone: "bad", label: `${blocked} campaign${blocked > 1 ? "s" : ""} can’t send` } : null },
      { to: "/inbox", label: "Inbox", icon: ICONS.inbox, show: true, badge: unread ? { n: unread > 99 ? "99+" : unread, tone: "unread", label: `${unread} unread conversation${unread > 1 ? "s" : ""}` } : null },
      { to: "/hot", label: "Hot Leads", icon: ICONS.flame, show: true, badge: hotNew ? { n: hotNew > 99 ? "99+" : hotNew, tone: "hot", label: `${hotNew} hot lead${hotNew > 1 ? "s" : ""} not yet exported` } : null },
      { to: "/dates", label: "Dates", icon: ICONS.calendar, show: true, badge: due ? { n: due, tone: "warn", label: `${due} date${due > 1 ? "s" : ""} due or overdue` } : null },
    ] },
    { key: "lists", title: "Lists & rules", items: [
      { to: "/dnc", label: "Do Not Contact", icon: ICONS.block, show: true, badge: dncCheck ? { n: dncCheck, tone: "warn", label: `${dncCheck} AI entr${dncCheck > 1 ? "ies" : "y"} waiting for your check` } : null },
      { to: "/shotgun", label: "Shotgun list", icon: ICONS.shotgun, show: isAdmin || profile.role === "owner", badge: shotgun ? { n: shotgun, tone: "warn", label: `${shotgun} Shotgun entr${shotgun > 1 ? "ies" : "y"} waiting for your decision` } : null },
      { to: "/rules", label: "Rules", icon: ICONS.sliders, show: isAdmin },
    ] },
    { key: "admin", title: "Admin", items: [
      { to: "/branches", label: "Branches", icon: ICONS.map, show: isAdmin },
      { to: "/team", label: "People", icon: ICONS.team, show: isAdmin, badge: pwHelp ? { n: pwHelp, tone: "warn", label: `${pwHelp} forgot-password request${pwHelp > 1 ? "s" : ""}` } : null },
      { to: "/lemlist", label: isAdmin ? "lemlist integration" : "WhatsApp numbers", icon: ICONS.phone, show: canSeeNumbers,
        badge: attention.bad || attention.phone ? { n: attention.bad + attention.phone, tone: attention.bad ? "bad" : "warn",
          label: [attention.bad && `${attention.bad} number${attention.bad > 1 ? "s" : ""} need attention`, attention.phone && `${attention.phone} phone number${attention.phone > 1 ? "s" : ""} needed`].filter(Boolean).join(", ") } : null },
      { to: "/plan", label: "Job card", icon: ICONS.plan, show: isAdmin },
      { to: "/audit", label: "Audit log", icon: ICONS.audit, show: isAdmin },
    ] },
  ].map((sec) => ({ ...sec, items: sec.items.filter((i) => i.show) }))
    // present mode: Home and the Work pages, plus any other page with delivered Job card items (and the Job card itself)
    .map((sec) => (!present || sec.key === "main" || sec.key === "work" ? sec : { ...sec, items: sec.items.filter((i) => shownInPresent(i.to, delivered)) }))
    .filter((sec) => sec.items.length);

  // A badge pulses when its number goes up, so a change is noticed; the tab title shows the total.
  const allBadges = sections.flatMap((sec) => sec.items).filter((i) => i.badge);
  const totalN = allBadges.reduce((a, i) => a + (typeof i.badge.n === "number" ? i.badge.n : 100), 0);
  const prevCounts = useRef({});
  const [pulse, setPulse] = useState({});
  useEffect(() => {
    const now = Object.fromEntries(allBadges.map((i) => [i.to, typeof i.badge.n === "number" ? i.badge.n : 100]));
    const up = Object.keys(now).filter((k) => prevCounts.current[k] !== undefined && now[k] > prevCounts.current[k]);
    for (const k of Object.keys(prevCounts.current)) if (!(k in now)) delete prevCounts.current[k];
    // first load: remember the numbers without pulsing
    if (Object.keys(prevCounts.current).length || up.length) {
      if (up.length) { setPulse(Object.fromEntries(up.map((k) => [k, Date.now()]))); setTimeout(() => setPulse({}), 2600); }
    }
    prevCounts.current = { ...prevCounts.current, ...now };
    document.title = totalN ? `(${totalN > 99 ? "99+" : totalN}) Blue PROP Lead Portal` : "Blue PROP Lead Portal";
  }, [totalN, allBadges.map((i) => `${i.to}:${i.badge.n}`).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  const isActivePath = (to) => (to === "/" ? loc.pathname === "/" : loc.pathname === to || loc.pathname.startsWith(to + "/"));
  const navItem = (l) => (
    <NavLink key={l.to} to={l.to} end={l.to === "/"} className={({ isActive }) => `nav ${isActive ? "active" : ""}`}>
      <Icon d={l.icon} />{l.label}
      {l.badge && <span key={pulse[l.to] ?? "b"} className={`nav-badge nb-${l.badge.tone} ${pulse[l.to] ? "nb-pulse" : ""}`} title={l.badge.label} aria-label={l.badge.label}>{l.badge.n}</span>}
    </NavLink>
  );

  return (
    <div className="shell">
      <div className="topbar">
        <button className="icon-btn" onClick={() => setOpen(true)} aria-label="Open menu"><Icon d={ICONS.menu} /></button>
        <img src="./brand/blue-property-group-logo.png" alt="Blue Property Group" style={{ height: 30, borderRadius: 4 }} /><strong>Lead Portal</strong>
      </div>
      <aside className={`side ${open ? "open" : ""}`} aria-label="Main navigation">
        <div className="brand">
          <img className="brand-logo" src="./brand/blue-property-group-logo.png" alt="Blue Property Group" />
          <div className="brand-sub">WhatsApp Lead Portal</div>
        </div>
        <nav className="side-nav">
          {sections.map((sec) => {
            if (!sec.title) return <div key={sec.key} className="nav-group">{sec.items.map(navItem)}</div>;
            const isOpen = !collapsed.includes(sec.key);
            const hidden = sec.items.filter((i) => i.badge);
            const total = hidden.reduce((n, i) => n + (parseInt(i.badge.n, 10) || 0), 0);
            const tone = hidden.some((i) => i.badge.tone === "bad") ? "bad" : hidden.some((i) => i.badge.tone === "unread") ? "unread" : hidden.some((i) => i.badge.tone === "warn") ? "warn" : "brand";
            // a collapsed section still shows the page you're on, so you never lose your place
            const visible = isOpen ? sec.items : sec.items.filter((i) => isActivePath(i.to));
            return (
              <div key={sec.key} className="nav-group">
                <button type="button" className="nav-section" aria-expanded={isOpen} aria-controls={`nav-${sec.key}`} onClick={() => toggleSection(sec.key)}>
                  <span>{sec.title}</span>
                  {!isOpen && total > 0 && <span className={`nav-badge nb-${tone}`} aria-label={hidden.map((i) => i.badge.label).join(", ")}>{total}</span>}
                  <svg className={`chev ${isOpen ? "open" : ""}`} viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                </button>
                <div id={`nav-${sec.key}`}>{visible.map(navItem)}</div>
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          {canPresent && !present && <DemoSwitch />}
          {canPresent && (
            <button type="button" className={`present-btn ${present ? "on" : ""}`} aria-pressed={present} onClick={() => setPresent(!present)}
              title={present ? "Show all pages again" : "Hide Lists & rules and Admin while presenting"}>
              <Icon d={ICONS.present} />{present ? "Present mode is on" : "Present mode"}
              <span className={`switch ${present ? "on" : ""}`} aria-hidden="true"><span /></span>
            </button>
          )}
          <div className="me">
            <button type="button" className="me-pic" onClick={() => setEditPic(true)} title={profile.avatar_url ? "Change your profile picture" : "Add a profile picture"} aria-label="Your profile picture"><Avatar person={profile} size={38} /><span className="me-pic-cam" aria-hidden="true">✎</span></button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="me-name">{profile.full_name}</div>
              <div className="me-role">{ROLE_LABEL[profile.role]}{isFinLink ? " · Fin-Link" : ""}</div>
            </div>
            <NavLink to="/password" className="foot-btn" title="Change password" aria-label="Change password"><Icon d={ICONS.key} /></NavLink>
            <button className="foot-btn" onClick={signOut} title="Sign out" aria-label="Sign out"><Icon d={ICONS.out} /></button>
          </div>
        </div>
      </aside>
      {editPic && <AvatarEditor person={{ ...profile, self: true }} onClose={() => setEditPic(false)} onSaved={() => refreshProfile()} />}
      {open && <div className="modal-back" style={{ zIndex: 35, background: "rgba(12,15,36,.35)" }} onClick={() => setOpen(false)} />}
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}


// Demo data on/off for everyone (Super Admins). Off removes every demo item; on loads a fresh set per agent.
// Real data is never touched either way.
function DemoSwitch() {
  const [on, setOn] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { supabase.from("settings").select("demo_loaded_at").eq("id", 1).maybeSingle().then(({ data }) => setOn(!!data?.demo_loaded_at)); }, []);
  async function flip() {
    const next = !on;
    if (!window.confirm(next
      ? "Switch demo data on for everyone? Each agent gets a set of made-up campaigns, conversations, hot leads and dates, tagged Demo. Real data isn’t touched."
      : "Switch demo data off for everyone? All demo campaigns, conversations, hot leads, dates and Do Not Contact entries are removed, so everyone sees only real data. You can switch it back on any time.")) return;
    setBusy(true);
    const { error } = await supabase.rpc(next ? "load_demo_data" : "clear_demo_data");
    if (!error && !next) await supabase.rpc("clear_inbox_samples");
    setBusy(false);
    if (error) return window.alert(error.message);
    window.location.reload();
  }
  if (on === null) return null;
  return (
    <button type="button" className={`present-btn ${on ? "on" : ""}`} aria-pressed={on} onClick={flip} disabled={busy}
      title={on ? "Demo data is showing for everyone. Click to remove it." : "Only real data is showing. Click to add demo data for everyone."}>
      <Icon d={ICONS.demo} />{busy ? (on ? "Removing demo data…" : "Loading demo data…") : on ? "Demo data is on" : "Demo data is off"}
      <span className={`switch ${on ? "on" : ""}`} aria-hidden="true"><span /></span>
    </button>
  );
}
