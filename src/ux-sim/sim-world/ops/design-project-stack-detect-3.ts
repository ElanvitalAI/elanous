import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleProjectLinkEvent } from '../../../../apps/desktop/src/design/project-link.js';
import { simWorldScenarios as desktopScenarios } from '../desktop/design-project-link.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PROJECT-STACK-DETECT-3',
  title: 'Detect the read-only Next.js and Tailwind project fixture',
  async run(ctx) {
    const desktop = desktopScenarios.find(scene => scene.id === 'DESIGN-PROJECT-LINK-NEXT');
    if (!desktop) return { ok: false, diff: 'Missing desktop/DESIGN-PROJECT-LINK-NEXT' };
    const replay = await desktop.run({ ...ctx, world: 'desktop', scenarioId: desktop.id });
    if (!replay.ok) return replay;

    const folder = join(ctx.universeRoot, 'next-project');
    const empty = join(ctx.universeRoot, 'empty');
    const manifest = join(folder, 'package.json');
    const css = join(folder, 'app/globals.css');
    mkdirSync(join(folder, 'app'), { recursive: true });
    mkdirSync(empty);
    const packageJson = '{"dependencies":{"next":"1","react":"1","tailwindcss":"1"}}';
    const globalsCss = ':root {\n  --primary: #123456;\n}\n';
    writeFileSync(manifest, packageJson);
    writeFileSync(css, globalsCss);

    const link = (path: string) => handleProjectLinkEvent({ type: 'design.project.link.requested', folder: path });
    const linked = link(folder);
    if (linked.status !== 'linked') return { ok: false, diff: linked.reason };

    const linkFile = join(folder, '.elanous/design/link.json');
    const linkContents = readFileSync(linkFile, 'utf8');
    const data = JSON.parse(linkContents);
    const snapshot = () => readdirSync(ctx.universeRoot, { recursive: true }).sort();
    const before = snapshot();
    const emptyResult = link(empty);
    const missingResult = handleProjectLinkEvent({
      type: 'design.project.share.requested', from: folder,
      to: join(ctx.universeRoot, 'missing-project'), scope: 'user', kinds: ['tokens'],
    });
    const remoteResult = handleProjectLinkEvent({
      type: 'design.project.screen.import.requested', folder,
      url: 'https://offline.invalid/', title: 'Offline', root: { tag: 'main' },
    });
    if (Array.isArray(missingResult) || Array.isArray(remoteResult)) {
      return { ok: false, diff: 'Expected share and screen import results' };
    }
    const observed = {
      stack: linked.stack,
      tokens: data.tokens,
      sourceUnchanged: readFileSync(manifest, 'utf8') === packageJson && readFileSync(css, 'utf8') === globalsCss,
      refusals: [
        [emptyResult.status, emptyResult.reason],
        [missingResult.status, missingResult.reason],
        [remoteResult.status, remoteResult.reason],
      ],
      stateUnchanged: JSON.stringify(snapshot()) === JSON.stringify(before) && readFileSync(linkFile, 'utf8') === linkContents,
    };
    const expected = {
      stack: ['next', 'react', 'tailwind'],
      tokens: [{ name: '--primary', value: '#123456', file: 'app/globals.css', line: 2 }],
      sourceUnchanged: true,
      refusals: [
        ['unsupported', 'Missing or invalid package.json'],
        ['refused', 'Target project is not linked'],
        ['refused', 'Dev server must be a local address'],
      ],
      stateUnchanged: true,
    };
    ctx.recorder.event('design.project.stack.observed', observed);
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
