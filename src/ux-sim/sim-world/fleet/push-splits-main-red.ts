// PUSH-MAIN-RED — 12-23 17:34: the first subagent that walked the graph had its cuts red one by one and was refused at the push, because another
// landing had broken a rule on main nine minutes before. It then repaired what was not its own. Real: the shipped push hook, git, bun and the
// comparison every gate uses. Given: a small repository whose main is red, and what the goal's commit adds to it.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), READER = 'src/kit/gate-desk/failure-compare.ts';
/** One rule over places.json, as the ratchets are: the test has one name, whatever number of places break it. */
const RULE = `import { expect, test } from 'bun:test';\nimport { readFileSync } from 'node:fs';
test('one door for every start', () => { expect(JSON.parse(readFileSync('places.json', 'utf8'))).toEqual([]); });
test('no other rule', () => { expect(readFileSync('other.txt', 'utf8').trim()).toBe('ok'); });\n`;

function push(root: string, main: Record<string, string>, change: Record<string, string>) {
  const repo = join(root, 'repo'), remote = join(root, 'remote.git'), env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: join(root, 'tmp') };
  for (const key of GIT_LOCATION_ENV_KEYS) delete env[key];
  mkdirSync(join(root, 'tmp'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: existsSync(repo) ? repo : root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (files: Record<string, string>) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); } git('add', '-A'); git('commit', '-qm', 'step'); };
  git('init', '-q', '--bare', remote); git('init', '-q', '-b', 'main', repo); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid'); git('remote', 'add', 'origin', remote);
  mkdirSync(dirname(join(repo, READER)), { recursive: true }); copyFileSync(join(REPO, READER), join(repo, READER));
  put({ 'scripts/ratchets/always-ratchets.test.ts': "import { test } from 'bun:test';\ntest('ratchets', () => {});\n", 'test/rules-contract.test.ts': RULE, 'scripts/ci-isolation-hardcode-gate.ts': 'process.exit(0);\n',
    'scripts/ci-typecheck-changed.ts': 'process.exit(0);\n', 'places.json': '[]', 'other.txt': 'ok', ...main });
  git('push', '-q', 'origin', 'main'); const hooks = installCapsulePush(repo)!; put({ 'work.ts': 'export {};\n', ...change });
  const r = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/goal'], { cwd: repo, env, encoding: 'utf8' });
  return { pushed: r.status === 0 && git('ls-remote', 'origin', 'refs/heads/goal') !== '', told: r.stderr.includes('red-on-base'), refusal: pushFeedback(hooks)?.message ?? null,
    noted: existsSync(join(hooks, 'red-on-base')) && readFileSync(join(hooks, 'red-on-base'), 'utf8').trim() !== '', left: git('worktree', 'list').split('\n').length - 1 + readdirSync(join(root, 'tmp')).filter(x => x.startsWith('push-base-')).length };
}
const RED = { 'places.json': '["another-landing.ts"]' };
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'GOES-ON': { title: 'A rule that is red on the base in the same way does not refuse the push, and the push says so', run: root => {
    const r = push(root, RED, {}); return (r.pushed && r.told && r.noted && r.refusal === null && r.left === 0) || r; } },
  'OWN-RED': { title: 'A failure the goal made itself still refuses the push', run: root => {
    const r = push(root, {}, RED); return (!r.pushed && !!r.refusal?.includes('(fail) one door for every start') && r.left === 0) || r; } },
  'SAME-NAME': { title: 'The rule was red already and the goal breaks it in one more place: the push is refused', run: root => {
    const r = push(root, RED, { 'places.json': '["another-landing.ts","mine.ts"]' }); return (!r.pushed && !!r.refusal && !r.told) || r; } },
  'ONE-OF-TWO': { title: 'One failure of the base and one of the goal: the push is refused', run: root => {
    const r = push(root, RED, { 'other.txt': 'broken' }); return (!r.pushed && !!r.refusal?.includes('(fail) no other rule')) || r; } },
  'BASE-UNMEASURED': { title: 'When the base cannot be measured the push is refused as before', run: root => {
    const r = push(root, { ...RED, [READER]: 'throw new Error("unreadable");\n' }, {}); return (!r.pushed && !!r.refusal && r.left === 0) || r; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): string | null => { const r = CASES[name]!.run(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `PUSH-MAIN-RED-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('push-main-red', { ok: !red }); return red ? simWorldFailure('the red of main was not told from the red of the goal', red) : { ok: true }; } }));
