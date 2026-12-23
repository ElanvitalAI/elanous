import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convergeEvents, gradeTreatmentRows, loadMemoryPolicy, recall } from './memory-ledger.js';
import { parseVaccines, readVaccineEvents, replayVerifier, vaccineEvents } from './vaccine.js';

const sha = 'a'.repeat(40);
const row = { id: 'v1', signature: { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded' }, treatment: { action: 'requeue', undo: 'drop-row' }, scene: 'S', proof_sha: sha, proven_at: '2026-12-09T00:00:00Z' };

describe('immune vaccines (ELAN-IMMUNE-OBSERVE-PATROL live switch)', () => {
  test('an empty memory recalls nothing; one vaccine arms an auto memory for the first live sighting', () => {
    const policy = loadMemoryPolicy();
    const sig = { zone: 'queue' as const, antigen: 'car-left-queue', cause: 'unloaded', target: '44001' };
    expect(recall(sig, [], policy, Date.parse('2026-12-09T01:00:00Z')).kind).toBe('miss');
    const pending = convergeEvents(vaccineEvents(parseVaccines({ vaccines: [row] }).vaccines), []);
    const rows = gradeTreatmentRows(pending, [], policy, Date.parse('2026-12-09T01:00:00Z'));
    const hit = recall(sig, rows, policy, Date.parse('2026-12-09T01:00:00Z'));
    expect(hit.kind).toBe('hit');
    expect(hit.kind === 'hit' && hit.row.body.grade).toBe('auto');
    expect(hit.kind === 'hit' && hit.row.body.treatment.action).toBe('requeue');
    // replaying the same vaccine on the next pulse appends nothing
    expect(convergeEvents(vaccineEvents(parseVaccines({ vaccines: [row] }).vaccines), rows)).toHaveLength(0);
  });

  test('malformed rows are skipped with a reason, never half-armed', () => {
    const r = parseVaccines({ vaccines: [{ ...row, proof_sha: 'abc' }, { ...row, signature: { ...row.signature, zone: 'nowhere' } }, row] });
    expect(r.vaccines).toHaveLength(1);
    expect(r.invalid.map(i => i.reason)).toEqual(['proof_sha', 'signature']);
  });

  test('the shipped policy carries a well-formed vaccine for the queue antigen', () => {
    const ev = readVaccineEvents();
    expect(ev.some(e => e.signature.zone === 'queue' && e.signature.antigen === 'car-left-queue' && e.treatment.action === 'requeue')).toBe(true);
  });

  test('the installed policy arms one auto memory row for every 0.4.24 auto antigen', () => {
    const policy = loadMemoryPolicy();
    const at = Date.parse('2026-12-22T04:00:00Z');
    const events = readVaccineEvents();
    const expected = [
      ['queue', 'car-left-queue', 'unloaded', 'requeue'],
      ['desktop', 'layout.mode-mixed', 'side-visible', 'restore-layout-defaults'],
      ['desktop', 'layout.panel-overflow', 'outside-content', 'restore-layout-defaults'],
      ['desktop', 'layout.app-too-small', 'below-minimum', 'restore-layout-defaults'],
      ['hand', 'llm-account-exhausted', 'spent', 'account-lease'],
      ['host', 'host.dead-but-ready', 'lease-stopped', 're-place'],
      ['queue', 'queue.car-stuck', 'outside-intake', 'promote-to-intake'],
      ['host', 'fleet.spot-oscillation', 'snapshot-churn', 'reserve-pregate-capacity'],
      ['pr', 'gh.graphql-quota', 'exhausted', 'defer-graphql'],
      ['hand', 'fleet.batch-brain-unleased', 'no-lease', 'supply-next-brain'],
      ['loop', 'loops.supervisor-starved', 'run-cap', 'kill-exact-pid'],
      ['ledger', 'ledger.card-ownerless', 'empty-owner', 'assign-owner'],
      ['ledger', 'ledger.stale-clamp', 'ttl-exceeded', 'prune-stage-clamp'],
      ['pr', 'pr.pregate-infra-red', 'host-unreachable', 'rerun-other-host'],
      ['loop', 'loops.trigger-tick.stale', 'tick-over-lock-stale-sec', 'kill-exact-pid'],
    ] as const;
    expect(events).toHaveLength(expected.length);
    const rows = gradeTreatmentRows(convergeEvents(events, []), [], policy, at);
    const base = mkdtempSync(join(tmpdir(), 'vaccine-rows-'));
    const code = join(base, 'versions', 'current', 'node_modules', 'elanous');
    mkdirSync(join(code, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(code, 'graphs', 'policies', 'immune.yaml'), readFileSync(join(import.meta.dir, '../../../graphs/policies/immune.yaml')));
    const verify = replayVerifier(code, () => { throw new Error('installed proof must not call git'); });
    for (const [zone, antigen, cause, action] of expected) {
      const event = events.find(e => e.signature.zone === zone && e.signature.antigen === antigen && e.signature.cause === cause);
      expect(event?.treatment.action).toBe(action);
      const hit = recall({ zone, antigen, cause, target: 'live-1' }, rows, policy, at);
      expect(hit.kind).toBe('hit');
      expect(hit.kind === 'hit' && hit.row.body.grade).toBe('auto');
      expect(hit.kind === 'hit' && hit.row.body.treatment.action).toBe(action);
      expect(verify(event!.simReplaySha!)).toBe(true);
    }
    expect(verify('e'.repeat(40))).toBe(false);
    expect(events.some(e => e.signature.antigen === 'supply.launch-without-receipt')).toBe(false);
  });

  test('the shipped policy vaccinates the three desktop layout antigens with the patrol\'s own signature and first aid', () => {
    const policy = loadMemoryPolicy();
    const at = Date.parse('2026-12-13T00:00:00Z');
    const desktop = readVaccineEvents().filter(e => e.signature.zone === 'desktop');
    expect(desktop.map(e => `${e.signature.antigen}:${e.signature.cause}`)).toEqual([
      'layout.mode-mixed:side-visible', 'layout.panel-overflow:outside-content', 'layout.app-too-small:below-minimum',
    ]);
    const rows = gradeTreatmentRows(convergeEvents(desktop, []), [], policy, at);
    for (const e of desktop) {
      const hit = recall({ ...e.signature, target: 'project-1' }, rows, policy, at);
      expect(hit.kind === 'hit' && hit.row.body.treatment.action).toBe('restore-layout-defaults');
    }
  });

  test('install layout (no .git): verified through install.json source ⊕ commit ancestry', () => {
    const base = mkdtempSync(join(tmpdir(), 'vaccine-'));
    const code = join(base, 'node_modules', 'elanous'); mkdirSync(code, { recursive: true });
    const installed = 'b'.repeat(40);
    writeFileSync(join(base, 'install.json'), JSON.stringify({ source: '/src/checkout', commit: installed }));
    const calls: string[][] = [];
    const verify = replayVerifier(code, args => { calls.push(args); return args.includes(sha) ? 0 : 1; });
    expect(verify(installed)).toBe(true);
    expect(verify(sha)).toBe(true);
    expect(calls[0]).toEqual(['-C', '/src/checkout', 'merge-base', '--is-ancestor', sha, installed]);
    expect(verify('c'.repeat(40))).toBe(false);
    expect(verify('short')).toBe(false);
    // no install record = unverified
    expect(replayVerifier(join(base, 'nowhere'), () => 0)(sha)).toBe(false);
  });
});
