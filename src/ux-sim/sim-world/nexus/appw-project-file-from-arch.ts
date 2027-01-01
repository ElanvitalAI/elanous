import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { writeProjectFromArchitecture } from '../../../app-build-docs/project-file.js';
import { readProject } from '../../../app-run/project.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-PROJECT-FILE-FROM-ARCH',
  title: 'Project file validation refuses invalid projects',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `project-${ctx.engine}-${ctx.seed}`);
      mkdirSync(join(root, 'page'), { recursive: true });
      const file = join(root, 'elanous-project.yaml');
      mkdirSync(join(root, 'docs'), { recursive: true });
      const architecture = {
        nodes: [
          { id: 'SVC-page', name: 'page', kind: 'page', folder: 'page', values: ['API_URL'] },
          { id: 'SVC-api', name: 'api', kind: 'service', folder: 'api', values: ['DB_URL'] },
          { id: 'SVC-worker', name: 'worker', kind: 'worker', folder: 'worker', values: ['DB_URL'] },
          { id: 'SVC-job', name: 'job', kind: 'job', folder: 'job', values: [] },
        ],
        edges: [{ from: 'SVC-page', to: 'SVC-api' }, { from: 'SVC-worker', to: 'SVC-api' }, { from: 'SVC-job', to: 'SVC-worker' }],
        data: { bookings: { kind: 'database', access: ['api', 'worker'] } },
        values: { API_URL: 'local', DB_URL: 'local' },
      };
      const architectureFile = join(root, 'docs', 'architecture.json');
      writeFileSync(architectureFile, JSON.stringify(architecture));
      const initial = writeProjectFromArchitecture(root);
      ok(initial.changes.includes('apps'), `expected apps change; observed ${JSON.stringify(initial)}`);
      let project = parse(readFileSync(file, 'utf8'));
      deepStrictEqual(project.apps, {
        page: { folder: 'page', kind: 'page', needs: ['api'], values: ['API_URL'] },
        api: { folder: 'api', kind: 'service', needs: [], values: ['DB_URL'] },
        worker: { folder: 'worker', kind: 'worker', needs: ['api'], values: ['DB_URL'] },
        job: { folder: 'job', kind: 'job', needs: ['worker'], values: [] },
      });
      deepStrictEqual(project.data, { bookings: { kind: 'database', access: ['api', 'worker'] } });
      deepStrictEqual(project.order, ['api', 'page', 'worker', 'job']);
      let raw = readFileSync(file, 'utf8').replace('      - API_URL', '      - API_URL\n      - MANUAL_VALUE # kept by a person');
      ok(raw.includes('MANUAL_VALUE'), 'expected test hand edit to be applied');
      writeFileSync(file, raw);
      architecture.nodes.push({ id: 'SVC-extra', name: 'extra', kind: 'service', folder: 'extra', values: [] });
      writeFileSync(architectureFile, JSON.stringify(architecture));
      const changed = writeProjectFromArchitecture(root);
      ok(changed.changes.includes('apps.extra'), `expected apps.extra change; observed ${JSON.stringify(changed)}`);
      project = parse(readFileSync(file, 'utf8'));
      deepStrictEqual(project.apps.page.values, ['API_URL', 'MANUAL_VALUE']);
      ok(readFileSync(file, 'utf8').includes('# kept by a person'), 'expected comment to survive');
      strictEqual(project.apps.extra.kind, 'service');
      raw = readFileSync(file, 'utf8').replace('kind: page', 'kind: worker');
      writeFileSync(file, raw);
      const conflict = writeProjectFromArchitecture(root);
      deepStrictEqual(conflict.conflicts, ['apps.page.kind: project=worker, architecture=page']);
      strictEqual(readFileSync(file, 'utf8'), raw, 'expected conflict not to change file');

      const check = (body: string, expected: string) => {
        writeFileSync(file, body);
        let observed = 'no error';
        try { readProject(root); } catch (e) { observed = e instanceof Error ? e.message : String(e); }
        strictEqual(observed, expected, `expected ${expected}; observed ${observed}`);
      };
      check('apps:\n  page: { folder: page, kind: page, needs: [page], values: [] }\n', 'Dependency cycle at page');
      check('apps:\n  page: { folder: page, kind: page, needs: [api], values: [] }\n', 'Missing app api in dependencies');
      check('apps:\n  page: { folder: absent, kind: page, needs: [], values: [] }\n', 'Missing app page: absent');
      check('apps:\n  page: { folder: page, kind: page, needs: [], values: [PORT] }\n', 'Value PORT used by page has no definition');
      check('apps:\n  page: { folder: page, kind: page, needs: [], values: [PORT] }\nvalues: { PORT: 3000 }\n', 'no error');
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
