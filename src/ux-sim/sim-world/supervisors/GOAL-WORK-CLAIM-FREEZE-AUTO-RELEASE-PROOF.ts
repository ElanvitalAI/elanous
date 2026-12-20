import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveClaimFreezePolicy, runWorkFreezeCli } from '../../../kit/work-pull/claim-freeze-live.js';
import { readRoster, rosterPath, writeRoster } from '../../../kit/work-pull/index.js';
import { snapshotTargetOf } from '../../../kit/work-pull/autopark-live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { acquireTickLock } from '../../../kit/tick-lock/index.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';

export async function endTick(root: string, time: number, post: (key: string, to: string, body: string) => number | null) {
  const card = loadCard('dsp');
  const body = createBody({ stateRoot: root, card }, { ...liveDeps(root, card), post });
  await body.onTickEnd!({ now: new Date(time), state: emptyAgentState(), card, level: 'live', recall: null }, []);
}

export async function prove(root: string) {
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    const dir = join(root, 'steward', 'claim-freeze');
    const last = () => JSON.parse(readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').at(-1)!);
    const file = snapshotPath(root, snapshotTargetOf(resolveGhTarget(undefined, liveGhTargetDeps())));
    mkdirSync(dirname(file), { recursive: true });
    let time = Date.now();
    const feed = (count: number, fetchedAt = Date.now()) => writeFileSync(file, JSON.stringify({
      v: 1, fetchedAt, prs: Array.from({ length: count }, (_, i) => ({ number: i + 1 })),
    }));
    const freeze = async () => assert.equal(await runWorkFreezeCli('on', { by: 'OP' }, () => {}), 0);
    const frozen = () => liveClaimFreezePolicy(root)?.enabled;
    const rank = (cells: string[]) => writeRoster(root, { version: '9.9.9', cells, by: 'OP', nowMs: time });
    const notices: string[] = [];
    const tick = async (count: number, mail = true, fetchedAt?: number) => {
      feed(count, fetchedAt);
      await endTick(root, ++time, (_, _to, body) => mail ? notices.push(body) : null);
    };

    const original = rank(['FIRST', 'SECOND']);
    await freeze();
    assert.deepEqual(liveClaimFreezePolicy(root)?.release, { max: 120, ticks: 2 });
    rank(['CHANGED']);
    await freeze();
    await tick(200);
    assert.equal(frozen(), true);
    feed(100);
    // Exit after the first clean tick. No in-memory streak or lock can carry the next one.
    const child = Bun.spawnSync([process.execPath, '-e',
      `import { endTick } from ${JSON.stringify(import.meta.path)}; await endTick(${JSON.stringify(root)}, ${++time}, () => 1)`],
      { env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) } });
    assert.equal(child.exitCode, 0, child.stderr.toString());
    assert.equal(frozen(), true);
    assert.deepEqual(readRoster(root)?.cells, ['CHANGED']);
    const held = acquireTickLock(dir);
    assert.equal(held.held, false);
    try { await tick(100); assert.equal(frozen(), true); } finally { held.release(); }
    await tick(100);
    assert.equal(frozen(), false);
    assert.deepEqual(readRoster(root), original);
    assert.equal(notices.length, 1);
    assert.equal(last().kind, 'auto-released');

    await freeze();
    await tick(120);
    await tick(121);
    await tick(120);
    assert.equal(frozen(), true);
    await tick(0, true, 0);
    await tick(120);
    assert.equal(frozen(), true);
    unlinkSync(rosterPath(root));
    mkdirSync(rosterPath(root));
    await tick(120);
    assert.equal(frozen(), true);
    assert.equal(last().kind, 'auto-release-held');
    assert.equal(notices.length, 1);
    rmdirSync(rosterPath(root));
    await tick(100, false);
    assert.equal(frozen(), true);
    assert.equal(last().kind, 'auto-release-held');
    assert.match(last().reason, /notice failed/);
    await tick(100);
    assert.equal(frozen(), false);
    assert.deepEqual(readRoster(root), original);

    rank([]);
    await freeze();
    rank(['KEEP']);
    await tick(100);
    await tick(100);
    assert.equal(frozen(), false);
    assert.deepEqual(readRoster(root)?.cells, ['KEEP']);
    assert.match(notices.at(-1)!, /empty roster snapshot, restore skipped/);
  } finally {
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WORK-CLAIM-FREEZE-AUTO-RELEASE-PROOF',
  title: 'DSP releases a sustained clean freeze only after roster restore and notice',
  async run(ctx) { await prove(ctx.universeRoot); return { ok: true }; },
}];
