import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleProjectLinkEvent } from '../../../../apps/desktop/src/design/project-link.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PROJECT-STACK-DETECT-4',
  title: 'Detect the Button component and its source location',
  async run(ctx) {
    const project = join(ctx.universeRoot, 'shop');
    const empty = join(ctx.universeRoot, 'empty');
    mkdirSync(join(project, 'components'), { recursive: true });
    mkdirSync(empty);
    writeFileSync(join(project, 'package.json'), '{"name":"shop","dependencies":{"next":"1","react":"1","tailwindcss":"1"}}');
    const buttonFile = join(project, 'components/Button.tsx');
    writeFileSync(buttonFile, 'export function Button() {\n  return <button />;\n}\n');

    const send = handleProjectLinkEvent;
    const linked = send({ type: 'design.project.link.requested', folder: project });
    if (linked.status !== 'linked') return { ok: false, diff: linked.reason };

    const linkFile = join(project, '.elanous/design/link.json');
    const link = readFileSync(linkFile, 'utf8');
    const { stack, components } = JSON.parse(link);
    const { exports } = new Bun.Transpiler({ loader: 'tsx' }).scan(readFileSync(buttonFile, 'utf8'));
    const before = readdirSync(project, { recursive: true }).sort();

    const emptyProject = send({ type: 'design.project.link.requested', folder: empty });
    const missingTarget = send({ type: 'design.project.share.requested', from: project, to: empty, scope: 'user', kinds: ['components'] });
    const remoteScreen = send({
      type: 'design.project.screen.import.requested',
      folder: project,
      url: 'http://example.invalid/',
      title: 'Remote screen',
      root: { tag: 'button', component: 'Button' },
    });
    const unchanged = readFileSync(linkFile, 'utf8') === link
      && JSON.stringify(readdirSync(project, { recursive: true }).sort()) === JSON.stringify(before)
      && readdirSync(empty).length === 0;
    const ok = JSON.stringify(exports) === '["Button"]'
      && JSON.stringify(stack) === '["next","react","tailwind"]'
      && JSON.stringify(components) === '[{"name":"Button","file":"components/Button.tsx","line":1}]'
      && emptyProject.status === 'unsupported' && emptyProject.reason === 'Missing or invalid package.json'
      && 'status' in missingTarget && missingTarget.status === 'refused' && missingTarget.reason === 'Target project is not linked'
      && 'status' in remoteScreen && remoteScreen.status === 'refused' && remoteScreen.reason === 'Dev server must be a local address'
      && unchanged;

    const observed = { exports, stack, components, emptyProject, missingTarget, remoteScreen, unchanged };
    ctx.recorder.event('design.project.stack.observed', observed);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
