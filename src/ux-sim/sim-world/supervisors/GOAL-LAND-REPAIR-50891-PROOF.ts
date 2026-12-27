// Simulated receipts exercise the real landing decision; they do not assert a real pregate receipt exists.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runNode, type NodeDeps } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as hqScenes } from '../guardian/codex-mirror-hq-skipped.js';
import { simWorldScenarios as taggedScenes } from '../guardian/codex-mirror-tagged-targets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 50891;
const OLD_HEAD = '75104b382371b6bd16cb8a768ad5f4069dc9bfab';
const REPAIRED_HEAD = '0583666eaa4b64bc50a6d1730c376008b30dfed3';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50891-PROOF',
  title: 'Mirror behavior survives integration and landing requires a green same-head receipt',
  async run(ctx) {
    // Exercise main's actual scenario definitions as well as the repaired mirror node.
    for (const scene of [hqScenes[0]!, taggedScenes[0]!]) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    const schema0 = loadHostTagSchema();
    const schema = { ...schema0, topics: { ...schema0.topics, 'codex-mirror': { ...schema0.topics['codex-mirror']!, select: 'role:codex-mirror' } } };
    const hosts = Object.fromEntries(['fixed', 'rented'].map(host => [host, { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: schema, hqHost: 'hq' });
    const stateRoot = join(ctx.universeRoot, 'mirror');
    mkdirSync(stateRoot, { recursive: true });
    let unread = false;
    const pushed: string[] = [];
    const deps: NodeDeps = { stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), facts: () => facts, schema: () => schema,
      spotHost: host => { if (unread) throw new Error('unread fleet ledger'); return host === 'rented'; },
      push: host => { pushed.push(host); return { rc: 0, line: 'ok' }; }, renewRelay: () => [] };
    const targets = runNode('targets', deps);
    const push = runNode('push', deps);
    unread = true;
    let threw = false;
    try { runNode('targets', deps); } catch { threw = true; }
    const after = runNode('push', deps);
    const autopsy = runNode('autopsy', deps);
    if (JSON.stringify(targets.targets) !== '["fixed"]' || JSON.stringify(targets.skipped) !== '[{"host":"rented","reason":"spot"}]'
      || push.outcome !== 'ok' || !threw || after.outcome !== 'error' || JSON.stringify(pushed) !== '["fixed"]'
      || !JSON.stringify(autopsy).includes('targets-failed')) {
      return simWorldFailure(JSON.stringify({ targets, push, threw, after, pushed, autopsy }), 'unread ledger must stop the next mirror and identify target failure');
    }

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    const red = new LandWorld(ctx.seed);
    const repaired = new LandWorld(ctx.seed);
    try {
      conflict.add({ number: PR, head: REPAIRED_HEAD });
      await conflict.tick();
      if (conflict.merges.size || conflict.lastClass(PR) !== 'merge-conflict') return simWorldFailure(JSON.stringify(conflict.ledger()), 'conflict must remain pinned');
      red.add({ number: PR, head: REPAIRED_HEAD, focused: { pass: 1, fail: 1 } });
      await red.tick();
      if (red.merges.size || red.lastClass(PR) !== 'baseline-failing-focused') return simWorldFailure(JSON.stringify(red.ledger()), 'red focused result must not land');
      const pr = repaired.add({ number: PR, head: REPAIRED_HEAD });
      pr.receiptHead = undefined;
      await repaired.tick();
      if (repaired.merges.size || repaired.lastClass(PR) !== 'no-receipt') return simWorldFailure(JSON.stringify(repaired.ledger()), 'missing receipt must wait');
      pr.receiptHead = OLD_HEAD;
      await repaired.tick();
      if (repaired.merges.size || repaired.lastClass(PR) !== 'stale-head') return simWorldFailure(JSON.stringify(repaired.ledger()), 'old receipt must not clear the new head');
      pr.receiptHead = REPAIRED_HEAD;
      await repaired.tick();
      await repaired.tick();
      if (repaired.merges.get(PR) !== 1 || repaired.violations.length) return simWorldFailure(JSON.stringify({ ledger: repaired.ledger(), violations: repaired.violations }), 'same-head green must land exactly once');
      ctx.recorder.event('land.repair.50891.proof', { conflict: 'merge-conflict', red: 'baseline-failing-focused', missing: 'no-receipt', stale: 'stale-head', merges: 1 });
      return { ok: true };
    } finally { conflict.dispose(); red.dispose(); repaired.dispose(); }
  },
}];
