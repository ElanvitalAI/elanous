import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as original } from './core-findings-resource-ledger-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const registry = 'src/resource-ledger/world-registry.ts';
const scenario = 'src/ux-sim/sim-world/supervisors/core-findings-resource-ledger-rest-c1.ts';
const repair = `  // Settle the previous successful observation before a present actor leaves.
  for (const id of e.gone) {
    const a = m.get(id);
    const seen = a?.present && a.scope === e.scope ? lastOk.get(e.scope) : undefined;
    if (!a || !seen) continue;
    a.seenAt = seen;
    if (a.heartbeatSource === 'seen' && (!a.heartbeatAt || Date.parse(seen) > Date.parse(a.heartbeatAt))) a.heartbeatAt = seen;
  }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D6F3A85304CAF4F9028F-PROOF',
  title: 'The recorded ledger scene passes and detects removal of the original repair',
  async run(ctx) {
    const positive = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'current') });
    if (!positive.ok) return simWorldFailure(`recorded scene failed: ${JSON.stringify(positive)}`, 'recorded-scene');
    const source = readFileSync(join(root, registry), 'utf8');
    if (source.split(repair).length !== 2) return simWorldFailure('original repair is not uniquely identifiable', 'repair-signature');
    const tree = join(ctx.universeRoot, 'negative');
    const copied = [registry, scenario];
    const walk = (part: string) => {
      mkdirSync(join(tree, part), { recursive: true });
      for (const entry of readdirSync(join(root, part), { withFileTypes: true })) {
        const path = join(part, entry.name);
        if (copied.includes(path)) writeFileSync(join(tree, path), path === registry ? source.replace(repair, '') : readFileSync(join(root, path)));
        else if (entry.isDirectory() && copied.some(file => file.startsWith(path + '/'))) walk(path);
        else symlinkSync(join(root, path), join(tree, path), entry.isDirectory() ? 'dir' : 'file');
      }
    };
    walk('src');
    const runner = join(tree, 'run.ts');
    writeFileSync(runner, `import { simWorldScenarios } from './${scenario}';\nconst result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(join(tree, 'state'))} });\nconsole.log(JSON.stringify(result));\n`);
    const child = spawnSync(process.execPath, [runner], { cwd: root, encoding: 'utf8', timeout: 30000 });
    if (child.error || child.signal || child.status !== 0) return simWorldFailure(`negative control did not run: ${child.error?.message ?? child.signal ?? child.stderr}`, 'negative-infra');
    let result: unknown;
    try { result = JSON.parse(child.stdout.trim()); } catch { return simWorldFailure(`invalid negative output: ${child.stdout}`, 'negative-output'); }
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== false || !('reason' in result) || result.reason !== 'last-observation-before-compaction')
      return simWorldFailure(`repair removal did not reproduce the recorded failure: ${JSON.stringify(result)}`, 'negative-control');
    ctx.recorder.event('resource-ledger.recovery-proof', { current: 'pass', withoutRepair: result });
    return { ok: true };
  },
}];
