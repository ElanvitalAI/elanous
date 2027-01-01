// Partial C1: exercise the document action through the real tab component.
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROJECT-DOCUMENTS-CAN-BE-MADE-AND-FOUND-REST-C1',
  title: 'Create a project document',
  async run(ctx) {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const test = 'apps/pwa/src/components/design/docs/DocTabs.test.tsx';
    const proc = Bun.spawn([process.execPath, 'test', test, '-t', 'new document action creates and opens a document in the project list'], { cwd: root, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) return simWorldFailure(`new document action failed: ${out} ${err}`);
    if (!err.includes('(pass) new document action creates and opens a document in the project list')) return simWorldFailure('new document action test did not run');
    const cases = [
      ['apps/pwa/src/components/design/docs/DocTabs.test.tsx', 'one document search asks the project for matching paths and can be cleared'],
      ['src/nexus/api/design-docs.test.ts', 'document search finds a path beyond the ordinary list cap'],
      ['src/nexus/api/design-docs.test.ts', 'search returns matching documents beyond the result cap across folders'],
    ] as const;
    for (const [file, name] of cases) {
      const child = Bun.spawn([process.execPath, 'test', file, '-t', name], { cwd: root, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (exit !== 0 || !stderr.includes(`(pass) ${name}`)) return simWorldFailure(`document search failed: ${stdout} ${stderr}`);
    }
    ctx.recorder.event('document-created', { result: 'opened and listed' });
    ctx.recorder.event('document-search', { result: 'matches beyond list cap' });
    return { ok: true };
  },
}];
