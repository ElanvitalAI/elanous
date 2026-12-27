// One small picture for the draft of a screen run. Made only when a person presses «Make Weave», never by the run itself.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

interface Row { kind: string; runId?: string; app?: string; thumb?: string; thumbSize?: readonly [number, number]; masked?: ReadonlyArray<{ reason?: string }> }

/** Copies the first ledger thumbnail, which was stored with its secret areas already masked. A blocked app gives no picture.
 * Commands and later pictures are left out: they can hold what the person typed. */
export async function keepWeavePreview(root: string, ledgerDir: string, runId: string, recordingId = runId): Promise<boolean> {
  const first = readFileSync(join(ledgerDir, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Row)
    .find(row => (row.runId ?? basename(ledgerDir)) === runId && row.kind === 'action' && row.thumb && row.thumbSize);
  if (!first?.thumb || !first.thumbSize || !first.app || first.masked?.some(area => area.reason === 'blocked-app') || !/^thumbs\/[\w-]+\.rgba$/.test(first.thumb)) return false;
  const { default: sharp } = await import('sharp');
  const image = await sharp(readFileSync(join(ledgerDir, first.thumb)), { raw: { width: first.thumbSize[0], height: first.thumbSize[1], channels: 4 } }).jpeg().toBuffer();
  const dir = join(root, 'recordings');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // «wx»: a recording of this run that is already there is the fuller one. It is never written over.
  try { writeFileSync(join(dir, `${recordingId}.json`), JSON.stringify({ id: recordingId, targetApp: first.app, mode: 'dry-run', lines: ['observe'], frames: [image.toString('base64')],
    inputsInjected: 0, source: 'one masked picture of a screen run; that run may have sent input' }), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  return true;
}
