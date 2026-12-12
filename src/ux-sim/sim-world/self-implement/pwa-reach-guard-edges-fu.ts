import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { bundledPwaSrcImports } from '../../../self-implement/pwa-import-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export function inspectReachGuard(root: string): string[] {
  return bundledPwaSrcImports(root).filter((edge) => edge.specifier.endsWith('.js'))
    .map((edge) => `${edge.file} → ${edge.specifier}`).sort();
}

export function createReachFixture(root: string): void {
  const pack = parse(readFileSync(new URL('../../worlds/packs/self-implement/pwa-reach-guard-edges-fu.yaml', import.meta.url), 'utf8')) as { fixture: Record<string, string> };
  const files = pack.fixture;
  for (const [path, text] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot, 'pwa-reach-'));
  try {
    createReachFixture(root);
    const actual = inspectReachGuard(root);
    const { observedOffenders: expected } = JSON.parse(readFileSync(new URL('../../worlds/expect/self-implement/pwa-reach-guard-edges-fu.json', import.meta.url), 'utf8')) as { observedOffenders: string[] };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'reach-guard-mismatch', diff: JSON.stringify({ actual, expected }) };
    ctx.recorder.event('self-implement.pwa-reach-guard', { actual });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'PWA-REACH-GUARD-EDGES-FU', title: 'PWA value import reachability', run }];
