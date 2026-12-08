import { expect, test } from 'bun:test';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { trainBundleLine } from '../../fed-state/fed-cli.js';

const modulePath = (name: string) => JSON.stringify(resolve(import.meta.dir, name));
const fixture = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { superviseTrainServe, trainWorker } from ${modulePath('upgrade-handoff.ts')};
import { parseQueue, serveQueue } from ${modulePath('queue.ts')};
import { parseLandTrainPolicy } from ${modulePath('plan.ts')};
import { tryAdvisoryFileLock } from ${modulePath('../../storage/advisory-file-lock.ts')};

const root = process.argv[2];
const file = join(root, 'queue');
const ledgerFile = join(root, 'train.jsonl');
const identity = import.meta.dir.includes('/new/') ? 'new' : 'old';
const ledger = row => appendFileSync(ledgerFile, JSON.stringify({ at: new Date().toISOString(), identity, ...row }) + '\\n');
const installed = () => {
  const id = readFileSync(join(root, 'current'), 'utf8');
  return { id, versionDir: id };
};
const waitFor = async name => {
  while (!existsSync(join(root, name))) await Bun.sleep(5);
};
if (!process.send) {
  process.exit(await superviseTrainServe({ lock: file + '.serve.lk', versions: join(root, 'versions'),
    runningDir: 'old', runningId: 'old', args: [root], startupTimeoutMs: 3000, handoffTimeoutMs: 1000, ledger }));
}
if (identity === 'new') {
  ledger({ event: 'warming' });
  if (existsSync(join(root, 'failed-new'))) await waitFor('ready-retry');
  else {
    await waitFor('ready-new');
    process.on('message', message => {
      if (message.kind !== 'start') return;
      writeFileSync(join(root, 'failed-new'), '');
      process.exit(79);
    });
  }
}
const handoff = trainWorker({ identity, installed, retryMs: 10, ledger });
await handoff.ready;
const policy = parseLandTrainPolicy(readFileSync(${modulePath('../../../graphs/policies/land-train.yaml')}, 'utf8'));
policy.intake = { ...policy.intake, workers: 2, idleSec: 0.01 };
const read = () => parseQueue(readFileSync(file, 'utf8'));
const mutate = fn => {
  const unlock = tryAdvisoryFileLock(file + '.lk');
  if (!unlock) throw new Error('unexpected competing queue mutation');
  try { writeFileSync(file, fn(read()).map(q => q.pr + '|' + q.note).join('\\n') + '\\n'); }
  finally { unlock(); }
};
const head = 'a'.repeat(40);
await serveQueue({
  handoff, ledger, wait: Bun.sleep,
  upgrade: {
    pending: () => handoff.pending(installed().id === identity ? null : { from: identity, to: installed().id }),
    restart: () => ledger({ event: 'retired' }),
  },
  queue: {
    read,
    take: prs => mutate(lines => lines.filter(q => !prs.includes(q.pr))),
    requeue: items => mutate(lines => [...items, ...lines]),
  },
  resolve: async prs => {
    const landed = new Set(readFileSync(ledgerFile, 'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse)
      .filter(r => r.event === 'landed').flatMap(r => r.cars));
    return {
      cars: prs.filter(pr => !landed.has(pr)).map(pr => ({
        pr, head, files: [pr === 103 ? 'src/100.ts' : 'src/' + pr + '.ts'],
        changedLines: 1, priorRefusals: 0, receipt: 'green',
      })),
      skipped: prs.filter(pr => landed.has(pr)).map(pr => ({ pr, why: 'state MERGED' })),
    };
  },
  runTrain: async cars => {
    const prs = cars.map(c => c.pr);
    ledger({ event: 'train.compose', cars: prs });
    if (prs.includes(100) || prs.includes(101)) await waitFor('finish-old');
    ledger({ event: 'landed', cars: prs });
    return { status: 'done', landed: cars.map(c => ({ pr: c.pr, head, train: 1 })), culprits: [], refused: [], sentBack: [] };
  },
}, policy);
process.exit(0);
`;

test('LAND/UPGRADE-NO-GAP · intake across real process handoff · no duplicate boarding or kickstart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-upgrade-'));
  const file = join(root, 'queue');
  const ledger = join(root, 'train.jsonl');
  const current = join(root, 'current');
  const entry = (v: string) => join(root, 'versions', v, 'node_modules/elanous/src/land-graph/train/upgrade-worker.ts');
  for (const v of ['old', 'new']) {
    mkdirSync(dirname(entry(v)), { recursive: true });
    writeFileSync(entry(v), fixture);
  }
  for (const name of ['launchctl', 'systemctl']) {
    const shim = join(root, name);
    writeFileSync(shim, '#!/bin/sh\ntouch "${0%/*}/service-manager-called"\nexit 1\n');
    chmodSync(shim, 0o755);
  }
  writeFileSync(ledger, '');
  writeFileSync(file, '100|p0\n');
  writeFileSync(current, 'old');
  const proc = Bun.spawn([process.execPath, entry('old'), root], {
    env: { ...process.env, PATH: root + ':' + process.env.PATH }, stderr: 'inherit',
  });
  type Row = { event: string; identity: string; cars?: number[]; gapSec?: number; elapsedSec?: number };
  const rows = (): Row[] => existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const waitFor = async (predicate: (row: Row) => boolean) => {
    for (let i = 0; i < 300; i++) {
      const match = rows().find(predicate);
      if (match) return match;
      await Bun.sleep(10);
    }
    throw new Error(JSON.stringify(rows()));
  };
  try {
    await waitFor(r => r.event === 'train.compose' && r.cars?.[0] === 100);
    const swap = (v: string) => { writeFileSync(current + '.next', v); renameSync(current + '.next', current); };
    swap('missing');
    await waitFor(r => r.event === 'train.upgrade-error');
    swap('new');
    await waitFor(r => r.event === 'warming');
    writeFileSync(join(root, 'ready-new'), '');
    await waitFor(r => r.event === 'train.upgrade-error' && (r as Row & { error?: string }).error?.includes('code 79') === true);
    expect(rows().some(r => r.event === 'train.upgrade-handoff' || r.event === 'retired')).toBe(false);
    appendFileSync(file, '101|p0\n');
    await waitFor(r => r.event === 'train.compose' && r.identity === 'old' && r.cars?.[0] === 101);
    // The duplicate of 100 and the file overlap on 103 must be excluded.
    appendFileSync(file, '100|p0 duplicate\n102|p0\n103|p0\n');
    writeFileSync(join(root, 'ready-retry'), '');
    const handoff = await waitFor(r => r.event === 'train.upgrade-handoff');
    await waitFor(r => r.event === 'train.compose' && r.identity === 'new' && r.cars?.[0] === 102);
    expect(rows().some(r => r.event === 'retired' || r.cars?.includes(103))).toBe(false);
    writeFileSync(join(root, 'finish-old'), '');
    await waitFor(r => r.event === 'landed' && r.cars?.includes(103) === true);
    const all = rows();
    expect(all.filter(r => r.event === 'train.compose').flatMap(r => r.cars)).toEqual([100, 101, 102, 103]);
    expect(all.filter(r => r.event === 'train.upgrade-handoff')).toHaveLength(1);
    if (typeof handoff.gapSec !== 'number') throw new Error('handoff gap was not measured');
    expect(handoff.gapSec).toBeGreaterThanOrEqual(0);
    expect(handoff.gapSec).toBeLessThan(1);
    expect(existsSync(join(root, 'service-manager-called'))).toBe(false);
    expect(trainBundleLine(new Date(), 1, ledger)?.upgradeGap).toEqual({ handoffs: 1, gapSec: handoff.gapSec, partial: false });
    console.log(`LAND/UPGRADE-NO-GAP intake=${handoff.gapSec}s firstCompose=${all.find(r => r.event === 'train.upgrade-first-compose')?.elapsedSec}s duplicateBoardings=0`);
  } finally {
    proc.kill('SIGTERM');
    await proc.exited;
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
