import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadProject, projectDown, projectUp, type ProjectHost, type ProjectVersions } from '../../../app-run/project-run.js';
import { publishProject, type ProjectVersion, type ProjectVersionStore } from '../../../app-card/acts/project-publish.js';
import { rollbackProject } from '../../../app-card/acts/project-rollback.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PROJECT-UP-DOWN',
  title: 'A project publishes and returns together',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `project-${ctx.seed}-${ctx.engine}`);
      const names = ['service', 'page', 'worker', 'job'];
      for (const name of names) mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, 'elanous-project.yaml'), `apps:\n  service: { folder: service, kind: service, needs: [], values: [] }\n  page: { folder: page, kind: page, needs: [service], values: [] }\n  worker: { folder: worker, kind: worker, needs: [service], values: [] }\n  job: { folder: job, kind: job, needs: [worker], values: [] }\norder: [service, page, worker, job]\n`);
      const project = loadProject(root);
      const pointers: Record<string, string | null> = { service: 's1', page: 'p1', worker: 'w1', job: 'j1' };
      const initial = { ...pointers };
      const events: string[] = [];
      const questions: string[] = [];
      let failWorker = false;
      let away = '';
      let answers: boolean[] = [];
      const history: ProjectVersion[] = [];
      const host: ProjectHost = {
        async current(name) { return pointers[name]!; },
        async start(name) { events.push(`start:${name}`); },
        async healthy(name) { events.push(`healthy:${name}`); if (name === 'worker' && failWorker && pointers.worker === 'worker-new') throw Error('worker failed to start'); },
        async stop(name) { events.push(`stop:${name}`); },
        async publish(name) { events.push(`publish:${name}`); pointers[name] = `${name}-new`; return pointers[name]!; },
        async restore(name, version) { events.push(`restore:${name}`); pointers[name] = version; },
        async isPutAway(name) { return name === away; },
      };
      const versions: ProjectVersionStore = {
        async record(before: ProjectVersions, next: ProjectVersions) {
          if (!history.length) history.push({ id: '0', apps: { ...before } });
          const version = { id: String(history.length), apps: { ...next } }; history.push(version); return version;
        },
        async previous() { return history.at(-2); },
      };
      const confirm = async (question: string) => { questions.push(question); return answers.shift() ?? false; };
      const equal = (observed: unknown, expected: unknown, label: string) => deepStrictEqual(observed, expected, `expected ${label}: ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
      await projectUp(project, host);
      equal(events, names.flatMap(name => [`start:${name}`, `healthy:${name}`]), 'ordered healthy starts');
      events.length = 0;
      await projectDown(project, host);
      equal(events, [...names].reverse().map(name => `stop:${name}`), 'reverse stops');
      events.length = 0;
      failWorker = true; answers = [true];
      let failure = '';
      try { await publishProject(project, { host, versions, confirm }); } catch (error) { failure = String(error); }
      ok(failure.includes('worker failed to start') && failure.includes('previous versions restored'), `expected worker failure and restoration; observed ${failure}`);
      equal(questions.length, 1, 'one confirmation');
      for (const name of names) ok(questions[0]!.includes(name), `expected confirmation to name ${name}; observed ${questions[0]}`);
      equal(events.filter(event => event.startsWith('publish:')), names.slice(0, 3).map(name => `publish:${name}`), 'ordered publication through worker');
      equal(pointers, initial, 'all original versions after failure');
      equal(events.slice(-3), ['restore:worker', 'restore:page', 'restore:service'], 'compensation in reverse order');
      failWorker = false; events.length = 0; questions.length = 0; answers = [true];
      await publishProject(project, { host, versions, confirm });
      equal(questions.length, 1, 'one yes for successful publication');
      equal(events.filter(event => event.startsWith('publish:')), names.map(name => `publish:${name}`), 'all apps published in order');
      equal(history.at(-1)?.apps, Object.fromEntries(names.map(name => [name, `${name}-new`])), 'project version names each new app version');
      const brokenHistory: ProjectVersionStore = {
        async previous() { return { id: 'bad', apps: { service: 's1', page: '', worker: 'w1', job: 'j1' } }; },
        async record() { throw new Error('must not record'); },
      };
      let invalidHistory = '';
      try { await rollbackProject(project, host, brokenHistory); } catch (error) { invalidHistory = String(error); }
      ok(invalidHistory.includes('invalid version'), `expected invalid history refused; observed ${invalidHistory}`);
      equal(pointers, { service: 'service-new', page: 'page-new', worker: 'worker-new', job: 'job-new' }, 'invalid history leaves live versions unchanged');
      const brokenHost: ProjectHost = {
        ...host,
        async healthy(name) { if (name === 'page') throw new Error('page unhealthy'); },
        async restore(name, version) {
          if (name === 'service' && version === 'service-new') throw new Error('host unavailable');
          await host.restore(name, version);
        },
      };
      let rollbackFailure = '';
      try { await rollbackProject(project, brokenHost, versions); } catch (error) { rollbackFailure = String(error); }
      ok(rollbackFailure.includes('project may be partly changed') && rollbackFailure.includes('host unavailable'), `expected honest compensation failure, observed ${rollbackFailure}`);
      equal(pointers.service, 's1', 'unrestored service is reported');
      equal(pointers.page, 'page-new', 'page compensated to live version');
      await host.restore('service', 'service-new');
      await rollbackProject(project, host, versions);
      equal(pointers, initial, 'undo returns every app to previous project version');
      away = 'worker'; questions.length = 0; events.length = 0; answers = [true, false];
      await publishProject(project, { host, versions, confirm });
      equal(questions.length, 2, 'second confirmation for put-away app');
      ok(questions[1]!.includes('worker'), `expected put-away app in second question; observed ${questions[1]}`);
      equal(events, [], 'no publication without second yes');
      questions.length = 0; answers = [true, true];
      await publishProject(project, { host, versions, confirm });
      equal(questions.length, 2, 'two confirmations when publishing remainder');
      equal(events.filter(event => event.startsWith('publish:')), ['publish:service', 'publish:page', 'publish:job'], 'only remaining apps published');
      strictEqual(pointers.worker, initial.worker, `expected put-away worker ${initial.worker}; observed ${pointers.worker}`);
      return { ok: true };
    } catch (error) { return { ok: false, diff: `expected project scene to pass; observed ${error instanceof Error ? error.message : String(error)}` }; }
  },
}];
