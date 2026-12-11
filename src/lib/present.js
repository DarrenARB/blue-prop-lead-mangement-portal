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
