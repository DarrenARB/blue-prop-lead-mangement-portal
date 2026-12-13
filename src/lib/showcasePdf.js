// Showcase sign-off PDF, in Impulsivity's branding (green #188A5C, slate #36434F, the hand-drawn logo).
// It is always the WHOLE job card, so each signed copy shows the full picture:
//   ✓ Signed off: accepted at an earlier showcase (which one, and when)
//   ● Shown today: ticked at this showcase, being signed off on this copy
//   Built, not yet shown / In progress / Not started: still to come
// Page 1: headline numbers and the list shown today. Then the full job card (agreed items by area, then the extras),
// then the sign-off block for the client and the presenter. No money anywhere.
import { GROUP_LABEL } from "./format.js";

const GROUP_ORDER = ["foundation", "agent", "admin", "owner", "support"];
const GREEN = [24, 138, 92], LIGHT = [47, 191, 132], SLATE = [54, 67, 79], MUTED = [96, 108, 120], LINE = [222, 230, 226], TINT = [236, 247, 241], RED = [180, 35, 24], AMBER = [143, 84, 0], BLUE = [42, 54, 136];
const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = (d) => (d ? new Date(d).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "");

async function dataUrl(path) {
  try {
    const r = await fetch(path); if (!r.ok) return null;
    const b = await r.blob();
    return await new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => res(null); f.readAsDataURL(b); });
  } catch { return null; }
}
function markerLine(doc, x1, x2, y, w = 3.2) {
  doc.setDrawColor(...GREEN); doc.setLineWidth(w); doc.setLineCap?.("round");
  const steps = 14, dx = (x2 - x1) / steps;
  let px = x1, py = y + 1.2;
  for (let i = 1; i <= steps; i++) { const nx = x1 + dx * i, ny = y + Math.sin(i * 1.3) * 0.9 + (i / steps) * -1.4; doc.line(px, py, nx, ny); px = nx; py = ny; }
  doc.setLineWidth(0.5);
}

