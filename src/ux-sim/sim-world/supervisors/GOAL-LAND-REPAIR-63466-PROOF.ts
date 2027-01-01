import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63466-PROOF',
  title: 'Protection and people coexist with app cards and versions',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'app-63466-scene-'));
    let host: ReturnType<typeof loadNexusAppHost>['appHost'] | undefined;
    try {
      const app = join(root, 'notes');
      mkdirSync(join(app, 'out'), { recursive: true });
      writeFileSync(join(app, 'out', 'index.html'), '<main>Notes</main>');
      writeFileSync(join(app, 'app.yaml'), `apiVersion: elanous.app/v0
slug: notes
title: Notes
frontend:
  kind: static-export
  out: out
roles:
  owner: { via: nexus-session }
  viewer: { via: share-link }
  public: { via: public-read }
`);
      const loaded = loadNexusAppHost(root, undefined, { dir: join(root, 'sessions'), key: 'test-key-0123456789abcdef0123456789abcdef', protectionDirectory: join(root, 'vault') });
      host = loaded.appHost;
      if (!host.slugs.includes('notes')) return simWorldFailure('App did not mount');
      const source = { root, host, lifecycles: () => [], versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }) };
      const request = (path: string, init?: RequestInit) => handleMyApps(new Request(`http://localhost/v1/my-apps/hosted%3Anotes${path}`, init), source);
      const protect = await request('/protect', { method: 'POST', body: JSON.stringify({ environment: 'preview', password: 'sample' }) });
      if (protect.status !== 200 || !(await protect.json() as any).protection?.enabled) return simWorldFailure('Preview protection was not enabled');
      const card = await request('');
      const cardBody = await card.json() as any;
      if (card.status !== 200 || cardBody.app?.kind !== 'site' || cardBody.app?.protection?.preview?.enabled !== true || cardBody.app?.protection?.live?.enabled !== false) return simWorldFailure('Card lost protection or kind');
      const invite = await request('/people', { method: 'POST', body: JSON.stringify({ name: 'Guest', days: 1 }) });
      if (invite.status !== 201) return simWorldFailure('Could not invite a person');
      const people = await request('/people');
      const peopleBody = await people.json() as any;
      if (people.status !== 200 || peopleBody.people?.length !== 1 || peopleBody.people[0]?.name !== 'Guest') return simWorldFailure('Invitation not visible');
      const versions = await request('/versions');
      const versionBody = await versions.json() as any;
      if (versions.status !== 200 || !Array.isArray(versionBody.versions) || versionBody.versions.length !== 0) return simWorldFailure('Versions route failed');
      const invalid = await request('/protect', { method: 'POST', body: '{}' });
      if (invalid.status !== 400) return simWorldFailure('Invalid protection request was not refused');
      ctx.recorder.event('app.protection-people', { protection: true, people: 1, versions: 0 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`App integration failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { host?.close(); rmSync(root, { recursive: true, force: true }); }
  },
}];
