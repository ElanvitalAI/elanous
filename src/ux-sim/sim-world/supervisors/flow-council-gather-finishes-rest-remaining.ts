// Synthetic work volume is not an OS load-average measurement or a production reliability window.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { simWorldScenarios as previous } from './COUNCIL-MEETS-ON-WHAT-IT-HAS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLOW-COUNCIL-GATHER-FINISHES-REST-REMAINING',
  title: 'Flow council keeps meeting with 50 synthetic PRs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'flow'), now = Date.parse('2026-12-23T01:46:00Z');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    mkdirSync(join(root, 'home/.elanous'), { recursive: true });
    writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), '10|ready\n11|ready\n');
    const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, home: process.env.HOME };
    const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.HOME = join(root, 'home'); setElanousConfigDir(root);
    try {
      const sha = (n: number) => n.toString(16).padStart(40, '0');
      const prs = Array.from({ length: 50 }, (_, i) => i + 1);
      let calls = 0;
      const outside: Parameters<typeof runFlowNode>[5] = {
        repo: root, slug: null, left: () => 1000,
        gitSnapshot: { mainSha: 'f'.repeat(40), prHeads: Object.fromEntries(prs.map(n => [n, sha(n)])) },
        openPrs: prs.map(number => ({ number, headRefOid: sha(number), title: `p${number}`, body: '', isDraft: false, state: 'OPEN', files: [{ path: 'hot.ts' }], updatedAt: new Date(now).toISOString() })) as never,
        git: (_cwd, args, _timeout, opts) => {
          calls++;
          if (args[0] === 'cat-file') return { status: 0, out: (opts?.input ?? '').trim().split('\n').map(s => `${s} commit`).join('\n') };
          if (args[0] === 'merge-tree') return { status: 1, out: 'tree\0hot.ts\0' };
          if (args[0] === 'diff' && args.some(a => prs.slice(0, 48).some(n => a.includes(sha(n))))) return { status: null, out: '' };
          return { status: 0, out: args[0] === 'diff' ? 'hot.ts\n' : '' };
        },
      };
      const input = { vars: { stateRoot: root } };
      const started = performance.now();
      const gathered = await runFlowNode({ nodeInput: { operation: 'gather' }, input, outputs: {} }, now, undefined, undefined, undefined, outside) as Awaited<ReturnType<typeof import('../../../kit/flow-council/node.js').gather>>;
      const elapsed = performance.now() - started;
      if (gathered.outcome !== 'ok' || elapsed >= 90_000) return { ok: false, diff: `gather did not finish within 90000ms: ${gathered.outcome}, ${elapsed}` };
      if (gathered.queue.length !== 2 || !Object.hasOwn(gathered.options, 'land-order')) return { ok: false, diff: `synthetic input did not reach the flow agenda: ${JSON.stringify({ queue: gathered.queue, options: gathered.options, overlap: gathered.overlap, cannotTell: gathered.cannotTell, calls })}` };
      const act = await runFlowNode({ nodeInput: { operation: 'act' }, input, outputs: { gather: gathered, chair: { choice: 'land-order', rationale: 'Resolve queued work' } } }, now) as { outcome: string };
      const lines = readFileSync(join(root, 'flow-council/decisions.jsonl'), 'utf8').trim().split('\n');
      const decision = JSON.parse(lines[0] ?? 'null');
      if (act.outcome !== 'ok' || lines.length !== 1 || decision?.kind !== 'land-order' || decision?.owner !== 'LAND') return { ok: false, diff: 'expected one LAND land-order decision line' };
      if (!gathered.cannotTell.includes('PRs were not read') || decision.cannotTell !== gathered.cannotTell) return { ok: false, diff: 'timed-out reads must remain unknown in the decision' };
      ctx.recorder.event('flow-gather-50-prs', { elapsedMs: elapsed, calls, decision: decision.kind, cannotTell: decision.cannotTell });
    } finally {
      if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
      for (const [k, v] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source], ['HOME', env.home]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    const oldRoot = join(ctx.universeRoot, 'previous');
    mkdirSync(oldRoot, { recursive: true });
    const old = await previous[0]!.run({ ...ctx, universeRoot: oldRoot });
    if (!old.ok) return { ok: false, diff: `previous meeting regression: ${old.diff ?? old.reason}` };
    return { ok: true };
  },
}];
