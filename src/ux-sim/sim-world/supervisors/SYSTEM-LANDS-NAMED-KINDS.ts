// SYSTEM-LANDS-NAMED-KINDS (0.4.25). A rule the hand line keeps and the system does not know was skipped in silence: the system landed
// every green PR inside its share. The scene runs the real queue, train and individual lane over real commits at share 100.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { unnamedKindsOf } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const YAML = readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8');
const KEPT = "import { expect, test } from 'bun:test';\ntest('a', () => { expect(1).toBe(1); });\ntest('b', () => { expect(2).toBe(2); });\n";
const SCENE = 'assert.equal(a, 1);\nassert.equal(b, 2);\n';
/** PR → what it changes. 306 is a head this repository does not have. */
const ODD_TEST = 'src/odd\tna\nme.test.ts';
const CHANGES: Record<number, Record<string, string>> = {
  301: { 'docs/guide.md': 'new text\n' },
  302: { 'src/part.ts': 'export const part = 2;\n', 'src/part.test.ts': `${KEPT}test('c', () => {});\n` },
  303: { 'src/other.ts': 'export const other = 1;\n', 'src/part.test.ts': KEPT.split('\n').slice(0, 2).join('\n') + '\n' },
  304: { 'graphs/policies/some.yaml': 'max: 9\n' },
  305: { 'bunfig.toml': '[test]\n' },
  307: { [ODD_TEST]: KEPT.split('\n').slice(0, 2).join('\n') + '\n' },   // git quotes this path unless it is asked for NUL
  308: { 'src/odd\nname.ts': 'export const odd = 1;\n' },
  // LESS-TESTS-MEANS-FEWER-CHECKS: a line written anew, and a check moved to another file, are not a lost check. A scene of the simulator is a test too.
  309: { 'src/part.test.ts': KEPT.replace('toBe(2)', 'toEqual(2)') },
  310: { 'src/part.test.ts': KEPT.split('\n').slice(0, 2).join('\n') + '\n', 'src/moved.test.ts': KEPT.split('\n').slice(0, 1).concat(KEPT.split('\n').slice(2)).join('\n') },
  311: { 'src/ux-sim/scene.ts': SCENE.replace('assert.equal(b, 2);', ''), 'src/part.ts': 'export const part = 3;\n' },
  312: { 'src/part.test.ts': KEPT.replace("test('b'", "test.skip('b'") },
  313: { 'src/part.test.ts': KEPT.replace('toBe(2)', 'toBeTruthy()') },
};