// showcase: { held_on, title, summary, client_name, client_company, presenter_name, status, signed_by, signed_at, codes: [ticked codes] }
// history: [{ code, number, held_on, signed_at }] for items signed off at signed showcases (this one is ignored)
export async function downloadShowcasePdf(showcase, items, extras, { number = 1, history = [], save = true } = {}) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 44;
  const today = new Set(showcase.codes ?? []);
  const earlier = new Map(history.filter((h) => !today.has(h.code) && h.showcase_id !== showcase.id).map((h) => [h.code, h]));
  const ex = extras.filter((e) => e.billing !== "internal");
  const all = [...items, ...ex];
  const when = longDate(showcase.held_on);
  const logo = await dataUrl("brand/impulsivity-logo.png");

  // where each item stands on this copy
  const state = (i) => {
    if (today.has(i.code)) return { k: "today", label: showcase.status === "signed" ? "Signed off today" : "Shown today", sub: showcase.status === "signed" ? shortDate(showcase.signed_at) : "Signed off on this copy", col: GREEN, bold: true };
    const h = earlier.get(i.code);
    if (h || i.status === "signed_off") return { k: "signed", label: "Signed off", sub: h ? `Showcase ${h.number}, ${shortDate(h.signed_at ?? h.held_on)}` : shortDate(i.signed_off_at), col: GREEN };
    if (i.status === "built") return { k: "built", label: "Built", sub: "Not shown yet", col: BLUE };
    if (i.status === "in_progress") return { k: "progress", label: `In progress (${i.progress}%)`, sub: "", col: AMBER };
    return { k: "todo", label: "Not started", sub: "", col: MUTED };
  };
  const count = (list, k) => list.filter((i) => state(i).k === k).length;

  // ---------- page 1 ----------
  if (logo) { try { doc.addImage(logo, "PNG", M - 6, 30, 200, 72, undefined, "FAST"); } catch { /* optional */ } }
  doc.setTextColor(...GREEN); doc.setFont("helvetica", "bold"); doc.setFontSize(9);
  doc.text("JOB CARD SIGN-OFF", W - M, 48, { align: "right", charSpace: 1.2 });
  doc.setTextColor(...SLATE); doc.setFontSize(20); doc.text(when, W - M, 72, { align: "right" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...MUTED);
  doc.text(`Showcase ${number}${showcase.status === "signed" ? " · signed" : ""}`, W - M, 88, { align: "right" });
  markerLine(doc, M, W - M, 118);

  let y = 152;
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(22);
  const tl = doc.splitTextToSize(showcase.title || "Progress showcase", W - 2 * M);
  doc.text(tl, M, y); y += (tl.length - 1) * 24 + 20;
  doc.setFont("helvetica", "normal"); doc.setFontSize(10.5); doc.setTextColor(...MUTED);
  doc.text("Blue PROP WhatsApp Lead Portal · the full job card, as signed off at this showcase", M, y);
  y += 22;
  [["Prepared for", `${showcase.client_name}, ${showcase.client_company}`], ["Presented by", `${showcase.presenter_name}, Impulsivity`], ["Showcase", `${number} · ${when}`]].forEach(([k, v], i) => {
    const x = M + i * ((W - 2 * M) / 3);
    doc.setFontSize(9.5); doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.text(k.toUpperCase(), x, y, { charSpace: 0.6 });
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.text(doc.splitTextToSize(v, (W - 2 * M) / 3 - 10), x, y + 14);
  });
  y += 42;
  if (showcase.summary) {
    doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...SLATE);
    const lines = doc.splitTextToSize(showcase.summary, W - 2 * M);
    doc.text(lines, M, y); y += lines.length * 13 + 8;
  }

  // headline: the agreed job card, cumulative
  const signedBefore = count(items, "signed"), shownToday = count(items, "today"), builtNot = count(items, "built"), still = count(items, "progress") + count(items, "todo");
  const afterToday = signedBefore + shownToday;
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(12.5);
  doc.text(`${afterToday} of ${items.length} agreed items signed off once this copy is signed (${Math.round((afterToday / Math.max(1, items.length)) * 100)}%)`, M, y);
  y += 12;
  const boxes = [
    ["Signed off before", signedBefore, "At earlier showcases", GREEN, false],
    ["Shown today", shownToday, "Signed off on this copy", GREEN, true],
    ["Built, not shown yet", builtNot, "Ready for a later showcase", BLUE, false],
    ["Still to come", still, `${count(items, "progress")} in progress, ${count(items, "todo")} not started`, AMBER, false],
  ];
  const bw = (W - 2 * M - 30) / 4;
  boxes.forEach(([label, big, sub, col, hi], k) => {
    const x = M + k * (bw + 10);
    doc.setFillColor(...(hi ? TINT : [250, 251, 251])); doc.setDrawColor(...(hi ? [170, 216, 193] : LINE)); doc.roundedRect(x, y, bw, 62, 8, 8, "FD");
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(7.8); doc.text(label.toUpperCase(), x + 12, y + 16, { charSpace: 0.4 });
    doc.setTextColor(...col); doc.setFont("helvetica", "bold"); doc.setFontSize(20); doc.text(String(big), x + 12, y + 39);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.text(doc.splitTextToSize(sub, bw - 20), x + 12, y + 52);
  });
  y += 76;
  doc.setFillColor(...LINE); doc.roundedRect(M, y, W - 2 * M, 9, 4, 4, "F");
  let x0 = M;
  for (const [n, col] of [[signedBefore, GREEN], [shownToday, LIGHT], [builtNot, [150, 160, 214]], [count(items, "progress"), [233, 196, 120]]]) {
    const w = ((W - 2 * M) * n) / Math.max(1, items.length);
    if (w > 0) { doc.setFillColor(...col); doc.rect(x0, y, w, 9, "F"); x0 += w; }
  }
  y += 20;
  doc.setFontSize(7.5); doc.setTextColor(...MUTED);
  [["Signed off before", GREEN], ["Shown today", LIGHT], ["Built, not shown", [150, 160, 214]], ["In progress", [233, 196, 120]]].forEach(([l, c], i) => {
    const x = M + i * 104; doc.setFillColor(...c); doc.circle(x + 3, y - 2.5, 3, "F"); doc.text(l, x + 10, y);
  });
  y += 22;

  // shown today, compact (two columns)
  const todayList = all.filter((i) => today.has(i.code));
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(12);
  doc.text(`Shown today (${todayList.length})`, M, y);
  y += 6;
  const half = Math.ceil(todayList.length / 2);
  autoTable(doc, {
    startY: y, margin: { left: M, right: M, top: 56, bottom: 46 }, theme: "plain",
    styles: { font: "helvetica", fontSize: 8.4, cellPadding: { top: 2.5, bottom: 2.5, left: 4, right: 4 }, textColor: SLATE, lineWidth: 0 },
    body: Array.from({ length: half }, (_, r) => {
      const a = todayList[r], b = todayList[r + half];
      return [{ content: a.code, styles: { fontStyle: "bold", textColor: GREEN } }, a.title, b ? { content: b.code, styles: { fontStyle: "bold", textColor: GREEN } } : "", b ? b.title : ""];
    }),
    columnStyles: { 0: { cellWidth: 48 }, 1: { cellWidth: (W - 2 * M) / 2 - 48 }, 2: { cellWidth: 48 } },
  });
  y = doc.lastAutoTable.finalY + 10;
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...MUTED);
  if (y < H - 60) doc.text("The full job card follows: every agreed item and extra, and where each one stands.", M, y);

  // ---------- the full job card ----------
  doc.addPage(); y = 64;
  const heading = (title, sub) => {
    if (y > H - 120) { doc.addPage(); y = 64; }
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(15); doc.text(title, M, y);
    if (sub) { doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(9); const l = doc.splitTextToSize(sub, W - 2 * M); doc.text(l, M, y + 14); y += l.length * 11; }
    y += sub ? 26 : 16;
  };
  const table = (rows, label) => {
    const body = rows.flatMap((i) => {
      const st = state(i);
      const left = (st.k === "progress" || st.k === "todo") && i.remaining;
      const hi = st.k === "today" ? { fillColor: TINT } : {};
      return [
        [{ content: i.code, rowSpan: left ? 2 : 1, styles: { ...hi, fontStyle: "bold", textColor: st.k === "today" || st.k === "signed" ? GREEN : SLATE } },
         { content: i.title, styles: { ...hi, textColor: SLATE, fontStyle: st.k === "today" ? "bold" : "normal", cellPadding: left ? { top: 6, bottom: 1, left: 6, right: 6 } : 6 } },
         { content: st.sub ? `${st.label}\n${st.sub}` : st.label, rowSpan: left ? 2 : 1, styles: { ...hi, textColor: st.col, fontStyle: st.bold || st.k === "signed" ? "bold" : "normal", fontSize: 8.2 } }],
        ...(left ? [[{ content: `Still to do: ${i.remaining}`, styles: { textColor: RED, fontSize: 7.8, cellPadding: { top: 1, bottom: 7, left: 6, right: 6 } } }]] : []),
      ];
    });
    autoTable(doc, {
      startY: y, margin: { left: M, right: M, top: 56, bottom: 46 },
      styles: { font: "helvetica", fontSize: 8.8, cellPadding: 6, textColor: [30, 41, 51], lineWidth: 0, valign: "top", overflow: "linebreak" },
      headStyles: { fillColor: SLATE, textColor: 255, fontStyle: "bold", fontSize: 9 },
      head: [["ID", label, "Where it stands"]], body,
      columnStyles: { 0: { cellWidth: 52 }, 2: { cellWidth: 122 } },
      didDrawCell: (d) => { if (d.section === "body" && d.column.index === 0 && d.row.index > 0) { doc.setDrawColor(...LINE); doc.setLineWidth(0.6); doc.line(M, d.cell.y, W - M, d.cell.y); } },
    });
    y = doc.lastAutoTable.finalY + 18;
  };

  heading("The full job card", "Every agreed item. Signed off = accepted at an earlier showcase. Shaded = shown today and signed off on this copy. Everything else is still to come.");
  for (const g of GROUP_ORDER) {
    const rows = items.filter((i) => i.grp === g);
    if (!rows.length) continue;
    if (y > H - 110) { doc.addPage(); y = 64; }
    const done = rows.filter((i) => ["signed", "today"].includes(state(i).k)).length;
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.text(GROUP_LABEL[g] ?? g, M, y);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.text(`${done} of ${rows.length} signed off`, W - M, y, { align: "right" });
    y += 6;
    table(rows, "Item");
  }
  if (ex.length) {
    heading("Extras", "Added on top of the agreed scope at no extra cost. They don’t count towards the agreed items.");
    table(ex, "Extra");
  }

  // ---------- sign-off ----------
  if (y > H - 300) { doc.addPage(); y = 64; }
  y += 4;
  heading("Sign-off", null);
  doc.setFillColor(...TINT); doc.setDrawColor(170, 216, 193); doc.roundedRect(M, y, W - 2 * M, 66, 8, 8, "FD");
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "normal"); doc.setFontSize(10);
  doc.text(doc.splitTextToSize(`I confirm that the ${todayList.length} items marked “Shown today” were demonstrated to me on ${when}, work as agreed, and are accepted as complete. Items marked “Signed off” were accepted at earlier showcases. With this signature, ${afterToday} of the ${items.length} agreed items are signed off.`, W - 2 * M - 28), M + 14, y + 20);
  y += 94;
  const colW = (W - 2 * M - 30) / 2;
  const signer = (x, role, name, company) => {
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(role.toUpperCase(), x, y, { charSpace: 0.6 });
    doc.setDrawColor(...SLATE); doc.setLineWidth(0.8); doc.line(x, y + 54, x + colW, y + 54);
    doc.setTextColor(...MUTED); doc.setFontSize(8); doc.text("Signature", x, y + 66);
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.text(name, x, y + 88);
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(...MUTED); doc.text(company, x, y + 101);
    doc.setDrawColor(...LINE); doc.line(x, y + 132, x + colW * 0.6, y + 132);
    doc.setFontSize(8); doc.text("Date", x, y + 144);
  };
  signer(M, "Accepted by (client)", showcase.client_name, showcase.client_company);
  signer(M + colW + 30, "Presented by", showcase.presenter_name, "Impulsivity");
  if (showcase.status === "signed") {
    doc.setTextColor(...GREEN); doc.setFont("helvetica", "bold"); doc.setFontSize(10);
    doc.text(`Signed by ${showcase.signed_by} on ${shortDate(showcase.signed_at)}`, M, y + 172);
  }
  markerLine(doc, M, W - M, y + 190, 2.2);

  // ---------- header and footer ----------
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    if (p > 1 && logo) { try { doc.addImage(logo, "PNG", M - 4, 16, 84, 30, undefined, "FAST"); } catch { /* optional */ } }
    if (p > 1) { doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(`Job card · Showcase ${number} · ${when}`, W - M, 34, { align: "right" }); }
    doc.setDrawColor(...LINE); doc.setLineWidth(0.5); doc.line(M, H - 30, W - M, H - 30);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8);
    doc.text(`Impulsivity · Blue PROP WhatsApp Lead Portal · Job card sign-off, showcase ${number}, ${when}`, M, H - 17);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 17, { align: "right" });
  }
  if (!save) return doc;
  doc.save(`Job card sign-off - showcase ${number} - ${showcase.held_on}.pdf`);
}

// Items signed off at signed showcases, with which showcase and when (numbered by date, like the Showcases list).
export async function loadShowcaseHistory(supabase) {
  const [{ data: sc }, { data: si }] = await Promise.all([
    supabase.from("showcases").select("id, held_on, created_at, status, signed_at").order("held_on").order("created_at"),
    supabase.from("showcase_items").select("showcase_id, code, shown").eq("shown", true),
  ]);
  const num = new Map((sc ?? []).map((s, i) => [s.id, { ...s, number: i + 1 }]));
  return (si ?? []).map((x) => ({ ...x, s: num.get(x.showcase_id) })).filter((x) => x.s?.status === "signed")
    .map((x) => ({ code: x.code, showcase_id: x.showcase_id, number: x.s.number, held_on: x.s.held_on, signed_at: x.s.signed_at }));
}
