// A-REFUSED-LIGHT-BODY-GETS-THE-HEAVY-ONE — the guard keeps the result of a light body back: a child harness does the piece from the start, once.
// The world is the one of CAPTAIN-SPREADS-GRIDS: real job, captain, places and HQ round; servers in folders and made-up bodies. The line is the guard's own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { runJob } from '../../../kit/grid/job.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { BOTH_REFUSED } from '../../../kit/grid/kept-by-guard.js';
import { securityResultRefusal } from '../../../worker/capsule-security-result.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { jobOf, piece, world } from './captain-spreads-grids.js';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function heavyOnce(root: string): Promise<unknown> {
  const [light, heavy] = captainBodies() as [string, string], easy = 'src/easy.txt', kept = 'src/pty/kept.ts', work = [piece(easy, 'make easy'), piece(kept, 'make kept')], id = envelopeId(work[1]!);
  const play = async (name: string, how: 'refused' | 'refused twice' | 'goes away', bodies: readonly string[] | undefined, want = 0) => {
    const ran: { kind: string; base: string; goal: string }[] = [], lines: string[] = [];
    const one = world(join(root, name), { desk: 'local', spot: 'spot' }, { act: async (b, w, goal, body) => {
      if (b.file !== kept) return true;
      ran.push({ kind: body?.kind ?? light, base: goal.base, goal: goal.goal });
      if (ran.length > 1 && how !== 'refused twice') return true;
      // The body did the work: its own branch holds the commit with a whole receipt. The guard looks at that commit.
      const at = join(root, `${name}-${ran.length}`), repo = w.repo(b.host); git(repo, 'worktree', 'add', '-q', '-B', goal.id, at, goal.base);
      mkdirSync(dirname(join(at, kept)), { recursive: true }); writeFileSync(join(at, kept), 'refused work\n'); git(at, 'add', '.'); git(at, 'commit', '-qm', `refused work\n\nGRID_RECEIPT ${id}\nD1 proven written\nGRID_END`);
      const line = securityResultRefusal(at, goal.base, 'HEAD', { commitOnly: true }); git(repo, 'worktree', 'remove', '--force', at); assert.ok(line, 'the guard let the file go');
      if (how === 'goes away') throw new Error('the server took the body away');
      lines.push(line); return { state: 'failed', summary: `incomplete blocked · ${line} · no branch on the remote · turns 2` };
    } });
    const row = await runJob({ ...jobOf(name, one.w.base, work, 1), want, ...(bodies ? { bodies } : {}) }, one.p); await one.over();
    return { row, ran, base: one.w.base, line: lines[0], file: row.ok ? git(one.w.repo('hq'), 'show', `${row.head}:${kept}`) : null, all: row.ok ? git(one.w.repo('hq'), 'log', '--format=%s', `${one.w.base}..${row.head}`) : '' };
  };
  // C1: refused light body, then a child harness, then the result of that one is handed out. So also when the order named no kinds: then only the guard may ask for the heavier one.
  for (const [name, bodies] of [['named', [light, heavy]], ['bare', undefined]] as const) {
    const a = await play(name, 'refused', bodies);
    assert.deepEqual([a.row.ok, a.row.ended, a.ran.map(r => r.kind)], [true, 2, [light, heavy]], JSON.stringify(a.row.pieces));
    // C2: it begins where the piece began, is told that the refused work is with nobody, and the refused commit is not in the result.
    assert.equal(a.ran[1]!.base, a.base); assert.ok(a.ran[1]!.goal.includes(a.line!) && /no proof that the work is done/u.test(a.ran[1]!.goal), a.ran[1]!.goal.slice(-700)); assert.ok(!a.ran[0]!.goal.includes(a.line!));
    assert.equal(a.file, 'make kept'); assert.doesNotMatch(a.all, /refused work/u);
  }
  // C3: the child harness is refused too. The piece rests with the reason, nobody is asked a third time, and the other piece is there.
  const b = await play('twice', 'refused twice', undefined), rest = b.row.pieces.find(x => x.envelope === id)!;
  assert.deepEqual([b.row.ok, b.row.ended, b.ran.map(r => r.kind), rest.result], [false, 1, [light, heavy], 'open'], JSON.stringify(b.row.pieces)); assert.ok(rest.why!.includes(BOTH_REFUSED) && rest.why!.includes('src/pty/kept.ts'), rest.why);
  // E1: a body that went away was judged by nobody. What it left is judged before anyone goes on from it, and a light body never does.
  const c = await play('away', 'goes away', undefined);
  assert.deepEqual([c.row.ok, c.ran.map(r => r.kind), c.ran[1]!.base], [true, [light, heavy], c.base], JSON.stringify(c.row.pieces));
  return { rest: rest.why };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-REFUSED-LIGHT-BODY-GETS-THE-HEAVY-ONE', title: 'A piece whose light body the guard refused gets a child harness, once', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await heavyOnce(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'the guard is not answered as promised'); }
} }];
