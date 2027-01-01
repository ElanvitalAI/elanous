// GUARDED-REPAIR-BY-THE-FLEET — 12-31 08:30: 249 repairs waited for a server with a login and there was none, 130 of them because their pull request
// touches the desktop app or remote control. The fleet may now repair its own ones when every guarded file only draws or decides a screen.
// Real: the place, harvest and ship nodes, HQ's checks and its push between four git repositories, the review gate, the receipt doors, the system's door
// and DIRECTOR's rulings file. Synthetic: the body's commits, the review files and the list of pull requests.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { guardedRepairBetween } from '../../../kit/receipt-identity/guarded-mark.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { readByDirector } from '../../../land-graph/train/director-read.js';
import { systemDoor, trainPolicyReader } from '../../../land-graph/train/live.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';
import { git, world } from './repair-goals-go-to-subagents.js';

const VIEW = 'apps/desktop/src/shell/side-list.ts', REMOTE = 'src/rtcu/multi-os/picture-size.ts', BRANCH = 'fleet/part-42', PART = 'src/part.py';
/** Everything DIRECTOR named as staying, one file each. */
const STAYS = ['apps/desktop/src/first-run-install.ts', 'apps/desktop/src/auto-update.ts', 'apps/desktop/src/win-sign-update.ts', 'apps/desktop/src/service-recovery.ts', 'apps/desktop/scripts/build.ts', 'src/rtcu/multi-os/guest-worker.ts',
  'src/rtcu/cross-os-live.ts', 'src/exec-requests/run.ts', 'apps/desktop/src/browser-login.ts', 'apps/desktop/src/vault-sync-view.ts', 'apps/desktop/src/credit-view.ts', 'apps/desktop/src/delete-chat.ts', 'apps/desktop/src/browser-permissions.ts', 'apps/desktop/src/browser-pane.ts'];
const scene = (id: string, title: string, body: (root: string) => Promise<unknown>): SimWorldScenario => ({ id: `GUARDED-REPAIR-BY-THE-FLEET-${id}`, title, async run(ctx) {
  const before = getTestStateRoot(); setTestStateRoot(join(ctx.universeRoot, 'test-state'));
  try { ctx.recorder.event('guarded-repair', { seen: await body(ctx.universeRoot) }); return { ok: true as const }; }
  catch (e) { return { ok: false as const, reason: 'a guarded pull request was repaired or proved in a way nobody allowed', diff: String(e instanceof Error ? e.message : e).replace(/\s+/gu, ' ').slice(0, 1500) }; }
  finally { setTestStateRoot(before ?? null); }
} });
const put = (folder: string, file: string, text: string): void => { mkdirSync(dirname(join(folder, file)), { recursive: true }); writeFileSync(join(folder, file), text); git(folder, ['add', '-A']); git(folder, ['commit', '-qm', `body: ${file}`]); };

