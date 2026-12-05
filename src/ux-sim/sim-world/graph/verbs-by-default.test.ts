import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { realRunBash, runGraph } from '../../../graph-runner/runner.js';
import { loadVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { COMPLETION_KINDS, handTask } from '../../../task-agent/task-hand.js';
import { readVerbCompositions, resolvedComposition } from './verbs-by-default.js';

test('every completion default matches its cataloged verb calls and together they reach every verb', () => {
  const { catalog, errors } = loadVerbCatalog();
  expect(errors).toEqual([]);
  if (!catalog) throw new Error('Could not load the verb catalog');
  const table = readVerbCompositions();
  expect(Object.keys(table).sort()).toEqual([...COMPLETION_KINDS].sort());

  const verbByCall = new Map(catalog.verbs.flatMap(verb =>
    [verb, ...verb.variants].map(unit => [unit.call, verb.verb] as const)));
  const reached = new Set<string>();
  for (const kind of COMPLETION_KINDS) {
    const row = table[kind];
    const { units } = resolvedComposition(kind, row);
    const actual = new Set<string>();
    for (const { template } of units.values()) {
      const verb = verbByCall.get(`${template.graphId}@${template.version}`);
      if (verb !== undefined) actual.add(verb);
    }
    expect([...actual].sort(), kind).toEqual([...row.verbs].sort());
    for (const verb of actual) reached.add(verb);
  }
  expect([...reached].sort()).toEqual(catalog.verbs.map(verb => verb.verb).sort());
});

test('live watch-brief evaluates the predicate after Task Hand drafts completion boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-brief-hand-'));
  const marker = join(root, 'ready.flag');
  writeFileSync(marker, 'ready');
  setElanousConfigDir(root);
  try {
    const execute = realRunBash(() => true);
    const result = await handTask({
      text: `file-exists:${marker}`,
      completion: 'watch-brief',
      live: true,
      preflightGoalDoneBoundary: true,
      statePath: join(root, 'tasks.json'),
      graphRunner: async (path, options) => {
        expect((options.input as { ask: string }).ask).toContain('완료 경계 증거 명령');
        const run = await runGraph(path, {
          ...options,
          routeGraphEvents: false,
          deps: {
            ...options.deps,
            root,
            runBash: (body, opts) => body.includes('/headless-goal-loop.ts')
              ? Promise.resolve({ stdout: '{"outcome":"done","result":"Fixture brief","evidence":{}}', stderr: '', exitCode: 0 })
              : execute(body, opts),
          },
        });
        expect(run.unitCalls?.[0]).toMatchObject({ node: 'watch', exit: 'done' });
        expect(run.path).toContain('decide');
        return run;
      },
    });
    expect(result.launched).toBe(true);
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
