// TRAIN-GATES-WITHOUT-TYPES — 12-23, the last 24 h of the landing train: 107 times no host had room for the types, and the focused tests,
// the build smoke and the ratchets in the same shard were not measured either.
// Real: runLandTrain, runShard, runRemoteCheck, the fast part of scripts/land/tsc-remote.sh, the shipped policies. Replaced: git, ssh, the
// tools the script calls (they only write down that they ran).
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { runLandTrain, type CheckResult, type ShardResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { fastParts } from '../../../land-graph/train/fast-parts.js';
import { loadLandTrainPolicyFile, runShard, livePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCRIPT = join(import.meta.dir, '../../../../scripts/land/tsc-remote.sh');
const policyOf = (apart: boolean): LandTrainPolicy => { const p = parseLandTrainPolicy(loadLandTrainPolicyFile()); if (p.check.typesApart !== true) throw Error('not shipped'); p.check.typesApart = apart; return p; };

/** The runner on a host with this much memory free: which part of the script it asks for. */
function asked(types: boolean, freeGb: number) {
  const args: string[][] = [], kb = (gb: number) => gb * 1048576;
  const io: RemoteIo = { createBundle: () => 'b', copy: () => true, removeLocal() {}, now: () => 0, hostKind: () => 'permanent',
    probe: () => ({ status: 0, stdout: `${kb(64)} ${kb(freeGb)} 0 0` }),
    ssh: (_h, a) => { args.push(a); return { status: 0, stdout: 'TSC_PREFLIGHT result=passed fast=complete types=x src=s main=m head=h\n', stderr: '' }; } };
  const r = runRemoteCheck('tsc', { pr: '1', head: 'h', main: 'm', tree: '/x', hosts: ['a'], fast: true, types }, io, loadLandChecksPolicy());
  return { status: r.status, part: args[0]?.at(-1) ?? null };
}

/** The real script from its first line, in a home folder of its own. Only the tools it calls are replaced: they write their name down. */
function script(part: 'fast' | 'gates', root: string, fails = '') {
  const home = mkdtempSync(join(root, 'gates-')), repo = join(home, 'src'), bin = join(home, '.local/share/elanous/bin'), said = join(home, 'said');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(repo, 'node_modules/typescript'), { recursive: true }); writeFileSync(said, '');
  const tool = (name: string, text: string) => { writeFileSync(join(bin, name), `#!/bin/bash\n${text}\n`); chmodSync(join(bin, name), 0o755); };
  tool('node', 'exit 0');
  tool('bun', `case "$*" in install*) w=install;; -e*) w=focused;; build*) w=smoke;; *tsc-radius*) w=types; echo "TSC_PREFLIGHT result=passed ";; *always-ratchets*) w=ratchets;; *) w=other;; esac; echo $w >> ${said}; [ "$w" = "${fails}" ] && exit 1; exit 0`);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...a], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q'); writeFileSync(join(repo, 'node_modules/typescript/package.json'), '{}'); git('add', '-Af', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'one.md'), 'one\n'); git('add', '-A'); git('commit', '-qm', 'the PR'); const head = git('rev-parse', 'HEAD');
  const r = spawnSync('bash', ['-s', '1', head, main, '-', part], { cwd: home, encoding: 'utf8', input: readFileSync(SCRIPT, 'utf8'), env: { HOME: home, TMPDIR: home, NODE_ENV: 'test', ELN_LAND_SRC_DIRS: 'missing:src' } });
  return { rc: r.status, ran: readFileSync(said, 'utf8').trim().split('\n').join(), line: r.stdout.trim().split('\n').at(-1) ?? '', left: git('worktree', 'list').split('\n').length };
}