/** The fleet's own pull request changes `file`; a body repairs it with `own`. */
async function repaired(root: string, file: string, own: (folder: string) => void, before?: (w: Awaited<ReturnType<typeof world>>) => void) {
  const w = await world(root, { 42: { branch: BRANCH, file, text: 'first\n' } });
  before?.(w);
  const old = w.tip(BRANCH), [x] = w.placed();
  if (x) { w.answer(x, own); await w.harvest(); }
  const head = w.tip(BRANCH), hq = gitAt(w.at('hq'));
  hq(['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  return { w, x, old, head, hq, pushed: head !== old };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('PUSHED', 'A screen file of the desktop app or of remote control is repaired by a light body and pushed with the mark; what installs, signs in, pays, deletes or runs elsewhere is not', async root => {
    for (const [name, file] of [['desktop', VIEW], ['remote', REMOTE]] as const) {
      const r = await repaired(join(root, name), file, f => put(f, file, 'repaired\n')), told = r.x?.goals[0]?.goal ?? '';
      assert.deepEqual([r.x?.kind, r.pushed, r.w.show(BRANCH, file), guardedRepairBetween(r.hq, r.old, r.head)], ['subagent', true, 'repaired\n', true], `${name} ${r.w.log().slice(-900)}`);
      assert.ok(told.includes('HQ refuses this repair when it touches one file more'), 'the body is told the limit');
      assert.equal(r.hq(['diff', '--name-only', `${r.head}^`, r.head]).stdout, '', 'the mark changes no file');
      const row = r.w.log().trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>).find(x => x.kind === 'guarded-repair-pushed');
      assert.deepEqual([row?.pr, row?.from, row?.head, row?.guarded], [42, r.old, r.head, [file]]);
    }
    // The ordinary repair of an unguarded pull request is as it was: no mark.
    const plain = await repaired(join(root, 'plain'), PART, f => put(f, PART, 'repaired\n'));
    assert.deepEqual([plain.pushed, guardedRepairBetween(plain.hq, plain.old, plain.head)], [true, false]);
    for (const [i, file] of STAYS.entries()) {
      const w = await world(join(root, `stays-${i}`), { 42: { branch: BRANCH, file } });
      assert.deepEqual([w.placed().filter(x => x.kind === 'subagent').length, w.row().notLight?.includes(file)], [0, true], `${file} ${w.row().notLight}`);
    }
    // A free file does not cover a kept one beside it, and a branch that is not the fleet's keeps the rule of before.
    const both = await world(join(root, 'both'), { 42: { branch: BRANCH, file: VIEW } }); both.push(BRANCH, STAYS[1]!, 'x\n');
    const seat = await world(join(root, 'seat'), { 42: { branch: 'fix/by-a-person', file: VIEW } });
    assert.deepEqual([both.placed().filter(x => x.kind === 'subagent').length, both.row().notLight?.includes(STAYS[1]!), seat.placed().filter(x => x.kind === 'subagent').length], [0, true, 0]);
    return 'pushed';
  }),
  scene('ONE-FILE-MORE', 'A repair of a guarded pull request that touches one file more, even a test, is refused at HQ before the push', async root => {
    const tries: [string, (folder: string) => void][] = [
      ['a product file', f => { put(f, VIEW, 'repaired\n'); put(f, 'src/shared.py', 'and this\n'); }],
      ['a new test', f => { put(f, VIEW, 'repaired\n'); put(f, 'apps/desktop/src/shell/side-list.test.ts', 'new\n'); }],
      ['another screen file', f => { put(f, VIEW, 'repaired\n'); put(f, 'apps/desktop/src/shell/other-list.ts', 'new\n'); }],
      ['a kept file', f => { put(f, VIEW, 'repaired\n'); put(f, STAYS[0]!, 'new\n'); }],
    ];
    for (const [name, own] of tries) {
      const r = await repaired(join(root, name.replaceAll(' ', '-')), VIEW, own);
      assert.deepEqual([r.x?.kind, r.pushed, r.w.row().isolationLevel, /"why":"the repair touched: /u.test(r.w.log())], ['subagent', false, 'L3', true], `${name} ${r.w.log().slice(-900)}`);
    }
    // An unguarded pull request whose repair goes into a guarded screen file gets no way in by it.
    const into = await repaired(join(root, 'into'), PART, f => put(f, VIEW, 'new\n'));
    assert.deepEqual([into.pushed, into.w.row().isolationLevel], [false, 'L3']);
    // What came with main is not the repair's.
    const main = await repaired(join(root, 'main'), VIEW, f => { git(f, ['fetch', '-q', 'origin']); git(f, ['merge', '-q', '--no-edit', 'origin/main']); put(f, VIEW, 'repaired\n'); }, w => w.push('main', 'src/shared.py', 'main went on\n'));
    assert.deepEqual([main.pushed, main.w.show(BRANCH, 'src/shared.py')], [true, 'main went on\n'], main.w.log().slice(-900));
    return 'refused';
  }),
  scene('NOTHING-OLD-COUNTS', 'No GREEN, review or ruling of the head before the repair counts for the repaired one: it needs its own review and is a person\'s to land', async root => {
    // The hardest case: the repair changes nothing of the pull request itself, so every door that compares changes would call the two heads the same.
    const r = await repaired(join(root, 'same'), VIEW, f => { git(f, ['fetch', '-q', 'origin']); git(f, ['merge', '-q', '--no-ff', '--no-edit', 'origin/main']); }, w => w.push('main', 'src/shared.py', 'main went on\n'));
    assert.equal(r.pushed, true, r.w.log().slice(-900));
    const repo = r.w.at('hq'), unmarked = `${r.head}^`, bare = r.hq(['rev-parse', unmarked]).stdout.trim(), state = join(root, 'land'), config = join(root, 'config'), seat = join(root, 'seat-home', 'seat-state');
    const id = createReceiptIdentity({ git: r.hq, policy: loadReceiptIdentityPolicy }), kinds = ['pregate-green', 'review-clear', 'waiver'] as const;
    assert.deepEqual(kinds.map(k => id.carries(k, r.old, bare).same), [true, true, true], 'without the mark all of them carry: the scene can tell the difference');
    assert.deepEqual(kinds.map(k => id.carries(k, r.old, r.head).same), [false, false, false]);
    assert.deepEqual([id.same(r.old, r.head).same, id.carries('review-fail', r.old, r.head).same, id.key(r.head)], [false, true, null], 'a failed review still stands');
    for (const kind of ['pregate-green', 'review-clear', 'cheap-check']) {
      const ask = (head: string) => carryReceipt({ repo, stateRoot: state, pr: 42, kind, oldHead: r.old, newHead: head, inspectOnly: true });
      assert.equal(ask(r.head).verdict, 'rerun', kind);
      if (kind === 'pregate-green') assert.deepEqual([ask(bare).verdict, ask(r.head).why.includes('guarded repair')], ['carry', true], JSON.stringify([ask(bare), ask(r.head)]));
    }
    mkdirSync(join(config, 'review-results'), { recursive: true }); mkdirSync(join(state, 'review-results'), { recursive: true });
    const review = (head: string, verdict = 'pass') => { for (const dir of [config, state]) writeFileSync(join(dir, 'review-results', `pr-42-${head.slice(0, 12)}.json`), JSON.stringify({ pr: '42', model: 'acp:claude/opus', respondedModel: 'opus[1m]', verdict, reviewed: true, invalid: false,
      headCommit: head, at: new Date().toISOString(), findings: verdict === 'fail' ? [{ text: 'the list is wrong', class: 'core' }] : [], securityFindings: [], mustFix: verdict === 'fail' ? ['the list is wrong'] : [], shouldFix: [] })); };
    const admit = (head: string) => liveReviewHoldFor(state, config, repo).admission({ number: 42, head, title: 'fleet: a part', files: [VIEW] }, null, null);
    review(r.old);
    assert.equal(admit(bare).admit, true, `without the mark the old review opens the gate: ${JSON.stringify(admit(bare))}`);
    const none = admit(r.head);
    assert.deepEqual([none.admit, !none.admit && none.cls, /the fleet repaired this guarded pull request/u.test(none.why)], [false, 'review-required', true], JSON.stringify(none));
    // DIRECTOR read the old head and said so; the system's door hears nothing of it for the new one.
    mkdirSync(join(dirname(seat), 'seats', 'OP'), { recursive: true });
    writeFileSync(join(dirname(seat), 'seats', 'OP', 'DECISIONS-OP.tsv'), `now\tREVIEW-42-EDGE\t@${r.old.slice(0, 12)} read\tDIRECTOR\n`);
    const policy = trainPolicyReader(state)(), door = (head: string) => { const d = systemDoor({ stateRoot: state, repo, seatState: seat }, { pr: 42, head }, policy), kept = d.unnamed(); return [d.read ?? null, kept] as const; };
    const [oldRead] = door(r.old), [newRead, newKept] = door(r.head);
    assert.deepEqual([readByDirector(seat, 42, r.old), readByDirector(seat, 42, r.head), !!oldRead?.length, newRead, newKept.length > 0], [true, false, true, null, true], JSON.stringify([door(r.old), door(r.head)]));
    review(r.head);
    const own = admit(r.head), [, still] = door(r.head);
    assert.deepEqual([own.admit, still.length > 0], [true, true], `its own review opens the review gate, and it still waits for a person: ${JSON.stringify([own, still])}`);
    return { none, still };
  }),
];
