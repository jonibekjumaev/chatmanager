import { BadRequestException } from '@nestjs/common';
import { parse as parseCsv } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { unzipSync } from 'fflate';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 30;
/** An .xlsx is a zip; refuse ones that claim to expand to something absurd before opening them. */
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const MAX_CELL_LENGTH = 5000;

export interface Table {
  headers: string[];
  /** Every data row padded to headers.length. */
  rows: string[][];
  /** The row's number in the file as the owner sees it (header = 1; empty rows keep their number). */
  rowNumbers: number[];
}
interface RawRow {
  cells: string[];
  line: number;
}

const isZip = (b: Buffer) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;
const isOleXls = (b: Buffer) => b.length > 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

/** Decide by content, not by file name or the browser's MIME type (both are client-controlled). */
export async function parseTable(buffer: Buffer): Promise<Table> {
  if (buffer.length === 0) throw new BadRequestException('The file is empty');
  if (isOleXls(buffer)) {
    throw new BadRequestException('Old .xls files are not supported. Save the file as .xlsx or CSV and upload it again.');
  }
  const raw = isZip(buffer) ? await readXlsx(buffer) : readCsv(buffer);
  return toTable(raw);
}

// ---------- CSV ----------
function decode(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // Excel on Windows saves "CSV" in the local code page; for Russian and Uzbek Cyrillic that is windows-1251.
    return new TextDecoder('windows-1251').decode(buffer);
  }
}

function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t']) {
    // Count only separators outside quotes.
    let inQuotes = false;
    let count = 0;
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count++;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

function readCsv(buffer: Buffer): RawRow[] {
  const text = decode(buffer);
  try {
    const records = parseCsv(text, {
      delimiter: detectDelimiter(text),
      bom: true,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      max_record_size: 100_000,
      info: true,
    }) as unknown as { record: string[]; info: { lines: number } }[];
    return records.map((r) => ({ cells: r.record, line: r.info.lines }));
  } catch (e) {
    throw new BadRequestException(`The CSV file could not be read: ${(e as Error).message}`);
  }
}

// ---------- XLSX ----------
function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if ('richText' in v) return v.richText.map((r) => r.text).join('');
  if ('result' in v) return cellText(v.result as ExcelJS.CellValue); // formula: use the computed value
  if ('text' in v) return String(v.text); // hyperlink
  if ('error' in v) return '';
  return '';
}

async function readXlsx(buffer: Buffer): Promise<RawRow[]> {
  let total = 0;
  try {
    unzipSync(buffer, {
      filter: (f) => {
        total += f.originalSize;
        if (total > MAX_UNPACKED_BYTES) throw new Error('too large when unpacked');
        return false; // only reading the sizes, nothing is unpacked here
      },
    });
  } catch (e) {
    throw new BadRequestException(
      (e as Error).message === 'too large when unpacked' ? 'The spreadsheet is too large' : 'This is not a valid .xlsx file',
    );
  }

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new BadRequestException('This is not a valid .xlsx file');
  }
  // First visible sheet that has data.
  const ws = wb.worksheets.find((s) => s.state === 'visible' && s.actualRowCount > 0);
  if (!ws) throw new BadRequestException('The spreadsheet has no data');
  if (ws.actualRowCount > MAX_ROWS + 1) throw new BadRequestException(`More than ${MAX_ROWS} rows; split the file`);

  const width = Math.min(ws.actualColumnCount, MAX_COLUMNS + 1);
  const rows: RawRow[] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let c = 1; c <= width; c++) cells.push(cellText(row.getCell(c).value));
    rows.push({ cells, line: row.number });
  });
  return rows;
}

// ---------- shared ----------
function toTable(raw: RawRow[]): Table {
  const nonEmpty = raw.filter((r) => r.cells.some((c) => String(c ?? '').trim() !== ''));
  if (nonEmpty.length === 0) throw new BadRequestException('The file has no data');
  const width = Math.max(...nonEmpty.map((r) => r.cells.length));
  if (width > MAX_COLUMNS) throw new BadRequestException(`More than ${MAX_COLUMNS} columns`);
  if (nonEmpty.length - 1 > MAX_ROWS) throw new BadRequestException(`More than ${MAX_ROWS} rows; split the file`);
  if (nonEmpty.length < 2) throw new BadRequestException('The file has a header row but no products');

  // NUL and other control characters cannot be stored in PostgreSQL text/jsonb; line breaks and tabs can.
  const safe = (v: unknown) => String(v ?? '').slice(0, MAX_CELL_LENGTH).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => safe(r[i]));
  const [head, ...body] = nonEmpty;
  const headers = pad(head.cells).map((h, i) => h.trim() || `Column ${i + 1}`);
  return { headers, rows: body.map((r) => pad(r.cells)), rowNumbers: body.map((r) => r.line) };
}
