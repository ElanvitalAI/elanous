import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { AGENT_FILE, lintAgentDir, lintAgentYaml } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario } from '../types.js';

const shipped = join(import.meta.dir, '../../../../graphs/loop-agents/judge-butler');
const fields = ['scale', 'execution_authority'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-AGENT-EAE4D3',
  title: 'Judge butler compiles split scale and execution safeguards',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'judge-butler');
    cpSync(shipped, dir, { recursive: true });
    const entry = join(dir, AGENT_FILE);
    const doc = parse(readFileSync(entry, 'utf8')) as Record<string, unknown>;
    const refs = fields.map(field => doc[field]);
    if (refs.some(ref => typeof ref !== 'string') || new Set(refs).size !== fields.length) {
      return { ok: false, diff: 'Expected two separate sibling modules for scale and execution_authority' };
    }

    const env = { overlayPath: false } as const;
    const split = lintAgentDir(dir, env);
    for (const field of fields) doc[field] = parse(readFileSync(join(dir, doc[field] as string), 'utf8'));
    const inline = lintAgentYaml(stringify(doc), dir, env);

    // Point a module at the entry itself. The compiler must reject it without following the reference.
    doc.scale = AGENT_FILE;
    writeFileSync(entry, stringify(doc));
    const selfRef = lintAgentDir(dir, env);
    ctx.recorder.event('judge-butler.modules', {
      refs, split: split.errors, inline: inline.errors, selfRef: selfRef.errors,
    });
    if (!split.ok || !inline.ok || !isDeepStrictEqual(split.compiled, inline.compiled)) {
      return { ok: false, diff: 'Split and inline declarations must compile to identical agents' };
    }
    return !selfRef.ok && selfRef.errors.some(error => error.startsWith('scale:'))
      ? { ok: true }
      : { ok: false, diff: 'A self-reference must refuse the scale declaration' };
  },
}];
