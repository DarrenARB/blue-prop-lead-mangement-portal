// Showcase sign-off PDF, in Impulsivity's branding (green #188A5C, slate #36434F, the hand-drawn logo).
// 1. What was shown and completed at this showcase (agreed items, then extras at no cost)
// 2. The whole job card as it stands, with the items shown today marked
// 3. Sign-off: the client (Gerrit Nel) and the presenter sign and date it.
// No money anywhere: values are for Super Admins only.
import { GROUP_LABEL, PLAN_STATUS } from "./format.js";

const GROUP_ORDER = ["foundation", "agent", "admin", "owner", "support"];
const GREEN = [24, 138, 92], LIGHT = [47, 191, 132], SLATE = [54, 67, 79], MUTED = [96, 108, 120], LINE = [222, 230, 226], TINT = [240, 248, 244], RED = [180, 35, 24];
const STATUS_COLOUR = { not_started: [130, 138, 148], in_progress: [42, 54, 136], built: GREEN, signed_off: GREEN };
const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = (d) => (d ? new Date(d).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "");

async function dataUrl(path) {
  try {
    const r = await fetch(path); if (!r.ok) return null;
    const b = await r.blob();
    return await new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => res(null); f.readAsDataURL(b); });
  } catch { return null; }
}

// A slightly uneven, marker-like green underline, like the one in the logo.
function markerLine(doc, x1, x2, y, w = 3.2) {
  doc.setDrawColor(...GREEN); doc.setLineWidth(w); doc.setLineCap?.("round");
  const steps = 14, dx = (x2 - x1) / steps;
  let px = x1, py = y + 1.2;
  for (let i = 1; i <= steps; i++) {
    const nx = x1 + dx * i, ny = y + Math.sin(i * 1.3) * 0.9 + (i / steps) * -1.4;
    doc.line(px, py, nx, ny); px = nx; py = ny;
  }
  doc.setLineWidth(0.5);
}

