import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, type IncidentIo } from '../kit/incident/index.js';
import { runCaseResolve } from './case-resolve-cli.js';

const t0 = new Date('2026-12-07T21:35:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const id = 'readback:request:HAND-01:msg:synthetic';
function fixture(): { root: string; io: IncidentIo; ledger: string } {
  const root = mkdtempSync(join(tmpdir(), 'case-resolve-regression-'));
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy unavailable');
  return { root, io: { stateRoot: root, policy }, ledger: join(root, 'cases', 'incident.jsonl') };
}
function open(io: IncidentIo, key = id): void {
  expect(raise(io, { key, owner: 'HAND-01', severity: 'P1', detail: 'synthetic false readback', by: 'TEST-WATCH' }, t0).outcome).toBe('opened');
}

describe('case resolve persistence and failures', () => {
  test('resolve via the CLI survives a fresh process; later ticks skip it while an open control reaches CROWN', () => {
    const { root, io, ledger } = fixture();
    try {
      open(io);
      open(io, 'readback:open-control');
      const result = runCaseResolve([id, '--cause', 'source readback verified', '--by', 'HAND-01'], { stateRoot: root, now: () => at(1) });
      expect(result).toEqual({ exitCode: 0, output: `resolved ${id} state=resolved` });
      const resolvedRow = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(row => row.id === id && row.state === 'resolved');
      expect(resolvedRow).toMatchObject({ schema: 'case-ledger/1', by: 'HAND-01', why: 'source readback verified' });
      // A new Bun process loads the ledger and performs actual clock transitions, not an in-memory simulation.
      const modulePath = join(import.meta.dir, '../kit/incident/index.ts');
      const code = `import { loadIncidentPolicy, readIncidents, tick } from ${JSON.stringify(modulePath)};
        const io = { stateRoot: ${JSON.stringify(root)}, policy: loadIncidentPolicy().policy };
        const before = readIncidents(io).map(i => [i.key, i.state]);
        const cards = []; for (const m of [60,120,180,240,300]) cards.push(...tick(io, new Date(${t0.getTime()} + m * 60000)).carded);
        console.log(JSON.stringify({ before, cards, after: readIncidents(io).map(i => [i.key, i.state]) }));`;
      const child = Bun.spawnSync([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
      expect(child.exitCode, child.stderr.toString()).toBe(0);
      const restarted = JSON.parse(child.stdout.toString());
      expect(restarted.before).toContainEqual([id, 'resolved']);
      expect(restarted.after).toContainEqual([id, 'resolved']);
      expect(restarted.cards.some((c: string) => c.startsWith(`${id}→`))).toBe(false);
      expect(restarted.cards.some((c: string) => c.startsWith('readback:open-control→CROWN'))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('an unreadable ledger returns failure rather than throwing or claiming success', () => {
    const { root, ledger } = fixture();
    try {
      // A directory at the ledger path provokes a read failure without requiring privileged users or filesystem ACLs.
      mkdirSync(ledger, { recursive: true });
      const result = runCaseResolve([id, '--cause', 'verified'], { stateRoot: root, now: () => at(1) });
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain('ledger read failed');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a failed resolved append returns failure and leaves the original incident open', () => {
    const { root, io, ledger } = fixture();
    try {
      open(io);
      const before = readFileSync(ledger, 'utf8');
      chmodSync(ledger, 0o444);
      const result = runCaseResolve([id, '--cause', 'verified'], { stateRoot: root, now: () => at(1) });
      expect(result.exitCode).toBe(1);
      expect(result.output).not.toStartWith('resolved ');
      expect(readFileSync(ledger, 'utf8')).toBe(before);
      expect(readIncidents(io).find(i => i.key === id)?.state).toBe('detected');
    } finally { chmodSync(ledger, 0o644); rmSync(root, { recursive: true, force: true }); }
  });
});

test('an open case survives a fresh reader and climbs once at its deadline', () => {
  const { root, io } = fixture();
  try {
    open(io);
    const modulePath = join(import.meta.dir, '../kit/incident/index.ts');
    const code = `import { loadIncidentPolicy, readIncidents, tick } from ${JSON.stringify(modulePath)};
      const io = { stateRoot: ${JSON.stringify(root)}, policy: loadIncidentPolicy().policy };
      const before = readIncidents(io).find(i => i.key === ${JSON.stringify(id)});
      const first = tick(io, new Date(${at(60).getTime()}));
      const second = tick(io, new Date(${at(60).getTime()}));
      const after = readIncidents(io).find(i => i.key === ${JSON.stringify(id)});
      console.log(JSON.stringify({ owner: before.owner, deadline: before.meta.deadlineAt, holder: after.meta.holder, first: first.climbed, second: second.climbed }));`;
    const child = Bun.spawnSync([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual({ owner: 'HAND-01', deadline: '2026-12-07T22:35:00.000Z', holder: 'OP', first: ['readback:request:HAND-01:msg:synthetic→OP'], second: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
