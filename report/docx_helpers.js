// Small layer over docx-js for the report: inline markup, headings, lists,
// tables, figures with numbered captions.
const fs = require("fs");
const path = require("path");
const {
  Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType,
  BorderStyle, ShadingType, AlignmentType, HeadingLevel, TableLayoutType,
  VerticalAlign,
} = require("docx");

const BODY_FONT = "Times New Roman";
const HEAD_FONT = "Arial";
const CODE_FONT = "Courier New";
const BODY_SIZE = 21;           // half-points: 10.5 pt
const TEXT_WIDTH_DXA = 11906 - 2 * 1247;   // A4 width minus 0.866" margins
const DXA_PER_INCH = 1440;

let figureNo = 0;
let tableNo = 0;

// Inline markup: **bold**, *italic*, `code`.
function runs(text, base = {}) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(new TextRun({ text: text.slice(last, m.index), ...base }));
    const t = m[0];
    if (t.startsWith("**")) out.push(new TextRun({ text: t.slice(2, -2), bold: true, ...base }));
    else if (t.startsWith("`")) out.push(new TextRun({ text: t.slice(1, -1), font: CODE_FONT, size: (base.size || BODY_SIZE) - 2, ...base, ...{ font: CODE_FONT } }));
    else out.push(new TextRun({ text: t.slice(1, -1), italics: true, ...base }));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(new TextRun({ text: text.slice(last), ...base }));
  return out;
}

function P(text, opts = {}) {
  return new Paragraph({
    children: runs(text, opts.run || {}),
    alignment: opts.align || AlignmentType.JUSTIFIED,
    spacing: { after: opts.after ?? 100, before: opts.before ?? 0, line: 252 },
    indent: opts.indent,
    keepNext: opts.keepNext,
  });
}

function H1(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(text)] });
}

function H2(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(text)] });
}

function bullets(items, ref = "bullets") {
  return items.map((t) => new Paragraph({
    children: runs(t),
    numbering: { reference: ref, level: 0 },
    alignment: AlignmentType.JUSTIFIED,
    spacing: { after: 40, line: 252 },
  }));
}

function numbered(items) {
  return bullets(items, "numbers");
}

function code(lines) {
  return lines.map((l, i) => new Paragraph({
    children: [new TextRun({ text: l || " ", font: CODE_FONT, size: 16 })],
    shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F4F2" },
    spacing: { after: i === lines.length - 1 ? 120 : 0, line: 220 },
    indent: { left: 144, right: 144 },
  }));
}

const thin = { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" };
const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };

function cell(text, width, { header = false, align = AlignmentType.LEFT, shade } = {}) {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    borders: { top: thin, bottom: thin, left: thin, right: thin },
    shading: header ? { type: ShadingType.CLEAR, color: "auto", fill: "EDEDEA" }
      : shade ? { type: ShadingType.CLEAR, color: "auto", fill: shade } : undefined,
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      children: runs(String(text), { size: 17, bold: header }),
      alignment: align,
      spacing: { after: 0, line: 228 },
    })],
  });
}

// widths: fractions of the text width (they are scaled to sum to it).
function table(headers, rows, fractions, caption, { numericFrom = 99 } = {}) {
  const total = fractions.reduce((a, b) => a + b, 0);
  const widths = fractions.map((f) => Math.floor(TEXT_WIDTH_DXA * f / total));
  widths[widths.length - 1] += TEXT_WIDTH_DXA - widths.reduce((a, b) => a + b, 0);
  const alignOf = (i) => (i >= numericFrom ? AlignmentType.RIGHT : AlignmentType.LEFT);
  const t = new Table({
    width: { size: TEXT_WIDTH_DXA, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: headers.map((h, i) => cell(h, widths[i], { header: true, align: alignOf(i) })) }),
      ...rows.map((r) => new TableRow({ cantSplit: true, children: r.map((c, i) => cell(c, widths[i], { align: alignOf(i) })) })),
    ],
  });
  tableNo++;
  const cap = new Paragraph({
    children: [new TextRun({ text: `Table ${tableNo}. `, bold: true, size: 18 }), ...runs(caption, { size: 18 })],
    spacing: { before: 120, after: 60 },
    keepNext: true,
  });
  return [cap, t, new Paragraph({ children: [], spacing: { after: 60 } })];
}

function pngSize(file) {
  const b = fs.readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

function image(file, widthInches) {
  const { w, h } = pngSize(file);
  const px = widthInches * 96;
  return new ImageRun({
    type: "png",
    data: fs.readFileSync(file),
    transformation: { width: Math.round(px), height: Math.round(px * h / w) },
  });
}

function figure(file, widthInches, caption) {
  figureNo++;
  return [
    new Paragraph({ children: [image(file, widthInches)], alignment: AlignmentType.CENTER,
      spacing: { before: 60, after: 20 }, keepNext: true }),
    new Paragraph({
      children: [new TextRun({ text: `Figure ${figureNo}. `, bold: true, size: 18 }), ...runs(caption, { size: 18 })],
      alignment: AlignmentType.JUSTIFIED,
      spacing: { after: 140 },
    }),
  ];
}

// Two images side by side, one caption.
function figurePair(fileA, fileB, caption, widthInches = 3.2) {
  figureNo++;
  const half = Math.floor(TEXT_WIDTH_DXA / 2);
  const c = (f) => new TableCell({
    width: { size: half, type: WidthType.DXA },
    borders: { top: none, bottom: none, left: none, right: none },
    children: [new Paragraph({ children: [image(f, widthInches)], alignment: AlignmentType.CENTER })],
  });
  return [
    new Table({
      width: { size: half * 2, type: WidthType.DXA },
      columnWidths: [half, half],
      layout: TableLayoutType.FIXED,
      rows: [new TableRow({ children: [c(fileA), c(fileB)], cantSplit: true })],
    }),
    new Paragraph({
      children: [new TextRun({ text: `Figure ${figureNo}. `, bold: true, size: 18 }), ...runs(caption, { size: 18 })],
      alignment: AlignmentType.JUSTIFIED,
      spacing: { before: 40, after: 140 },
    }),
  ];
}

module.exports = {
  P, H1, H2, bullets, numbered, code, table, figure, figurePair, runs,
  BODY_FONT, HEAD_FONT, BODY_SIZE, TEXT_WIDTH_DXA,
  nextFigure: () => figureNo + 1, nextTable: () => tableNo + 1,
};