async function ride(scratch: string, useIndividual: boolean, listed = true) {
  const repo = mkdtempSync(join(scratch, 'repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
    git('add', '-A'); git('commit', '-qm', 'sim', '--no-verify');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  const main = commit({ 'src/part.ts': 'export const part = 1;\n', 'src/part.test.ts': KEPT, [ODD_TEST]: KEPT, 'src/ux-sim/scene.ts': SCENE });
  git('update-ref', 'refs/remotes/origin/main', main);
  const heads = new Map<number, string>([[306, 'e'.repeat(40)]]);
  for (const [pr, files] of Object.entries(CHANGES)) { git('checkout', '-q', '--detach', main); heads.set(Number(pr), commit(files)); }
  const cards = new Map([...heads].map(([pr, head]): [number, Car] => {
    const receipt = join(scratch, `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return [pr, { pr, head, receipt, files: [`src/part-${pr}.ts`], changedLines: 1, priorRefusals: 0 }];
  }));
  let named: string | null = null, tick = 0;
  const policy = (): LandTrainPolicy => ({ ...parseLandTrainPolicy(named === null ? YAML : YAML.replace('named: none', `named: '${named}'`)), systemSharePct: 100 });
  const step = policy().intake.holdBackoffSec * 100, now = () => Date.UTC(2026, 11, 22) + tick * step;
  let lines: QueueLine[] = [...cards.keys()].map(pr => ({ pr, note: '' }));
  const rows: Record<string, unknown>[] = [], landed: number[] = [], landedClosed: number[] = [], checked: string[] = [];
  // 304 gets a new head with the same diff while it waits for a person.
  const oldHead = heads.get(304)!; git('checkout', '-q', '--detach', oldHead); git('commit', '-qm', 'same diff', '--allow-empty', '--no-verify');
  const newHead = git('rev-parse', 'HEAD'), short = (head: unknown) => head === newHead ? 'new head' : 'old head';
  const ports: TrainPorts = {
    now, ledger: e => { rows.push(e); }, systemSharePct: () => 100,
    ...(listed ? { unnamedKinds: (car: Car) => unnamedKindsOf(repo, car.head, policy().systemLands) } : {}),
    history: () => useIndividual ? [{ event: 'individual.open', at: new Date(now()).toISOString() }] : [],
    main: async () => main,
    build: async (_m, cars) => ({ merged: [...cars], conflicts: [], commit: 'c'.repeat(40) }),
    check: async () => { throw Error('Expected the fast lane'); },
    fast: { cut: () => false, post: async () => undefined, check: async () => ({ verdict: 'green', detail: 'green' }) },
    verifyReceipt: async c => (checked.push(c.head), { reviewRequired: false, head: c.head, receipt: c.receipt }),
    async land(c) { landed.push(c.pr); return { landed: true, detail: 'merged' }; },
  };
  await serveQueue({
    now, ledger: ports.ledger, workers: () => 1, currentPolicy: policy,
    ...(useIndividual ? { individual: individualLane(ports, scratch) } : {}),
    runTrain: (cars, hooks) => runLandTrain(cars, ports, policy(), { ...hooks, root: join(scratch, 'graph') }),
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); } },
    resolve: async prs => ({ cars: prs.map(pr => cards.get(pr)!), skipped: [] }),
    sameIdentity: () => true,
    wait: () => new Promise<void>(r => setImmediate(r)),
    stop() {
      if (tick === 20) { const car = cards.get(304)!, receipt = `${car.receipt}-new`; mkdirSync(receipt, { recursive: true }); writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr: 304, head: newHead, status: 'GATES_PASS_REVIEW_REQUIRED' })); cards.set(304, { ...car, head: newHead, receipt }); }
      if (tick === 60) { landedClosed.push(...landed); named = 'docs, tests, source, other'; } // DIRECTOR names four kinds while all of them wait
      return ++tick > 120;
    },
  }, policy());
  const asked = rows.filter(r => r.event === 'train.needs-person');
  const waits = asked.map(r => `${r.pr} ${(r.kinds as string[]).join(' ')}${r.pr === 304 ? ` (${short(r.head)})` : ''}`);
  return { landedClosed, landed: landed.sort(), waits: [...new Set(waits)].sort(), rowsPerHead: Math.max(0, ...asked.map(r => asked.filter(q => q.head === r.head).length)), newHeadChecked: checked.includes(newHead) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SYSTEM-LANDS-NAMED-KINDS',
  title: 'The system lands only the kinds of change that were named; everything else waits for a person',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'named-kinds-'));
    try {
      const want = {
        landedClosed: [], landed: [301, 302, 305, 308, 309, 310],
        waits: ['301 docs', '302 source tests', '303 less-tests source tests', '304 policy (new head)', '304 policy (old head)', '305 other', '307 less-tests tests', '308 source', '309 tests', '310 tests', '311 less-tests source tests', '312 less-tests tests', '313 less-tests tests'],
        rowsPerHead: 1, newHeadChecked: true,
      };
      for (const individual of [false, true]) {
        const dir = join(root, String(individual)); mkdirSync(dir);
        const observed = await ride(dir, individual);
        ctx.recorder.event('land.named-kinds', { individual, observed });
        if (JSON.stringify(observed) !== JSON.stringify(want)) return { ok: false, reason: `observed ≠ expected (${individual ? 'individual lane' : 'train'})`, diff: JSON.stringify({ observed, want }) };
      }
      // The same queue without the list: every PR lands at once, the shortened tests too.
      const control = await ride(mkdtempSync(join(root, 'control-')), false, false);
      ctx.recorder.event('land.named-kinds', { control });
      if (control.landedClosed.length !== Object.keys(CHANGES).length + 1 || control.waits.length) return { ok: false, reason: 'the control without the list did not land every PR', diff: JSON.stringify(control) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
