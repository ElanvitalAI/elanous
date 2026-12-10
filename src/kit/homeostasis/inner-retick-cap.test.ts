// HOMEOSTASIS-RETICK-CAP ⊕ SINGLE-FLIGHT (OP 12-09 20:2x KST) — the inner re-tick never races a fresh registry tick, and a re-tick it
// does spawn carries the registry's run cap (12-09: a train-manager tick spawned by the inner ran 89 min holding the tick lock).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { innerSample, type InnerPorts } from './inner.js';
import { loadAgentHomeostasis } from './spec.js';
import { registryTickCapSec, spawnDoor } from './live.js';

const T = Date.parse('2026-12-09T11:00:00Z');
function ports(tickAgeMin: number, doors: string[][]): InnerPorts {
  return {
    now: () => new Date(T), pid: 1,
    // every fact is the last tick: duty lag ⊕ last action stale (ratio ≫ 1), the tick itself `tickAgeMin` old
    fact: o => ({ atMs: (o as { file?: string }).file === 'last-tick.json' ? T - tickAgeMin * 60_000 : T - 5_000 * 60_000, value: null }) as never,
    inbox: () => ({ depth: 0, oldestMin: 0 }), turn: () => null, proc: () => null,
    cancelTurn: () => ({ ok: true, line: '' }), fold: () => ({ ok: true, line: '' }),
    door: argv => { doors.push([...argv]); return { ok: true, line: 'spawned' }; },
    readState: () => null, writeState: () => {}, heartbeat: () => {}, facts: () => {}, record: () => {},
  };
}

test('duty lag high but the registry ticked 2 min ago → re-tick is a skip (no door) · tick 90 min old → the door runs', () => {
  const spec = loadAgentHomeostasis('train-manager').spec!;
  const fresh: string[][] = [];
  const hb = innerSample(spec, ports(2, fresh));
  expect(hb.healed.action).toBe('re-tick');
  expect(fresh).toEqual([]); expect(hb.healed.line).toContain('registry owns the tick');
  const stale: string[][] = [];
  const hb2 = innerSample(spec, ports(90, stale));
  expect(hb2.healed.action).toBe('re-tick');
  expect(stale).toEqual([['loop', 'agent', 'train-manager', 'tick']]);
});

test('the re-tick cap is the registry run cap (agent.yaml goal_deadline_min 30 → 1800 s) · a capped door is TERMed at the cap', async () => {
  expect(registryTickCapSec('train-manager', 'train-manager-agent')).toBe(1800);
  const root = mkdtempSync(join(tmpdir(), 'retick-cap-'));
  try {
    const r = spawnDoor(['--version'], root, 'cap-probe', 1);
    expect(r.ok).toBe(true); expect(r.line).toContain('cap 1s');
    const log = join(root, 'homeostasis', 'doors', 'cap-probe.log');
    for (let i = 0; i < 100 && !(existsSync(log) && readFileSync(log, 'utf8').trim()); i++) await Bun.sleep(100);
    expect(readFileSync(log, 'utf8')).toMatch(/\d+\.\d+/u); // the capped door still runs the command (eln --version)
  } finally { rmSync(root, { recursive: true, force: true }); }
});