/** One shard on a real train path; the command it would run. */
async function shard(kind: 'gates' | 'tsc', root: string, out: { rc: number; out: string }, typesOnly = false) {
  const stateRoot = mkdtempSync(join(root, 'shard-')), envs: Record<string, string | undefined>[] = [];
  const r = await runShard({ ...livePaths(), stateRoot, ledgerFile: join(stateRoot, 'train') }, policyOf(false), kind, { host: 'a', spot: false }, 'c', 'm', [], undefined, undefined, { fast: true, typesOnly, first: true,
    resources: { facts: [{ host: 'a', roles: ['gate'], preemptible: false, hq: false, health: 'healthy', priority: 0, ncpu: 8, load1: 0, loadAt: new Date().toISOString(), memAvailGb: 40, diskFreeMb: 65536, readiness: { at: new Date().toISOString(), verdict: 'ready', failed: [] }, note: null, source: 'ledger' }] as never, ranked: ['a'], slots: null },
    execute: async (_c, _a, o) => { envs.push(o?.env as never); return out; } });
  return { verdict: r.verdict, signature: r.signature, types: envs[0]?.LAND_TRAIN_TYPES ?? null, fast: envs[0]?.LAND_TRAIN_FAST ?? null };
}

type Answer = Partial<ShardResult> & { verdict: ShardResult['verdict'] };
/** Three cars through the real train and the real two-part check; what the two shards answer is the scene. */
async function train(root: string, gates: (cars: readonly number[]) => Answer, types: (cars: readonly number[], hostsOut: ReadonlySet<string>) => Answer) {
  const policy = policyOf(true), landed: number[] = [], rows: Record<string, unknown>[] = []; let main = 0, note = ''; const asked: string[] = [];
  const cars: Car[] = [1, 2, 3].map(pr => ({ pr, head: `h${pr}`, files: [`src/own/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' }));
  const full = (r: Answer): ShardResult => ({ detail: r.verdict, ...r });
  const check = async (on: readonly Car[]): Promise<CheckResult> => { const prs = on.map(c => c.pr); return fastParts({ now: Date.now,
    gates: async () => { asked.push('gates'); return full(gates(prs)); }, types: async left => { asked.push('types'); return full(types(prs, left.excluded)); } }, new Set(), 60_000); };
  const ports: TrainPorts = { now: Date.now, async main() { return `m${main}`; }, async build(b, c) { return { commit: `${b}+${c.map(x => x.pr)}`, merged: [...c], conflicts: [] }; },
    check: async (_c, _m, on) => check(on), ledger: e => { rows.push(e); }, predictor: () => ({ cars: {}, paths: {} }),
    async land(c, receipt) { landed.push(c.pr); main++; note = receipt.unmeasured ?? ''; return { landed: true, detail: '', mergeSha: `s${main}` }; } };
  const r = await runLandTrain(cars, ports, policy, { root: mkdtempSync(join(root, 'train-')) });
  return { landed: landed.sort().join(), culprits: r.culprits.map(c => c.pr).join(), note, asked: asked.join(), named: rows.filter(e => e.event === 'train.unmeasured-lands').map(e => e.what).join() };
}
const NONE: Answer = { verdict: 'unmeasured', detail: 'tsc: no capable host', signature: 'tsc:no-capable-host' }, OK: Answer = { verdict: 'green' };
const TYPE_RED: Answer = { verdict: 'red', detail: 'tsc red', signature: JSON.stringify(['tsc', 1, ['TSC_ERR src/own/2.ts(1,1): error TS2322: x']]), failingFiles: ['src/own/2.ts'] };
const TEST_RED: Answer = { verdict: 'red', detail: 'focused red', signature: JSON.stringify(['gates', 1, ['TSC_ERR FOCUSED_NEW src/own/2.test.ts > x']]), failingFiles: ['src/own/2.ts'] };

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  // a host with room for the gates but not for the types: the gates run there now, the types never did
  'SMALL-HOST': async () => { const now = asked(false, 21), was = asked(true, 21); return (now.status === 'passed' && now.part === 'gates' && was.status === 'unmeasured' && was.part === null) || { now, was }; },
  // edge: too little even for the gates is still no room
  'NO-ROOM': async () => { const r = asked(false, 18); return (r.status === 'unmeasured' && r.part === null) || r; },
  // the real script runs the three and not the types, and says so
  'SCRIPT': async root => { const now = script('gates', root), was = script('fast', root);
    return (now.rc === 0 && now.ran === 'install,focused,smoke,ratchets' && now.left === 1 && now.line.includes('fast=complete types=not-asked') && was.rc === 0 && was.ran === 'install,focused,smoke,types,ratchets' && was.line.includes('types=checked')) || { now, was }; },
  // edge: a red among the three is still a red
  'SCRIPT-RED': async root => { const smoke = script('gates', root, 'smoke'), tests = script('gates', root, 'focused'); return (smoke.rc === 1 && smoke.line.includes('result=failed reason=build-smoke') && tests.rc === 1 && tests.line.includes('reason=focused')) || { smoke, tests }; },
  // edge: the train reads the gates' answer as its own: a red is a red, a missing answer is none; the types shard asks for the types alone
  'SHARD': async root => { const red = await shard('gates', root, { rc: 1, out: 'TSC_ERR fast check failed: build-smoke\nTSC_PREFLIGHT result=failed reason=build-smoke' }), missing = await shard('gates', root, { rc: 2, out: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot' }), types = await shard('tsc', root, { rc: 0, out: '' }, true), old = await shard('tsc', root, { rc: 0, out: '' });
    return (red.verdict === 'red' && red.signature!.includes('build-smoke') && red.types === '0' && red.fast === '1' && missing.verdict === 'unmeasured' && types.fast === null && old.fast === '1' && old.types === null) || { red, missing, types, old }; },
  // no host for the types: the gates are measured, all three land, and the receipt says what was not
  'NO-TYPES-HOST': async root => { const r = await train(root, () => OK, () => NONE); return (r.landed === '1,2,3' && r.note.startsWith('types: ') && r.named === 'types') || r; },
  // edge: without the types, a red test still sends its PR back alone
  'TEST-RED': async root => { const r = await train(root, on => on.includes(2) ? TEST_RED : OK, () => OK); return (r.landed === '1,3' && r.culprits === '2' && r.note === '') || r; },
  // edge: a type error of its own sends that PR back alone
  'TYPE-RED': async root => { const r = await train(root, () => OK, on => on.includes(2) ? TYPE_RED : OK); return (r.landed === '1,3' && r.culprits === '2') || r; },
  // edge: the first host has no result for the types and the second finds the error
  'TYPES-SECOND-HOST': async root => { const r = await train(root, () => OK, (on, out) => !out.has('a') ? { ...NONE, measuredHost: 'a' } : on.includes(2) ? TYPE_RED : OK); return (r.landed === '1,3' && r.culprits === '2') || r; },
  // edge: the gates without a result are a check without a result: asked again, and named as the check when all three land
  'NO-GATES-HOST': async root => { const r = await train(root, () => NONE, () => OK); return (r.landed === '1,2,3' && r.asked === 'gates,types,gates,types' && r.named === 'check' && r.note === NONE.detail) || r; },
  // edge: the types are red with main's own error and the gates have no result: the gates are asked again, and their answer decides
  'MAIN-RED-NO-GATES': async root => { let gates = 0; const own = { ...TYPE_RED, failingFiles: [] }, r = await train(root, on => !on.length ? OK : ++gates === 1 ? NONE : on.includes(2) ? TEST_RED : OK, () => own), never = await train(root, () => NONE, () => own);
    return (r.landed === '1,3' && r.culprits === '2' && never.landed === '1,2,3' && never.named === 'gates') || { r, never }; },
  // edge: after a red, types without a result clear nobody in this train
  'RED-THEN-NO-TYPES': async root => { const r = await train(root, on => on.length === 3 ? { ...TEST_RED, failingFiles: [] } : OK, on => on.length === 3 ? OK : NONE); return (r.landed === '') || r; },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> { const r = await CASES[name]!(root); return r === true ? null : JSON.stringify(r); }
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TRAIN-GATES-WITHOUT-TYPES-${name}`, title: `The train's tests, build and ratchets run without room for the types: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
