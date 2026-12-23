import { resolve } from 'node:path';
import { dispatchRead } from '../../../skills/tools/read.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48336-1',
  title: 'Search tool execution map describes all three guarded paths',
  async run(ctx) {
    const file = resolve(import.meta.dir, '../../../../docs/manual/MANUAL-search-and-code-intel-tools-2026-08-05.md');
    const result = await dispatchRead({ file_path: file });
    const section = result.output.split('## 3. 🗺️')[1]?.split('## 4.')[0] ?? '';
    const paths = [
      ['src/boot/daemon-tools/grep.ts', 'searchRootRefusal'],
      ['src/skills/tools/grep.ts', 'searchRootRefusal'],
      ['src/skills/tools/glob.ts', 'rgListFiles', 'searchRootRefusal'],
    ];
    const lines = section.split('\n');
    const missing = paths.filter(parts => !lines.some(line => parts.every(part => line.includes(part))))
      .map(parts => parts[0]);
    if (!section.includes('graphs/policies/agent-tools.yaml')) missing.push('graphs/policies/agent-tools.yaml');
    ctx.recorder.event('search-map', { missing });
    return missing.length ? { ok: false, diff: `Search map missing: ${missing.join(', ')}` } : { ok: true };
  },
}];
