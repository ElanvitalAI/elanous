import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { applyPaletteToBoard } from '../../../../apps/pwa/src/lib/design/apply-palette.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const roles = { primary: '#123456', secondary: '#456789', accent: '#abcdef', surface: '#ffffff', text: '#000000' };
const expectedUser = [{ name: 'Personal', roles }];
const expectedProject = [{ name: 'Work', roles }];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PALETTE-SAVE-SCOPE', title: 'Save palettes in isolated user and project scopes',
  async run(ctx) {
    const base = join(ctx.universeRoot, 'palette-test');
    const a = join(base, 'project-a'), b = join(base, 'project-b');
    const old = process.env.ELANOUS_STATE_DIR;
    try {
      mkdirSync(base, { recursive: true });
      process.env.ELANOUS_STATE_DIR = join(base, 'user-state');
      for (const dir of [a, b]) {
        mkdirSync(dir, { recursive: true });
        execFileSync('git', ['-C', dir, 'init', '-q']);
      }
      const path = '/v1/design/boards';
      const deps = { projectFolder: (id: string) => id === 'a' ? a : id === 'b' ? b : null };
      const call = async (project: string, body: object) => {
        const response = await handleDesignBoards(new Request(`http://sim${path}?project=${project}`, { method: 'POST', body: JSON.stringify(body) }), path, deps);
        return { status: response.status, body: await response.json() as { ok?: boolean; palettes?: unknown; reason?: string } };
      };
      const personal = await call('a', { action: 'save-palette', scope: 'user', name: 'Personal', roles });
      const work = await call('a', { action: 'save-palette', scope: 'project', name: 'Work', roles });
      const projectA = await call('a', { action: 'load-palettes', scope: 'project' });
      const projectB = await call('b', { action: 'load-palettes', scope: 'project' });
      const userB = await call('b', { action: 'load-palettes', scope: 'user' });
      const file = join(a, '.elanous', 'design', 'palettes.json');
      if (personal.status !== 200 || work.status !== 200 || projectA.status !== 200 || projectB.status !== 200 || userB.status !== 200 || !same(projectA.body.palettes, expectedProject) || !same(projectB.body.palettes, []) || !same(userB.body.palettes, expectedUser)) {
        return simWorldFailure(`Palette API round trip or isolation failed: ${JSON.stringify({ personal, work, projectA, projectB, userB })}`);
      }
      const created = await call('a', { id: 'board-1', projectId: 'a', title: 'Palette board', activeDevice: 'web', themeTokens: { '--keep': '#123456' } });
      if (created.status !== 201) return simWorldFailure(`Board creation failed: ${JSON.stringify(created)}`);
      const client = { fetchResponse: async (url: string, init?: RequestInit) => {
        const request = new Request(`http://sim${url}`, init);
        return handleDesignBoards(request, new URL(request.url).pathname, deps);
      } };
      await applyPaletteToBoard(client, 'board-1', (projectA.body.palettes as typeof expectedProject)[0].roles, 'a');
      const boardResponse = await client.fetchResponse('/v1/design/boards/board-1?project=a');
      const boardBody = await boardResponse.json() as { board?: { themeTokens?: unknown } };
      if (!boardResponse.ok || !same(boardBody.board?.themeTokens, { '--keep': '#123456', '--primary': '#123456', '--secondary': '#456789', '--accent': '#abcdef', '--surface': '#ffffff', '--text': '#000000', '--bg': '#ffffff', '--fg': '#000000', '--border': '#456789' })) return simWorldFailure(`Palette application failed: ${JSON.stringify(boardBody)}`);
      const original = readFileSync(file, 'utf8');
      if (!same(JSON.parse(original), expectedProject)) return simWorldFailure('Project original does not contain expected palette.');
      const trackedBefore = execFileSync('git', ['-C', a, 'ls-files', '--', '.elanous/design/palettes.json'], { encoding: 'utf8' });
      if (trackedBefore !== '') return simWorldFailure('Saved original unexpectedly tracked.');
      execFileSync('git', ['-C', a, 'add', '-f', '.elanous/design/palettes.json']);
      const denied = await call('a', { action: 'save-palette', scope: 'project', name: 'Denied', roles });
      if (denied.status !== 400 || readFileSync(file, 'utf8') !== original) return simWorldFailure(`Tracked destination was not refused unchanged: ${JSON.stringify(denied)}`);
      ctx.recorder.event('design.palette.scope.checked', { user: 1, projectA: 1, projectB: 0, trackedBefore: 0, trackedWrite: denied.status });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Palette scene failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    }
  },
}];
