// Signed-off work with values: a statement for the client (Super Admins only, because it shows money).
// Impulsivity branding like the showcase sign-off. Lists every signed-off agreed item with its value, grouped by the
// showcase where it was signed off, then extras (no charge unless an extra is chargeable), then the totals against the
// project value. Amounts exclude VAT.
import { loadShowcaseHistory } from "./showcasePdf.js";

const GREEN = [24, 138, 92], LIGHT = [47, 191, 132], SLATE = [54, 67, 79], MUTED = [96, 108, 120], LINE = [222, 230, 226], TINT = [236, 247, 241];
const rand = new Intl.NumberFormat("en-ZA", { maximumFractionDigits: 0 });
const R = (n) => "R " + rand.format(Math.round(Number(n || 0))).replace(/\s/g, " ");
const shortDate = (d) => (d ? new Date(d).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "");
const longDate = (d) => new Date(d).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });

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

// items: agreed (in-scope) plan items; extras: extra plan items; projectValue: settings.project_value
// showcases: [{ id, number, held_on, signed_by, signed_at, client_name, client_company, presenter_name }] (signed ones used)
export async function downloadValuePdf({ items, extras, projectValue, history, showcases, save = true }) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 44;
  const logo = await dataUrl("brand/impulsivity-logo.png");
  const today = new Date();
  const signedShowcases = (showcases ?? []).filter((s) => s.status === "signed");
  const last = signedShowcases[signedShowcases.length - 1] ?? showcases?.[showcases.length - 1] ?? {};
  const client = last.client_name ?? "Gerrit Nel", company = last.client_company ?? "Blue Property Group", presenter = last.presenter_name ?? "Darren Arbuckle";

  const done = items.filter((i) => i.status === "signed_off");
  const exDone = extras.filter((e) => e.status === "signed_off" && e.billing !== "internal");
  const byCode = new Map(history.map((h) => [h.code, h]));
  const signedValue = done.reduce((s, i) => s + Number(i.price || 0), 0);
  const chargeableExtras = exDone.filter((e) => e.billing === "chargeable");
  const extrasValue = chargeableExtras.reduce((s, e) => s + Number(e.price || 0), 0);
  const total = Number(projectValue || items.reduce((s, i) => s + Number(i.price || 0), 0));
  const pct = total ? (signedValue / total) * 100 : 0;

  // ---------- page 1 header ----------
  if (logo) { try { doc.addImage(logo, "PNG", M - 6, 30, 200, 72, undefined, "FAST"); } catch { /* optional */ } }
  doc.setTextColor(...GREEN); doc.setFont("helvetica", "bold"); doc.setFontSize(9);
  doc.text("COMPLETED WORK · VALUE STATEMENT", W - M, 48, { align: "right", charSpace: 1.1 });
  doc.setTextColor(...SLATE); doc.setFontSize(20); doc.text(longDate(today), W - M, 72, { align: "right" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...MUTED);
  doc.text("Amounts exclude VAT", W - M, 88, { align: "right" });
  markerLine(doc, M, W - M, 118);

  let y = 152;
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(22);
  doc.text("Signed-off work and its value", M, y);
  y += 20;
  doc.setFont("helvetica", "normal"); doc.setFontSize(10.5); doc.setTextColor(...MUTED);
  doc.text("Blue PROP WhatsApp Lead Portal · every item accepted at a signed showcase, with its agreed value", M, y);
  y += 22;
  [["Prepared for", `${client}, ${company}`], ["Prepared by", `${presenter}, Impulsivity`], ["Signed showcases", signedShowcases.length ? signedShowcases.map((s) => `${s.number} (${shortDate(s.held_on)})`).join(", ") : "None yet"]].forEach(([k, v], i) => {
    const x = M + i * ((W - 2 * M) / 3);
    doc.setFontSize(9.5); doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.text(k.toUpperCase(), x, y, { charSpace: 0.6 });
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.text(doc.splitTextToSize(v, (W - 2 * M) / 3 - 10), x, y + 14);
  });
  y += 46;

  // ---------- headline boxes ----------
  const boxes = [
    ["Project value", R(total), `${items.length} agreed items`, SLATE, false],
    ["Signed off", R(signedValue), `${done.length} items · ${pct.toFixed(1)}% of the value`, GREEN, true],
    ["Still to sign off", R(total - signedValue), `${items.length - done.length} items`, MUTED, false],
  ];
  const bw = (W - 2 * M - 20) / 3;
  boxes.forEach(([label, big, sub, col, hi], k) => {
    const x = M + k * (bw + 10);
    doc.setFillColor(...(hi ? TINT : [250, 251, 251])); doc.setDrawColor(...(hi ? [170, 216, 193] : LINE)); doc.roundedRect(x, y, bw, 66, 8, 8, "FD");
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(label.toUpperCase(), x + 12, y + 17, { charSpace: 0.4 });
    doc.setTextColor(...col); doc.setFont("helvetica", "bold"); doc.setFontSize(21); doc.text(big, x + 12, y + 42);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(sub, x + 12, y + 56);
  });
  y += 80;
  doc.setFillColor(...LINE); doc.roundedRect(M, y, W - 2 * M, 10, 5, 5, "F");
  if (pct > 0) { doc.setFillColor(...GREEN); doc.roundedRect(M, y, Math.max(10, ((W - 2 * M) * pct) / 100), 10, 5, 5, "F"); }
  y += 22;
  doc.setFontSize(8.5); doc.setTextColor(...MUTED);
  doc.text(`${pct.toFixed(1)}% of the project value signed off`, M, y);
  y += 26;

  // ---------- signed-off items, by showcase ----------
  const groups = [];
  for (const s of signedShowcases) {
    const rows = done.filter((i) => byCode.get(i.code)?.showcase_id === s.id);
    if (rows.length) groups.push({ title: `Showcase ${s.number} · ${shortDate(s.held_on)}`, sub: `Signed by ${s.signed_by ?? client} on ${shortDate(s.signed_at)}`, rows });
  }
  const other = done.filter((i) => !byCode.get(i.code) || !signedShowcases.some((s) => s.id === byCode.get(i.code).showcase_id));
  if (other.length) {
    const days = [...new Set(other.map((i) => shortDate(i.signed_off_at)).filter(Boolean))];
    groups.push({ title: `Signed off on the job card${days.length === 1 ? ` · ${days[0]}` : ""}`, sub: "Marked signed off directly, not at a showcase", rows: other, dated: days.length > 1 });
  }

  const tableStyle = {
    margin: { left: M, right: M, top: 56, bottom: 46 },
    styles: { font: "helvetica", fontSize: 9, cellPadding: 6, textColor: [30, 41, 51], lineWidth: 0, valign: "top", overflow: "linebreak" },
    headStyles: { fillColor: SLATE, textColor: 255, fontStyle: "bold", fontSize: 9 },
    footStyles: { fillColor: TINT, textColor: SLATE, fontStyle: "bold", fontSize: 9.5 },
    alternateRowStyles: { fillColor: [250, 252, 251] },
    columnStyles: { 0: { cellWidth: 56 }, 2: { cellWidth: 92, halign: "right" } },
  };
  if (!groups.length) {
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(10);
    doc.text("Nothing has been signed off yet.", M, y); y += 20;
  }
  for (const g of groups) {
    if (y > H - 140) { doc.addPage(); y = 64; }
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(12.5); doc.text(g.title, M, y);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.8); doc.text(g.sub, W - M, y, { align: "right" });
    y += 8;
    const sub = g.rows.reduce((s, i) => s + Number(i.price || 0), 0);
    autoTable(doc, {
      ...tableStyle, startY: y,
      head: [["ID", "Item", { content: "Value", styles: { halign: "right" } }]],
      body: g.rows.map((i) => [{ content: i.code, styles: { fontStyle: "bold", textColor: GREEN } }, { content: g.dated ? `${i.title}\nSigned off ${shortDate(i.signed_off_at)}` : i.title, styles: { textColor: SLATE } }, Number(i.price) ? R(i.price) : "Not priced"]),
      foot: [[{ content: `${g.rows.length} item${g.rows.length === 1 ? "" : "s"}`, colSpan: 2 }, { content: R(sub), styles: { halign: "right" } }]],
    });
    y = doc.lastAutoTable.finalY + 22;
  }

  // ---------- extras ----------
  if (exDone.length) {
    if (y > H - 140) { doc.addPage(); y = 64; }
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(12.5); doc.text("Extras delivered", M, y);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.8); doc.text("Added on top of the agreed scope", W - M, y, { align: "right" });
    y += 8;
    autoTable(doc, {
      ...tableStyle, startY: y,
      head: [["ID", "Extra", { content: "Value", styles: { halign: "right" } }]],
      body: exDone.map((e) => [{ content: e.code, styles: { fontStyle: "bold", textColor: GREEN } }, { content: e.title, styles: { textColor: SLATE } },
        e.billing === "chargeable" ? R(e.price) : { content: "No charge", styles: { textColor: GREEN, fontStyle: "bold" } }]),
      foot: [[{ content: chargeableExtras.length ? `${exDone.length} extras, ${chargeableExtras.length} chargeable` : `${exDone.length} extras at no extra cost`, colSpan: 2 }, { content: chargeableExtras.length ? R(extrasValue) : "R 0", styles: { halign: "right" } }]],
    });
    y = doc.lastAutoTable.finalY + 22;
  }

  // ---------- totals ----------
  if (y > H - 150) { doc.addPage(); y = 64; }
  const rows = [
    ["Agreed items signed off", `${done.length} of ${items.length}`, R(signedValue)],
    ...(chargeableExtras.length ? [["Chargeable extras signed off", String(chargeableExtras.length), R(extrasValue)]] : []),
    ["Total value of signed-off work (excl. VAT)", "", R(signedValue + extrasValue)],
  ];
  autoTable(doc, {
    startY: y, margin: { left: M, right: M }, theme: "plain",
    styles: { font: "helvetica", fontSize: 10, cellPadding: 7, textColor: SLATE },
    body: rows.map((r, i) => r.map((c, j) => ({ content: c, styles: { halign: j > 0 ? "right" : "left", fontStyle: i === rows.length - 1 ? "bold" : "normal", fontSize: i === rows.length - 1 ? 12 : 10, fillColor: i === rows.length - 1 ? TINT : false, textColor: i === rows.length - 1 ? GREEN : SLATE } }))),
    columnStyles: { 1: { cellWidth: 90 }, 2: { cellWidth: 120 } },
  });
  y = doc.lastAutoTable.finalY + 16;
  doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  doc.text(doc.splitTextToSize(`${other.length ? "Items under a showcase were accepted on that showcase’s signed sign-off; the others were marked signed off on the job card on the date shown. " : "Each item above was accepted by the client on the signed showcase sign-off listed with it. "}Values are the agreed prices from the job card (project value ${R(total)}, excl. VAT).`, W - 2 * M), M, y);
  markerLine(doc, M, W - M, y + 34, 2.2);

  // ---------- footer ----------
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    if (p > 1 && logo) { try { doc.addImage(logo, "PNG", M - 4, 16, 84, 30, undefined, "FAST"); } catch { /* optional */ } }
    if (p > 1) { doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(`Signed-off work · ${longDate(today)}`, W - M, 34, { align: "right" }); }
    doc.setDrawColor(...LINE); doc.setLineWidth(0.5); doc.line(M, H - 30, W - M, H - 30);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8);
    doc.text(`Impulsivity · Blue PROP WhatsApp Lead Portal · Signed-off work and value, ${longDate(today)}`, M, H - 17);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 17, { align: "right" });
  }
  if (!save) return doc;
  doc.save(`Signed-off work and value - ${today.toLocaleDateString("en-CA")}.pdf`);
}

// Everything the statement needs, straight from the database (Super Admins can read prices and showcases).
export async function loadValueData(supabase) {
  const [{ data: plan }, { data: st }, { data: sc }, history] = await Promise.all([
    supabase.from("plan_items").select("*").order("sort"),
    supabase.from("settings").select("project_value").eq("id", 1).single(),
    supabase.from("showcases").select("*").order("held_on").order("created_at"),
    loadShowcaseHistory(supabase),
  ]);
  return {
    items: (plan ?? []).filter((p) => p.scope !== "extra"),
    extras: (plan ?? []).filter((p) => p.scope === "extra"),
    projectValue: st?.project_value,
    showcases: (sc ?? []).map((s, i) => ({ ...s, number: i + 1 })),
    history,
  };
}
