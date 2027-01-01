// SimKit units — expectations are literals (never read back from simkit.yaml or the product).
// done-when first: it and sim-evidence import each other, and done-when reads the policy at module load.
import { simEvidenceLine } from '../../judge-butler/done-when.js';
import { evaluateDecisionNode } from '../../graph-runner/decision-node.js';
import { isSimKitRunTarget } from '../../cli/simkit-cli.js';
import { touchedSimScenes } from './touched.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { setOpsRootsForTesting } from '../../instance/test-write-guard.js';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { saveSiteFixture } from '../site-fixtures/site-fixture.js';
import { compareSides, sideNumbers } from './ab.js';
import { goalInstructionHints } from '../../loop-agent/v5/elan-life.js';
import { allocateSimIsolation, simkitHomeSlot, simkitPorts } from './isolation.js';
import { resolveSimKitPackRef } from './pack-ref.js';
import { loadSimKitPolicy, parseSimKitPolicy, SIMKIT_POLICY_FILE } from './policy.js';
import { buildSimKitReceipt, type SimKitReceipt, type SimKitRunRow } from './receipt.js';
import { parseSeeds, simKitDefaultParent } from './run.js';
import { planSimKitScene, sceneFileInAnySpelling, writeSimKitScene } from './scaffold.js';


