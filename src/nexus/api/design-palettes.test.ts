import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignBoards } from './design-boards.js';

const path = '/v1/design/boards';
const roles = { primary: '#123456', secondary: '#456789', accent: '#abcdef', surface: '#ffffff', text: '#000000' };
test('palette actions use selected project, refuse tracked destination and preserve user scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'palette-api-'));
  const old = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = join(root, 'user');
    const a = join(root, 'a'), b = join(root, 'b');
    for (const dir of [a, b]) { mkdirSync(dir); execFileSync('git', ['-C', dir, 'init', '-q']); writeFileSync(join(dir, '.gitignore'), '.elanous/\n'); }
    const deps = { projectFolder: (id: string) => id === 'a' ? a : id === 'b' ? b : null };
    const call = async (project: string, body: object) => {
      const response = await handleDesignBoards(new Request(`http://sim${path}?project=${project}`, { method: 'POST', body: JSON.stringify(body) }), path, deps);
      return { status: response.status, body: await response.json() as any };
    };
    expect((await call('a', { action: 'save-palette', scope: 'user', name: 'Personal', roles })).status).toBe(200);
    expect((await call('a', { action: 'save-palette', scope: 'project', name: 'Work', roles })).status).toBe(200);
    expect((await call('a', { action: 'load-palettes', scope: 'project' })).body.palettes).toEqual([{ name: 'Work', roles }]);
    expect((await call('b', { action: 'load-palettes', scope: 'project' })).body.palettes).toEqual([]);
    expect((await call('b', { action: 'load-palettes', scope: 'user' })).body.palettes).toEqual([{ name: 'Personal', roles }]);
    expect((await call('missing', { action: 'load-palettes', scope: 'project' })).status).toBe(409);
    const file = join(a, '.elanous/design/palettes.json'); const before = readFileSync(file, 'utf8');
    execFileSync('git', ['-C', a, 'add', '-f', '.elanous/design/palettes.json']);
    expect((await call('a', { action: 'save-palette', scope: 'project', name: 'Denied', roles })).status).toBe(400);
    expect(readFileSync(file, 'utf8')).toBe(before);
  } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; rmSync(root, { recursive: true, force: true }); }
});
