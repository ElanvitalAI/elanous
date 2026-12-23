// SKYDIVE-LAYER-AUTO-PICK — the first layer: a list for a file that does not exist yet is written as a new workbook, without Excel.
// An existing file is never touched here: rewriting one would drop its styles, charts and macros.
import { closeSync, existsSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { cellName, NUMBER } from './cells-plan.js';

/** The one full .xlsx path written in the request itself. The model never supplies a path. */
export function newFileIn(say: string): string | null {
  const paths = say.match(/(?<![A-Za-z])[A-Za-z]:\\[^"'<>|?*:\r\n]+?\.xlsx(?![A-Za-z0-9])/gi) ?? [];
  return paths.length === 1 && !paths[0]!.split('\\').some(part => part === '..' || part === '.') ? win32.normalize(paths[0]!) : null;
}

/** null = the file can be made. */
export function fileRefusal(path: string): string | null {
  if (existsSync(path)) return 'That file already exists. Open it in Excel and ask again.';
  let folder = false;
  try { folder = statSync(path.includes('\\') ? win32.dirname(path) : path.slice(0, path.lastIndexOf('/'))).isDirectory(); } catch { /* not there */ }
  return folder ? null : 'That folder does not exist. Nothing was made.';
}

/** Makes the file, then reads it again. Another file that took the name in the meantime is left alone (`wx`). */
export async function writeNewWorkbook(path: string, rows: readonly (readonly string[])[], put: (fd: number, data: Buffer) => void = writeFileSync): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { read, utils, write } = await import('xlsx');
  const cells = rows.flatMap((row, r) => row.map((text, c) => ({ at: cellName(r, c), text })).filter(cell => cell.text));
  const sheet: Record<string, unknown> = { '!ref': `A1:${cellName(rows.length - 1, Math.max(...rows.map(row => row.length)) - 1)}` };
  for (const { at, text } of cells) sheet[at] = text.startsWith('=') ? { t: 'n', f: text.slice(1) } : NUMBER.test(text) ? { t: 'n', v: Number(text) } : { t: 's', v: text };
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Sheet1');
  const data = write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  let fd: number;
  try { fd = openSync(path, 'wx'); }
  catch (error) { return { ok: false, reason: (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'file_exists' : 'file_not_written' }; }
  // From here on the file exists, so a failure is never «nothing was changed».
  try { try { put(fd, data); } finally { closeSync(fd); } } catch { return { ok: false, reason: 'file_partial' }; }
  try {
    const back = read(readFileSync(path), { type: 'buffer', cellFormula: true, sheetStubs: true }).Sheets.Sheet1!;
    const same = cells.every(({ at, text }) => { const cell = back[at] as { t?: string; v?: unknown; f?: string } | undefined;
      return text.startsWith('=') ? cell?.f === text.slice(1) : NUMBER.test(text) ? cell?.v === Number(text) : cell?.t === 's' && cell.v === text; });
    return same ? { ok: true } : { ok: false, reason: 'cell_unverified' };
  } catch { return { ok: false, reason: 'cell_unverified' }; }
}