const dirs: string[] = [];
const tmp = (label: string) => { const dir = mkdtempSync(join(tmpdir(), `simkit-${label}-`)); dirs.push(dir); return dir; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const ISO = { portBase: 50000, portBlock: 4, portSlots: 3, probeHost: '127.0.0.1', lockDir: 'locks', staleLockMs: 1000, stateDir: 'simkit' };
const allFree = async () => true;

describe('hint-free KPI evidence', () => {
  test('goal retry instructions retain their source; plain goals are not hints', () => {
    expect(goalInstructionHints('Summarize the document', 'human')).toEqual([]);
    expect(goalInstructionHints('Repair the PR; ask Claude OP to run the pregate', 'human')).toEqual([
      { kind: 'steer', from: 'human', text: 'ask Claude OP to run the pregate' },
    ]);
    expect(goalInstructionHints('수정; 프리게이트는 Claude OP에게 대행 부탁', 'human')).toEqual([
      { kind: 'steer', from: 'human', text: '프리게이트는 Claude OP에게 대행 부탁' },
    ]);
    expect(goalInstructionHints('Summarize; retry after 500\n다시 시도 해주세요', 'Claude OP')).toEqual([
      { kind: 'steer', from: 'Claude OP', text: 'retry after 500' },
      { kind: 'steer', from: 'Claude OP', text: '다시 시도 해주세요' },
    ]);
  });
  test('only successful runs with explicitly measured zero hints count', () => {
    const runs = [
      { ok: true, metrics: { hints: 0 } }, { ok: true, metrics: { hints: 1 } },
      { ok: false, metrics: { hints: 0 } }, { ok: true, metrics: {} },
      { ok: true, metrics: { hints: NaN } }, { ok: true, metrics: { hints: -1 } },
    ];
    const receipt = { runs, totals: { runs: 6, pass: 5, failures: 1, wallMs: 0, metrics: {} } } as unknown as SimKitReceipt;
    expect(sideNumbers(receipt).hintFreeRuns).toBe(1);
  });
});

describe('SIMKIT-PORT-FIXTURES isolation', () => {
  test('protected temporary roots are not used for sim universes', () => {
    const protectedRoot = tmp('protected');
    setOpsRootsForTesting([protectedRoot]);
    try {
      expect(simKitDefaultParent(join(protectedRoot, 'body', 'tmp'), 'simkit')).toBe(join(homedir(), '.cache', 'simkit'));
      expect(simKitDefaultParent('/var/tmp', 'simkit')).toBe('/var/tmp/simkit');
    } finally { setOpsRootsForTesting(null); }
  });
  test('two parallel runs get disjoint port blocks, own state and config dirs', async () => {
    const parent = tmp('iso'); const locks = tmp('locks');
    const [a, b] = await Promise.all([
      allocateSimIsolation('run-one', parent, ISO, { lockParent: locks, portFree: allFree }),
      allocateSimIsolation('run-two', parent, ISO, { lockParent: locks, portFree: allFree }),
    ]);
    expect(a.ports.length).toBe(4);
    expect(a.ports.some((port) => b.ports.includes(port))).toBe(false);
    expect(a.stateRoot).toBe(join(parent, 'run-one', 'state'));
    expect(b.configDir).toBe(join(parent, 'run-two', 'config'));
    expect(existsSync(a.configDir)).toBe(true);
    expect(a.env().ELANOUS_CONFIG_DIR).toBeUndefined();
    expect(simkitPorts(a.env() as NodeJS.ProcessEnv)).toEqual(a.ports);
    a.release(); b.release();
  });
  test('same run id twice while held → second takes the next slot; released slot is reused', async () => {
    const parent = tmp('iso'); const locks = tmp('locks');
    const first = await allocateSimIsolation('same', parent, ISO, { lockParent: locks, portFree: allFree });
    const second = await allocateSimIsolation('same', parent, ISO, { lockParent: locks, portFree: allFree });
    expect(second.slot).toBe((first.slot + 1) % 3);
    first.release();
    const third = await allocateSimIsolation('same', parent, ISO, { lockParent: locks, portFree: allFree });
    expect(third.slot).toBe(first.slot);
    second.release(); third.release();
  });
  test('a busy port skips the slot · every slot taken → loud error · dead holder lock is taken over', async () => {
    const parent = tmp('iso'); const locks = tmp('locks');
    const home = simkitHomeSlot('busy', 3);
    const busyPort = 50000 + home * 4 + 2;
    const iso = await allocateSimIsolation('busy', parent, ISO, { lockParent: locks, portFree: async (port) => port !== busyPort });
    expect(iso.ports.includes(busyPort)).toBe(false);
    iso.release();
    await expect(allocateSimIsolation('none', parent, ISO, { lockParent: locks, portFree: async () => false })).rejects.toThrow('all 3 port slots are taken');
    mkdirSync(join(locks, 'locks'), { recursive: true });
    const deadHome = simkitHomeSlot('dead', 3);
    writeFileSync(join(locks, 'locks', `slot-${deadHome}.lock`), `999999 ${Date.now()}\n`);
    const taken = await allocateSimIsolation('dead', parent, ISO, { lockParent: locks, portFree: allFree, pidAlive: () => false });
    expect(taken.slot).toBe(deadHome);
    taken.release();
  });
  test('outside a kit run a scene gets no fallback port', () => {
    expect(() => simkitPorts({})).toThrow('no port block');
  });
});

describe('policy · seeds', () => {
  test('repo policy loads; judge numbers flow in', () => {
    const policy = loadSimKitPolicy();
    expect(policy.run.defaultSeeds).toBe(5);
    expect(policy.run.engines).toEqual(['legacy', 'graph']);
    expect(policy.ab.decision.mode).toBe('rule');
    expect(policy.siteFixture.maxBytes).toBe(8_388_608);
    expect(policy.siteFixture.schemes).toEqual(['data', 'file']);
  });
  test('malformed policy is an error, not a default', () => {
    expect(() => parseSimKitPolicy('version: 1\nisolation: {}\nsite_fixture: { max_bytes: 1, schemes: [data] }\nrun: {}\nab: {}\nnew: {}\n')).toThrow('isolation.port_base');
    expect(() => parseSimKitPolicy('version: 2\n')).toThrow('version must be 1');
  });
  test('seed forms', () => {
    expect(parseSeeds('1..5')).toEqual([1, 2, 3, 4, 5]);
    expect(parseSeeds('7')).toEqual([7]);
    expect(parseSeeds('2,9')).toEqual([2, 9]);
    expect(() => parseSeeds('5..1')).toThrow('range is empty');
    expect(() => parseSeeds('a')).toThrow('--seeds must be');
  });
});

function fixturePackRoot(): string {
  const root = tmp('packs');
  mkdirSync(join(root, 'packs', 'alpha'), { recursive: true });
  mkdirSync(join(root, 'packs', 'beta'), { recursive: true });
  writeFileSync(join(root, 'packs', 'alpha', 'shard-one.yaml'), 'schema: 1\nworld: alpha\nscenarios:\n  - { id: A-ONE, module: src/ux-sim/sim-world/alpha/one.ts }\n  - { id: A-TWO, module: src/ux-sim/sim-world/alpha/one.ts }\n');
  writeFileSync(join(root, 'packs', 'beta', 'shard-one.yaml'), 'schema: 1\nworld: beta\nscenarios:\n  - { id: B-ONE, module: src/ux-sim/sim-world/beta/one.ts }\n');
  return root;
}

describe('pack refs', () => {
  test('a shared scene ID still requires a world', () => {
    const packRoot = fixturePackRoot();
    writeFileSync(join(packRoot, 'packs', 'beta', 'other.yaml'),
      'schema: 1\nworld: beta\nscenarios:\n  - { id: A-ONE, module: src/ux-sim/sim-world/beta/other.ts }\n');
    expect(() => resolveSimKitPackRef('A-ONE', { packRoot })).toThrow('ambiguous');
  });

  test('world · world/shard · world/SCENE · shard file · ambiguity', () => {
    const packRoot = fixturePackRoot();
    expect(resolveSimKitPackRef('alpha', { packRoot })).toEqual({ ref: 'alpha', world: 'alpha', scenes: ['A-ONE', 'A-TWO'], kind: 'world' });
    expect(resolveSimKitPackRef('alpha/shard-one', { packRoot }).scenes).toEqual(['A-ONE', 'A-TWO']);
    expect(resolveSimKitPackRef('alpha/A-TWO', { packRoot })).toEqual({ ref: 'alpha/A-TWO', world: 'alpha', scenes: ['A-TWO'], kind: 'scene' });
    expect(resolveSimKitPackRef('B-ONE', { packRoot }).world).toBe('beta');
    expect(resolveSimKitPackRef(join(packRoot, 'packs', 'beta', 'shard-one.yaml'), { packRoot }).scenes).toEqual(['B-ONE']);
    expect(() => resolveSimKitPackRef('shard-one', { packRoot })).toThrow('ambiguous');
    expect(resolveSimKitPackRef('shard-one', { packRoot, world: 'beta' }).scenes).toEqual(['B-ONE']);
    expect(() => resolveSimKitPackRef('gamma/X', { packRoot })).toThrow('not a registered sim world');
    expect(() => resolveSimKitPackRef('alpha/NOPE', { packRoot })).toThrow('no pack shard or scene named NOPE');
  });
});

const row = (scene: string, seed: number, status: SimKitRunRow['status'], metrics: Record<string, number> = {}): SimKitRunRow => ({
  seed, scene, runId: `r-s${seed}-${scene}`, summaryPath: '/x', status, ok: status === 'pass',
  verdicts: { legacy: status === 'fail' ? 'regression' : status, graph: status === 'fail' ? 'regression' : status }, firstDiff: status === 'fail' ? 'boom' : null,
  wallMs: 10, metrics, published: null,
});
const receiptOf = (runs: SimKitRunRow[], extra: Partial<Parameters<typeof buildSimKitReceipt>[0]> = {}): SimKitReceipt =>
  buildSimKitReceipt({ ref: 'w/S', world: 'w', scenes: ['S'], seeds: [...new Set(runs.map((r) => r.seed))], engine: 'both', sourceHead: 'abcdef0123456789abcdef0123456789abcdef01',
    pr: null, cell: null, runs, minSeeds: null, ...extra });

describe('simkit-receipt@1', () => {
  test('green + E4 line the judge reads · digest ignores wall time', () => {
    const r = receiptOf([row('S', 1, 'pass', { calls: 2 }), row('S', 2, 'pass', { calls: 3 })], { cell: 'SIMKIT-AB-COMPARE' });
    expect(r.verdict).toBe('green');
    expect(r.totals.metrics).toEqual({ calls: 5 });
    expect(simEvidenceLine({ id: 'SIMKIT-AB-COMPARE', evidence: r.e4! } as never)).toBe(r.e4);
    const slower = receiptOf([{ ...row('S', 1, 'pass', { calls: 2 }), wallMs: 999 }, row('S', 2, 'pass', { calls: 3 })], { cell: 'SIMKIT-AB-COMPARE' });
    expect(slower.digest).toBe(r.digest);
  });
  test('all registered xfails on a cell produce an expected-red E4 receipt', () => {
    const cell = 'SIMKIT-EXPECTED-RED-EXIT';
    const r = receiptOf([row('S', 1, 'xfail'), row('S', 2, 'xfail')], { cell });
    expect(r.verdict).toBe('expected-red');
    expect(r.totals).toMatchObject({ pass: 0, xfail: 2, failures: 0 });
    expect(r.e4).toContain('expected-red 2 · unexpected 0');
    expect(simEvidenceLine({ id: cell, evidence: r.e4! } as never)).toBe(r.e4);
  });
  test('a failing run is red with its diff · all-xfail is red · --pr needs min seeds', () => {
    const cell = 'SIMKIT-EXPECTED-RED-EXIT';
    const unexpected = receiptOf([row('S', 1, 'xfail'), row('S', 2, 'fail')], { cell });
    expect(unexpected.verdict).toBe('red');
    expect(unexpected.why).toContain('S seed 2: boom');
    expect(unexpected.e4).toBeNull();
    const incomplete = receiptOf([row('S', 1, 'xfail')], { cell, seeds: [1, 2] });
    expect(incomplete.verdict).toBe('red');
    expect(incomplete.e4).toBeNull();
    expect(receiptOf([row('S', 1, 'xfail')]).why).toEqual(['no passing run (1 xfail — a registered red scene is not a pass)']);
    const pr = receiptOf([row('S', 1, 'pass'), row('S', 2, 'pass')], { pr: 7, minSeeds: 5 });
    expect(pr.verdict).toBe('red');
    expect(pr.why).toEqual(['S: 2 passing seed(s) < 5 the judge needs']);
    expect(pr.e4).toBeNull();
    expect(receiptOf([row('S', 1, 'xfail')], { cell, pr: 7, minSeeds: 5 }).verdict).toBe('red');
  });
});

describe('SIMKIT-AB-COMPARE axes · decision node', () => {
  const policy = loadSimKitPolicy();
  const decide = async (a: SimKitReceipt, b: SimKitReceipt) =>
    (await evaluateDecisionNode({ spec: policy.ab.decision, input: compareSides(a, b, policy.ab).input })).choice;
  const side = (metrics: Record<string, number>, status: SimKitRunRow['status'] = 'pass') => receiptOf([row('S', 1, status, metrics)]);
  test('cheaper at equal completion → b-better', async () => {
    expect(await decide(side({ tasks: 2, completed: 2, costUsd: 0.006, timeMs: 4800 }), side({ tasks: 2, completed: 2, costUsd: 0.002, timeMs: 1600 }))).toBe('b-better');
  });
  test('fewer completed → b-regressed even when cheaper', async () => {
    expect(await decide(side({ tasks: 3, completed: 3, costUsd: 0.009 }), side({ tasks: 3, completed: 2, costUsd: 0.003 }))).toBe('b-regressed');
  });
  test('B fails a scene A passes → b-regressed · axes name it', async () => {
    const a = side({}); const b = side({}, 'fail');
    expect(compareSides(a, b, policy.ab).bNewFailures).toEqual(['S@1']);
    expect(await decide(a, b)).toBe('b-regressed');
  });
  test('inside the tie band on every axis → tie', async () => {
    expect(await decide(side({ tasks: 1, completed: 1, costUsd: 0.01, timeMs: 1000 }), side({ tasks: 1, completed: 1, costUsd: 0.0105, timeMs: 1050 }))).toBe('tie');
  });
  test('more hints at equal completion → a-better', async () => {
    expect(await decide(side({ tasks: 1, completed: 1, hints: 0 }), side({ tasks: 1, completed: 1, hints: 1 }))).toBe('a-better');
  });
});

describe('eln sim new scaffold', () => {
  test('three files · red row · scene fails with the red reason · refuses to overwrite', () => {
    const repoRoot = tmp('repo'); const packRoot = join(repoRoot, 'src/ux-sim/worlds');
    const plan = planSimKitScene('demo-world/MY-SCENE', { packRoot, repoRoot, redReason: 'scaffold: not yet', title: 'proves a thing' });
    expect(Object.keys(plan.files).map((f) => f.slice(repoRoot.length + 1)).sort()).toEqual([
      'src/ux-sim/sim-world/demo-world/my-scene.ts', 'src/ux-sim/worlds/expect/demo-world/my-scene.json', 'src/ux-sim/worlds/packs/demo-world/my-scene.yaml']);
    const done = writeSimKitScene('demo-world/MY-SCENE', { packRoot, repoRoot, redReason: 'scaffold: not yet' });
    expect(done.files.length).toBe(3);
    const expectRow = JSON.parse(readFileSync(join(packRoot, 'expect/demo-world/my-scene.json'), 'utf8')) as { entries: Record<string, { expect: string; redReason: string }> };
    expect(expectRow.entries['demo-world/MY-SCENE']).toMatchObject({ expect: 'red', redReason: 'scaffold: not yet' });
    expect(readFileSync(join(repoRoot, 'src/ux-sim/sim-world/demo-world/my-scene.ts'), 'utf8')).toContain("reason: \"scaffold: not yet\"");
    expect(() => writeSimKitScene('demo-world/MY-SCENE', { packRoot, repoRoot, redReason: 'x' })).toThrow('refusing to overwrite');
    expect(() => planSimKitScene('Demo/X', { packRoot, repoRoot, redReason: 'x' })).toThrow('kebab-case');
    expect(() => planSimKitScene('demo/lower', { packRoot, repoRoot, redReason: 'x' })).toThrow('UPPER-KEBAB');
  });
});

describe('eln sim new sees a scene in any spelling', () => {
  test('a scene that stands in upper case is not given a lower-case twin, and the refusal names the file to edit', () => {
    const repoRoot = tmp('repo-twin'); const packRoot = join(repoRoot, 'src/ux-sim/worlds');
    const byHand = join(repoRoot, 'src/ux-sim/sim-world/demo-world/MY-SCENE.ts');
    mkdirSync(dirname(byHand), { recursive: true });
    writeFileSync(byHand, '// written by hand, in upper case\n');
    expect(sceneFileInAnySpelling(join(repoRoot, 'src/ux-sim/sim-world/demo-world/my-scene.ts'))).toBe(byHand);
    expect(sceneFileInAnySpelling(join(repoRoot, 'src/ux-sim/sim-world/demo-world/other-scene.ts'))).toBeNull();
    expect(sceneFileInAnySpelling(join(repoRoot, 'src/ux-sim/sim-world/no-such-world/my-scene.ts'))).toBeNull();
    let said = '';
    try { writeSimKitScene('demo-world/MY-SCENE', { packRoot, repoRoot, redReason: 'x' }); } catch (error) { said = String((error as Error).message); }
    expect(said).toContain('refusing to overwrite src/ux-sim/sim-world/demo-world/MY-SCENE.ts');
    expect(said).toContain('Edit these files');
    expect(said).toContain('differs only in upper and lower case');
    // nothing was written: no twin of the scene, and no pack or expect row beside it
    expect(readdirSync(dirname(byHand))).toEqual(['MY-SCENE.ts']);
    expect(existsSync(join(packRoot, 'packs/demo-world'))).toBe(false);
    expect(existsSync(join(packRoot, 'expect/demo-world'))).toBe(false);
  });
});

describe('sim run routing', () => {
  test('pack refs go to SimKit · scenario files and missing yaml paths stay legacy', () => {
    expect(isSimKitRunTarget('simkit/task-hello', {})).toBe(true);
    expect(isSimKitRunTarget('simkit', {})).toBe(true);
    expect(isSimKitRunTarget('/tmp/missing-scenario.yaml', {})).toBe(false);
    expect(isSimKitRunTarget('scenarios/ux-sim/release-sim-rig.yaml', {})).toBe(false);
    expect(isSimKitRunTarget('src/ux-sim/worlds/packs/simkit/task-hello.yaml', {})).toBe(true);
    expect(isSimKitRunTarget(undefined, { seeds: '1..2' })).toBe(false);
  });
});

describe('sim run --touched', () => {
  test('scenes on the change own lines, grouped by world · a prose mention outside scene paths binds nothing', () => {
    const index = new Map([['TASK-HELLO', 'simkit'], ['TASK-HELLO-NO-GUESS', 'simkit'], ['W-ONE', 'worker']]);
    const diff = [
      'diff --git a/src/ux-sim/worlds/packs/simkit/task-hello.yaml b/src/ux-sim/worlds/packs/simkit/task-hello.yaml',
      '+++ b/src/ux-sim/worlds/packs/simkit/task-hello.yaml',
      '+  - id: TASK-HELLO-NO-GUESS',
      'diff --git a/docs/notes.md b/docs/notes.md',
      '+++ b/docs/notes.md',
      '+ W-ONE is mentioned here',
    ].join('\n');
    const touched = touchedSimScenes('origin/main', { diff, index });
    expect(touched.byWorld).toEqual({ simkit: ['TASK-HELLO-NO-GUESS'] });
    expect(touched.total).toBe(1);
    expect(touched.cap).toBe(6);
  });
});


test('site fixture uses policy file scheme only inside the asset pack', () => {
  const root = tmp('site-policy'); const src = join(root, 'src'); mkdirSync(src);
  writeFileSync(join(src, 'image.png'), 'image');
  writeFileSync(join(src, 'index.html'), `<img src="${pathToFileURL(join(src, 'image.png')).href}">`);
  expect(saveSiteFixture(src, join(root, 'out')).status).toBe('saved');
  writeFileSync(join(src, 'index.html'), `<img src="${pathToFileURL(join(root, 'outside.png')).href}">`);
  expect(saveSiteFixture(src, join(root, 'out2')).status).toBe('rejected');
});

test('site fixture policy follows isolation with the required size and scheme keys', () => {
  const text = readFileSync(SIMKIT_POLICY_FILE, 'utf8');
  const policy = parseYaml(text) as Record<string, Record<string, unknown>>;
  const keys = Object.keys(policy);
  expect(keys[keys.indexOf('isolation') + 1]).toBe('site_fixture');
  expect(policy.site_fixture.size_limit).toBe(8388608);
  expect(policy.site_fixture.allowed_schemes).toEqual(['data', 'file']);
  expect(() => parseSimKitPolicy(text.replace('size_limit: 8388608', 'size_limit: 1'))).toThrow('site_fixture.size_limit');
  expect(() => parseSimKitPolicy(text.replace('allowed_schemes: [data, file]', 'allowed_schemes: [data]'))).toThrow('site_fixture.allowed_schemes');
});

test('site fixture policy rejects unsupported schemes and its supported schemes work on save', () => {
  const text = readFileSync(SIMKIT_POLICY_FILE, 'utf8');
  expect(parseSimKitPolicy(text).siteFixture.schemes).toEqual(['data', 'file']);
  expect(() => parseSimKitPolicy(text.replace(/^  schemes:\s*\[[^\]]*\]/m, '  schemes: [data, file, ftp]'))).toThrow('site_fixture.schemes');
  const root = tmp('site-schemes'); const src = join(root, 'src'); mkdirSync(src);
  writeFileSync(join(src, 'index.html'), '<img src="data:image/png;base64,aW1hZ2U=">');
  expect(saveSiteFixture(src, join(root, 'data')).status).toBe('saved');
  writeFileSync(join(src, 'index.html'), '<img src="ftp://example.com/image.png">');
  const rejected = saveSiteFixture(src, join(root, 'ftp'));
  expect(rejected.status).toBe('rejected');
  if (rejected.status === 'rejected') expect(rejected.references).toContain('ftp://example.com/image.png');
});
