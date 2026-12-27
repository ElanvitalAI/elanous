// MERGED-FILES-PARSE. S: #56495 and #56948 added the same check to one scene on other lines. Q: what if git merges them without a conflict? The names stood there
// twice, the file did not parse, every full check was red for it and main said nothing for seven hours. A: the merged files are parsed before a PR boards, and a
// file main cannot parse becomes a repair goal that names the file and the PR that brought it. Real: git, the boarding check, the reports, the known failures,
// the inbox, the conductor's ledger, the desk's reading of what the check program wrote. Given: that program's one line.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { clashWithMain } from '../../../land-graph/train/clash-before-boarding.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { cheapResult } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { brokenByMerge, mainDoesNotParse, reportBrokenMain } from '../../../land-graph/train/parse-before-land.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fixture } from './BUNDLE-live-fixture.js';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';

const LINES = Array.from({ length: 30 }, (_, i) => `  step(${i});`), CHECK = '  const run = look();', FILE = 'src/scene.ts';
const scene = (at: number | null, more: string[] = []) => ['export function scene() {', ...LINES.slice(0, at ?? 0), ...(at === null ? [] : [CHECK]), ...LINES.slice(at ?? 0), ...more, '}', ''].join('\n');

const mergedFilesParse: SimWorldScenario = {
  id: 'MERGED-FILES-PARSE', title: 'Two PRs that break a file only together do not both land, and a file main cannot parse gets a repair goal with the PR that brought it',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), at = new Date('2026-12-26T02:00:00Z');
    mkdirSync(join(repo, 'src'), { recursive: true });
    // Spread preserves Next's required NODE_ENV type; fromEntries loses it.
    const env = { ...process.env } as typeof process.env;
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', env }).stdout.trim();
    g('init', '-q', '-b', 'main');
    const commit = (from: string | null, files: Record<string, string>, message: string) => {
      if (from) g('checkout', '-q', '--detach', from);
      for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
      g('add', '-A'); g('commit', '-q', '-m', message); return g('rev-parse', 'HEAD');
    };
    const mainIs = (sha: string) => g('update-ref', 'refs/remotes/origin/main', sha), git = gitAt(repo), paths = { repo, stateRoot: root };
    const base = commit(null, { [FILE]: scene(null) }, 'scene (#1)');
    const first = commit(base, { [FILE]: scene(3) }, 'the check, early (#2)'), second = commit(base, { [FILE]: scene(27) }, 'the check, late');
    const other = commit(base, { 'src/other.ts': 'export const other = 1;\n' }, 'beside'), broken = commit(base, { 'src/mine.ts': 'const a = 1; const a = 2;\n' }, 'broken alone');
    // Two independent checks on base may pass. Let the real train try each car against the then-current remote main.
    g('update-ref', 'refs/heads/main', base); g('update-ref', 'refs/pull/2/head', first); g('update-ref', 'refs/pull/3/head', second);
    g('remote', 'add', 'origin', repo); mainIs(base);
    const trainState = join(root, 'train-state'), merged = join(root, 'merged'), land = join(root, 'land.sh');
    writeFileSync(land, `#!/bin/sh\npr="$2"; head="$4"\ngit -C '${repo}' checkout -q main || exit 1\ngit -C '${repo}' merge -q --no-ff -m "land #$pr" "$head" || exit 1\necho "$pr" >> '${merged}'\necho 'OK batch-preflight'\n`);
    const ops = OpsValueStore.open(trainState)!;
    try { for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'source'], ['system_lands.left', 9]] as const) ops.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); } finally { ops.close(); }
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const live = livePorts(policy, { stateRoot: trainState, seatState: root, repo, tools: root, landDirect: ['sh', land], ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'train.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') }, () => {},
      { stateRoot: trainState, reviewHold: () => ({ admit: true, via: 'sim' }) } as unknown as LandDeps,
      { spacingMs: 0, now: Date.now, cooldownUntil: () => 0, wait: async ms => { await Bun.sleep(ms); } });
    const cars: Car[] = [first, second].map((head, i) => ({ pr: i + 2, head, repo, files: [FILE], changedLines: 1, priorRefusals: 0, receipt: 'green' }));
    const attempts: { pr: number; landed: boolean; detail: string }[] = [];
    const ports: TrainPorts = { main: async () => g('rev-parse', 'refs/heads/main'), now: Date.now, ledger: () => {},
      build: (m, cs) => live.build(m, cs), check: async () => ({ verdict: 'green', detail: 'external check' }),
      fast: { cut: () => false, post: async () => undefined, check: async () => ({ verdict: 'green', detail: 'external check' }) },
      land: async (car, receipt, signal, before) => { const result = await live.land(car, receipt, signal, before); attempts.push({ pr: car.pr, landed: result.landed, detail: result.detail }); return result; } };
    for (const car of cars) await runLandTrain([car], ports, policy, { root: join(root, `train-${car.pr}`) });
    const landed = existsSync(merged) ? readFileSync(merged, 'utf8').trim().split('\n').filter(Boolean) : [];
    if (attempts.length !== 2 || landed.length !== 1 || landed[0] !== '2' || attempts[1]?.landed !== false || !attempts[1]?.detail.includes('does not parse'))
      return simWorldFailure(`expected first PR landed and second refused for merged parse; observed ${JSON.stringify({ landed, attempts })}`);
    // The remote stops answering while the car reaches the merge lock; no land command may run.
    g('update-ref', 'refs/pull/8/head', other);
    const blindCar: Car = { ...cars[0]!, pr: 8, head: other, files: ['src/other.ts'] };
    let blindAttempt: { landed: boolean; detail: string } | undefined;
    const blindPorts: TrainPorts = { ...ports, land: async (car, receipt, signal, before) => {
      g('remote', 'set-url', 'origin', join(root, 'unreachable-origin'));
      try { blindAttempt = await live.land(car, receipt, signal, before); return blindAttempt; }
      finally { g('remote', 'set-url', 'origin', repo); }
    } };
    await runLandTrain([blindCar], blindPorts, policy, { root: join(root, 'train-blind') });
    const landedAfterBlind = existsSync(merged) ? readFileSync(merged, 'utf8').trim().split('\n').filter(Boolean) : [];
    if (!blindAttempt || blindAttempt.landed || !blindAttempt.detail.includes('main cannot be read') || landedAfterBlind.join() !== '2')
      return simWorldFailure(`expected unreadable main to stop the car under the merge lock; observed ${JSON.stringify({ blindAttempt, landedAfterBlind })}`);
    mainIs(base); const alone = clashWithMain(paths, 7, second);
    mainIs(first); const together = clashWithMain(paths, 7, second), beside = clashWithMain(paths, 8, other), own = clashWithMain(paths, 9, broken);
    // it landed all the same, as on 12-26: another PR is not stopped by it, and main says it
    const red = commit(first, { [FILE]: scene(3, [CHECK]) }, 'the check, late (#3)'), after = commit(red, { 'src/after.ts': 'export const after = 1;\n' }, 'later (#4)');
    mainIs(after); const stopped = clashWithMain(paths, 8, other);
    let blind = ''; try { brokenByMerge(git, after, 'f'.repeat(40)); } catch { blind = 'throws'; }
    // three checks of other PRs say the same of main, and each of them is GREEN
    const line = JSON.stringify({ head: other, main: after, failures: [], copiesAndDeadCode: { kind: 'measured', ok: true, unparsedOnMain: [{ file: FILE, why: '"run" has already been declared' }] } });
    const read = cheapResult({ kind: 'cheap-check', params: { pr: '8', head: other, main: after } } as unknown as Job, 0, line) as { rc: number | null; receipt?: unknown };
    for (let i = 0; i < 3; i++) reportBrokenMain(root, git, after, read.receipt, at);
    await knownTestTick(root, at, undefined, git);
    const goals = Object.values(readLedger({ dir: loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root) }).goals).map(x => x.goal ?? '');
    // The service of main writes the same line where the screen of the headquarters reads it.
    const age = join(root, 'land-rail', 'main-age.json'), tip = '1'.repeat(40);
    const stop = serveMainStatus(root, { clock: () => new Date(), ready: () => false, check: async () => undefined, gate: { tip: () => tip } as never });
    for (let n = 0; n < 200 && !existsSync(age); n++) await Bun.sleep(25);
    await stop();
    const screen = (JSON.parse(readFileSync(age, 'utf8')) as { summary?: string }).summary === mainDoesNotParse(root).join(' ');
    // A real git merge through the live train door; only the external check and landing device are synthetic.
    const f = fixture(join(root, 'bytes'));
    f.git('checkout', '-qB', 'byte-change', f.main);
    writeFileSync(join(f.repo, 'a.ts'), Buffer.concat([Buffer.from('// '), Buffer.from([0xff, 0xfe]), Buffer.from('\nexport const a = 1;\n')]));
    writeFileSync(join(f.repo, 'b.ts'), 'export const b = 1;\n');
    writeFileSync(join(f.repo, 'c.ts'), 'export const c = 2;\n');
    f.git('add', '.'); f.git('commit', '-qm', 'bytes'); const byteHead = f.git('rev-parse', 'HEAD');
    f.git('update-ref', 'refs/pull/1/head', byteHead);
    const byteCar = { ...f.cars[0]!, head: byteHead, files: ['a.ts', 'b.ts', 'c.ts'] };
    const byteClean = brokenByMerge(gitAt(f.repo), f.main, byteHead);
    const byteLanded = await f.ports.land(byteCar, { main: f.main, commit: byteHead, prs: { 1: byteHead }, checks: FAST_CHECKS });
    const whole = f.git('show', 'refs/heads/main:b.ts') === 'export const b = 1;' && f.git('show', 'refs/heads/main:c.ts') === 'export const c = 2;';
    f.git('checkout', '-qB', 'broken-after', f.main);
    writeFileSync(join(f.repo, 'a.ts'), Buffer.concat([Buffer.from('// '), Buffer.from([0xff]), Buffer.from('\nexport const a = 1;\n')]));
    writeFileSync(join(f.repo, 'z.ts'), 'export const z = ;\n'); f.git('add', '.'); f.git('commit', '-qm', 'broken after bytes');
    const byteBroken = brokenByMerge(gitAt(f.repo), f.main, f.git('rev-parse', 'HEAD'));
    const seen = { screen, alone, together: together?.length, names: !!together?.[0]?.includes(FILE), beside, own: !!own?.[0]?.includes('src/mine.ts'), stopped, blind, rc: read.rc, said: mainDoesNotParse(root).map(l => l.replace(/FU-MAIN-\w+/, 'FU-MAIN')), goals: goals.length,
      goalSays: goals.every(x => x.includes(FILE) && x.includes('brought by #3')), byteClean, landed: byteLanded.landed, merged: f.merged(), whole, brokenAfter: byteBroken.length === 1 && byteBroken[0]!.startsWith('z.ts:') };
    ctx.recorder.event('land.merged-files-parse', seen);
    return JSON.stringify(seen) === JSON.stringify({ screen: true, alone: null, together: 1, names: true, beside: null, own: true, stopped: null, blind: 'throws', rc: 0,
      said: [`Main has a broken file: ${FILE} does not parse on main: "run" has already been declared (brought by #3) · repair FU-MAIN`], goals: 1, goalSays: true, byteClean: [], landed: true, merged: [1], whole: true, brokenAfter: true }) ? { ok: true } : simWorldFailure('a broken file boarded, or main said nothing ' + JSON.stringify(seen));
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  mergedFilesParse,
  { ...mergedFilesParse, id: 'MERGED-FILES-PARSE-COUNTS-BYTES-FU', title: 'Non-UTF-8 bytes preserve later merged files and the PR lands' },
];
