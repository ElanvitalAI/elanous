// SIM-WORLD memory · MEMORY-DB-FOLLOWS-CONFIG-DIR (CUSTOMER-A-REHEARSAL-1208 · P0 isolation)
// A universe chosen by `--config-dir <dir>` alone (no ELANOUS_STATE_DIR) must keep its memory/knowledge DBs inside <dir>.
// Rehearsal 1 on minih (12-08 12:02): `nexus run --config-dir ~/.elanous-customer-a-r1` indexed a demo project's 7 files into the
// operating `~/.elanous/memory/knowledge.db` — memoryDbPath read the raw ELANOUS_STATE_DIR env, not the universe root.
// The scene runs a child with a fake HOME (the real operating universe is never touched) and asks it where the DBs live.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const SRC = resolve(new URL('../../../', import.meta.url).pathname);

async function where(home: string, configDir: string | null, stateDir: string | null): Promise<{ knowledge: string; surface: string }> {
  const script = [
    `const { setElanousConfigDir } = await import(${JSON.stringify(join(SRC, 'elanous-config-dir.ts'))});`,
    configDir ? `setElanousConfigDir(${JSON.stringify(configDir)}, 'flag');` : '',
    `const { memoryDbPath } = await import(${JSON.stringify(join(SRC, 'domains/memory-db-path.ts'))});`,
    `console.log(JSON.stringify({ knowledge: memoryDbPath('knowledge.db'), surface: memoryDbPath('surface_events.db') }));`,
  ].join('\n');
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home };
  if (stateDir) env.ELANOUS_STATE_DIR = stateDir;
  const p = Bun.spawn([process.execPath, '-e', script], { env, cwd: home, stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(p.stdout).text();
  await p.exited;
  return JSON.parse(out.trim().split('\n').at(-1)!);
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const home = mkdtempSync(join(ctx.universeRoot, 'home-'));
  const prodMemory = join(home, '.elanous', 'memory');
  const rehearsal = join(home, '.elanous-rehearsal');
  mkdirSync(rehearsal, { recursive: true });
  const flagOnly = await where(home, rehearsal, null);
  const stamped = await where(home, null, join(home, '.elanous-stamped'));
  const prod = await where(home, join(home, '.elanous'), null);
  const checks = {
    flagOnlyKnowledgeInside: flagOnly.knowledge.startsWith(rehearsal + '/'),
    flagOnlySurfaceInside: flagOnly.surface.startsWith(rehearsal + '/'),
    stampedUnchanged: stamped.knowledge === join(home, '.elanous-stamped', 'knowledge.db'),
    prodUnchanged: prod.knowledge === join(prodMemory, 'knowledge.db'),
  };
  ctx.recorder.event('memory.db-follows-config-dir.check', { ...checks, flagOnly: flagOnly.knowledge.replace(home, '~') });
  const ok = Object.values(checks).every(Boolean);
  return ok ? { ok: true } : { ok: false, reason: 'memory DB outside the --config-dir universe', diff: JSON.stringify({ checks, flagOnly: flagOnly.knowledge.replace(home, '~') }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MEMORY-DB-FOLLOWS-CONFIG-DIR', title: 'A --config-dir universe keeps its knowledge and surface-event DBs inside its own root', run },
];
