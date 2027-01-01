// ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-U1 — weekly-lesson.test.ts passes in both Weave form and old form (U1)
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function runWeeklyLessonTest(root: string, stateRoot: string): { ok: boolean; status: number | null; output: string } {
  const res = spawnSync('bun', ['test', 'graphs/demo/persona-teacher/weekly-lesson.test.ts'], {
    cwd: root,
    env: { ...process.env, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const passed = res.status === 0 && output.includes('5 pass') && output.includes('0 fail');
  return { ok: passed, status: res.status, output };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-U1',
    title: 'weekly-lesson.test.ts passes in both Weave form and old form (U1)',
    async run(ctx) {
      const demoDir = resolve('graphs/demo/persona-teacher');
      const weeklyFile = join(demoDir, 'weekly-lesson.yaml');
      const packFile = join(demoDir, 'lesson-pack.yaml');
      const weeklySource = readFileSync(weeklyFile, 'utf8');
      const packSource = readFileSync(packFile, 'utf8');
      if (!weeklySource.includes('apiVersion: elanous.dev/graph/v2') || !packSource.includes('apiVersion: elanous.dev/graph/v2')) {
        return simWorldFailure('checked-in persona-teacher graphs must be in Weave form (apiVersion: elanous.dev/graph/v2)');
      }

      const weaveState = join(ctx.universeRoot, 'state-weave');
      const oldState = join(ctx.universeRoot, 'state-old');

      const weaveRun = runWeeklyLessonTest(resolve('.'), weaveState);
      ctx.recorder.event('weave-form', { ok: weaveRun.ok, status: weaveRun.status });
      if (!weaveRun.ok) {
        return simWorldFailure('weave-form weekly-lesson.test.ts failed', weaveRun.output.slice(-500));
      }

      const oldRoot = mkdtempSync(join(tmpdir(), 'persona-teacher-old-u1-'));
      const oldDir = join(oldRoot, 'graphs/demo/persona-teacher');
      try {
        const weeklyOld = oldFormText(weeklySource, weeklyFile);
        const packOld = oldFormText(packSource, packFile);
        if (weeklyOld.includes('apiVersion: elanous.dev/graph/v2') || packOld.includes('apiVersion: elanous.dev/graph/v2')) {
          return simWorldFailure('oldFormText did not lower graphs out of apiVersion: elanous.dev/graph/v2');
        }
        if (!weeklyOld.includes('graph_id: weekly-lesson') || !packOld.includes('graph_id: lesson-pack')) {
          return simWorldFailure('oldFormText did not produce old-form graph_id headers');
        }
        mkdirSync(oldDir, { recursive: true });
        for (const name of ['src', 'scripts', 'node_modules']) {
          symlinkSync(resolve(name), join(oldRoot, name), 'dir');
        }
        copyFileSync(resolve('package.json'), join(oldRoot, 'package.json'));
        writeFileSync(join(oldDir, 'weekly-lesson.yaml'), weeklyOld);
        writeFileSync(join(oldDir, 'lesson-pack.yaml'), packOld);
        copyFileSync(join(demoDir, 'recipes.yaml'), join(oldDir, 'recipes.yaml'));
        copyFileSync(join(demoDir, 'weekly-lesson.test.ts'), join(oldDir, 'weekly-lesson.test.ts'));

        const oldRun = runWeeklyLessonTest(oldRoot, oldState);
        ctx.recorder.event('old-form', { ok: oldRun.ok, status: oldRun.status });
        if (!oldRun.ok) {
          return simWorldFailure('old-form weekly-lesson.test.ts failed', oldRun.output.slice(-500));
        }
      } finally {
        rmSync(oldRoot, { recursive: true, force: true });
      }

      // Run the shipped read-progress command with ledgers created in reverse filename order.
      // The completion order must follow sorted ledger names, not filesystem enumeration.
      const graph = parse(weeklySource) as { nodes?: Array<{ id?: unknown; recipe?: unknown }> };
      const recordNodes = graph.nodes?.filter(node => node.recipe === 'cmd:record-progress') ?? [];
      if (recordNodes.length !== 1 || typeof recordNodes[0]?.id !== 'string' || !recordNodes[0].id) {
        return simWorldFailure('weekly-lesson graph must declare exactly one record-progress recipe with an id');
      }
      const recordNodeId = recordNodes[0].id;
      const orderedRoot = join(ctx.universeRoot, 'state-ordered');
      const ledgerDir = join(orderedRoot, 'graph-runs', 'weekly-lesson');
      mkdirSync(ledgerDir, { recursive: true });
      // The external event supplies a selection; the shipped command produces
      // each record that the simulated ledger device will later return.
      const records: Record<string, string> = {};
      for (const [file, lesson] of [['z.json', 'unit-2'], ['a.json', 'unit-1']]) {
        const eventFile = join(orderedRoot, `${file}.event.json`);
        writeFileSync(eventFile, JSON.stringify({ input: { scheduledAt: '2026-11-01T11:00:00.000Z' },
          outputs: { 'select-next': { lesson, completed: [] } } }));
        const record = spawnSync('bun', ['scripts/persona-teacher/weekly-lesson-node.ts', 'record-progress'], {
          cwd: resolve('.'), env: { ...process.env, ELANOUS_STATE_DIR: orderedRoot, ELANOUS_GRAPH_CONTEXT: eventFile },
          encoding: 'utf8', timeout: 30_000,
        });
        if (record.status !== 0) return simWorldFailure('record-progress failed while preparing ledger device', record.stderr);
        records[file] = record.stdout;
      }
      const contextFile = join(orderedRoot, 'context.json');
      writeFileSync(contextFile, JSON.stringify({ input: { scheduledAt: '2026-11-01T11:00:00.000Z' } }));
      // Filesystems may enumerate names in either order. This external device makes
      // that order reproducibly descending while leaving the ledger data untouched.
      const directoryDevice = join(orderedRoot, 'directory-device.ts');
      writeFileSync(directoryDevice, `import * as fs from 'node:fs';
import { mock } from 'bun:test';
const records = JSON.parse(process.env.SIM_LEDGER_RECORDS);
const readDirectory = fs.readdirSync;
const readFile = fs.readFileSync;
mock.module('node:fs', () => ({ ...fs,
  readdirSync: (path, ...args) => String(path) === process.env.SIM_LEDGER_DIR
    ? ['z.json', 'a.json'] : readDirectory(path, ...args),
  readFileSync: (path, ...args) => {
    const name = String(path).slice((process.env.SIM_LEDGER_DIR + '/').length);
    if (String(path).startsWith(process.env.SIM_LEDGER_DIR + '/') && name in records) {
      return JSON.stringify({ nodes: [{ nodeId: process.env.SIM_RECORD_NODE, ok: true, output: records[name] }] });
    }
    return readFile(path, ...args);
  },
}));
`);
      const orderedRun = spawnSync('bun', ['--preload', directoryDevice, 'scripts/persona-teacher/weekly-lesson-node.ts', 'read-progress'], {
        cwd: resolve('.'), env: { ...process.env, ELANOUS_STATE_DIR: orderedRoot, ELANOUS_GRAPH_CONTEXT: contextFile,
          SIM_LEDGER_DIR: ledgerDir, SIM_LEDGER_RECORDS: JSON.stringify(records), SIM_RECORD_NODE: recordNodeId },
        encoding: 'utf8', timeout: 30_000,
      });
      let observed: unknown;
      try { observed = JSON.parse(orderedRun.stdout).completed; } catch { observed = orderedRun.stdout || orderedRun.stderr; }
      const expected = ['unit-1', 'unit-2'];
      ctx.recorder.event('ledger-order', { expected, observed, status: orderedRun.status });
      if (orderedRun.status !== 0 || JSON.stringify(observed) !== JSON.stringify(expected)) {
        return simWorldFailure(`read-progress ledger order: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)} (status ${orderedRun.status})`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
      return { ok: true, summary: 'weekly-lesson.test.ts passed in both Weave form and old form (U1)' };
    },
  },
];
