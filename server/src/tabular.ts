import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { parse } from "csv-parse/sync";
import { bad } from "./errors.js";

export type Col = { key: string; header: string; width?: number };
const safe = (v: any) => { let s = v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "object" ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return s; };
const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export const FORMATS_OUT = ["csv", "xlsx", "pdf"] as const;
export type OutFormat = (typeof FORMATS_OUT)[number];
export const asFormat = (f: any): OutFormat => { const v = String(f ?? "csv").toLowerCase(); if (!(FORMATS_OUT as readonly string[]).includes(v)) throw bad("Export format must be csv, xlsx or pdf."); return v as OutFormat; };

export async function render(format: OutFormat, title: string, cols: Col[], rows: any[]): Promise<{ body: Buffer; mime: string; ext: string }> {
  if (format === "csv") {
    const text = "﻿" + [cols.map((c) => csvCell(c.header)).join(","), ...rows.map((r) => cols.map((c) => csvCell(safe(r[c.key]))).join(","))].join("\r\n");
    return { body: Buffer.from(text, "utf8"), mime: "text/csv; charset=utf-8", ext: "csv" };
  }
  if (format === "xlsx") {
    const wb = new ExcelJS.Workbook(); wb.creator = "CATS"; const ws = wb.addWorksheet(title.slice(0, 31));
    ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 18 }));
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B3D5C" } };
    ws.views = [{ state: "frozen", ySplit: 1 }]; ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    for (const r of rows) ws.addRow(Object.fromEntries(cols.map((c) => [c.key, safe(r[c.key])]))); // always text: no formula execution
    return { body: Buffer.from(await wb.xlsx.writeBuffer()), mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" };
  }
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 28, bufferPages: true });
  const chunks: Buffer[] = []; doc.on("data", (c) => chunks.push(c));
  const done = new Promise<void>((r) => doc.on("end", () => r()));
  const W = doc.page.width - 56, total = cols.reduce((s, c) => s + (c.width ?? 18), 0);
  const w = cols.map((c) => ((c.width ?? 18) / total) * W);
  const header = () => { let x = 28; const y = doc.y; doc.rect(28, y, W, 18).fill("#0b3d5c"); doc.fillColor("#fff").fontSize(8).font("Helvetica-Bold"); cols.forEach((c, i) => { doc.text(c.header, x + 3, y + 5, { width: w[i] - 6, lineBreak: false, ellipsis: true }); x += w[i]; }); doc.y = y + 20; doc.fillColor("#000"); };
  doc.fontSize(15).font("Helvetica-Bold").fillColor("#0b3d5c").text(title); doc.fontSize(8).font("Helvetica").fillColor("#64748b").text(`Generated ${new Date().toISOString().replace("T", " ").slice(0, 16)} UTC · ${rows.length} record(s)`); doc.moveDown(0.6);
  header();
  rows.forEach((r, n) => {
    if (doc.y > doc.page.height - 50) { doc.addPage(); header(); }
    const y = doc.y; if (n % 2) doc.rect(28, y - 1, W, 14).fill("#f4f6f8"); doc.fillColor("#1d2a35").fontSize(7.5).font("Helvetica");
    let x = 28; cols.forEach((c, i) => { doc.text(safe(r[c.key]), x + 3, y + 2, { width: w[i] - 6, height: 10, lineBreak: false, ellipsis: true }); x += w[i]; }); doc.y = y + 14;
  });
  const pages = doc.bufferedPageRange(); for (let i = 0; i < pages.count; i++) { doc.switchToPage(i); doc.fontSize(7).fillColor("#64748b").text(`Page ${i + 1} of ${pages.count}`, 28, doc.page.height - 22, { align: "right", width: W, lineBreak: false }); }
  doc.end(); await done;
  return { body: Buffer.concat(chunks), mime: "application/pdf", ext: "pdf" };
}

export async function labelsPdf(labels: { id: string; assetNo: string; name: string; unit: string }[], baseUrl: string) {
  const doc = new PDFDocument({ size: "A4", margin: 24 }); const chunks: Buffer[] = []; doc.on("data", (c) => chunks.push(c)); const done = new Promise<void>((r) => doc.on("end", () => r()));
  const cw = (doc.page.width - 48) / 3, ch = 130; let i = 0;
  for (const l of labels) {
    if (i && i % 18 === 0) doc.addPage();
    const col = i % 3, row = Math.floor((i % 18) / 3), x = 24 + col * cw, y = 24 + row * ch; i++;
    doc.roundedRect(x + 2, y + 2, cw - 4, ch - 4, 5).lineWidth(0.5).stroke("#94a3b8");
    doc.image(await QRCode.toBuffer(`${baseUrl}/assets/${l.id}`, { width: 220, margin: 1 }), x + 8, y + 10, { width: 90 });
    doc.fillColor("#0b3d5c").font("Helvetica-Bold").fontSize(8).text(l.assetNo, x + 104, y + 14, { width: cw - 112 });
    doc.fillColor("#1d2a35").font("Helvetica").fontSize(8).text(l.name, x + 104, y + 30, { width: cw - 112, height: 48, ellipsis: true });
    doc.fillColor("#64748b").fontSize(7).text(l.unit, x + 104, y + 84, { width: cw - 112, height: 20, ellipsis: true });
  }
  doc.end(); await done; return Buffer.concat(chunks);
}
export const qrPng = (url: string) => QRCode.toBuffer(url, { width: 480, margin: 2 });

// ---------- parsing uploaded sheets ----------
export const norm = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export async function readTable(buf: Buffer, ext: string, maxRows: number): Promise<{ headers: string[]; rows: Record<string, string>[] }> {
  let matrix: string[][];
  if (ext === "csv") {
    try { matrix = parse(buf.toString("utf8").replace(/^﻿/, ""), { skip_empty_lines: true, relax_column_count: true, bom: true }); } catch (e: any) { throw bad(`The CSV file could not be read: ${e.message}`); }
  } else if (ext === "xlsx") {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf as any); } catch { throw bad("The spreadsheet could not be opened. Is it a valid .xlsx file?"); }
    const ws = wb.worksheets[0]; if (!ws) throw bad("The workbook has no sheets.");
    matrix = []; ws.eachRow({ includeEmpty: false }, (row) => { const v = (row.values as any[]).slice(1); matrix.push(v.map((c) => c == null ? "" : c instanceof Date ? c.toISOString().slice(0, 10) : typeof c === "object" ? String((c as any).text ?? (c as any).result ?? "") : String(c))); });
  } else throw bad("Bulk upload accepts .csv or .xlsx files only.");
  if (matrix.length < 2) throw bad("The file needs a header row and at least one data row.");
  if (matrix.length - 1 > maxRows) throw bad(`The file has ${matrix.length - 1} rows; the limit is ${maxRows} per upload. Split it into smaller files.`);
  const headers = matrix[0].map((h) => String(h).trim());
  const rows = matrix.slice(1).filter((r) => r.some((c) => String(c).trim() !== "")).map((r) => Object.fromEntries(headers.map((h, i) => [h, String(r[i] ?? "").trim()])));
  return { headers, rows };
}
