// Job card as a PDF: every agreed item and every out-of-scope extra, with its status and what's still to do.
// No money anywhere (prices, totals, payments): those are for Super Admins only.
import { GROUP_LABEL, PLAN_STATUS } from "./format.js";

const GROUP_ORDER = ["foundation", "agent", "admin", "owner", "support"];
const NAVY = [22, 28, 74], BRAND = [42, 54, 136], ORANGE = [252, 79, 21], MUTED = [74, 88, 114], LINE = [227, 232, 240];
const STATUS_COLOUR = { not_started: [120, 130, 150], in_progress: BRAND, built: [143, 84, 0], signed_off: [15, 122, 76] };
const BILLING = { not_charged: "No extra cost", chargeable: "Quoted separately", internal: "Fin-Link internal" };

const statusText = (i) => `${(PLAN_STATUS[i.status]?.[0] ?? i.status).replace(" · ", ", ")}${i.status === "in_progress" ? ` (${i.progress}%)` : ""}`;
const dateText = (d) => (d ? new Date(d).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "");

async function logoDataUrl() {
  try {
    const r = await fetch("brand/blue-property-group-logo.png");
    if (!r.ok) return null;
    const b = await r.blob();
    return await new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => res(null); f.readAsDataURL(b); });
  } catch { return null; }
}

