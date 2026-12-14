import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleProjectLinkEvent, linkProject, type ChangedScreen, type ScreenImportResult, type ShareResult } from '../../../../apps/desktop/src/design/project-link.js';
import type { SimWorldScenario } from '../types.js';

const ids = ['NEXT', 'UNSUPPORTED', 'IDEMPOTENT', 'EVENT'] as const;

/** C1 · U1 (ELANOUS-DESIGN §8): link → import the running dev-server screen → layer↔source map → «바뀐 화면» → share to another project, all through the event entry point. */
const fullLink: SimWorldScenario = {
  id: 'DESIGN-PROJECT-LINK',
  title: 'Design ↔ existing project: link, screen import, source map, changed badge, share',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'design-project-link-'));
    try {
      const project = (folder: string, name: string) => {
        mkdirSync(join(folder, 'components'), { recursive: true });
        writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, dependencies: { react: '1', tailwindcss: '1' } }));
        writeFileSync(join(folder, 'theme.css'), `:root { --brand: #${(ctx.seed * 4099 % 0xffffff).toString(16).padStart(6, '0')}; }\n`);
        writeFileSync(join(folder, 'components/Card.tsx'), 'export const Card = () => <section />;\n');
      };
      const from = join(root, 'shop'); const to = join(root, 'admin');
      project(from, 'shop'); project(to, 'admin');
      const send = handleProjectLinkEvent;
      const linked = send({ type: 'design.project.link.requested', folder: from }).status === 'linked' && send({ type: 'design.project.link.requested', folder: to }).status === 'linked';
      const captured = { tag: 'div', dataEl: `seed-${ctx.seed}`, children: [{ tag: 'section', dataEl: 'card', component: 'Card' }, { tag: 'p', text: 'hi' }] };
      const imported = send({ type: 'design.project.screen.import.requested', folder: from, url: 'http://localhost:3000/orders', title: 'Orders', root: captured }) as ScreenImportResult;
      const remote = send({ type: 'design.project.screen.import.requested', folder: from, url: 'http://example.com/', title: 'x', root: captured }) as ScreenImportResult;
      const mapped = imported.status === 'imported' && imported.sourceMap?.length === 1 && imported.sourceMap[0]!.file === 'components/Card.tsx' && imported.sourceMap[0]!.layerId === 'L2';
      const clean = (send({ type: 'design.project.changes.requested', folder: from }) as ChangedScreen[]).length === 0;
      writeFileSync(join(from, 'components/Card.tsx'), 'export const Card = () => <article />;\n');
      const changed = send({ type: 'design.project.changes.requested', folder: from }) as ChangedScreen[];
      const badge = changed.length === 1 && changed[0]!.screenId === 'orders' && changed[0]!.files[0] === 'components/Card.tsx';
      const shared = send({ type: 'design.project.share.requested', from, to, scope: 'user', kinds: ['tokens', 'components'] }) as ShareResult;
      const copy = shared.status === 'shared' ? JSON.parse(readFileSync(join(to, shared.file!), 'utf8')) : null;
      const share = !!copy && copy.from === 'shop' && copy.tokens.some((t: { name: string }) => t.name === '--brand') && copy.components.some((c: { name: string }) => c.name === 'Card');
      // A directory at the package path makes the package unreadable.
      const unreadable = join(root, 'unreadable');
      mkdirSync(join(unreadable, 'package.json'), { recursive: true });
      writeFileSync(join(unreadable, 'keep.txt'), 'project data');
      const readFailure = send({ type: 'design.project.link.requested', folder: unreadable });
      const readPreserved = readFailure.status === 'unsupported' && !!readFailure.reason
        && readFileSync(join(unreadable, 'keep.txt'), 'utf8') === 'project data';
      const ok = linked && mapped && remote.status === 'refused' && clean && badge && share && readPreserved;
      ctx.recorder.event('design.project.link.observed', { kind: 'FULL', status: imported.status, readFailure: readFailure.reason, readPreserved, ok });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ linked, mapped, remote: remote.status, clean, changed, shared, readFailure, readPreserved }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [fullLink, ...ids.map(kind => ({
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
}) satisfies SimWorldScenario)];
