import { readFileSync, writeFileSync } from 'node:fs';
import { extname, posix, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { preserveZip } from './ooxml.js';

type Change = { sheet: string; cell: string; value: string | number | boolean | null; overFormula?: boolean };
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false });
const list = <T>(x: T | T[] | undefined): T[] => x === undefined ? [] : Array.isArray(x) ? x : [x];
const escapeText = (s: string) => s.replace(/_x[0-9a-f]{4}_/gi, match => `_x005F_${match.slice(1)}`).replace(/\r/g, '_x000D_').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s: string, name: string) => s.match(new RegExp(`(?:^|\\s)${name.replace(':', '\\:')}\\s*=\\s*["']([^"']*)["']`))?.[1];
const cellPattern = /<c(?=[\s/>])[^>]*?(?:\/>|>[\s\S]*?<\/c\s*>)/g;
function xml(data: string): any {
  if (XMLValidator.validate(data) !== true) throw Error('Invalid workbook XML');
  return parser.parse(data);
}
function rejectEncryptedZip(bytes: Buffer): void {
  // ZIP end record and central directory: PKWARE APPNOTE §4.3.16 and §4.3.12.
  const endMinimum = 22, commentMaximum = 0xffff;
  let end = bytes.length - endMinimum;
  while (end >= Math.max(0, bytes.length - endMinimum - commentMaximum)) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + endMinimum + bytes.readUInt16LE(end + 20) === bytes.length) break;
    end--;
  }
  if (end < 0 || end < bytes.length - endMinimum - commentMaximum) throw Error('Invalid ZIP workbook');
  const count = bytes.readUInt16LE(end + 10);
  let pos = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50) throw Error('Invalid ZIP workbook');
    if (bytes.readUInt16LE(pos + 8) & 1) throw Error('Encrypted workbooks are not supported');
    pos += 46 + bytes.readUInt16LE(pos + 28) + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
  }
  if (pos !== end) throw Error('Unsupported ZIP workbook');
}
function inRange(cell: string, range: string): boolean {
  const target = XLSX.utils.decode_cell(cell), bounds = XLSX.utils.decode_range(range.replace(/\$/g, ''));
  return target.r >= bounds.s.r && target.r <= bounds.e.r && target.c >= bounds.s.c && target.c <= bounds.e.c;
}
function expandSharedFormula(sheet: string, target: string): string {
  const cells = [...sheet.matchAll(cellPattern)].map(match => match[0]);
  const selected = cells.find(cell => attr(cell.slice(0, cell.indexOf('>') + 1), 'r') === target);
  const selectedFormula = selected?.match(/<f\b([^>]*?)(?:\/>|>[\s\S]*?<\/f\s*>)/);
  const id = selectedFormula && attr(selectedFormula[1]!, 'si');
  if (id === undefined) throw Error('Invalid shared formula group');
  const members = cells.flatMap(cell => {
    const formula = cell.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f\s*>)/);
    if (!formula || attr(formula[1]!, 't') !== 'shared' || attr(formula[1]!, 'si') !== id) return [];
    return [{ cell, formula, address: attr(cell.slice(0, cell.indexOf('>') + 1), 'r')! }];
  });
  const masters = members.filter(member => member.formula[2] !== undefined && attr(member.formula[1]!, 'ref'));
  if (masters.length !== 1) throw Error('Invalid shared formula group');
  const master = masters[0]!, range = attr(master.formula[1]!, 'ref')!;
  if (members.some(member => !inRange(member.address, range))) throw Error('Invalid shared formula group');
  const source = master.formula[2]!;
  const tokens = source.match(/(?:\s+|"(?:""|[^"])*"|'(?:''|[^'])*'!|[A-Za-z_][A-Za-z0-9_.]*!|[A-Za-z_][A-Za-z0-9_.]*(?=\s*\()|\$?[A-Za-z]{1,3}\$?[1-9][0-9]*(?![A-Za-z0-9_.])|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|&(?:lt|gt|amp);|[()+*/^%,:;=<>-])/g);
  if (!tokens || tokens.join('') !== source) throw Error('Unsupported shared formula syntax');
  const origin = XLSX.utils.decode_cell(master.address), maximum = XLSX.utils.decode_cell('XFD1048576');
  return sheet.replace(cellPattern, cell => {
    const member = members.find(item => item.cell === cell);
    if (!member) return cell;
    const destination = XLSX.utils.decode_cell(member.address);
    const translated = tokens.map((token, index) => {
      if (tokens.slice(index + 1).find(next => !/^\s+$/.test(next)) === '(') return token;
      const reference = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/.exec(token);
      if (!reference) return token;
      const point = XLSX.utils.decode_cell(`${reference[2]!.toUpperCase()}${reference[4]}`);
      if (point.c > maximum.c || point.r > maximum.r) throw Error('Unsupported shared formula syntax');
      const c = point.c + (reference[1] ? 0 : destination.c - origin.c);
      const r = point.r + (reference[3] ? 0 : destination.r - origin.r);
      if (c < 0 || r < 0 || c > maximum.c || r > maximum.r) return '#REF!';
      return `${reference[1]}${XLSX.utils.encode_col(c)}${reference[3]}${XLSX.utils.encode_row(r)}`;
    }).join('');
    const attributes = member.formula[1]!.replace(/\s+(?:t|si|ref)\s*=\s*["'][^"']*["']/g, '').replace(/\/$/, '');
    return cell.replace(member.formula[0], `<f${attributes}>${translated}</f>`);
  });
}
function putCell(sheet: string, address: string, value: Change['value']): string {
  const target = XLSX.utils.decode_cell(address);
  const text = value === null ? '' : typeof value === 'string' ? `<is><t xml:space="preserve">${escapeText(value)}</t></is>` : `<v>${typeof value === 'boolean' ? Number(value) : value}</v>`;
  const type = typeof value === 'string' ? 'inlineStr' : typeof value === 'boolean' ? 'b' : undefined;
  const render = (original?: string) => {
    let attrs = original ? original.match(/^<c\b([^>]*?)(?:\/?>)/)?.[1] ?? '' : ` r="${address}"`;
    attrs = attrs.replace(/\s+t\s*=\s*["'][^"']*["']/g, '').replace(/\/$/, '');
    return `<c${attrs}${type ? ` t="${type}"` : ''}>${text}</c>`;
  };
  let found = false;
  sheet = sheet.replace(cellPattern, cell => {
    if (attr(cell.slice(0, cell.indexOf('>') + 1), 'r') !== address) return cell;
    found = true; return render(cell);
  });
  if (found) return sheet;
  const rowPattern = /<row(?=[\s/>])[^>]*?(?:\/>|>[\s\S]*?<\/row\s*>)/g;
  let rowFound = false;
  sheet = sheet.replace(rowPattern, row => {
    const number = Number(attr(row.slice(0, row.indexOf('>') + 1), 'r'));
    if (number !== target.r + 1) return row;
    rowFound = true;
    if (/\/>$/.test(row)) return row.replace(/\/>$/, `>${render()}</row>`);
    let inserted = false;
    row = row.replace(cellPattern, cell => {
      const ref = attr(cell.slice(0, cell.indexOf('>') + 1), 'r');
      if (!inserted && ref && XLSX.utils.decode_cell(ref).c > target.c) { inserted = true; return render() + cell; }
      return cell;
    });
    return inserted ? row : row.replace(/<\/row\s*>$/, `${render()}</row>`);
  });
  if (rowFound) return sheet;
  const newRow = `<row r="${target.r + 1}">${render()}</row>`;
  let inserted = false;
  sheet = sheet.replace(rowPattern, row => {
    const number = Number(attr(row.slice(0, row.indexOf('>') + 1), 'r'));
    if (!inserted && number > target.r + 1) { inserted = true; return newRow + row; }
    return row;
  });
  if (inserted) return sheet;
  if (/<sheetData\s*\/>/.test(sheet)) return sheet.replace(/<sheetData\s*\/>/, `<sheetData>${newRow}</sheetData>`);
  if (!/<\/sheetData\s*>/.test(sheet)) throw Error('Missing sheet data');
  return sheet.replace(/<\/sheetData\s*>/, `${newRow}</sheetData>`);
}
export default function changeExcel(value: unknown) {
  try {
    const input = value as { file: string; out: string; changes: Change[]; overFormula?: boolean };
    if (!input || typeof input.file !== 'string' || typeof input.out !== 'string' || extname(input.file).toLowerCase() !== '.xlsx' || extname(input.out).toLowerCase() !== '.xlsx' || resolve(input.file) === resolve(input.out) || !Array.isArray(input.changes) || (input.overFormula !== undefined && typeof input.overFormula !== 'boolean')) throw Error('Provide an input workbook, a new output workbook, and changes');
    for (const c of input.changes) {
      if (!c || typeof c.sheet !== 'string' || !c.sheet || typeof c.cell !== 'string' || !/^[A-Z]{1,3}[1-9][0-9]*$/.test(c.cell) || XLSX.utils.decode_cell(c.cell).c >= 16384 || XLSX.utils.decode_cell(c.cell).r >= 1048576 || !(c.value === null || typeof c.value === 'string' || typeof c.value === 'boolean' || (typeof c.value === 'number' && Number.isFinite(c.value))) || (typeof c.value === 'string' && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u.test(c.value)) || (c.overFormula !== undefined && typeof c.overFormula !== 'boolean')) throw Error('Invalid cell change');
    }
    const original = readFileSync(input.file);
    if (original.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) throw Error('Encrypted workbooks are not supported');
    rejectEncryptedZip(original);
    const archive = XLSX.CFB.read(original, { type: 'buffer' });
    const entry = (path: string) => archive.FileIndex[archive.FullPaths.indexOf(`Root Entry/${path}`)];
    const get = (path: string) => { const e = entry(path); if (!e?.content) throw Error(`Missing workbook part: ${path}`); return Buffer.from(e.content).toString('utf8'); };
    const workbookText = get('xl/workbook.xml'), book = xml(workbookText).workbook;
    if (!book || Object.hasOwn(book, 'workbookProtection')) throw Error('Protected workbooks are not supported');
    const rels = xml(get('xl/_rels/workbook.xml.rels')).Relationships;
    const relationships = list<any>(rels?.Relationship);
    const sheets = list<any>(book.sheets?.sheet);
    const paths = new Map<string, string>();
    for (const s of sheets) {
      const rel = relationships.find(r => r.Id === s['r:id']);
      if (!rel || rel.TargetMode === 'External' || typeof rel.Target !== 'string') throw Error('Invalid sheet relationship');
      const path = rel.Target.startsWith('/') ? rel.Target.slice(1) : posix.normalize(posix.join('xl', rel.Target));
      if (!path.startsWith('xl/')) throw Error('Invalid sheet path');
      paths.set(s.name, path);
    }
    const contents = new Map<string, string>();
    for (const path of paths.values()) {
      const data = get(path), parsed = xml(data);
      if (parsed.worksheet && Object.hasOwn(parsed.worksheet, 'sheetProtection') || parsed.chartsheet && Object.hasOwn(parsed.chartsheet, 'sheetProtection')) throw Error('Protected workbooks are not supported');
      if (parsed.chartsheet) continue;
      if (!parsed.worksheet) throw Error('Unsupported worksheet XML');
      if ([...data.matchAll(/<row(?=[\s/>])[^>]*>/g)].some(m => !attr(m[0], 'r')) || [...data.matchAll(cellPattern)].some(m => !attr(m[0].slice(0, m[0].indexOf('>') + 1), 'r'))) throw Error('Worksheets with implicit cell addresses are not supported');
      contents.set(path, data);
    }
    const skipped: { sheet: string; cell: string }[] = [];
    for (const change of input.changes) {
      const path = paths.get(change.sheet); if (!path) throw Error(`Sheet not found: ${change.sheet}`);
      let data = contents.get(path); if (data === undefined) throw Error(`Cannot change cells on chart sheet: ${change.sheet}`);
      const merges = [...data.matchAll(/<mergeCell\b[^>]*\bref=["']([^"']+)["'][^>]*\/?\s*>/g)];
      const merge = merges.find(m => inRange(change.cell, m[1]!));
      const address = merge ? merge[1]!.split(':')[0]!.replace(/\$/g, '') : change.cell;
      let group: string | undefined;
      for (const f of data.matchAll(/<f\b([^>]*?)(?:\/>|>[\s\S]*?<\/f\s*>)/g)) {
        const type = attr(f[1]!, 't'), ref = attr(f[1]!, 'ref');
        if ((type === 'array' || type === 'dataTable') && ref && inRange(address, ref)) group = ref;
      }
      if (group) {
        if (change.overFormula ?? input.overFormula ?? false) throw Error(`Editing formula group ${group} is not supported`);
        skipped.push({ sheet: change.sheet, cell: change.cell }); continue;
      }
      const target = [...data.matchAll(cellPattern)].find(m => attr(m[0].slice(0, m[0].indexOf('>') + 1), 'r') === address)?.[0];
      if (target && /<f(?=[\s/>])/.test(target) && !(change.overFormula ?? input.overFormula ?? false)) { skipped.push({ sheet: change.sheet, cell: change.cell }); continue; }
      const targetFormula = target?.match(/<f\b([^>]*)/);
      const formulaType = targetFormula && attr(targetFormula[1]!, 't');
      if (formulaType === 'shared') data = expandSharedFormula(data, address);
      else if (formulaType === 'array' || formulaType === 'dataTable') throw Error('Editing formula groups is not supported');
      data = putCell(data, address, change.value);
      data = data.replace(/<dimension\b[^>]*\bref=["']([^"']+)["'][^>]*\/?\s*>/, (tag, ref: string) => {
        const bounds = XLSX.utils.decode_range(ref.replace(/\$/g, '')), cell = XLSX.utils.decode_cell(address);
        bounds.s.r = Math.min(bounds.s.r, cell.r); bounds.s.c = Math.min(bounds.s.c, cell.c);
        bounds.e.r = Math.max(bounds.e.r, cell.r); bounds.e.c = Math.max(bounds.e.c, cell.c);
        return tag.replace(/\bref=["'][^"']+["']/, `ref="${XLSX.utils.encode_range(bounds)}"`);
      });
      contents.set(path, data);
    }
    const changed = new Set<string>();
    for (const [path, originalData] of contents) {
      const groupedRanges: string[] = [];
      for (const formula of originalData.matchAll(/<f\b([^>]*?)(?:\/>|>[\s\S]*?<\/f\s*>)/g)) {
        const type = attr(formula[1]!, 't'), ref = attr(formula[1]!, 'ref');
        if ((type === 'array' || type === 'dataTable') && ref) groupedRanges.push(ref);
      }
      const data = originalData.replace(cellPattern, cell => {
        const address = attr(cell.slice(0, cell.indexOf('>') + 1), 'r');
        const formulaResult = /<f(?=[\s/>])/.test(cell) || (address !== undefined && groupedRanges.some(ref => inRange(address, ref)));
        return formulaResult ? cell.replace(/<v(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/v\s*>)/g, '') : cell;
      });
      if (data !== get(path)) { const e = entry(path)!; e.content = Buffer.from(data); e.size = e.content.length; changed.add(path); }
    }
    let updatedBook = workbookText;
    if (/<calcPr(?=[\s/>])/.test(updatedBook)) updatedBook = updatedBook.replace(/<calcPr(?=[\s/>])[^>]*>/, tag => tag.replace(/\s+(?:fullCalcOnLoad|forceFullCalc|calcMode)\s*=\s*["'][^"']*["']/g, '').replace(/\s*(\/?)>$/, ' fullCalcOnLoad="1" forceFullCalc="1" calcMode="auto"$1>'));
    else updatedBook = updatedBook.replace(/(?=<(?:oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)(?=[\s/>]))|(?=<\/workbook\s*>)/, '<calcPr fullCalcOnLoad="1" forceFullCalc="1" calcMode="auto"/>');
    if (updatedBook !== workbookText) { const e = entry('xl/workbook.xml')!; e.content = Buffer.from(updatedBook); e.size = e.content.length; changed.add('xl/workbook.xml'); }
    const generated = XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer;
    writeFileSync(input.out, preserveZip(original, generated, changed), { flag: 'wx' });
    return { ok: true, result: { file: input.out, skipped } };
  } catch (error) { return { ok: false, error: { code: 'EXCEL_CHANGE_FAILED', message: error instanceof Error ? error.message : String(error) } }; }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(changeExcel(JSON.parse(await Bun.stdin.text())))); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: { code: 'INVALID_JSON', message: String(error) } })); }
}
