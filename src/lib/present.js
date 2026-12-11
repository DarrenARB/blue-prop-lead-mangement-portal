import { useEffect, useState } from "react";
import { supabase } from "./supabase";

// Present mode (Super Admins only): hides everything but Home and the four Work pages, for client demos.
// Remembered per user on their account and in this browser; every component listening updates together.
const KEY = (id) => `bp:present:${id}`;
export function usePresentMode(profile) {
  const allowed = profile?.role === "superadmin";
  const [on, setOn] = useState(() => {
    if (!allowed) return false;
    try { const v = localStorage.getItem(KEY(profile.id)); if (v !== null) return v === "1"; } catch { /* private mode */ }
    return !!profile.ui_prefs?.present_mode;
  });
  useEffect(() => {
    const f = (e) => setOn(allowed && !!e.detail);
    window.addEventListener("bp:present", f);
    return () => window.removeEventListener("bp:present", f);
  }, [allowed]);
  function set(v) {
    if (!allowed) return;
    try { localStorage.setItem(KEY(profile.id), v ? "1" : "0"); } catch { /* private mode */ }
    supabase.rpc("set_ui_pref", { p_key: "present_mode", p_value: v }).then(() => {});
    window.dispatchEvent(new CustomEvent("bp:present", { detail: v }));
  }
  return [allowed && on, set, allowed];
}

// In present mode, a page under Lists & rules or Admin shows once any of the Job card items it delivers is built
// (or signed off), so everything counted as done on the Job card can be pointed at. Add codes here as pages grow.
export const PAGE_ITEMS = {
  "/dnc": ["ADM-10", "AGT-16", "BRO-07"],
  "/shotgun": ["ADM-12"],
  "/rules": ["ADM-11"],
  "/branches": ["ADM-01", "ADM-03"],
  "/team": ["ADM-02", "ADM-03", "ADM-05"],
  "/lemlist": ["ADM-04", "ADM-08", "AGT-15", "BRO-05", "SUP-01", "SUP-03", "SUP-04"],
  "/plan": ["*"],
  "/audit": ["ADM-13"],
};
export function useDeliveredCodes(on) {
  const [codes, setCodes] = useState(null);
  useEffect(() => {
    if (!on) return;
    supabase.from("plan_items").select("code, status").in("status", ["built", "signed_off"])
      .then(({ data }) => setCodes(new Set((data ?? []).map((r) => r.code))));
  }, [on]);
  return codes;
}
export const shownInPresent = (to, codes) => {
  const need = PAGE_ITEMS[to];
  if (!need) return false;
  if (need.includes("*")) return true;
  return !!codes && need.some((c) => codes.has(c));
};
