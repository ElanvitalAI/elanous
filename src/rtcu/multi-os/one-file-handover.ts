// ONE-FILE-FROM-WINDOWS-TO-THE-MAC — «make this table in Windows and save it on the Mac» / «… and open it on the Mac».
// Only these two second parts are read. Everything else a sentence asks of two computers is refused before anything starts.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import policy from '../../../graphs/policies/computer-use.yaml';
import type { CrossOsOutputCard } from '../cross-os-one-mac.js';
import { twoPartRequest } from './two-part-request.js';
import { tableBytes, verifiedTable } from './verified-table.js';

export type MacPart = 'save' | 'open';
export const HANDOVER_REFUSED = 'With two computers I can make one table in Windows and then save it or open it on this Mac. Ask for exactly that. Nothing was run.';

const KO_THING = '(?:(?:그|이)?\\s*(?:파일|표|결과|것|걸)(?:을|를|은|는)?\\s+)?(?:바로\\s+)?';
const KO_END = '\\s*(?:줘|줘요|주세요|주십시오)?[.!\\s]*$';
const KO_MAC = '(?:이\\s*)?(?:맥|컴퓨터)(?:에서|에다가|에다|에|으로|로)\\s*';
const EN_THING = '(?:it|(?:the|that)\\s+(?:file|table|result))';
const TAILS: readonly (readonly [MacPart, RegExp])[] = [
  ['open', new RegExp(`${KO_MAC}${KO_THING}(?:열어|띄워|열어서\\s*보여)${KO_END}`, 'u')],
  ['save', new RegExp(`${KO_MAC}${KO_THING}(?:저장해|가져와|가져다|보내|옮겨)${KO_END}`, 'u')],
  ...(['open', 'save'] as const).flatMap(verb => [
    [verb, new RegExp(`(?:,|\\band\\b|\\bthen\\b)\\s*(?:then\\s+)?${verb}\\s+${EN_THING}\\s+(?:on|in)\\s+(?:this|the|my)\\s+mac[.!\\s]*$`, 'iu')] as const,
    [verb, new RegExp(`(?:,|\\band\\b|\\bthen\\b)\\s*(?:on\\s+)?(?:(?:this|the|my)\\s+)?mac\\s*,?\\s*${verb}\\s+${EN_THING}[.!\\s]*$`, 'iu')] as const,
  ]),
];
const WINDOWS_WORD = /(?:(?:\bon|\bin|\busing)\s+(?:the\s+)?)?(?:가상\s*)?(?:윈도우즈?|윈도|\bwindows\b(?:\s*pc)?|\bvirtual\s+(?:pc|machine)\b|\bpc(?=\s*에서))(?:에서는?|에)?\s*[,:]?\s*/iu;

/** Null: not a hand-over of one file. The first part goes to the table planner, which refuses what is no table. */
export function oneFileHandover(say: string): { readonly ask: string; readonly then: MacPart } | null {
  const parts = twoPartRequest(say);
  if (parts?.length !== 2 || parts[0]!.computer !== 'windows') return null;
  for (const [then, tail] of TAILS) {
    const at = say.search(tail);
    if (at < 0) continue;
    const ask = say.slice(0, at).replace(WINDOWS_WORD, ' ').replace(/\s+/gu, ' ').replace(/^[\s,:]+|[\s,]+$/gu, '');
    return ask ? { ask, then } : null;
  }
  return null;
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The file on the Mac is the table of the start card, by size, checksum and content. Any doubt is «no». */
export function savedTableIsTheOne(path: string, rows: readonly (readonly string[])[], windowsSha: string | undefined): boolean {
  if (!/\.csv$/iu.test(path)) return false;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const wanted = tableBytes(rows), at = fstatSync(fd);
    if (!at.isFile() || at.size !== wanted.length) return false;
    const bytes = readFileSync(fd);
    return bytes.length === wanted.length && sha(bytes) === sha(wanted) && sha(bytes) === windowsSha && verifiedTable(bytes, rows) !== null;
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

const openOnMac = async (path: string): Promise<void> => { await promisify(execFile)('/usr/bin/open', [path], { timeout: Number(policy.cleanup_timeout_ms) }); };

/** The second part. «Done» needs both sides of the card done, the right file on the Mac and, when asked, the file opened. */
export async function finishOnMac(input: {
  readonly card: CrossOsOutputCard; readonly then: MacPart; readonly path: string; readonly guest: string;
  readonly rows: readonly (readonly string[])[]; readonly stopped: () => boolean; readonly open?: (path: string) => Promise<void>;
}): Promise<CrossOsOutputCard> {
  const { card, path } = input;
  const human = (what: string, humanAction: string): CrossOsOutputCard => ({ ...card, status: 'needs-human', result: what, blocked: { what, humanAction } });
  if (card.status !== 'done') return card;
  const open = card.legs.find(leg => leg.status !== 'done');
  if (open) return human(`${open.os === 'windows' ? 'Windows' : 'The Mac'} did not finish its part: ${open.reason}`, 'Check the part that did not finish, then ask again.');
  if (!savedTableIsTheOne(path, input.rows, card.artifactRef?.sha256)) return human(`The file at ${path} is not the table that Windows made. It was not opened.`, 'Do not use that file. Ask again for a new one.');
  const made = `The table was made in ${input.guest} and saved on this Mac: ${path}.`;
  if (input.then === 'save') return { ...card, result: made };
  if (input.stopped()) return human(`${made} It was not opened, because you pressed stop.`, 'Open the file yourself, or ask again.');
  try { await (input.open ?? openOnMac)(path); }
  catch { return human(`${made} This Mac could not open it.`, 'Open the file yourself.'); }
  return { ...card, result: `${made} It was opened here.` };
}
