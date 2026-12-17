// One virtual hour. Only the PR service, clock, remote test output and merge are simulated.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { pregateLaneDir, readPregateReceipt } from '../../../kit/receipt/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { readFocused } from '../../../land-graph/receipt-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-30-RECEIPT-SUPPLY',
  title: 'One pregate per ready head supplies at least 40 GREEN receipts and 30 landings in an hour',
  async run(ctx) {
    const root = ctx.universeRoot;
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const start = Date.parse('2026-12-09T13:00:00Z');
    let now = start;
    const clock = () => now;
    const store = fileDeskStore(deskRoot(root), clock);
    const prs: PrInfo[] = Array.from({ length: 45 }, (_, i) => ({
      number: 44761 + i, head: (44761 + i).toString(16).padEnd(40, '0'), state: 'OPEN',
      base: 'main', draft: i === 44, title: 'Ready change', author: 'TC', files: [`src/mod-${i}.ts`],
    }));
    const landed = new Set<number>();
    const green = new Set<number>();
    const launches = new Set<string>();
    const receipt = (pr: number, head: string, red = false) => readPregateReceipt(
      join(pregateLaneDir(red ? 'PREGATE-RED' : 'PREGATE-GREEN', root), `${pr}-${head.slice(0, 12)}-worker`),
      { expectedPr: pr, red },
    );
    const deps: LandDeps = {
      now: () => new Date(now), stateRoot: root, mode: 'live', slots: 3, org: { path: org },
      listPrs: async () => prs.filter(p => !landed.has(p.number)),
      prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n, h) => receipt(n, h) ?? receipt(n, h, true), olderReceiptHead: () => null,
      focused: r => readFocused(r, () => ({ ok: false, stdout: '', missing: true })), security: () => [],
      land: async () => ({ rc: 0, text: 'merged' }), post: () => {}, record: () => {},
      rehome: rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'worker available' }), clock),
    };
    const first = await tickLand(deps);
    const second = await tickLand(deps);
    if (first.rehome?.requested !== 16 || second.rehome?.outcomes.filter(o => o.action === 'in-flight').length !== 16 ||
        store.list().length !== 32) return simWorldFailure(JSON.stringify([first.rehome, second.rehome]), 'Batch cap or second-tick reuse failed');

    // Four worker slots, five minutes per batch. Count only batches completed before the hour boundary.
    for (let minute = 5; minute < 60; minute += 5) {
      const batch = dispatchOnce(store, kinds, {
        nowMs: now, runnerHost: 'controller', room: () => [{ host: 'worker', free: 4 }],
        alive: () => true, kill: () => {}, launch: () => 5150,
      });
      now = start + minute * 60_000;
      for (const { key } of batch.launched) {
        const job = store.read(key)!;
        const n = Number(job.params.pr);
        const head = job.params.head!;
        if (job.kind !== 'pregate-light' || launches.has(head) || !prs.some(p => !p.draft && p.number === n && p.head === head)) {
          return simWorldFailure(key, 'Duplicate or ineligible launch');
        }
        launches.add(head);
        const exit = n === 44762 ? 1 : 0;
        runJobOnce(root, key, clock, {
          onPregateLightDone: () => {}, // The next tick consumes the receipt.
          execPregateLight: j => runPregateLightJob(j, {
            stateRoot: root, seatState: root, timeoutMs: 60_000, now: clock, ensureCommit: () => ({ ok: true }),
            runRemote: () => ({
              kind: 'done', rc: exit, stderr: '',
              stdout: ['__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({
                head, grade: 'L2', focused: ['src/x.test.ts'], failure: exit ? 'focused' : null,
                steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit }, { name: 'changed-tsc', exit: 0 }],
                focusedRaw: exit ? ' 0 pass\n 1 fail\n' : ' 3 pass\n 0 fail\n',
              }), '__GATE_DESK_PREGATE_END__'].join('\n'),
            }),
          }),
        });
        if (receipt(n, head)?.head === head) green.add(n);
      }
      const tick = await tickLand(deps);
      for (const n of tick.landed) {
        if (!green.has(n)) return simWorldFailure(String(n), 'Landed without GREEN');
        landed.add(n);
      }
    }
    const observed = { windowMinutes: 60, green: green.size, landed: landed.size, landed44761: landed.has(44761), jobs: store.list().length };
    ctx.recorder.event('simkit.metric', observed);
    if (!receipt(44762, 'aeda'.padEnd(40, '0'), true)?.red || landed.has(44762) || observed.jobs !== 44 || launches.size !== 44 ||
        store.list().some(j => j.attempt !== 1 || j.status !== 'done')) {
      return simWorldFailure(JSON.stringify(observed), 'Each ready head must finish once, including RED');
    }
    if (!observed.landed44761 || observed.green < 40 || observed.landed < 30) {
      return simWorldFailure(JSON.stringify(observed), 'Hourly landing targets missed');
    }
    return { ok: true };
  },
}];
