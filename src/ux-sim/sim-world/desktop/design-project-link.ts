import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleProjectLinkEvent, linkProject } from '../../../../apps/desktop/src/design/project-link.js';
import type { SimWorldScenario } from '../types.js';

const ids = ['NEXT', 'UNSUPPORTED', 'IDEMPOTENT', 'EVENT'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = ids.map(kind => ({
  id: `DESIGN-PROJECT-LINK-${kind}`,
  title: `Project link ${kind.toLowerCase()}`,
  async run(ctx) {
    const folder = mkdtempSync(join(tmpdir(), 'design-project-link-'));
    try {
      if (kind !== 'UNSUPPORTED') {
        mkdirSync(join(folder, 'app')); mkdirSync(join(folder, 'components'));
        writeFileSync(join(folder, 'package.json'), JSON.stringify({ dependencies: { next: '1', react: '1', tailwindcss: '1' } }));
        writeFileSync(join(folder, 'app/globals.css'), ':root {\n  --primary: #123456;\n}\n');
        writeFileSync(join(folder, 'components/Button.tsx'), 'export function Button() {\n  return <button />;\n}\n');
      }
      const path = join(folder, '.elanous/design/link.json');
      const result = kind === 'EVENT'
        ? handleProjectLinkEvent({ type: 'design.project.link.requested', folder })
        : linkProject(folder);
      let ok: boolean;
      if (kind === 'UNSUPPORTED') {
        ok = result.status === 'unsupported' && !!result.reason && !!result.nextAction && !existsSync(join(folder, '.elanous/design'));
        writeFileSync(join(folder, 'package.json'), '{"dependencies":{"vue":"1"}}');
        const unsupported = linkProject(folder);
        ok = ok && unsupported.status === 'unsupported' && !!unsupported.reason && !!unsupported.nextAction && !existsSync(join(folder, '.elanous/design'));
      } else {
        const first = readFileSync(path, 'utf8');
        const data = JSON.parse(first);
        ok = result.status === 'linked' && JSON.stringify(data.stack) === JSON.stringify(['next', 'react', 'tailwind'])
          && data.tokens.some((x: { name: string; value: string }) => x.name === '--primary' && x.value === '#123456')
          && data.components.some((x: { name: string; file: string; line: number }) => x.name === 'Button' && x.file === 'components/Button.tsx' && x.line === 1);
        if (kind === 'IDEMPOTENT') { linkProject(folder); ok = ok && first === readFileSync(path, 'utf8'); }
      }
      ctx.recorder.event('design.project.link.observed', { kind, status: result.status, ok });
      return ok ? { ok: true } : { ok: false, diff: `${kind}: ${JSON.stringify(result)}` };
    } finally { rmSync(folder, { recursive: true, force: true }); }
  },
}));
