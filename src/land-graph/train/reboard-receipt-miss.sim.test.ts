// TRAIN-REBOARD-RECEIPT-MISS — sim scenes for the 12-07 live cases.
//   #43882 head f9dc472c: receipt …-minim5 written 12:53Z after the serve started 12:48Z → reboard-wait ×3 → loop card (13:02Z).
//   #43843 head 1a2dfa91: receipt …-aws2 written 13:37:29Z after the serve started 13:32:19Z → reboard-wait ×4 → loop card.
// Cause: the land deps' PREGATE lane index was memoised for the life of its holder; the serve holds ONE deps object (livePorts), so
// the pre-land check (verifyReceipt) never saw a receipt written after its first lookup while the intake (fresh deps) admitted it.
// No shadow mode: the fix is live as soon as it is installed.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { defaultLandDeps } from '../../cli/land-graph-cli.js';
import { freshPregateReceiptIndex, pregateLaneDir } from '../../kit/receipt/index.js';
import { trainReceipt } from './live.js';
import { operatorMemo, parseQueue, serveQueue } from './queue.js';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));

const H43843 = '1a2dfa91b672e8e0b9ddfe4fa948dc3141ae7908';
const H43882 = 'f9dc472ce3160ae39f6b73613897cf245037421b';

function writeGreen(seat: string, pr: number, head: string, host: string): string {
  const dir = join(pregateLaneDir('PREGATE-GREEN', seat), `${pr}-${head.slice(0, 12)}-${host}`);
  mkdirSync(dir, { recursive: true });
  const raw = ' 12 pass\n 0 fail\n';
  writeFileSync(join(dir, 'focused.raw'), raw);
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
    pr, head, host, mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['src/a.test.ts'], rawDir: dir,
    steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
    rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') },
  }));
  return dir;
}

function withSeat(run: (seat: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'reboard-receipt-'));
    const seat = join(root, 'seat-state'); mkdirSync(pregateLaneDir('PREGATE-GREEN', seat), { recursive: true });
    mkdirSync(pregateLaneDir('PREGATE-RED', seat), { recursive: true });
    const cfg = join(root, 'cfg'); mkdirSync(cfg);
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ land: { graph: { repo: root } } }));
    const saved = process.env.ELANOUS_SEAT_STATE;
    process.env.ELANOUS_SEAT_STATE = seat; setElanousConfigDir(cfg);
    try { await run(seat); } finally {
      resetElanousConfigDir();
      if (saved === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = saved;
      rmSync(root, { recursive: true, force: true });
    }
  };
}

describe('TRAIN-REBOARD-RECEIPT-MISS: a long-lived land deps sees a receipt written after its first lookup', () => {
  test('#43843 (aws2) and #43882 (minim5): the same deps object finds the receipt once it exists', withSeat((seat) => {
    const d = defaultLandDeps(); // the serve's one deps object (livePorts)
    // first lookups before the receipts exist (the serve looked up other cars first) — the old memo froze the lane here
    expect(trainReceipt(d, 43843, H43843)).toBeNull();
    expect(trainReceipt(d, 43882, H43882)).toBeNull();
    const a = writeGreen(seat, 43843, H43843, 'aws2');
    const b = writeGreen(seat, 43882, H43882, 'minim5');
    expect(trainReceipt(d, 43843, H43843)?.dir).toBe(a);
    expect(trainReceipt(d, 43882, H43882)?.dir).toBe(b);
  }));

  test('edge: no receipt for this head (only an older head and another PR) → still none → the car is still sent back', withSeat((seat) => {
    const d = defaultLandDeps();
    expect(trainReceipt(d, 43843, H43843)).toBeNull();
    writeGreen(seat, 43843, '6c9187ca3704' + '0'.repeat(28), 'minim5');
    writeGreen(seat, 43882, H43882, 'minim5');
    expect(trainReceipt(d, 43843, H43843)).toBeNull();
  }));

  test('edge: another host suffix of the same head (msb1 after minim5) is found too', withSeat((seat) => {
    const d = defaultLandDeps();
    expect(trainReceipt(d, 43882, H43882)).toBeNull();
    const dir = writeGreen(seat, 43882, H43882, 'msb1');
    expect(trainReceipt(d, 43882, H43882)?.dir).toBe(dir);
  }));
});

