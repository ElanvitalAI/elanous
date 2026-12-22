import { isolationTags, resolveCapsuleIsolation } from '../../../worker/capsule-isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-ABSOLUTE-PATH-HOST-ENV',
  title: 'Host paths require child-harness isolation',
  async run(ctx) {
    const read = () => undefined;
    const cases = [
      { file: '/etc/hosts', level: 'L3', tag: 'risk:host-env', host: true },
      { file: 'C:\\Windows\\system.ini', level: 'L3', tag: 'risk:host-env', host: true },
      { file: 'D:/data/file', level: 'L3', tag: 'risk:host-env', host: true },
      { file: '\\\\server\\share\\file', level: 'L3', tag: 'risk:host-env', host: true },
      { file: '~/secrets', level: 'L3', tag: 'risk:host-env', host: true },
      { file: '../outside', level: 'L3', tag: 'risk:host-env', host: true },
      { file: 'docs/example.md', level: 'L1', tag: 'verb:verify', host: false },
      { file: 'src/example.ts', level: 'L2b', tag: 'path:src', host: false },
    ];
    const results = cases.map(c => {
      const tags = isolationTags({ isolationTags: ['verb:verify'], files: [c.file] }, read);
      const actual = resolveCapsuleIsolation(tags, read);
      return { ...c, tags, actual, ok: tags.includes('risk:host-env') === c.host && actual.level === c.level && actual.tag === c.tag };
    });
    ctx.recorder.event('host-path-isolation', { results });
    return results.every(r => r.ok) ? { ok: true as const } : { ok: false as const, reason: 'host path isolation mismatch', diff: JSON.stringify(results) };
  },
}];
