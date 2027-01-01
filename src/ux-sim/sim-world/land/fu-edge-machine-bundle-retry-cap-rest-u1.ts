// U1 evidence: every retry-cap finding enters through the shipped win-receipt CLI.
// Landing repair proof at a6ce3faf6fb7: machine-live-retry and machine-adapter-retry
// tests: 7 pass, 0 fail; the Windows fallback scenario returned {"ok":true}.
// The product fix is already on main in #58211; no new defect was reproduced in
// this PR's allowed scope. HQ decides the proof-only exception, PR body edit,
// and pregate; none is claimed as complete here.
import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { runnerJournal } from '../../../land-graph/win-receipt-runner.js';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectMachines } from '../../../land-graph/machine-bundles.js';
import { adapterJournal } from '../../../land-graph/machine-adapter-retry.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const cli = async (root: string) => {
  const out = await simCli(['land', 'win-receipt', 'run', '--once'], {
    mode: 'spawn', injectTestFlag: false, stateRoot: root,
    allowPaths: [['land', 'win-receipt', 'run']], timeoutMs: 60000,
  });
  assert.equal(out.exitCode, 0, `CLI exit ${out.exitCode}: ${out.stderr} ${out.stdout}`);
  return JSON.parse(out.stdout.trim()) as string;
};

