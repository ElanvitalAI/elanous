import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, utimesSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { droppedHeadOf, queueDropReader } from '../../../land-graph/train/queue-drop.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INDIVIDUAL-RED-RELEASED-BY-LATER-GREEN',
  title: 'A later clean same-head GREEN releases only the first individual red',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), seatState = join(ctx.universeRoot, 'seat');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init'); git('config', 'user.email', 'sim@example.test'); git('config', 'user.name', 'sim');
    writeFileSync(join(repo, 'file.ts'), 'export const value = 1;\n');
    writeFileSync(join(repo, 'sample.test.ts'), 'expect(1);\nexpect(2);\n');
    git('add', '.'); git('commit', '-m', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    writeFileSync(join(repo, 'file.ts'), 'export const value = 2;\n');
    git('add', '.'); git('commit', '-m', 'change'); const head = git('rev-parse', 'HEAD');
    const file = join(ctx.universeRoot, 'queue.drops.jsonl');
    const at = '2026-12-23T12:00:00.000Z';
    const row = (pr: number, why = 'individual-red') => JSON.stringify({ pr, head, why, by: 'TRAIN', at }) + '\n';
    writeFileSync(file, row(1) + row(2) + row(3) + row(3) + row(4, 'operator drop') + row(5));
    const read = queueDropReader(file, { seatState, repo });
    const held = (pr: number) => droppedHeadOf(read(), pr, head);
    const initial = held(1);
    const receipt = (pr: number, time: string, extra: object = {}, receiptHead = head, suffix = 'sim') => {
      const dir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${receiptHead.slice(0, 12)}-${suffix}`);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, 'receipt.json');
      writeFileSync(path, JSON.stringify({ pr, head: receiptHead, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }], ...extra }));
      const stamp = new Date(time); utimesSync(path, stamp, stamp);
    };
    receipt(1, '2026-12-23T12:00:01.000Z'); receipt(2, '2026-12-23T11:59:59.000Z');
    receipt(3, '2026-12-23T12:00:01.000Z'); receipt(4, '2026-12-23T12:00:01.000Z');
    receipt(5, '2026-12-23T12:00:01.000Z', { weakenedTests: true });
    const released = held(1);
    appendFileSync(file, row(1));
    const redAgain = held(1);
    writeFileSync(join(repo, 'sample.test.ts'), 'expect(1);\n');
    git('add', '.'); git('commit', '-m', 'weaken'); const weakerHead = git('rev-parse', 'HEAD');
    appendFileSync(file, JSON.stringify({ pr: 6, head: weakerHead, why: 'individual-red', by: 'TRAIN', at }) + '\n');
    receipt(6, '2026-12-23T12:00:01.000Z', {}, weakerHead);
    const weakerHeld = droppedHeadOf(read(), 6, weakerHead);
    appendFileSync(file, row(7) + row(8) + row(9));
    receipt(7, '2026-12-23T12:00:01.000Z', { steps: [null] }, head, 'broken');
    receipt(7, '2026-12-23T12:00:01.000Z', {}, head, 'good');
    const brokenThenGood = held(7);
    receipt(8, '2026-12-23T12:00:01.000Z', { weakenedTests: true });
    const beforeGrowth = held(8);
    receipt(8, '2026-12-23T12:00:01.000Z'); // an overwrite does not increase this PR's receipt count
    const noGrowth = held(8);
    receipt(8, '2026-12-23T12:00:01.000Z', {}, head, 'another');
    const afterGrowth = held(8);
    receipt(9, '2026-12-23T12:00:01.000Z');
    const firstRelease = held(9);
    rmSync(join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `9-${head.slice(0, 12)}-sim`), { recursive: true });
    const rememberedRelease = held(9);
    const actual = [initial, released, held(2), held(3), held(4), held(5), redAgain, weakerHeld,
      brokenThenGood, beforeGrowth, noGrowth, afterGrowth, firstRelease, rememberedRelease];
    const expected = [true, false, true, true, true, true, true, true, false, true, true, false, false, false];
    ctx.recorder.event('individual-red-released-by-later-green', { actual, expected });
    return actual.every((v, i) => v === expected[i]) ? { ok: true } : { ok: false, reason: 'wrong drop holds', diff: JSON.stringify({ actual, expected }) };
  },
}];
