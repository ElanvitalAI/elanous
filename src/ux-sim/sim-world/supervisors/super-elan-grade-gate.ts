// SUPER-ELAN-GRADE-GATE (B1 · crown 12-17 03:0x) — synthetic event: the conformity monkey deletes `v2:` from the shipped TC agent.yaml
// in a temp copy · the lint refuses it (G1) and the elan-sim scene TC-S12 sees «refused» · the untouched file passes as super.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPER-ELAN-GRADE-GATE',
  title: 'grade super is a gate: v2 deleted → the lint refuses · the shipped TC passes as super',
  async run(ctx) {
    const repo = join(import.meta.dir, '../../../..');
    const src = join(repo, 'graphs/loop-agents/tc-super-agent');
    const trig = join(repo, 'graphs/triggers');
    const shipped = lintAgentDir(src, { triggersDir: trig });
    const dir = join(ctx.universeRoot, 'tc-super-agent');
    cpSync(src, dir, { recursive: true });
    const j = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8')) as Record<string, unknown>; delete j.v2;
    writeFileSync(join(dir, 'agent.yaml'), stringify(j));
    const removed = lintAgentDir(dir, { triggersDir: trig });
    const got = { shipped: shipped.compiled?.grade ?? null, removed: removed.compiled === null, gap: removed.errors.find(e => e.startsWith('grade super refused')) ?? null };
    const want = { shipped: 'super', removed: true, gap: 'grade super refused: G1 v2: block missing (kit/elan-grade · B1)' };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
