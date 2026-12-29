// ==========================================================
// Boncoeur Family — PDF reports (jsPDF + autotable, from a CDN)
//
// Every report has a hard page limit. When the rows don't fit, the
// OLDEST are left out of the PDF and a notice says how many. Nothing
// is ever deleted from the database because of a page limit.
// ==========================================================

const PDF_GREEN = [47, 93, 80];
const PDF_MARGIN = 14;

function pdfDate(dateStr) {
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

// options:
//   title, family, from, to      heading and period
//   summary                      [[label, value], ...]
//   head, rows                   table, OLDEST ROW FIRST; row = { date, cells }
//   columnStyles, maxPages
//   groupByDate                  heavy line whenever the date changes
//   broughtForward(firstRow)     extra first line when rows were left out
//   sections                     more small tables: { title, head, rows }
// "newestFirst: true" prints the newest at the top instead.
function buildReport(options) {
  // Find the largest number of newest rows that still fits.
  let doc = drawReport(options, options.rows.length);
  if (doc.internal.getNumberOfPages() > options.maxPages) {
    let low = 0;
    let high = options.rows.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (drawReport(options, middle).internal.getNumberOfPages() <= options.maxPages) low = middle;
      else high = middle - 1;
    }
    doc = drawReport(options, low);
  }
  const pages = doc.internal.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(100);
    doc.text(`${pdfText(options.family.name)} - ${options.title}`, PDF_MARGIN, 290);
    doc.text(`Page ${page} of ${pages}`, 196, 290, { align: "right" });
  }
  return doc;
}

// The PDF's built-in font only knows Western European characters.
function pdfText(value) {
  return String(value ?? "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7E\u00A0-\u00FF\n]/g, "?");
}

function drawReport(o, keep) {
  const doc = new window.jspdf.jsPDF();
  const dropped = o.rows.length - keep;
  const kept = o.rows.slice(dropped);

  doc.setFont("helvetica", "bold").setFontSize(17).setTextColor(...PDF_GREEN);
  doc.text(o.title, PDF_MARGIN, 20);
  doc.setFont("helvetica", "normal").setFontSize(10).setTextColor(70);
  doc.text(pdfText(o.family.name), PDF_MARGIN, 27);
  doc.text(`Reporting period: ${pdfDate(o.from)} to ${pdfDate(o.to)}`, PDF_MARGIN, 33);
  doc.text(`Generated: ${new Date().toLocaleString("en-GB", { timeZone: o.family.timezone, dateStyle: "short", timeStyle: "short" })}`, PDF_MARGIN, 39);
  let y = 45;

  if (dropped > 0) {
    doc.setTextColor(150, 60, 20).setFont("helvetica", "bold");
    const notice = doc.splitTextToSize(`Notice: ${dropped} older record${dropped === 1 ? " was" : "s were"} left out because this report is limited to ${o.maxPages} pages. They are still saved in the app.`, 182);
    doc.text(notice, PDF_MARGIN, y + 1);
    y += notice.length * 5 + 2;
  }

  const base = {
    margin: { left: PDF_MARGIN, right: PDF_MARGIN, top: 16, bottom: 18 }, theme: "grid",
    styles: { font: "helvetica", fontSize: 9, cellPadding: 2, lineColor: [205, 205, 200], lineWidth: 0.1, textColor: 40, overflow: "linebreak" },
    headStyles: { fillColor: PDF_GREEN, textColor: 255, fontStyle: "bold" },
  };
  if (o.summary?.length) {
    doc.autoTable({ ...base, startY: y, body: o.summary.map((row) => row.map(pdfText)), tableWidth: 100,
      columnStyles: { 0: { fontStyle: "bold" }, 1: { halign: "right" } } });
    y = doc.lastAutoTable.finalY + 7;
  }
  for (const section of o.sections || []) {
    if (!section.rows.length) continue;
    if (y > 255) { doc.addPage(); y = 20; }
    doc.setFont("helvetica", "bold").setFontSize(11).setTextColor(40);
    doc.text(section.title, PDF_MARGIN, y);
    doc.autoTable({ ...base, startY: y + 3, head: [section.head], body: section.rows.map((row) => row.map(pdfText)), rowPageBreak: "avoid" });
    y = doc.lastAutoTable.finalY + 7;
  }

  const rows = o.newestFirst ? kept.slice().reverse() : kept;
  const body = rows.map((r) => r.cells.map(pdfText));
  const dates = rows.map((r) => r.date);
  if (dropped > 0 && kept.length && o.broughtForward) {
    body.unshift(o.broughtForward(kept[0]).map(pdfText));
    dates.unshift(null);
  }
  if (!body.length) body.push([{ content: "No records in this period.", colSpan: o.head.length }]);
  doc.autoTable({
    ...base, startY: y, head: [o.head], body, columnStyles: o.columnStyles || {}, rowPageBreak: "avoid",
    didParseCell: ({ section, column, cell }) => {
      const align = o.columnStyles?.[column.index]?.halign;
      if (section === "head" && align) cell.styles.halign = align;
    },
    didDrawCell: (cell) => {
      const i = cell.row.index;
      if (o.groupByDate && cell.section === "body" && i > 0 && dates[i] !== dates[i - 1]) {
        doc.setDrawColor(...PDF_GREEN).setLineWidth(0.7);
        doc.line(cell.cell.x, cell.cell.y, cell.cell.x + cell.cell.width, cell.cell.y);
      }
    },
  });
  return doc;
}
