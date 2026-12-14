// SIM-WORLD supervisors · HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1 (0.4.13 P2 · TC)
// C1: src/graph-runner/kit-node-kinds.ts is a dispatcher only — each kit:* handler is its own module under
//     kit-nodes/, wired through one registry; no handler module imports the dispatcher back (cycle 0).
// E1: kit node answers through the real executeKitNode are unchanged (unknown kit · receipt roundtrip ·
//     receipt rollup (lazy import) · host-pick bad purpose · reap dry-run · trigger-lock held · mail-route).
// U1: every write lands in the scene's temp universe (ctx.universeRoot).
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BUILTIN_KIT_NODE_NAMES, executeKitNode } from '../../../graph-runner/kit-node-kinds.js';
import { KIT_NODE_HANDLERS } from '../../../graph-runner/kit-nodes/registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1';
const RUNNER_DIR = resolve(import.meta.dir, '../../../graph-runner');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

async function sceneKitNodeSplit(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // C1 — structure.
  const dispatcher = readFileSync(join(RUNNER_DIR, 'kit-node-kinds.ts'), 'utf8');
  const branches = dispatcher.match(/case '[a-z-]+':/g) ?? [];
  if (branches.length > 0) return fail('dispatcher-still-branches', branches);
  const modules = readdirSync(join(RUNNER_DIR, 'kit-nodes')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  if (modules.length < 2) return fail('too-few-modules', modules);
  const backEdges = modules.filter((f) => /from '\.\.\/kit-node-kinds\.js'/.test(readFileSync(join(RUNNER_DIR, 'kit-nodes', f), 'utf8')));
  if (backEdges.length > 0) return fail('import-cycle', backEdges);
  const unregistered = BUILTIN_KIT_NODE_NAMES.filter((name) => typeof KIT_NODE_HANDLERS[name] !== 'function');
  if (unregistered.length > 0) return fail('unregistered-kit', unregistered);

  // U1 — synthetic events into the real dispatcher inside the temp universe.
  const root = join(ctx.universeRoot, `kit-split-s${ctx.seed}`);
  const artifactsDir = join(root, 'artifacts');
  mkdirSync(join(artifactsDir, 'locks'), { recursive: true });
  const run = (kitName: string, inputs: Record<string, unknown>, action?: string) =>
    executeKitNode({ kitName, inputs, root, artifactsDir, ...(action ? { action } : {}) });
  ctx.recorder.event('kit-split', { cell: CELL, seed: ctx.seed, modules: modules.length });

  // E1 — answers identical to the pre-split switch.
  for (const kitName of ['nope', 'toString', '__proto__']) {
    const r = await run(kitName, {});
    if (r.ok || r.error !== `unknown kit node '${kitName}'`) return fail('unknown-kit-drift', r);
  }
  const pr = 100 + ctx.seed;
  const head = `cb01f1${ctx.seed}`.padEnd(16, '0');
  const written = await run('receipt', { pr, head, host: 'sim-host' }, 'WRITE');
  const dir = (written.result as { dir?: string } | undefined)?.dir;
  if (!written.ok || !dir?.startsWith(root)) return fail('receipt-write', written);
  const read = await run('receipt', { action: 'read', dir, pr });
  if (!read.ok || (read.result as { receipt?: { head?: string } }).receipt?.head !== head) return fail('receipt-read', read);
  const appended = await run('receipt', { pr, status: 'PASS' });
  if (!appended.ok || (appended.result as { mode?: string }).mode !== 'gate.run') return fail('receipt-append', appended);
  const rolled = await executeKitNode({ kitName: 'receipt', inputs: { action: 'rollup' }, root, stateRoot: root, artifactsDir });
  if (!rolled.ok || (rolled.result as { mode?: string }).mode !== 'rollup') return fail('receipt-rollup', rolled);
  const badPurpose = await run('host-pick', { purpose: 'bogus' });
  if (badPurpose.ok || badPurpose.error !== "kit:host-pick unsupported purpose 'bogus'") return fail('host-pick-drift', badPurpose);
  const reap = await run('reap', { stateRoot: root, procs: [], selfPid: 1, nowMs: ctx.seed });
  if (!reap.ok || (reap.result as { candidateCount?: number }).candidateCount !== 0) return fail('reap-drift', reap);
  const lockHeld = await run('trigger-lock', { release: false });
  const lockAgain = await run('trigger-lock', {});
  if (!lockHeld.ok || lockAgain.ok || !String(lockAgain.error).startsWith('trigger-lock already held')) return fail('trigger-lock-drift', { lockHeld, lockAgain });
  const routed = await run('mail-route', { seat: 'WORKER-1' });
  if (!routed.ok || routed.evidence?.kit !== 'mail-route') return fail('mail-route-drift', routed);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'kit:* node kinds split into per-kit modules behind one registry; answers unchanged',
  run: sceneKitNodeSplit,
}];
