// Exercise the shipped desk and receipt finder with fake room and runner devices.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { liveDispatch } from '../../../kit/gate-desk/live.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const head = (n: number) => n.toString(16).padStart(40, 'a');
const asked = Date.parse('2026-12-14T17:17:01Z');
const now = Date.parse('2026-12-14T18:18:41Z');
const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
const base = { nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 4242, room: () => [{ host: 'msb1', free: 8 }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REHOME-NO-REGATE-GREEN', title: 'Rehome yields to authors and same-head GREEN answers queued jobs',
  async run(ctx) {
    const old = process.env.ELANOUS_SEAT_STATE;
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
    writeHost({ op: 'add', host: 'msb1', health: 'ready', by: 'GUARDIAN', reason: 'sim fixture' }, { ledgerPath, now: new Date(now) });
    const seat = join(ctx.universeRoot, 'seat');
    process.env.ELANOUS_SEAT_STATE = seat;
    const checks: { reason: string; got: unknown; want: unknown }[] = [];
    const check = (reason: string, got: unknown, want: unknown) => checks.push({ reason, got, want });
    const add = (store: ReturnType<typeof fileDeskStore>, pr: number, by: string, at: number, extra: Record<string, string> = {}) =>
      submit(store, kinds, { kind: 'pregate-light', by, params: { pr: String(pr), head: head(pr), ...extra } }, at).job;
    const receipt = (pr: number, raw: boolean, at: number) => {
      const dir = join(seat, 'RES/evidence/PREGATE-GREEN', `${pr}-${head(pr).slice(0, 12)}-msb1`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'receipt.json');
      writeFileSync(file, JSON.stringify({ pr, head: head(pr), host: 'msb1', mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['src/x.test.ts'], steps: [{ name: 'focused', exit: 0 }], security: { status: 'REVIEW_REQUIRED', candidates: [], scanned: false } }));
      if (raw) writeFileSync(join(dir, 'focused.raw'), '3 pass\n0 fail\n');
      utimesSync(file, at / 1000, at / 1000);
      return file;
    };
    try {
      // Case 1: #46485 replay through the live finder and persisted last-dispatch.
      const state = join(ctx.universeRoot, 'replay');
      const store = fileDeskStore(join(state, 'gate-desk'), () => now);
      const supply = add(store, 46485, 'land-graph-rehome', asked, { regate: 'host-gone' });
      const author = add(store, 46501, 'OP', asked + 3_000_000);
      const path = receipt(46485, true, Date.parse('2026-12-14T17:55:48Z'));
      liveDispatch(state, now, { room: () => [{ host: 'msb1', free: 1 }], launch: () => 4242 });
      const last = JSON.parse(readFileSync(join(state, 'gate-desk/last-dispatch.json'), 'utf8'));
      check('replay answered and author launched', [store.read(supply.key)?.status, store.read(supply.key)?.result?.receiptPath, last.answered?.map((x: { key: string }) => x.key), last.launched.map((x: { key: string }) => x.key)], ['done', path, [supply.key], [author.key]]);
      // Case 2: older receipt, security regate and stranded raw all launch, not answered.
      const edges = join(ctx.universeRoot, 'edges');
      const es = fileDeskStore(join(edges, 'gate-desk'), () => now);
      const e1 = add(es, 46480, 'OP', asked); receipt(46480, true, asked - 60000);
      const e2 = add(es, 46481, 'OP', asked, { regate: 'security' }); receipt(46481, true, asked + 60000);
      const e3 = add(es, 46482, 'OP', asked); receipt(46482, false, asked + 60000);
      const er = liveDispatch(edges, now, { room: () => [{ host: 'msb1', free: 3 }], launch: () => 4242 });
      check('older security and stranded run', [er.launched.map(x => x.key).sort(), er.answered ?? []], [[e1.key, e2.key, e3.key].sort(), []]);
      // Case 3: live last-dispatch exposes yielded rows with eight supply and four authors.
      const shared = join(ctx.universeRoot, 'shared');
      const ss = fileDeskStore(join(shared, 'gate-desk'), () => now);
      for (let i = 0; i < 8; i++) add(ss, 46000 + i, 'land-graph-rehome', asked + i * 60000);
      for (let i = 0; i < 4; i++) add(ss, 46100 + i, 'OP', asked + (30 + i) * 60000);
      liveDispatch(shared, now, { room: () => [{ host: 'msb1', free: 8 }], launch: () => 4242 });
      const sl = JSON.parse(readFileSync(join(shared, 'gate-desk/last-dispatch.json'), 'utf8'));
      check('share and persisted yielded', [sl.launched.filter((x: { key: string }) => ss.read(x.key)?.by === 'land-graph-rehome').length, sl.launched.filter((x: { key: string }) => ss.read(x.key)?.by === 'OP').length, sl.yielded], [4, 4, { 'pregate-light:land-graph-rehome': 4 }]);
      // Case 4: no competing requester means every slot is used.
      const alone = fileDeskStore(join(ctx.universeRoot, 'alone'), () => now);
      for (let i = 0; i < 8; i++) add(alone, 46200 + i, 'land-graph-rehome', asked + i * 60000);
      const ar = dispatchOnce(alone, kinds, base);
      check('alone work conserving', [ar.launched.length, ar.yielded ?? null], [8, null]);
      // Case 5: remove only the YAML share and preserve FIFO.
      const fifo = fileDeskStore(join(ctx.universeRoot, 'fifo'), () => now);
      for (let i = 0; i < 8; i++) add(fifo, 46300 + i, 'land-graph-rehome', asked + i * 60000);
      for (let i = 0; i < 4; i++) add(fifo, 46400 + i, 'OP', asked + (30 + i) * 60000);
      const plain = { ...kinds, kinds: new Map([...kinds.kinds].map(([id, k]) => [id, id === 'pregate-light' ? { ...k, requesterShareMax: undefined } : k])) };
      const fr = dispatchOnce(fifo, plain, base);
      check('no share FIFO', fr.launched.map(x => fifo.read(x.key)?.by), Array(8).fill('land-graph-rehome'));
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      if (old === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = old;
    }
  },
}];
