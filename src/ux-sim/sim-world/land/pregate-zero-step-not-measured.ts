// PREGATE-ZERO-STEP-NOT-MEASURED — 12-23: 24 spots without one small file ended every pregate with «FileNotFoundError» and no step,
// and each was written as the PR's own red. The real receipt reader and the real land tick run here; only the launch is recorded.
import { createHash } from 'node:crypto';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redReceipts } from '../../../cli/land-graph-cli.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { classifyPregateRed } from '../../../kit/fleet-conductor/pregate-red.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Step = { name: string; exit: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-ZERO-STEP-NOT-MEASURED',
  title: 'A run that ended before any check is measured again on another server, and returned only when a second server stops the same way',
  async run(ctx) {
    const root = ctx.universeRoot;
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const lane = pregateLaneDir('PREGATE-RED', root);
    let at = Date.parse('2026-12-23T07:00:00Z') / 1000;
    const dirs: string[] = [];
    const seal = (pr: PrInfo, host: string, failure: string, steps: Step[]) => {
      const dir = join(lane, `${pr.number}-${pr.head.slice(0, 12)}-${host}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ schema: 1, tool: 'A161', pr: pr.number, head: pr.head, host, status: 'RED', failure, steps, focused: [] }));
      utimesSync(join(dir, 'receipt.json'), at, at);
      at += 60;
      dirs.push(dir);
    };
    const make = (number: number): PrInfo => ({
      number, head: number.toString(16).padEnd(40, 'a'), state: 'OPEN', base: 'main', draft: false,
      title: 'Ready change', author: 'TC', files: [`src/mod-${number}.ts`],
    });
    const tick = async (pr: PrInfo) => {
      const launched: (string | undefined)[] = [];
      const deps: LandDeps = {
        now: () => new Date(at * 1000), stateRoot: join(root, `state-${pr.number}`), mode: 'live', slots: 1, org: { path: org },
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (n, h) => redReceipts(dirs, h, n)[0] ?? null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
        finisher: { launchPregate: (_p, o) => { launched.push(o?.avoidHost); return { ok: true, pid: 1 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
      };
      const d = (await tickLand(deps)).decisions[0];
      return { action: d?.action, cls: d?.cls, why: d?.why ?? '', launched };
    };
    const ok = { name: 'fetch-main', exit: 0 };
    const got: Record<string, unknown> = {};
    const want: Record<string, unknown> = {};
    const see = async (name: string, pr: PrInfo, expected: unknown[]) => {
      const r = await tick(pr);
      ctx.recorder.event('decision', { name, ...r });
      got[name] = [r.action, r.cls, r.launched]; want[name] = expected;
      return r.why;
    };

    // The name of the failure does not matter: no step ran.
    const missing = make(52206);
    seal(missing, 'spot-a', 'FileNotFoundError', []);
    await see('no step', missing, ['wait', 'no-receipt', ['spot-a']]);
    seal(missing, 'spot-b', 'FileNotFoundError', []);
    const why = await see('same reason on two servers', missing, ['refuse', 'pregate-red', []]);
    got.names = why.includes('spot-a') && why.includes('FileNotFoundError'); want.names = true;
    got.secondHostNamed = why.includes('spot-b'); want.secondHostNamed = true;

    // Two servers stopped for different reasons: neither says anything about the PR.
    const mixed = make(52205);
    seal(mixed, 'spot-a', 'FileNotFoundError', []);
    seal(mixed, 'spot-b', 'OFFICIAL_GUARD_MISSING', []);
    await see('different reasons', mixed, ['wait', 'no-receipt', ['spot-b']]);

    // Bringing the code to the server failed: no check ran either.
    const fetch = make(52201);
    seal(fetch, 'spot-a', 'fetch-head_RED', [ok, { name: 'fetch-head', exit: 128 }]);
    await see('setup step', fetch, ['wait', 'no-receipt', ['spot-a']]);

    // 12-24: a spot whose main was older than the base of the PR. Every step went well, and five such reds became repair goals with nothing to repair.
    const oldMain = make(53556);
    seal(oldMain, 'spot-a', 'LAND_BASE_NOT_MAIN_ANCESTOR', [ok, { name: 'diff-check', exit: 0 }]);
    await see('old main of the server', oldMain, ['wait', 'no-receipt', ['spot-a']]);
    // The fleet reads the same receipts: 'host' measures again on another server, 'defect' starts a repair.
    const fleet = (failure: string) => {
      const receipt = JSON.stringify({ status: 'RED', pr: 53556, head: oldMain.head, failure, steps: [ok, { name: 'diff-check', exit: 0 }] });
      return classifyPregateRed(createHash('sha256').update(receipt).digest('hex'), receipt, '', 53556, oldMain.head);
    };
    got.fleet = [fleet('LAND_BASE_NOT_MAIN_ANCESTOR'), fleet('ISOLATION_DELTA_RED')]; want.fleet = ['host', 'defect'];

    // A run that did reach the PR keeps its red, with or without a failed step.
    const real = make(52193);
    seal(real, 'spot-a', 'ISOLATION_DELTA_RED', [ok, { name: 'diff-check', exit: 0 }]);
    await see('ran and red', real, ['refuse', 'pregate-red', []]);
    const typed = make(52191);
    seal(typed, 'spot-a', 'rules-and-ratchets_RED', [ok, { name: 'rules-and-ratchets', exit: 1 }]);
    got.typed = (await tick(typed)).cls; want.typed = 'pregate-red';

    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ got, want }), 'A run that never reached the PR was judged as the PR');
  },
}];