export async function downloadShowcasePdf(showcase, items, extras, { number = 1, save = true } = {}) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 44;
  const codes = new Set(showcase.codes ?? []);
  const shownItems = items.filter((i) => codes.has(i.code));
  const shownExtras = extras.filter((e) => codes.has(e.code) && e.billing !== "internal");
  const when = longDate(showcase.held_on);
  const logo = await dataUrl("brand/impulsivity-logo.png");

  // ---------- page 1 header ----------
  if (logo) { try { doc.addImage(logo, "PNG", M - 6, 30, 200, 72, undefined, "FAST"); } catch { /* optional */ } }
  doc.setTextColor(...GREEN); doc.setFont("helvetica", "bold"); doc.setFontSize(9);
  doc.text("SHOWCASE SIGN-OFF", W - M, 48, { align: "right", charSpace: 1.2 });
  doc.setTextColor(...SLATE); doc.setFontSize(20); doc.text(when, W - M, 72, { align: "right" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...MUTED);
  doc.text(`Showcase ${number}${showcase.status === "signed" ? " · signed" : ""}`, W - M, 88, { align: "right" });
  markerLine(doc, M, W - M, 118);

  let y = 152;
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(22);
  doc.text(showcase.title || "Progress showcase", M, y);
  y += 20;
  doc.setFont("helvetica", "normal"); doc.setFontSize(10.5); doc.setTextColor(...MUTED);
  doc.text("Blue PROP WhatsApp Lead Portal · job card", M, y);
  y += 22;
  // who
  const who = [["Prepared for", `${showcase.client_name}, ${showcase.client_company}`], ["Presented by", `${showcase.presenter_name}, Impulsivity`], ["Date", when]];
  doc.setFontSize(9.5);
  who.forEach(([k, v], i) => {
    const x = M + i * ((W - 2 * M) / 3);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.text(k.toUpperCase(), x, y, { charSpace: 0.6 });
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.text(doc.splitTextToSize(v, (W - 2 * M) / 3 - 10), x, y + 14);
  });
  y += 42;
  if (showcase.summary) {
    doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...SLATE);
    const lines = doc.splitTextToSize(showcase.summary, W - 2 * M);
    doc.text(lines, M, y); y += lines.length * 13 + 8;
  }

  // ---------- headline boxes ----------
  const count = (st) => items.filter((i) => i.status === st).length;
  const delivered = count("built") + count("signed_off");
  const boxes = [
    ["Shown today", String(shownItems.length + shownExtras.length), `${shownItems.length} agreed item${shownItems.length === 1 ? "" : "s"}${shownExtras.length ? ` + ${shownExtras.length} extra${shownExtras.length === 1 ? "" : "s"}` : ""}`, GREEN],
    ["Delivered overall", `${delivered} / ${items.length}`, `${Math.round((delivered / Math.max(1, items.length)) * 100)}% of the agreed job card`, SLATE],
    ["Signed off", String(count("signed_off")), "Accepted at earlier showcases", SLATE],
    ["Still to come", String(count("in_progress") + count("not_started")), `${count("in_progress")} in progress, ${count("not_started")} not started`, MUTED],
  ];
  const bw = (W - 2 * M - 30) / 4;
  boxes.forEach(([label, big, sub, col], k) => {
    const x = M + k * (bw + 10);
    doc.setFillColor(...(k === 0 ? TINT : [250, 251, 251])); doc.setDrawColor(...(k === 0 ? [190, 226, 208] : LINE)); doc.roundedRect(x, y, bw, 66, 8, 8, "FD");
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(label.toUpperCase(), x + 12, y + 16, { charSpace: 0.5 });
    doc.setTextColor(...col); doc.setFont("helvetica", "bold"); doc.setFontSize(20); doc.text(big, x + 12, y + 40);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.text(doc.splitTextToSize(sub, bw - 20), x + 12, y + 54);
  });
  y += 82;
  // overall bar
  doc.setFillColor(...LINE); doc.roundedRect(M, y, W - 2 * M, 8, 4, 4, "F");
  let x0 = M;
  for (const [st, col] of [["signed_off", GREEN], ["built", LIGHT], ["in_progress", [180, 188, 214]]]) {
    const w = ((W - 2 * M) * count(st)) / Math.max(1, items.length);
    if (w > 0) { doc.setFillColor(...col); doc.rect(x0, y, w, 8, "F"); x0 += w; }
  }
  y += 18;
  doc.setFontSize(7.5); doc.setTextColor(...MUTED);
  doc.text("Signed off", M + 8, y + 2); doc.text("Built, shown", M + 70, y + 2); doc.text("In progress", M + 140, y + 2);
  doc.setFillColor(...GREEN); doc.circle(M + 3, y, 2.5, "F"); doc.setFillColor(...LIGHT); doc.circle(M + 65, y, 2.5, "F"); doc.setFillColor(180, 188, 214); doc.circle(M + 135, y, 2.5, "F");
  y += 24;

  // ---------- tables ----------
  const common = {
    margin: { left: M, right: M, top: 56, bottom: 46 },
    styles: { font: "helvetica", fontSize: 8.8, cellPadding: 6, textColor: [30, 41, 51], lineColor: LINE, lineWidth: 0, valign: "top", overflow: "linebreak" },
    headStyles: { fillColor: SLATE, textColor: 255, fontStyle: "bold", fontSize: 9 },
    alternateRowStyles: { fillColor: [250, 252, 251] },
  };
  const section = (n, title, sub) => {
    if (y > H - 140) { doc.addPage(); y = 64; }
    doc.setFillColor(...GREEN); doc.circle(M + 9, y - 4, 9, "F");
    doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text(String(n), M + 9, y - 0.5, { align: "center" });
    doc.setTextColor(...SLATE); doc.setFontSize(14); doc.text(title, M + 26, y);
    if (sub) { doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.text(doc.splitTextToSize(sub, W - 2 * M - 26), M + 26, y + 14); }
    y += sub ? 28 : 14;
  };

  section(1, "Shown and completed today", `These were demonstrated on ${when}. Signing this page confirms they work as agreed and are complete.`);
  autoTable(doc, {
    ...common, startY: y,
    head: [["ID", "Item", "What was shown"]],
    body: shownItems.map((i) => [{ content: i.code, styles: { fontStyle: "bold", textColor: GREEN } }, { content: i.title, styles: { fontStyle: "bold", textColor: SLATE } }, i.detail ?? ""]),
    columnStyles: { 0: { cellWidth: 52 }, 1: { cellWidth: 170 } },
  });
  y = doc.lastAutoTable.finalY + 16;
  if (shownExtras.length) {
    if (y > H - 120) { doc.addPage(); y = 64; }
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.text("Extras shown today, at no extra cost", M, y);
    y += 8;
    autoTable(doc, {
      ...common, startY: y,
      head: [["ID", "Extra", "What it does"]],
      headStyles: { ...common.headStyles, fillColor: GREEN },
      body: shownExtras.map((e) => [{ content: e.code, styles: { fontStyle: "bold", textColor: GREEN } }, { content: e.title, styles: { fontStyle: "bold", textColor: SLATE } }, e.detail ?? ""]),
      columnStyles: { 0: { cellWidth: 52 }, 1: { cellWidth: 170 } },
    });
    y = doc.lastAutoTable.finalY + 22;
  }

  const notShown = (showcase.planned ?? []).map((c) => [...items, ...extras].find((i) => i.code === c)).filter(Boolean);
  if (notShown.length) {
    if (y > H - 90) { doc.addPage(); y = 64; }
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.text("Planned but not shown today (not part of this sign-off)", M, y);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
    const lines = doc.splitTextToSize(notShown.map((i) => `${i.code} ${i.title}`).join("  ·  "), W - 2 * M);
    doc.text(lines, M, y + 13); y += 13 + lines.length * 11 + 10;
  }

  // ---------- the full job card ----------
  doc.addPage(); y = 64;
  section(2, "The full job card", "Every agreed item and where it stands today. Items shown at this showcase are marked “Shown today”.");
  y += 12;
  const statusOf = (i) => {
    const base = codes.has(i.code) ? "Shown today" : (PLAN_STATUS[i.status]?.[0] ?? i.status).replace(" · ", ", ");
    const extra = i.status === "in_progress" ? ` (${i.progress}%)` : i.status === "signed_off" && !codes.has(i.code) && i.signed_off_at ? `\n${shortDate(i.signed_off_at)}` : "";
    return base + extra;
  };
  for (const g of GROUP_ORDER) {
    const rows = items.filter((i) => i.grp === g);
    if (!rows.length) continue;
    if (y > H - 120) { doc.addPage(); y = 64; }
    const done = rows.filter((i) => ["built", "signed_off"].includes(i.status)).length;
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.text(GROUP_LABEL[g] ?? g, M, y);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.text(`${done} of ${rows.length} delivered`, W - M, y, { align: "right" });
    y += 6;
    // each item is a block: its title, then "Still to do" in red when something is left
    const body = rows.flatMap((i) => {
      const still = i.remaining && !["built", "signed_off"].includes(i.status) && !codes.has(i.code);
      const shown = codes.has(i.code);
      return [
        [{ content: i.code, rowSpan: still ? 2 : 1, styles: { fontStyle: "bold", textColor: shown ? GREEN : SLATE } },
         { content: i.title, styles: { textColor: SLATE, fontStyle: shown ? "bold" : "normal", cellPadding: still ? { top: 6, bottom: 1, left: 6, right: 6 } : 6 } },
         { content: statusOf(i), rowSpan: still ? 2 : 1, styles: { fontStyle: shown ? "bold" : "normal", textColor: shown ? GREEN : STATUS_COLOUR[i.status] ?? MUTED } }],
        ...(still ? [[{ content: `Still to do: ${i.remaining}`, styles: { textColor: RED, fontSize: 8, cellPadding: { top: 1, bottom: 7, left: 6, right: 6 } } }]] : []),
      ];
    });
    autoTable(doc, {
      ...common, startY: y,
      head: [["ID", "Item", "Status"]],
      body,
      alternateRowStyles: { fillColor: [255, 255, 255] },
      columnStyles: { 0: { cellWidth: 52 }, 2: { cellWidth: 104 } },
      didDrawCell: (d) => {
        if (d.section === "body" && d.column.index === 0 && d.row.index > 0) { doc.setDrawColor(...LINE); doc.setLineWidth(0.6); doc.line(M, d.cell.y, W - M, d.cell.y); }
      },
    });
    y = doc.lastAutoTable.finalY + 18;
  }

  // ---------- sign-off ----------
  if (y > H - 300) { doc.addPage(); y = 64; }
  y += 6;
  section(3, "Sign-off", null);
  doc.setFillColor(...TINT); doc.setDrawColor(190, 226, 208); doc.roundedRect(M, y, W - 2 * M, 54, 8, 8, "FD");
  doc.setTextColor(...SLATE); doc.setFont("helvetica", "normal"); doc.setFontSize(10);
  doc.text(doc.splitTextToSize(`I confirm that the ${shownItems.length + shownExtras.length} items listed in section 1 were demonstrated to me on ${when}, work as agreed, and are accepted as complete.`, W - 2 * M - 28), M + 14, y + 22);
  y += 82;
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

  // ---------- footer ----------
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    if (p > 1 && logo) { try { doc.addImage(logo, "PNG", M - 4, 16, 84, 30, undefined, "FAST"); } catch { /* optional */ } }
    if (p > 1) { doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.text(`Showcase ${number} · ${when}`, W - M, 34, { align: "right" }); }
    doc.setDrawColor(...LINE); doc.setLineWidth(0.5); doc.line(M, H - 30, W - M, H - 30);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8);
    doc.text(`Impulsivity · Blue PROP WhatsApp Lead Portal · Showcase ${number}, ${when}`, M, H - 17);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 17, { align: "right" });
  }
  if (!save) return doc;
  doc.save(`Showcase ${number} - ${showcase.held_on} - Blue PROP portal sign-off.pdf`);
}