describe('freshPregateReceiptIndex: one readdir while the lane is unchanged', () => {
  test('re-reads only when the lane stamp moves', () => {
    const seat = mkdtempSync(join(tmpdir(), 'lane-index-'));
    try {
      const lane = pregateLaneDir('PREGATE-GREEN', seat); mkdirSync(lane, { recursive: true });
      let stamp = 1;
      const index = freshPregateReceiptIndex(() => seat, { stamp: () => stamp });
      expect(index(43843)).toEqual([]);
      mkdirSync(join(lane, `43843-${H43843.slice(0, 12)}-aws2`));
      expect(index(43843)).toEqual([]); // same stamp → the memo (a tick reads the lane once)
      stamp = 2;
      expect(index(43843)).toEqual([join(lane, `43843-${H43843.slice(0, 12)}-aws2`)]);
    } finally { rmSync(seat, { recursive: true, force: true }); }
  });
});

describe('TRAIN-REBOARD-RECEIPT-MISS ②: a requeue keeps the operator memo of the queue line', () => {
  test('p0 head= receipt= tokens survive the train words, and repeated trips do not stack them', () => {
    const line = parseQueue('43843|p0 head=1a2dfa91b672 receipt=43843-1a2dfa91b672-aws2\n')[0]!;
    const memo = operatorMemo(line.note);
    expect(memo).toBe('head=1a2dfa91b672 receipt=43843-1a2dfa91b672-aws2');
    const once = `p0 ${memo} · requeued by land train: reboard-wait: no GREEN receipt for current head`;
    expect(operatorMemo(once)).toBe(memo);
    expect(operatorMemo(`${once} · reboard-wait:`)).toBe(memo);
    expect(operatorMemo('requeued by land train: reboard-wait: x')).toBe('');
    expect(operatorMemo('p0 stack-parent:#43800 · keep me · unparked: backoff over')).toBe('keep me');
    // a long memo never pushes the train's own reason out of the 200-char line
    const long = operatorMemo(`p0 ${'x'.repeat(300)}`);
    expect(long.length).toBeLessThanOrEqual(120);
  });
});

test('serve: a sent-back p0 car goes back as «p0 <memo> · requeued …» and lands on the next pick', async () => {
  let queue = parseQueue('43843|p0 head=1a2dfa91b672 receipt=43843-1a2dfa91b672-aws2\n');
  const notes: string[] = [];
  let tick = 0; let runs = 0;
  const car: Car = { pr: 43843, head: H43843, files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
  const result = await serveQueue({
    queue: {
      read: () => queue,
      take: prs => { queue = queue.filter(q => !prs.includes(q.pr)); },
      requeue: rows => { notes.push(...rows.map(r => r.note)); queue = parseQueue([...rows, ...queue].map(r => `${r.pr}|${r.note}`).join('\n')); },
    },
    resolve: async () => ({ cars: [car], skipped: [] }),
    runTrain: async () => {
      runs++;
      const r = emptyTrainResult(); r.status = 'done';
      if (runs === 1) r.sentBack.push({ pr: car.pr, why: 'reboard-wait: no GREEN receipt for current head' });
      else r.landed.push({ pr: car.pr, head: car.head, train: 1 });
      return r;
    },
    ledger: () => {}, wait: async ms => { tick += ms; }, now: () => tick,
    stop: () => runs >= 2 || tick > 1_000_000,
  }, policy);
  expect(notes[0]).toBe('p0 head=1a2dfa91b672 receipt=43843-1a2dfa91b672-aws2 · requeued by land train: reboard-wait: no GREEN receipt for current head');
  expect(result.landed).toEqual([43843]);
});
