import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pulseWithoutConverge } from './elan-gap-guardian-8d116fb4d00ffe6b-c2.js';

// Fleet and clock are the existing parent proof's synthetic inputs, not live hosts.
test('a converge port offers a baseline action and executes the selected action', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-c2-pick-'));
  try {
    const hosts = ['minim5', 'msb1', 'minih', 'mbp'];
    const named = ['minim5:remote-codex-access-only-zshenv', 'msb1:remote-codex-access-only-zshenv', 'minih:colorterm-zshenv', 'mbp:colorterm-zshenv', 'hq:colorterm-zshenv'];
    const start = new Date('2026-11-27T10:00:00.000Z');
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    let calls = 0;
    const deps = (now: Date): PulseDeps => {
      const probes = hosts.map(host => ({ host, reachable: true, load1: 1, ncpu: 18 }));
      const post = () => 1;
      const view: GuardianView = { now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null };
      const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} };
      return {
        stateRoot: root, now, memory, probes: () => probes, fuelSnapshot: () => null,
        credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post,
        heavy: () => ({ view, ports, close: () => {} }), beat: () => {},
        converge: () => ({
          exec: (target, program) => {
            calls++;
            const raw = program.match(/ARGS = '([^']+)'/)?.[1] ?? '';
            const args = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as { op?: string; senses?: unknown[] };
            if (args.op !== 'senses' || !Array.isArray(args.senses)) return JSON.stringify({ ok: true, value: 'ok', line: 'fixed' });
            return JSON.stringify({ values: args.senses.map(s => {
              const blob = JSON.stringify(s);
              const item = named.find(k => k.startsWith(`${target.id}:`))?.split(':')[1] ?? '';
              if (item && blob.includes(item)) return null;
              if (blob.includes('absent')) return null;
              if (blob.includes('dirs')) return 0;
              if (blob.includes('count')) return 1;
              if (blob.includes('true')) return true;
              if (blob.includes('contains') || blob.includes('ProgramArguments')) return '--http';
              return 'truecolor';
            }) });
          },
          ledgerHosts: () => hosts, selfHost: () => 'hq', appendLedger: () => {},
        }),
      };
    };
    const first = runResidentPulse(deps(start));
    const choices = first.elan?.facet.organChoices.filter(c => c.action === 'host-converge') ?? [];
    const reading = first.elan?.facet.kpis.find(k => k.name === 'host_baseline_drift')?.reading;
    expect(choices.length).toBeGreaterThanOrEqual(9);
    expect(reading?.kind).toBe('value');
    if (reading?.kind === 'value') expect(reading.value).toBeGreaterThanOrEqual(9);
    expect(choices.some(c => c.target.startsWith('minim5:'))).toBe(true);
    expect(choices.some(c => c.target.startsWith('msb1:'))).toBe(true);
    const picked = choices[0];
    expect(picked).toBeDefined();
    if (!picked) throw new Error('host-converge was not offered');
    const picksDir = join(root, 'loop-agents', 'guardian');
    mkdirSync(picksDir, { recursive: true });
    const pickAt = new Date(start.getTime() + 61 * 60_000);
    writeFileSync(join(picksDir, 'elan-picks.json'), JSON.stringify({ at: pickAt.toISOString(), picks: [picked] }));
    const callsBeforePick = calls;
    const second = runResidentPulse(deps(new Date(pickAt.getTime() + 1000)));
    expect(calls).toBeGreaterThan(callsBeforePick);
    expect(second.elan?.ranPicks.some(p => p.startsWith(`host-converge ${picked.target} → ok `))).toBe(true);
    expect(second.elan?.facet.pickResults[`host-converge:${picked.target}`]?.ok).toBe(true);
    const after = second.elan?.facet.kpis.find(k => k.name === 'host_baseline_drift')?.reading;
    expect(after?.kind).toBe('value');
    expect(second.elan?.facet.organChoices.some(c => c.action === 'baseline-converge')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a pulse without a converge port does not offer host-converge', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-c2-'));
  try {
    const result = pulseWithoutConverge(root);
    expect(result.elan).toBeDefined();
    expect(result.elan?.facet.organChoices.filter(c => c.action === 'host-converge')).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
