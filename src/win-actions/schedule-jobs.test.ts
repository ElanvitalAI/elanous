import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discover } from './run.js';
import { checkJobRequest, describeJob, notSchedulable, type SchedulableAction } from './schedule-jobs.js';

const actions: SchedulableAction[] = [
  { name: 'look', kind: 'read' }, { name: 'tidy', kind: 'change' }, { name: 'drop', kind: 'delete' }, { name: 'mail', kind: 'send' },
  { name: 'schedule.remove', kind: 'change' }, { name: 'mine', kind: 'read', run: { personal: {} } },
  { name: 'both', kind: 'change', steps: [{ do: 'look' }, { do: 'tidy' }] }, { name: 'hidden', kind: 'change', steps: [{ do: 'look' }, { do: 'mail' }] },
  { name: 'jobs', kind: 'change', steps: [{ do: 'look' }, { do: 'schedule.remove' }] }, { name: 'own', kind: 'read', steps: [{ do: 'mine' }] },
];
const job = { name: 'Invented', action: 'look', input: {}, schedule: { frequency: 'weekly', days: ['Monday'], time: '09:00' } };

test('only an action that reads or changes, in all its steps, runs with nobody there', () => {
  expect(actions.filter(action => notSchedulable(action.name, actions) === null).map(action => action.name)).toEqual(['look', 'tidy', 'both']);
  expect(notSchedulable('hidden', actions)).toContain('mail sends something');
  expect(notSchedulable('gone', actions)).toContain('not an Elanous action');
});

test('an action of several steps cannot hide a delete one level deeper', () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-nested-')), dir = join(root, 'graphs/win-actions');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'drop.yaml'), 'name: drop\ndescription: drop\nkind: delete\nrun:\n  ps: scripts/win-actions/drop.ps1\n');
    writeFileSync(join(dir, 'inner.yaml'), 'name: inner\ndescription: inner\nkind: change\nsteps:\n  - { id: a, do: drop, input: {} }\n');
    writeFileSync(join(dir, 'outer.yaml'), 'name: outer\ndescription: outer\nkind: change\nsteps:\n  - { id: a, do: inner, input: {} }\n');
    const found = discover(root, root);
    expect(found.actions.map(action => action.name)).toEqual(['drop', 'inner']);
    expect(found.errors.join()).toContain('outer.yaml');
    expect(notSchedulable('inner', found.actions)).toContain('drop deletes something');
    expect(notSchedulable('outer', found.actions)).toContain('not an Elanous action');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every wrong field is refused before anything is asked', () => {
  expect(checkJobRequest(job, actions).name).toBe('Invented');
  for (const wrong of [{ name: 'a\\b' }, { name: ' a' }, { name: 'x'.repeat(101) }, { input: [] }, { extra: 1 }, { replace: 'yes' },
    { schedule: { ...job.schedule, days: [] } }, { schedule: { ...job.schedule, days: ['monday'] } }, { schedule: { ...job.schedule, time: '24:00' } }])
    expect(() => checkJobRequest({ ...job, ...wrong }, actions)).toThrow();
});

test('a job of somebody else in our folder is told as such', () => {
  expect(describeJob({ name: 'Other', arguments: '/c start' }, '/nowhere', actions)).toEqual({ name: 'Other', action: '', actionMissing: true, actionStatus: 'this job was not made by Elanous' });
  expect(describeJob({ name: 'Ours', arguments: `--headless "C:\\x\\elanous.cmd" win job-run ${'a'.repeat(32)} ${'b'.repeat(64)}` }, '/nowhere', actions).actionStatus).toContain('file of this job is gone');
});

test('the scripts of Windows actions have no syntax that Windows PowerShell 5.1 cannot read', () => {
  const dir = join(process.cwd(), 'scripts/win-actions');
  for (const file of readdirSync(dir).filter(name => name.endsWith('.ps1'))) {
    const code = readFileSync(join(dir, file), 'utf8').replace(/<#[\s\S]*?#>/g, '').replace(/'(?:[^'\n]|'')*'/g, "''").replace(/"(?:[^"\n`]|`.|"")*"/g, '""').replace(/(^|\s)#.*$/gm, '');
    expect({ file, newer: /\|\||&&|\?\?|\?\.[A-Za-z]/.exec(code)?.[0] }).toEqual({ file, newer: undefined });
  }
});
