import { test, expect } from 'bun:test';
import { projectUp, type Project, type ProjectHost } from './project-run.js';
import { publishProject, type ProjectVersion, type ProjectVersionStore } from '../app-card/acts/project-publish.js';
import { rollbackProject } from '../app-card/acts/project-rollback.js';

const project: Project = { apps: Object.fromEntries(['api', 'page', 'worker', 'job'].map((name, index) => [name, { folder: name, kind: 'service', needs: index ? [['api', 'page', 'worker'][index - 1]!] : [], values: [] }])) };
function fixture() {
  const pointers: Record<string, string | null> = { api: 'old', page: 'old', worker: 'old', job: 'old' };
  const events: string[] = [];
  let fail = '';
  let away = '';
  let history: ProjectVersion[] = [];
  const host: ProjectHost = {
    async current(n) { return pointers[n]!; },
    async start(n) { events.push(`start:${n}`); }, async healthy(n) { events.push(`healthy:${n}`); if (n === fail) throw Error('unhealthy'); },
    async stop(n) { events.push(`stop:${n}`); },
    async publish(n) { events.push(`publish:${n}`); pointers[n] = 'new'; return 'new'; },
    async restore(n, v) { events.push(`restore:${n}`); pointers[n] = v; },
    async isPutAway(n) { return n === away; },
  };
  const versions: ProjectVersionStore = {
    async record(before, next) { if (!history.length) history.push({ id: '0', apps: { ...before } }); const v = { id: String(history.length), apps: { ...next } }; history.push(v); return v; },
    async previous() { return history.at(-2); },
  };
  return { host, versions, pointers, events, fail: (n: string) => { fail = n; }, away: (n: string) => { away = n; } };
}

test('health gates start; failed third publication is compensated', async () => {
  const f = fixture();
  await projectUp(project, f.host);
  expect(f.events.slice(0, 4)).toEqual(['start:api', 'healthy:api', 'start:page', 'healthy:page']);
  f.fail('worker');
  const questions: string[] = [];
  await expect(publishProject(project, { ...f, confirm: async q => { questions.push(q); return true; } })).rejects.toThrow('previous versions restored');
  expect(questions).toHaveLength(1);
  for (const name of Object.keys(project.apps)) expect(questions[0]).toContain(name);
  expect(Object.values(f.pointers)).toEqual(['old', 'old', 'old', 'old']);
  expect(f.events.slice(-3)).toEqual(['restore:worker', 'restore:page', 'restore:api']);
});

test('undo restores the previous project versions', async () => {
  const f = fixture();
  await publishProject(project, { ...f, confirm: async () => true });
  await rollbackProject(project, f.host, f.versions);
  expect(Object.values(f.pointers)).toEqual(['old', 'old', 'old', 'old']);
});

test('invalid project history is refused before changing any live version', async () => {
  const f = fixture();
  const invalid: ProjectVersionStore = {
    async previous() { return { id: 'broken', apps: { api: 'old', page: '', worker: 'old', job: 'old' } }; },
    async record() { throw new Error('must not record'); },
  };
  await expect(rollbackProject(project, f.host, invalid)).rejects.toThrow('invalid version');
  expect(f.events).toEqual([]);
  expect(f.pointers).toEqual({ api: 'old', page: 'old', worker: 'old', job: 'old' });
});

test('failed project rollback reports failed compensation instead of claiming publication', async () => {
  const f = fixture();
  await publishProject(project, { ...f, confirm: async () => true });
  const host: ProjectHost = {
    ...f.host,
    async healthy(name) { if (name === 'page') throw new Error('health check failed'); },
    async restore(name, version) {
      if (name === 'api' && version === 'new') throw new Error('host unavailable');
      await f.host.restore(name, version);
    },
  };
  await expect(rollbackProject(project, host, f.versions)).rejects.toThrow('project may be partly changed; restore failures: api: Error: host unavailable');
  expect(f.pointers.api).toBe('old');
  expect(f.pointers.page).toBe('new');
});

test('put away app requires a second yes', async () => {
  const f = fixture(); f.away('worker'); let calls = 0;
  await publishProject(project, { ...f, confirm: async () => ++calls === 1 });
  expect(calls).toBe(2); expect(f.events).toEqual([]);
  await publishProject(project, { ...f, confirm: async () => true });
  expect(f.pointers.worker).toBe('old'); expect(f.pointers.api).toBe('new');
});
