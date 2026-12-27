// SYSTEM-LANDS-THROUGH-THE-CUT: the night of 12-25 again. The cut at 04:00, the publication at 06:00, and the landings of the system between them.
// Real: git, the individual lane, the merge lock, the door under it and the guard of the merge command. Synthetic: the checks and the release's state file.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAST_CHECKS, releaseCuts } from '../../../land-graph/train/fast-lane.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { runCli } from '../../../land-guard/direct-land-identity.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { assert, fixture } from './BUNDLE-live-fixture.js';

const MIN = 60_000;
type Run = { cut?: string; cutMin: number; publish?: string; stopped?: boolean };
/** `cutMin` = minutes since the time of the cut. The publication is two hours after it. */
function release(root: string, version: string, r: Run | string): void {
  const dir = join(root, 'release-graph', version); mkdirSync(dir, { recursive: true });
  if (typeof r === 'string') { writeFileSync(join(dir, 'state.json'), r); return; }
  const cutAt = new Date(Date.now() - r.cutMin * MIN).toISOString();
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ version, clock: { rehearsalAt: cutAt, cutAt, publishAt: new Date(Date.parse(cutAt) + 120 * MIN).toISOString() },
    hardStop: r.stopped ? { at: cutAt, reason: 'called off' } : null, steps: { cut: { status: r.cut ?? 'pending' }, publish: { status: r.publish ?? 'pending' } } }));
}
const RELEASE_FILE = 'src/installer/plain.txt';
const rows = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, any>);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SYSTEM-LANDS-THROUGH-THE-CUT', title: 'From the cut to the publication the system lands as many as before it; only a release file waits, and only for the cut commit',
  async run(ctx) {
    const saved = { root: process.env.OPS_STATE_ROOT, run: process.env.OPS_RUN_DIR };
    try {
      const f = fixture(join(ctx.universeRoot, `${ctx.engine}-cut`), 0, 'normal', { 9: RELEASE_FILE, 10: 'src/installer/other.txt' });
      const at = (version: string, r: Run | string) => release(f.stateRoot, version, r);
      const land = async (name: string, prs: number[], waits: number[] = [], why = 'release-cut') => {
        const r = await f.run(f.cars.filter(c => [...prs, ...waits].includes(c.pr)));
        ctx.recorder.event('cut.night', { name, landed: r.landed.map(l => l.pr), waits: r.sentBack });
        assert(JSON.stringify(r.landed.map(l => l.pr).sort()) === JSON.stringify([...prs].sort()), `${name}: landed ${JSON.stringify(r.landed.map(l => l.pr))}, wanted ${prs} (${JSON.stringify(r.sentBack)})`);
        assert(r.sentBack.length === waits.length && r.sentBack.every(s => s.why.includes(why)), `${name}: ${JSON.stringify(r.sentBack)}`);
      };
      at('0.4.27', { cutMin: -60 });
      await land('an hour before the cut', [1]);
      at('0.4.27', { cutMin: 1, cut: 'running' });
      await land('V1 the cut commit is being made', [2], [9]);
      at('0.4.27', { cutMin: 60, cut: 'done' });
      await land('V1 between the cut and the publication: the release file waits for a person, as on any day', [3], [9], 'may not land protected');

      at('0.4.28', { cutMin: 1, cut: 'running' });
      await land('V4 an urgent release opens while the first is published', [4], [10]);
      at('0.4.28', { cutMin: 45 });
      await land('V2 its cut is held back by the rehearsal and never comes', [5]);
      at('0.4.28', { cutMin: 300, cut: 'done', publish: 'running' }); at('0.4.24', { cutMin: 200, cut: 'done', publish: 'failed' });
      await land('V3 V5 a publication that does not end, and one from an older branch', [6]);
      at('0.4.28', { cutMin: 2, stopped: true }); at('0.4.27', { cutMin: 121, cut: 'done', publish: 'done' });
      await land('V6 a release called off leaves its state behind', [7]);
      at('0.4.28', '{ "version": "0.4.28", "clo');
      await land('V10 a release state that cannot be read', [8]);
      const unread = rows(f.ledgerFile).filter(r => r.event === 'train.release-unread');
      assert(unread.length === 1 && unread[0]!.releases.join() === '0.4.28', `V10: ${JSON.stringify(unread)}`);

      // A release-graph file is not an installer path reserved to a person.
      // Exercise the same system-owned head before and after its cut commit.
      const e = fixture(join(ctx.universeRoot, `${ctx.engine}-release-file`), 0, 'normal', { 9: 'graphs/release-example/plain.txt' });
      e.set('system_lands.named', 'other,policy');
      release(e.stateRoot, '0.4.29', { cutMin: 1, cut: 'running' });
      const during = await e.run([e.cars[0]!, e.cars[8]!]);
      assert(during.landed.map(x => x.pr).join() === '1' && during.sentBack.length === 1 && during.sentBack[0]!.pr === 9 && during.sentBack[0]!.why.includes('release-cut'), `E1 during cut: expected #1 landed and #9 release-cut wait, observed ${JSON.stringify(during)}`);
      assert(e.checks.includes(1), `C1 expected #1 to run the fast checks before landing, observed checks ${JSON.stringify(e.checks)}`);
      release(e.stateRoot, '0.4.29', { cutMin: 2, cut: 'done' });
      const after = await e.run([e.cars[8]!]);
      assert(after.landed.map(x => x.pr).join() === '9', `E1 after cut commit: expected #9 landed, observed ${JSON.stringify(after)}`);

      const max = parseLandTrainPolicy(loadLandTrainPolicyFile()).cutHoldMaxMs;
      assert(max !== undefined && max > MIN, `E2 expected a positive cut hold policy, observed ${max}`);
      const old = fixture(join(ctx.universeRoot, `${ctx.engine}-old-cut`), 0, 'normal', { 9: 'graphs/release-example/plain.txt' });
      old.set('system_lands.named', 'other,policy');
      release(old.stateRoot, '0.4.30', { cutMin: max / MIN + 1, cut: 'running' });
      const expired = await old.run([old.cars[0]!, old.cars[8]!]);
      assert(expired.landed.map(x => x.pr).sort().join() === '1,9' && expired.sentBack.length === 0, `E2 cut older than ${max / MIN} min: expected #1 and #9 landed, observed ${JSON.stringify(expired)}`);

      // Check the exact expiry independently of the fixture's moving clock.
      const boundaryRoot = join(ctx.universeRoot, `${ctx.engine}-cut-boundary`);
      const boundaryDir = join(boundaryRoot, 'release-graph', '0.4.31');
      mkdirSync(boundaryDir, { recursive: true });
      writeFileSync(join(boundaryDir, 'state.json'), JSON.stringify({ clock: { cutAt: '2026-12-25T04:00:00.000Z' }, steps: { cut: { status: 'running' } } }));
      const beforeExpiry = releaseCuts(boundaryRoot, new Date('2026-12-25T04:00:59.999Z'), 60_000);
      const atExpiry = releaseCuts(boundaryRoot, new Date('2026-12-25T04:01:00.000Z'), 60_000);
      assert(JSON.stringify(beforeExpiry) === JSON.stringify({ cutting: ['0.4.31'], unread: [] }), `cut just before expiry: ${JSON.stringify(beforeExpiry)}`);
      assert(JSON.stringify(atExpiry) === JSON.stringify({ cutting: [], unread: [] }), `cut at expiry: ${JSON.stringify(atExpiry)}`);

      // The guard of the merge command asks the same question once more.
      const g = fixture(join(ctx.universeRoot, `${ctx.engine}-guard`), 0, 'normal', { 9: RELEASE_FILE });
      release(g.stateRoot, '0.4.27', { cutMin: 60, cut: 'done' }); release(g.stateRoot, '0.4.24', { cutMin: 1, cut: 'running' }); // V5: an older branch is being cut
      process.env.OPS_STATE_ROOT = g.stateRoot; process.env.OPS_RUN_DIR = join(g.root, 'run');
      const guard = (pr: number) => {
        const car = g.cars[pr - 1]!, dir = join(g.stateRoot, 'land-graph', 'train-receipts'), file = join(dir, `${car.head.slice(0, 12)}.json`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify({ status: 'passed', main: g.main, commit: car.head, epoch: Date.now() / 1000, prs: { [pr]: car.head }, checks: FAST_CHECKS, by: 'land-train' }));
        return runCli(['receipt', file, String(pr), car.head, g.main, '--repo', g.repo]);
      };
      const asked = { plain: guard(1), release: guard(9) };
      const shared = await g.ports.land(g.cars[8]!, { main: g.main, commit: g.cars[8]!.head, prs: { 9: g.cars[8]!.head }, checks: 'ratchet+tsc+isolation' });
      assert(!shared.landed && shared.detail.includes('release-cut'), `the shared train: ${JSON.stringify(shared)}`);
      release(g.stateRoot, '0.4.24', { cutMin: 3, cut: 'done' });
      assert(JSON.stringify({ ...asked, after: guard(9) }) === JSON.stringify({ plain: 0, release: 75, after: 0 }), `guard: ${JSON.stringify(asked)}`);

      // V12: four conditions fail together and the ledger names all four.
      const own = g.cars[0]!, ready = await g.ports.prepareLand!(own, { main: g.main, commit: own.head, prs: { [own.pr]: own.head }, checks: FAST_CHECKS });
      assert(!('result' in ready), `V12: ${JSON.stringify(ready)}`);
      writeFileSync(join(g.stateRoot, 'land-graph', 'holds.json'), JSON.stringify({ [own.pr]: { by: 'OP', reason: 'late hold' } })); g.review(own.pr);
      g.git('update-ref', `refs/pull/${own.pr}/head`, g.cars[1]!.head);
      writeFileSync(join(g.repo, own.files![0]!), 'someone else wrote this file\n'); g.git('add', '.'); g.git('commit', '-qm', 'another landing'); g.git('update-ref', 'refs/heads/main', 'HEAD');
      const merged = await ready.merge(), said = rows(g.ledgerFile).filter(r => r.event === 'train.refused-at-merge' && r.pr === own.pr);
      ctx.recorder.event('cut.refused', { why: said });
      const why: string[] = said[0]?.why ?? [];
      assert(!merged.landed && said.length === 1 && why.length === 4 && ['main moved', 'late hold', 'late review', 'the head moved'].every(name => why.some(w => w.includes(name))), `V12: ${JSON.stringify({ merged, said })}`);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally {
      for (const [key, value] of [['OPS_STATE_ROOT', saved.root], ['OPS_RUN_DIR', saved.run]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  },
}];
