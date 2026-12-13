export type CustomerRecordExcelRow = {
  name: string;
  orderItem: string;
  quantity: number;
  total: number | null;
  orderDate: string;
  status: string;
};

export type CustomerRecordExportRow = {
  name: string;
  contact: string;
  completedOrders: number;
  latestCompletion: string;
  dateAdded: string;
};

function xmlEscape(value: string): string {
  const replacements: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  };
  return value.replace(/[&<>"']/g, (character) => replacements[character] ?? character);
}

function inlineStringCell(reference: string, value: string, style?: number): string {
  const styleAttribute = style === undefined ? '' : ` s="${style}"`;
  return `<c r="${reference}"${styleAttribute} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function numberCell(reference: string, value: number, style?: number): string {
  const styleAttribute = style === undefined ? '' : ` s="${style}"`;
  return `<c r="${reference}"${styleAttribute}><v>${Number.isFinite(value) ? Math.max(0, value) : 0}</v></c>`;
}

function formattedCurrency(value: number): string {
  return `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function wrappedLineCount(value: string, width: number): number {
  return value.split(/\r?\n/).reduce((count, line) => count + Math.max(1, Math.ceil(line.length / Math.max(1, width - 2))), 0);
}

function makeWorksheet(rows: CustomerRecordExcelRow[], subtitle: string): string {
  const columns = ['Name', 'Order Item', 'Quantity', 'Total', 'Order Date', 'Status'];
  const valueForColumn = (row: CustomerRecordExcelRow, index: number): string => [
    row.name,
    row.orderItem,
    String(row.quantity),
    row.total === null ? '' : formattedCurrency(row.total),
    row.orderDate,
    row.status,
  ][index] ?? '';
  const columnWidths = [
    { min: 16, max: 34 },
    { min: 18, max: 46 },
    { min: 10, max: 14 },
    { min: 14, max: 20 },
    { min: 15, max: 20 },
    { min: 14, max: 20 },
  ].map(({ min, max }, index) => {
    const longestValue = rows.reduce((length, row) => Math.max(length, valueForColumn(row, index).length), columns[index]!.length);
    return Math.min(max, Math.max(min, longestValue + 2));
  });
  const columnName = (index: number) => String.fromCharCode(65 + index);
  const headerCells = columns.map((value, index) => inlineStringCell(`${columnName(index)}3`, value, 2)).join('');
  const bodyRows = rows.map((row, index) => {
    const rowNumber = index + 4;
    const cells = [
      inlineStringCell(`A${rowNumber}`, row.name, 4),
      inlineStringCell(`B${rowNumber}`, row.orderItem, 4),
      numberCell(`C${rowNumber}`, row.quantity, 4),
      row.total === null ? `<c r="D${rowNumber}" s="5"/>` : numberCell(`D${rowNumber}`, row.total, 5),
      inlineStringCell(`E${rowNumber}`, row.orderDate, 4),
      inlineStringCell(`F${rowNumber}`, row.status, 4),
    ];
    const values = columns.map((_, columnIndex) => valueForColumn(row, columnIndex));
    const lineCount = Math.max(...values.map((value, columnIndex) => wrappedLineCount(value, columnWidths[columnIndex]!)));
    const height = Math.min(120, Math.max(22, 15 * lineCount + 6));
    return `<row r="${rowNumber}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
  }).join('');
  const lastRow = Math.max(3, rows.length + 3);
  const cols = columnWidths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" bestFit="1" customWidth="1"/>`).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  <cols>${cols}</cols>
  <sheetData>
    <row r="1" ht="30" customHeight="1">${inlineStringCell('A1', 'Customer Records', 1)}</row>
    <row r="2" ht="22" customHeight="1">${inlineStringCell('A2', subtitle, 3)}</row>
    <row r="3" ht="27" customHeight="1">${headerCells}</row>
    ${bodyRows}
  </sheetData>
  <autoFilter ref="A3:F${lastRow}"/>
  <mergeCells count="2"><mergeCell ref="A1:F1"/><mergeCell ref="A2:F2"/></mergeCells>
  <pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
</worksheet>`;
}

function makeStyles(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;₱&quot;#,##0.00;[Red]-&quot;₱&quot;#,##0.00"/></numFmts>
  <fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FF087FA1"/><sz val="16"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF087FA1"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(files: Array<{ name: string; contents: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const directoryParts: Uint8Array[] = [];
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  let localOffset = 0;
  let directorySize = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const contents = encoder.encode(file.contents);
    const checksum = crc32(contents);
    const localHeader = new Uint8Array(30 + name.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, dosTime, true);
    localView.setUint16(12, dosDate, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, contents.length, true);
    localView.setUint32(22, contents.length, true);
    localView.setUint16(26, name.length, true);
    localView.setUint16(28, 0, true);
    localHeader.set(name, 30);
    localParts.push(localHeader, contents);

    const directoryHeader = new Uint8Array(46 + name.length);
    const directoryView = new DataView(directoryHeader.buffer);
    directoryView.setUint32(0, 0x02014b50, true);
    directoryView.setUint16(4, 20, true);
    directoryView.setUint16(6, 20, true);
    directoryView.setUint16(8, 0x0800, true);
    directoryView.setUint16(10, 0, true);
    directoryView.setUint16(12, dosTime, true);
    directoryView.setUint16(14, dosDate, true);
    directoryView.setUint32(16, checksum, true);
    directoryView.setUint32(20, contents.length, true);
    directoryView.setUint32(24, contents.length, true);
    directoryView.setUint16(28, name.length, true);
    directoryView.setUint16(30, 0, true);
    directoryView.setUint16(32, 0, true);
    directoryView.setUint16(34, 0, true);
    directoryView.setUint16(36, 0, true);
    directoryView.setUint32(38, 0, true);
    directoryView.setUint32(42, localOffset, true);
    directoryHeader.set(name, 46);
    directoryParts.push(directoryHeader);
    directorySize += directoryHeader.length;
    localOffset += localHeader.length + contents.length;
  }

  const directory = concatBytes(directoryParts);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, localOffset, true);
  endView.setUint16(20, 0, true);
  return concatBytes([...localParts, directory, end]);
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCustomerRecordsToExcel(rows: CustomerRecordExcelRow[], subtitle: string, fileName: string): void {
  const files = [
    {
      name: '[Content_Types].xml',
      contents: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      contents: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      contents: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Customer Records" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      contents: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', contents: makeWorksheet(rows, subtitle) },
    { name: 'xl/styles.xml', contents: makeStyles() },
  ];
  const bytes = storedZip(files);
  const workbookBuffer = new ArrayBuffer(bytes.length);
  new Uint8Array(workbookBuffer).set(bytes);
  download(new Blob([workbookBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName);
}

function pdfSafeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/₱/g, 'PHP ')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/·/g, '|')
    .replace(/[^\x20-\x7e]/g, '?');
}

function wrapPdfText(value: string, maxCharacters: number): string[] {
  const words = pdfSafeText(value).trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (word.length > maxCharacters) {
      if (current) lines.push(current);
      current = '';
      for (let offset = 0; offset < word.length; offset += maxCharacters) lines.push(word.slice(offset, offset + maxCharacters));
      continue;
    }
    if (current && current.length + word.length + 1 > maxCharacters) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function pdfText(value: string, x: number, y: number, size: number, bold = false, color = '0.16 0.22 0.25'): string {
  const font = bold ? 'F2' : 'F1';
  const escaped = pdfSafeText(value).replace(/[\\()]/g, '\\$&');
  return `BT /${font} ${size} Tf ${color} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${escaped}) Tj ET\n`;
}

function pdfRule(y: number, color = '0.84 0.89 0.91'): string {
  return `q ${color} RG 0.5 w 35 ${y.toFixed(2)} m 560 ${y.toFixed(2)} l S Q\n`;
}

function createPdfPage(rows: CustomerRecordExportRow[], subtitle: string, pageNumber: number, totalRecords: number): string {
  const columnWidths = [120, 160, 75, 90, 80];
  const headers = ['Name', 'Contact', 'Completed orders', 'Latest completion', 'Date added'];
  let content = '';
  content += pdfText('Customer Records', 35, 800, 18, true, '0.03 0.50 0.63');
  content += pdfText(subtitle, 35, 780, 9, false, '0.33 0.44 0.48');
  content += pdfText(`Records: ${totalRecords}`, 35, 764, 9, true, '0.33 0.44 0.48');

  const tableTop = 748;
  const headerHeight = 25;
  content += `q 0.03 0.50 0.63 rg 35 ${(tableTop - headerHeight).toFixed(2)} 525 ${headerHeight} re f Q\n`;
  let x = 35;
  headers.forEach((header, index) => {
    content += pdfText(header, x + 5, tableTop - 16, 8, true, '1 1 1');
    x += columnWidths[index]!;
  });
  content += pdfRule(tableTop - headerHeight, '0.76 0.84 0.87');

  let cursorY = tableTop - headerHeight;
  for (const [index, row] of rows.entries()) {
    const values = [row.name, row.contact, `${row.completedOrders} ${row.completedOrders === 1 ? 'order' : 'orders'}`, row.latestCompletion, row.dateAdded];
    const wrapped = values.map((value, column) => wrapPdfText(value, Math.max(8, Math.floor((columnWidths[column]! - 10) / 4.3))));
    const lineCount = Math.max(...wrapped.map((lines) => lines.length));
    const rowHeight = Math.max(24, lineCount * 10 + 12);
    if (cursorY - rowHeight < 42) break;

    const bottom = cursorY - rowHeight;
    if (index % 2 === 1) content += `q 0.96 0.98 0.99 rg 35 ${bottom.toFixed(2)} 525 ${rowHeight.toFixed(2)} re f Q\n`;
    content += pdfRule(bottom, '0.87 0.91 0.93');
    let cellX = 35;
    for (let column = 0; column < wrapped.length; column += 1) {
      wrapped[column]!.forEach((line, lineIndex) => {
        content += pdfText(line, cellX + 5, cursorY - 14 - lineIndex * 10, 8.5, column === 0, column === 0 ? '0.08 0.12 0.13' : '0.25 0.34 0.37');
      });
      if (column > 0) content += `q 0.88 0.92 0.94 RG 0.45 w ${cellX} ${bottom.toFixed(2)} m ${cellX} ${cursorY.toFixed(2)} l S Q\n`;
      cellX += columnWidths[column]!;
    }
    cursorY = bottom;
  }

  content += pdfRule(32);
  content += pdfText(`Page ${pageNumber}`, 500, 20, 8, false, '0.45 0.52 0.55');
  return content;
}

export function exportCustomerRecordsToPdf(rows: CustomerRecordExportRow[], subtitle: string, fileName: string): void {
  const pageContents: string[] = [];
  let remaining = rows;
  while (remaining.length > 0 || pageContents.length === 0) {
    const pageRows: CustomerRecordExportRow[] = [];
    while (remaining.length > 0) {
      const estimatedLines = Math.max(
        wrapPdfText(remaining[0]!.name, 25).length,
        wrapPdfText(remaining[0]!.contact, 34).length,
        wrapPdfText(`${remaining[0]!.completedOrders} ${remaining[0]!.completedOrders === 1 ? 'order' : 'orders'}`, 15).length,
        wrapPdfText(remaining[0]!.latestCompletion, 18).length,
        wrapPdfText(remaining[0]!.dateAdded, 16).length,
      );
      const usedRowsHeight = pageRows.reduce((height, row) => height + Math.max(
        24,
        Math.max(
          wrapPdfText(row.name, 25).length,
          wrapPdfText(row.contact, 34).length,
          wrapPdfText(`${row.completedOrders} ${row.completedOrders === 1 ? 'order' : 'orders'}`, 15).length,
          wrapPdfText(row.latestCompletion, 18).length,
          wrapPdfText(row.dateAdded, 16).length,
        ) * 10 + 12,
      ), 0);
      if (usedRowsHeight + Math.max(24, estimatedLines * 10 + 12) > 681 && pageRows.length > 0) break;
      pageRows.push(remaining.shift()!);
    }
    pageContents.push(createPdfPage(pageRows, subtitle, pageContents.length + 1, rows.length));
  }

  const encoder = new TextEncoder();
  const objects: string[] = [];
  const pageObjectIds = pageContents.map((_, index) => 5 + index * 2);
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pageContents.forEach((page, index) => {
    const pageId = 5 + index * 2;
    const streamId = pageId + 1;
    const streamLength = encoder.encode(page).length;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamId} 0 R >>`);
    objects.push(`<< /Length ${streamLength} >>\nstream\n${page}endstream`);
  });

  let pdf = '%PDF-1.4\n%CustomerRecords\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(encoder.encode(pdf).length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = encoder.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  const pdfBytes = encoder.encode(pdf);
  const pdfBuffer = new ArrayBuffer(pdfBytes.length);
  new Uint8Array(pdfBuffer).set(pdfBytes);
  download(new Blob([pdfBuffer], { type: 'application/pdf' }), fileName);
}
