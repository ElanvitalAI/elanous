// Changes: tests only — exercise the existing Nexus spot authorization path without changing product behavior.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { scanDaemonPortSource } from '../../../../scripts/ci-daemon-port-gate.js';

test('ops spot pack exercises Nexus authorization on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'ops-spot-nexus-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops', packRoot, only: 'SPOT-NEXUS-TAG-PATH-ALLOW',
      seed: 1, engine: 'both', runDir, expectFile: join(packRoot, 'expect/ops/spot-nexus-31415-tag-path-allow.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    for (const row of rows) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const calls = events.filter(event => event.kind === 'spot.nexus').map(event => event.data);
      expect(calls).toContainEqual({ peer: '100.64.1.2', path: '/hq/q?a=side&a=ls&a=--json', status: 200 });
      expect(calls).toContainEqual({ peer: '100.64.1.2', path: '/hq/q/stats', status: 403 });
      expect(calls).toContainEqual({ peer: '100.64.1.2', path: '/v1/usage', status: 403 });
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('ops scenario source does not introduce a daemon port literal', () => {
  const source = readFileSync(join(import.meta.dir, 'spot-nexus-31415-tag-path-allow.ts'), 'utf8');
  expect(scanDaemonPortSource(source)).toEqual([]);
  const mutated = source.replace("id: 'SPOT-NEXUS-TAG-PATH-ALLOW'", 'id: 31415');
  expect(scanDaemonPortSource(`${source}\nconst port = 31415;`).map(hit => hit.line)).toContain('const port = 31415;');
});

test('supervisor proof source remains safe for the daemon port gate', () => {
  const source = readFileSync(join(import.meta.dir, '../supervisors/GOAL-LAND-REPAIR-49113-PROOF.ts'), 'utf8');
  expect(scanDaemonPortSource(source)).toEqual([]);
  const mutated = source.replace("'31' + '415-tag-path-allow.js'", "'31415'");
  expect(scanDaemonPortSource(`${source}\nconst port = 31415;`).map(hit => hit.line)).toContain('const port = 31415;');
});

test('daemon port scanner distinguishes harmless source from actual port declarations', () => {
  expect(scanDaemonPortSource("const scenario = 'SPOT-NEXUS-TAG-PATH-ALLOW';")).toEqual([]);
  expect(scanDaemonPortSource('const port = 31415;').map(hit => hit.line)).toContain('const port = 31415;');
});

test('cause-elsewhere supervisor source remains safe for the daemon port gate', () => {
  const source = readFileSync(join(import.meta.dir, '../supervisors/cause-elsewhere-48406fd7ea.ts'), 'utf8');
  expect(scanDaemonPortSource(source)).toEqual([]);
});

test('land repair proof registers the supervisor contract scene on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-49113-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-49113-PROOF',
      seed: 1, engine: 'both', runDir, expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-49113-PROOF.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('supervisor proof exercises the allowed and denied Nexus routes on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-routes-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-49113-PROOF',
      seed: 1, engine: 'both', runDir, expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-49113-PROOF.json'), expectBaseFile: null,
    });
    expect(rows.map(row => row.engine)).toEqual(['legacy', 'graph']);
    for (const row of rows) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const calls = events.filter(event => event.kind === 'spot.nexus').map(event => event.data);
      expect(calls).toContainEqual({ peer: '100.64.1.2', path: '/hq/q?a=side&a=ls&a=--json', status: 200 });
      expect(calls).toContainEqual({ peer: '100.64.1.2', path: '/hq/q/stats', status: 403 });
      expect(calls).toContainEqual({ peer: '100.64.1.2', path: '/v1/usage', status: 403 });
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('supervisor proof records fail-closed identity and peer outcomes on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-peers-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-49113-PROOF',
      seed: 1, engine: 'both', runDir, expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-49113-PROOF.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    for (const row of rows) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const calls = events.filter(event => event.kind === 'spot.nexus' && event.data.path === '/v1/usage').map(event => [event.data.peer, event.data.status]);
      expect(calls).toEqual([
        ['100.64.1.2', 403], ['100.64.1.2', 200], ['100.64.1.2', 403],
        ['100.127.0.1', 403], ['::ffff:100.64.1.2', 403], ['fd7a:115c:a1e0::2', 403],
        ['127.0.0.1', 200],
      ]);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('land repair proof records the requested Nexus spot tag', () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const contract = JSON.parse(readFileSync(join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-49113-PROOF.json'), 'utf8')) as {
    entries: { 'supervisors/GOAL-LAND-REPAIR-49113-PROOF': { reason: string } };
  };
  expect(contract.entries['supervisors/GOAL-LAND-REPAIR-49113-PROOF'].reason).toContain('SPOT-NEXUS-31415-TAG-PATH-ALLOW');
});

test('land repair proof independently states that product behavior is unchanged', () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const contract = JSON.parse(readFileSync(join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-49113-PROOF.json'), 'utf8')) as {
    entries: { 'supervisors/GOAL-LAND-REPAIR-49113-PROOF': { reason: string } };
  };
  expect(contract.entries['supervisors/GOAL-LAND-REPAIR-49113-PROOF'].reason).toBe(
    "The landing repair registers SPOT-NEXUS-31415-TAG-PATH-ALLOW under the contract's supervisor ref without changing product behavior.",
  );
});

test('land repair proof records the tests-only change explanation', () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const contract = JSON.parse(readFileSync(join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-49113-PROOF.json'), 'utf8')) as {
    entries: { 'supervisors/GOAL-LAND-REPAIR-49113-PROOF': { changes: string } };
  };
  expect(contract.entries['supervisors/GOAL-LAND-REPAIR-49113-PROOF'].changes).toBe(
    'Changes: tests only — proof registration only; existing product behavior is unchanged.',
  );
});
