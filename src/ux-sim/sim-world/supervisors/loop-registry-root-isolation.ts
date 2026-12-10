import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listLoops } from '../../../loops/registry.js';
import { checkLoops, countLoopStates, publishJsonAtomic } from '../../../loops/checker.js';
import { listAllLoops } from '../../../loops/registry.js';
import { getUserConfig } from '../../../user-config/reader.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// LOOP-STATUS-ROOT-ISOLATION: graph headers are the registry's input, not mock actors.
const graphs = [
  ['alpha', '조율자'], ['beta', '수호자'], ['gamma', '판정국'],
  ['delta', '발행국'], ['epsilon', '자원국'],
] as const;
const expected = ['alpha', 'beta', 'delta', 'epsilon', 'gamma'];
const invalidRoot = '잘못된루트';

function graph(root: string, id: string, owner: string): void {
  mkdirSync(join(root, 'graphs'), { recursive: true });
  writeFileSync(join(root, 'graphs', `${id}.yaml`), `graph_id: ${id}\nloop:\n  root: ${owner}\n  trigger:\n    events: [tick]\n`);
}

async function run(ctx: SimWorldScenarioContext, invalid: boolean, cli: boolean): Promise<SimWorldScenarioOutcome> {
  const base = join(ctx.universeRoot, `${ctx.scenarioId}-${ctx.engine}-${ctx.seed}`);
  const prefix = join(base, 'prefix');
  const root = join(prefix, 'current', 'node_modules', 'elanous');
  const stateRoot = join(base, 'state');
  for (const [id, owner] of graphs) graph(root, id, owner);
  const opts = { root, stateRoot, schedules: [], config: getUserConfig(join(base, 'config.json')) };
  const ids = () => listLoops(opts).map(loop => loop.id).sort();
  const before = ids();
  if (invalid) graph(root, 'rejected', invalidRoot);
  const after = ids();
  ctx.recorder.event('loop.registry', { input: invalid ? { id: 'rejected', root: invalidRoot } : null, allowed: graphs.map(([, owner]) => owner), before, after });
  if (JSON.stringify(before) !== JSON.stringify(expected) || JSON.stringify(after) !== JSON.stringify(expected)) {
    return { ok: false, reason: 'registry-root-isolation', diff: `expected ${JSON.stringify(expected)}; before=${JSON.stringify(before)} after=${JSON.stringify(after)}` };
  }
  const entries = listAllLoops(opts);
  const results = checkLoops(entries, new Date('2026-12-08T00:00:00Z'));
  const report = { results, counts: countLoopStates(results), scope: 'registry' };
  const out = join(base, 'loop-check.json');
  publishJsonAtomic(out, report);
  const previous = readFileSync(out, 'utf8');
  let refused = '';
  try {
    publishJsonAtomic(out, { results: [] }, { rename: () => { throw new Error('rename refused'); } });
  } catch (error) { refused = String(error); }
  if (!refused.includes('rename refused') || readFileSync(out, 'utf8') !== previous || readdirSync(base).some(name => name.endsWith('.tmp'))) {
    return { ok: false, reason: 'atomic-publish', diff: `failed publish must preserve the previous report: ${refused}` };
  }
  if (JSON.stringify((JSON.parse(previous) as { results: { id: string }[] }).results.map(item => item.id).sort()) !== JSON.stringify(expected)) {
    return { ok: false, reason: 'published-results', diff: previous };
  }
  ctx.recorder.event('loop.registry:result', { state: invalid ? 'isolated' : 'valid', reason: invalid ? 'graph-invalid-root' : 'none', next: invalid ? 'correct the root and retry' : 'none', refused });
  if (cli) {
    const response = await simCli(['--config-dir', join(base, 'config'), 'loop', 'list', '--json'], {
      mode: 'spawn', stateRoot, allowPaths: [['loop', 'list']], env: { HOME: join(base, 'home'), ELANOUS_INSTALL_PREFIX: prefix },
    });
    if (response.exitCode !== 0) return { ok: false, reason: 'test-universe-cli', diff: response.stderr };
    const cliIds = (JSON.parse(response.stdout) as { id: string }[]).map(item => item.id).sort();
    if (JSON.stringify(cliIds) !== JSON.stringify(expected)) return { ok: false, reason: 'test-universe-registry', diff: JSON.stringify(cliIds) };
    ctx.recorder.event('loop.registry:universe', { input: { id: 'rejected', root: invalidRoot }, ids: cliIds });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LOOP-ROOT-INVALID-ISOLATED', title: 'Invalid registry root is isolated without losing valid loops', run: ctx => run(ctx, true, false) },
  { id: 'LOOP-ROOT-ALL-VALID', title: 'All supported registry roots remain visible', run: ctx => run(ctx, false, false) },
  { id: 'LOOP-ROOT-EVENT', title: 'Test-universe CLI isolates an invalid root event', run: ctx => run(ctx, true, true) },
];