const age = (path: string) => {
  const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) row.at = '2020-01-01T00:00:00.000Z';
  // ps1-encoding: not-ps1 fixture attempt journal JSONL
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-U1',
  title: 'Every machine bundle retry finding via shipped CLI',
  async run(ctx) {
    const root = ctx.universeRoot;
    const head = '1234567890123456789012345678901234567890';
    collectMachines(root, { number: 42, head, files: ['apps/desktop/src/mac.ts'], title: 'mac' }, false);
    collectMachines(root, { number: 43, head, files: [], title: 'windows' }, true);
    const db = new Database(join(root, 'land-graph', 'machine-bundles.sqlite'));
    db.run('UPDATE items SET dirty=0'); db.close();
    const adapter = join(root, 'machine-bundle-run'), calls = join(root, 'calls');
    // ps1-encoding: not-ps1 fixture POSIX adapter executable
    writeFileSync(adapter, `#!/bin/sh\necho attempt >> '${calls}'\necho '{}'\n`); chmodSync(adapter, 0o755);
    const journal = join(root, 'land-graph', 'machine-adapter-attempts.jsonl');
    const outputs: string[] = [];
    for (let i = 0; i < 5; i++) {
      outputs.push(await cli(root));
      if (i < 4) age(journal);
    }
    assert.deepEqual(outputs, ['done', 'done', 'done', 'done', 'done'], 'CLI must settle every adapter tick');
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 6, 'Mac and Windows adapter calls stop at three each');
    const rows = readFileSync(journal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.filter(row => row.key.startsWith('mac/42/') && row.reason === 'no-result').map(row => row.attempt), [1, 2, 3]);
    assert.deepEqual(rows.filter(row => row.key.startsWith('windows/43/') && row.reason === 'no-result').map(row => row.attempt), [1, 2, 3]);
    assert.equal(rows.every(row => row.key === `mac/42/${head}` || row.key === `windows/43/${head}`), true, 'journal rows retain exact PR and head identity');
    assert.equal(rows.filter(row => row.reason === 'no-result').every(row => row.at === '2020-01-01T00:00:00.000Z'), true, 'aged no-result rows remain explicitly timestamped');
    assert.equal(rows.filter(row => row.reason === 'attempt-cap').length, 4, 'cap records are durable and do not execute the adapter');

    // No adapter: the same shipped CLI must enter the independent Windows runner.
    const winRoot = join(root, 'windows-runner');
    mkdirSync(winRoot, { recursive: true });
    const realHead = '1111111111111111111111111111111111111111';
    for (const number of [101, 102, 103]) collectMachines(winRoot, { number, head: realHead, files: ['scripts/win/missing.ps1'], title: 'windows' }, true);
    const winDb = new Database(join(winRoot, 'land-graph', 'machine-bundles.sqlite'));
    winDb.run('UPDATE items SET dirty=0'); winDb.close();
    const winJournal = runnerJournal(winRoot);
    assert.equal(await cli(winRoot), 'done');
    assert.equal(await cli(winRoot), 'done');
    const winRows = () => readFileSync(winJournal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(winRows().map(row => [row.pr, row.attempt, row.reason]), [[101, 1, 'source'], [102, 1, 'source'], [103, 1, 'source']], 'Windows cooldown suppresses immediate retries');
    for (let i = 0; i < 4; i++) { age(winJournal); assert.equal(await cli(winRoot), 'done'); }
    const windows = winRows();
    assert.deepEqual([101, 102, 103].map(pr => windows.filter(row => row.pr === pr).map(row => [row.head, row.attempt, row.reason, Boolean(row.handoff)])), [
      [[realHead, 1, 'source', false], [realHead, 2, 'source', false], [realHead, 3, 'source', true]],
      [[realHead, 1, 'source', false], [realHead, 2, 'source', false], [realHead, 3, 'source', true]],
      [[realHead, 1, 'source', false], [realHead, 2, 'source', false], [realHead, 3, 'source', true]],
    ], 'Windows runner stops each item at three attempts and hands off');

    const raceRoot = join(root, 'race');
    mkdirSync(raceRoot, { recursive: true });
    collectMachines(raceRoot, { number: 46, head, files: ['apps/desktop/src/mac.ts'], title: 'mac' }, false);
    const raceDb = new Database(join(raceRoot, 'land-graph', 'machine-bundles.sqlite'));
    raceDb.run('UPDATE items SET dirty=0'); raceDb.close();
    const raceCalls = join(raceRoot, 'calls');
    // ps1-encoding: not-ps1 fixture POSIX adapter executable
    writeFileSync(join(raceRoot, 'machine-bundle-run'), `#!/bin/sh\nsleep 1\necho attempt >> '${raceCalls}'\necho '{}'\n`);
    chmodSync(join(raceRoot, 'machine-bundle-run'), 0o755);
    const [raceA, raceB] = await Promise.all([cli(raceRoot), cli(raceRoot)]);
    assert.deepEqual([raceA, raceB].sort(), ['done', 'locked'], 'concurrent shipped entries serialize one bundle run');
    assert.equal(readFileSync(raceCalls, 'utf8').trim().split('\n').length, 1, 'concurrent entries invoke the adapter once');

    const unreadRoot = join(root, 'unread-journal');
    mkdirSync(unreadRoot, { recursive: true });
    collectMachines(unreadRoot, { number: 45, head, files: ['apps/desktop/src/mac.ts'], title: 'mac' }, false);
    const unreadDb = new Database(join(unreadRoot, 'land-graph', 'machine-bundles.sqlite'));
    unreadDb.run('UPDATE items SET dirty=0'); unreadDb.close();
    mkdirSync(adapterJournal(unreadRoot), { recursive: true });
    const unreadAdapterCalls = join(unreadRoot, 'adapter-started');
    // ps1-encoding: not-ps1 fixture POSIX adapter executable
    writeFileSync(join(unreadRoot, 'machine-bundle-run'), `#!/bin/sh\necho started >> '${unreadAdapterCalls}'\necho '{}'\n`);
    chmodSync(join(unreadRoot, 'machine-bundle-run'), 0o755);
    assert.equal(await cli(unreadRoot), 'failed', 'unreadable journal must fail closed, never become done');
    assert.equal(existsSync(unreadAdapterCalls), false, 'failed journal read must not invoke the adapter');
    ctx.recorder.event('shipped-cli-machine-retry-cap', { macAttempts: 3, windowsAttempts: 3, unread: 'failed-closed' });
    return { ok: true };
  },
}];
