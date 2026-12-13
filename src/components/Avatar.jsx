import { useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { initials } from "../lib/format";
import { ErrorNote, Modal, useToast } from "./ui";

// Everyone gets an avatar: their photo if they've added one, otherwise their initials on a colour of their own
// (the same colour every time, picked from their id), so people are easy to tell apart in lists.
const COLOURS = ["#2A3688", "#C2380A", "#0F7A4C", "#7A3E9D", "#0E6E8C", "#9C5A00", "#B0285E", "#161C4A", "#5B4BB7", "#00796B"];
const colourOf = (key = "") => { let h = 2166136261; for (const ch of String(key)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return COLOURS[h % COLOURS.length]; }; // FNV-1a

export function Avatar({ person, size = 36, className = "", ring = false }) {
  const name = person?.full_name ?? "";
  const style = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.38)), background: colourOf(person?.id ?? name) };
  return (
    <span className={`avatar ${ring ? "avatar-ring" : ""} ${className}`} style={style} aria-hidden="true">
      {person?.avatar_url ? <img src={person.avatar_url} alt="" loading="lazy" /> : initials(name) || "?"}
    </span>
  );
}

// Square-crops the middle of the photo and shrinks it to 320×320 WebP (≈20–40 KB), so uploads are small and fast.
async function toSquareWebp(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("That file isn’t a picture we can read. Try a JPG or PNG.")); i.src = url; });
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const cv = document.createElement("canvas"); cv.width = cv.height = 320;
    cv.getContext("2d").drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2.6, s, s, 0, 0, 320, 320); // a little above centre: faces
    const blob = await new Promise((ok) => cv.toBlob(ok, "image/webp", 0.86));
    return blob ?? (await new Promise((ok) => cv.toBlob(ok, "image/jpeg", 0.88)));
  } finally { URL.revokeObjectURL(url); }
}

// Add, change or remove a profile picture. Anyone for themselves; Main and Super Admins for anyone (People page).
export function AvatarEditor({ person, onClose, onSaved }) {
  const toast = useToast();
  const input = useRef(null);
  const [preview, setPreview] = useState(null); // { blob, url }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const pathOf = (u) => u?.split("/object/public/avatars/")[1];

  async function pick(e) {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    setError(null);
    try {
      if (!/^image\//.test(f.type)) throw new Error("Choose a photo (JPG, PNG or WebP).");
      if (f.size > 15 * 1024 * 1024) throw new Error("That photo is very large. Choose one under 15 MB.");
      const blob = await toSquareWebp(f);
      setPreview({ blob, url: URL.createObjectURL(blob) });
    } catch (err) { setError(err); }
  }
  async function save(remove) {
    setBusy(true); setError(null);
    try {
      let url = null;
      if (!remove) {
        const ext = preview.blob.type === "image/webp" ? "webp" : "jpg";
        const path = `${person.id}/${crypto.randomUUID()}.${ext}`;
        const up = await supabase.storage.from("avatars").upload(path, preview.blob, { contentType: preview.blob.type, cacheControl: "31536000" });
        if (up.error) throw up.error;
        url = supabase.storage.from("avatars").getPublicUrl(path).data.publicUrl;
      }
      const { error } = await supabase.rpc("set_avatar", { p_user: person.id, p_url: url });
      if (error) throw error;
      const old = pathOf(person.avatar_url);
      if (old) supabase.storage.from("avatars").remove([old]).then(() => {}); // tidy the previous photo
      toast(remove ? "Picture removed" : "Picture saved");
      onSaved?.(url); onClose();
    } catch (err) { setError(err); setBusy(false); }
  }

  const shown = preview ? { ...person, avatar_url: preview.url } : person;
  return (
    <Modal title={person.self ? "Your profile picture" : `${person.full_name}’s profile picture`}
      sub="Shown next to the name across the portal, e.g. on campaigns and the People list."
      onClose={onClose}
      footer={<>
        {person.avatar_url && !preview && <button type="button" className="btn btn-danger" onClick={() => save(true)} disabled={busy} style={{ marginRight: "auto" }}>Remove picture</button>}
        <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={() => save(false)} disabled={!preview || busy}>{busy ? "Saving…" : "Save picture"}</button>
      </>}>
      <div className="av-edit">
        <Avatar person={shown} size={132} ring />
        <div className="av-edit-tx">
          <p className="muted small" style={{ margin: 0 }}>A clear, friendly head-and-shoulders photo works best. We crop it to a square and make it small for you.</p>
          <input ref={input} type="file" accept="image/*" className="sr-only" id="av-file" onChange={pick} />
          <label htmlFor="av-file" className="btn">{person.avatar_url || preview ? "Choose a different photo" : "Choose a photo"}</label>
          {!person.avatar_url && !preview && <p className="hint" style={{ margin: 0 }}>Until then, {person.self ? "your" : "their"} initials show on a colour of {person.self ? "your" : "their"} own.</p>}
        </div>
      </div>
      <ErrorNote error={error} />
    </Modal>
  );
}