export async function downloadJobCardPdf(items, extras, { save = true } = {}) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40;
  const today = new Date().toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });

  // ----- cover header -----
  doc.setFillColor(...NAVY); doc.rect(0, 0, W, 92, "F");
  doc.setFillColor(...ORANGE); doc.rect(0, 92, W, 4, "F");
  const logo = await logoDataUrl();
  if (logo) { try { doc.addImage(logo, "PNG", W - M - 120, 22, 120, 48, undefined, "FAST"); } catch { /* logo is optional */ } }
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold"); doc.setFontSize(22); doc.text("Job card", M, 44);
  doc.setFont("helvetica", "normal"); doc.setFontSize(11); doc.text("Blue PROP WhatsApp Lead Portal · built by Fin-Link", M, 64);
  doc.setFontSize(9); doc.text(`As at ${today}`, M, 80);

  // ----- summary -----
  const count = (st) => items.filter((i) => i.status === st).length;
  const delivered = count("built") + count("signed_off");
  let y = 124;
  doc.setTextColor(...NAVY); doc.setFont("helvetica", "bold"); doc.setFontSize(14);
  doc.text(`${delivered} of ${items.length} agreed items delivered`, M, y);
  y += 16;
  const boxes = [["Signed off", count("signed_off"), STATUS_COLOUR.signed_off], ["Built, awaiting sign-off", count("built"), STATUS_COLOUR.built], ["In progress", count("in_progress"), STATUS_COLOUR.in_progress], ["Not started", count("not_started"), STATUS_COLOUR.not_started]];
  const bw = (W - 2 * M - 3 * 10) / 4;
  boxes.forEach(([label, n, col], k) => {
    const x = M + k * (bw + 10);
    doc.setDrawColor(...LINE); doc.setFillColor(248, 249, 252); doc.roundedRect(x, y, bw, 54, 6, 6, "FD");
    doc.setFillColor(...col); doc.rect(x, y + 8, 3, 38, "F");
    doc.setTextColor(...col); doc.setFont("helvetica", "bold"); doc.setFontSize(20); doc.text(String(n), x + 14, y + 30);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.text(label, x + 14, y + 45);
  });
  y += 72;
  // progress bar by item count
  const segs = [["signed_off", STATUS_COLOUR.signed_off], ["built", [226, 163, 58]], ["in_progress", [150, 158, 200]]];
  doc.setFillColor(...LINE); doc.roundedRect(M, y, W - 2 * M, 8, 4, 4, "F");
  let x0 = M;
  for (const [st, col] of segs) {
    const w = ((W - 2 * M) * count(st)) / Math.max(1, items.length);
    if (w > 0) { doc.setFillColor(...col); doc.rect(x0, y, w, 8, "F"); x0 += w; }
  }
  y += 24;

  // ----- tables -----
  const head = [["ID", "What we build", "Status"]];
  // each item is a block of rows: title (bold), what it does, and "Still to do" in red when there is something left
  const RED = [180, 35, 24];
  const block = (i, texts) => {
    const left = texts.filter(Boolean);
    const span = 1 + left.length;
    const status = [statusText(i), i.signed_off_at ? `Signed off ${dateText(i.signed_off_at)}` : i.built_at ? `Built ${dateText(i.built_at)}` : null, texts.billing].filter(Boolean).join("\n");
    return [
      [{ content: i.code, rowSpan: span, styles: { fontStyle: "bold", textColor: BRAND } },
       { content: i.title, styles: { fontStyle: "bold", textColor: NAVY, cellPadding: { top: 6, bottom: 1, left: 6, right: 6 } } },
       { content: status, rowSpan: span, styles: { textColor: STATUS_COLOUR[i.status] ?? MUTED } }],
      ...left.map((t, k) => [{ content: t.text ?? t, styles: { textColor: t.red ? RED : [51, 65, 85], fontStyle: t.red ? "bold" : "normal", cellPadding: { top: 1, bottom: k === left.length - 1 ? 7 : 2, left: 6, right: 6 } } }]),
    ];
  };
  const body = (rows) => rows.flatMap((i) => block(i, [i.detail, i.remaining && !["built", "signed_off"].includes(i.status) ? { text: `Still to do: ${i.remaining}`, red: true } : null]));
  const common = {
    margin: { left: M, right: M, top: 50, bottom: 40 },
    styles: { font: "helvetica", fontSize: 8.5, cellPadding: 6, textColor: [15, 23, 42], lineColor: LINE, lineWidth: 0, valign: "top", overflow: "linebreak" },
    headStyles: { fillColor: BRAND, textColor: 255, fontStyle: "bold", fontSize: 9 },
    columnStyles: { 0: { cellWidth: 56 }, 2: { cellWidth: 118 } },
    // a line above each item only (not between its own rows)
    didDrawCell: (d) => {
      if (d.section === "body" && d.row.raw?.[0]?.rowSpan && d.column.index === 0) {
        doc.setDrawColor(...LINE); doc.setLineWidth(0.6); doc.line(M, d.cell.y, W - M, d.cell.y);
      }
    },
  };
  const section = (title, sub) => {
    if (y > H - 120) { doc.addPage(); y = 50; }
    doc.setTextColor(...NAVY); doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.text(title, M, y);
    if (sub) { doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.text(sub, M, y + 12); }
    y += sub ? 20 : 8;
  };

  for (const g of GROUP_ORDER) {
    const rows = items.filter((i) => i.grp === g);
    if (!rows.length) continue;
    const done = rows.filter((i) => ["built", "signed_off"].includes(i.status)).length;
    section(GROUP_LABEL[g] ?? g, `${done} of ${rows.length} delivered`);
    autoTable(doc, { ...common, startY: y, head, body: body(rows) });
    y = doc.lastAutoTable.finalY + 22;
  }

  if (extras.length) {
    const ex = extras.filter((e) => e.billing !== "internal");
    if (ex.length) {
      section("Out-of-scope extras", "Added on top of the agreed scope. They don't count towards the agreed items.");
      autoTable(doc, {
        ...common, startY: y,
        head: [["ID", "What we added", "Status"]],
        body: ex.flatMap((e) => block(e, Object.assign([e.detail, e.benefit ? `Why: ${e.benefit}` : null], { billing: BILLING[e.billing] }))),
      });
      y = doc.lastAutoTable.finalY + 22;
    }
  }

  // ----- footer on every page -----
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...LINE); doc.line(M, H - 28, W - M, H - 28);
    doc.setTextColor(...MUTED); doc.setFont("helvetica", "normal"); doc.setFontSize(8);
    doc.text(`Blue PROP WhatsApp Lead Portal · Job card · ${today}`, M, H - 16);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 16, { align: "right" });
  }
  if (!save) return doc;
  doc.save(`Job card - Blue PROP portal - ${new Date().toISOString().slice(0, 10)}.pdf`);
}
