// REVIEWED-PATHS-LAND-BY-SYSTEM. S: on 12-24 the hand line landed 21 PRs of the check desk, spot repair and the rail, and 13 that touched the public list, only because
// a person was asked for. Q: may the system land them, and nothing beside them? A: a review of this very head without a core or a security finding stands for the
// person on the named paths; a line that keeps a file out of the public copy needs nobody. Every other row is one way to be wrong.
// Real: the shipped policy, the kinds, the saved review, the queue, the merge step under its lock. Given: GitHub's answer, the check, the land command.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setHold } from '../../../land-graph/land-graph.js';
import { systemTakes } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const DESK = 50601, REPAIR = 50602, RAIL = 50603, OLD_REVIEW = 50604, CORE = 50605, SECURITY = 50606, HELD = 50607, PURGE = 50608, BUDGET = 50609, KEYS = 50610, RAIL_INSTALL = 50611, GATE = 50612, ELSEWHERE = 50613, CUSTOMER = 50614;
const FILES: Record<number, string> = { [DESK]: 'src/kit/gate-desk/one.ts', [REPAIR]: 'src/worker/spot-repair.ts', [RAIL]: 'src/loops/rail-landing.ts', [OLD_REVIEW]: 'src/kit/gate-desk/two.ts', [CORE]: 'src/kit/gate-desk/three.ts',
  [SECURITY]: 'src/kit/gate-desk/four.ts', [HELD]: 'src/kit/gate-desk/five.ts', [PURGE]: 'src/kit/gate-desk/purge-jobs.ts', [BUDGET]: 'src/kit/gate-desk/budget.ts', [KEYS]: 'src/kit/gate-desk/ssh-keys.ts', [RAIL_INSTALL]: 'src/loops/rail-install.ts',
  [GATE]: 'src/land-graph/one.ts', [ELSEWHERE]: 'src/llm/relay-one.ts', [CUSTOMER]: 'src/cli/rail-customerProfile.ts' };
const LIST = 'release/public-export.yaml', BASE = 'include:\n  - src/**\nexclude:\n  - src/private/**\n  # a word\n  - docs/**\nreplace:\n  one: two\n';
const PUBLIC: Record<string, [text: string, lands: boolean]> = {
  addsOut: [BASE.replace('  - docs/**', '  - docs/**\n  - src/ux-sim/one.ts # a desktop scene\n  # why\n  - src/ux-sim/two*'), true],
  addsIn: [BASE.replace('  - src/**', '  - src/**\n  - apps/desktop/one.ts'), false],
  takesAway: [BASE.replace('  - src/private/**\n', ''), false], changes: [BASE.replace('src/private/**', 'src/private/one'), false],
  bothWays: [BASE.replace('  - src/**', '  - src/**\n  - apps/**').replace('  - docs/**', '  - docs/**\n  - a.ts'), false], other: [BASE + '  three: four\n', false], negates: [BASE.replace('  - docs/**', "  - docs/**\n  - '!src/private/one.ts'"), false],
  newHead: [BASE.replace('  - docs/**', '  - docs/**\ninclude:\n  - src/private/**'), false],
};
async function open(root: string, more: Record<number, string> = FILES) {
  mkdirSync(root, { recursive: true }); const w = await world(root, '100', more); w.setNow('system_share_pct', 100); await w.set('system_lands.named', 'docs,tests,source,policy');
  const reviews = join(w.paths.stateRoot, 'review-results'), file = (pr: number) => join(reviews, `pr-${pr}-${w.heads.get(pr)!.slice(0, 12)}.json`); cpSync(join(w.dir, 'config', 'review-results'), reviews, { recursive: true });
  const note = (pr: number, more: Record<string, unknown>) => writeFileSync(file(pr), JSON.stringify({ ...JSON.parse(readFileSync(file(pr), 'utf8')) as object, ...more }));
  return { ...w, file, note, ask: (pr: number) => systemTakes(w.paths, pr, w.heads.get(pr)!.slice(0, 12)) };
}
/** The real list of main and one PR that writes it anew, with a source file beside it. */
async function publicList(root: string, text: string) {
  const w = await open(root, { [DESK]: LIST }), git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: w.paths.repo, encoding: 'utf8' }).trim();
  const commit = (body: string, from: string) => { git('checkout', '-q', '-f', '--detach', from); mkdirSync(join(w.paths.repo, 'release'), { recursive: true }); writeFileSync(join(w.paths.repo, LIST), body); git('add', '-A'); git('commit', '-qm', 'list'); return git('rev-parse', 'HEAD'); };
  const main = commit(BASE, w.main()); git('update-ref', 'refs/remotes/origin/main', main); const head = commit(text, main);
  return systemTakes(w.paths, DESK, head);
}
async function run(root: string) {
  const w = await open(join(root, 'all')), all = Object.keys(FILES).map(Number); rmSync(w.file(OLD_REVIEW));
  w.note(CORE, { mustFix: ['one'] }); w.note(SECURITY, { securityFindings: ['one'] }); setHold(w.paths.stateRoot, HELD, 'wait', 'OP');
  // the question of the hand line: a review still to come is the system's to wait for, one that found something is not
  const asked = Object.fromEntries(all.map(pr => [pr, w.ask(pr) === '']).filter(([, ours]) => ours).map(([pr]) => [pr, true])), r = await serve(w, all);
  const got: Record<string, unknown> = { asked: Object.keys(asked).map(Number), merged: r.merged };
  // set aside without its review; the review comes, and the same head lands
  const late = await open(join(root, 'late')), kept = readFileSync(late.file(DESK), 'utf8'); rmSync(late.file(DESK));
  got.late = (await serve(late, [DESK], { opens: true, opensOn: 'train.needs-person', open: () => { writeFileSync(late.file(DESK), kept); return true; } })).merged;
  const off = await open(join(root, 'off')); off.setNow('system_lands.reviewed.on', 0); got.off = [(await serve(off, [DESK])).merged, off.ask(DESK)];
  got.list = Object.fromEntries(await Promise.all(Object.entries(PUBLIC).map(async ([name, [text]]) => [name, await publicList(join(root, name), text) === ''])));
  return got;
}
const WANT = { asked: [DESK, REPAIR, RAIL, OLD_REVIEW, HELD], merged: [DESK, REPAIR, RAIL].join(), late: String(DESK), off: ['', 'person: the system may not land protected'], list: Object.fromEntries(Object.entries(PUBLIC).map(([k, [, lands]]) => [k, lands])) };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'REVIEWED-PATHS-LAND-BY-SYSTEM', title: 'A clear review of this head stands for the person on the named paths, and a line that keeps a file private needs nobody', async run(ctx) {
  const got = await run(ctx.universeRoot); ctx.recorder.event('land.reviewed-paths', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the system lands another set of PRs', diff: JSON.stringify({ got, want: WANT }) };
} }];
