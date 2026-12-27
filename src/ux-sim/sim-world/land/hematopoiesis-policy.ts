// ELAN-HSC-POOL-1 — invalid policy fails closed.
import { readFileSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadHematopoiesisPolicy } from '../../../kit/smart-merge/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEMATOPOIESIS-POLICY',
  title: 'Invalid policy fails closed',
  async run(ctx) {
    const policy = readGraphFile(fileURLToPath(new URL('../../../../graphs/elans/hematopoiesis.yaml', import.meta.url)));
    const path = join(ctx.universeRoot, 'hematopoiesis.yaml');
    delete policy.owner;
    writeFileSync(path, stringify(policy));
    let error = '';
    try { loadHematopoiesisPolicy(path); } catch (e) { error = e instanceof Error ? e.message : String(e); }
    policy.owner = 'GUARDIAN';
    delete policy.recipes[0].push_to_pr;
    writeFileSync(path, stringify(policy));
    const push = loadHematopoiesisPolicy(path).recipes[0].push_to_pr;
    ctx.recorder.event('hematopoiesis-policy', { error, push });
    if (error !== 'Invalid policy.owner: expected non-empty string' || push !== false) {
      return { ok: false, diff: `expected missing owner rejection and false; got ${JSON.stringify({ error, push })}` };
    }
    return { ok: true };
  },
}];
