import { expect, test, spyOn } from 'bun:test';
import { runFedKpiCli } from './fed-cli.js';
import { classifyIdleLive } from './idle-live.js';

// Exercise the real CLI output path with the classifier, not a precomputed KPI.
const observe = async () => classifyIdleLive({
  nowMs: Date.now(), isHand: seat => seat.startsWith('HAND-'), hasWork: () => true,
  panes: [{ seat: 'HAND-A', state: 'IDLE', sinceMs: 10 }, { seat: 'HAND-B', state: 'IDLE', sinceMs: 20 },
    { seat: 'HAND-EXIT', state: 'EXITED', sinceMs: 30 }],
  cells: [{ owner: 'HAND-B', status: 'yellow' }, { owner: 'HAND-NO-PANE', status: 'red' }], leases: [],
});

test('CLI JSON uses live pane classification and separates stalled holders', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(await runFedKpiCli({ json: true, window: '2h' }, { observeIdle: observe })).toBe(0);
    const kpi = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(Array.isArray(kpi.subagentDensity.hosts)).toBe(true);
    expect(kpi.re_success_ratio === null || typeof kpi.re_success_ratio === 'number').toBe(true);
    expect(kpi).toHaveProperty('repair_to_ready_ratio');
    expect(kpi).toHaveProperty('self_healing_rate_pct');
    expect(kpi).toHaveProperty('immune_self_heal_rate');
    expect(kpi.idleWithWorkHands).toBe(1);
    expect(kpi.idleWithWorkSeats).toEqual(['HAND-A']);
    expect(kpi.stalledHolders).toEqual([{ seat: 'HAND-B', sinceMs: 20 }]);
  } finally { log.mockRestore(); }
});

test('CLI reports unavailable observation as null, never stale ledger figures', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(await runFedKpiCli({ json: true, window: '2h' }, { observeIdle: async () => null })).toBe(0);
    const kpi = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(kpi.idleWithWorkHands).toBeNull();
    expect(kpi.idleWithWorkSeats).toBeNull();
    expect(kpi.stalledHolders).toBeNull();
    await runFedKpiCli({ window: '2h' }, { observeIdle: async () => { throw new Error('unavailable'); } });
    const text = String(log.mock.calls.at(-1)?.[0]);
    expect(text).toContain('idle-with-work hands: UNMEASURED');
    expect(text).toContain('stalled holders: UNMEASURED');
  } finally { log.mockRestore(); }
});

test('CLI human output preserves other KPI lines and names stalled holders', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runFedKpiCli({ window: '2h' }, { observeIdle: observe });
    const text = String(log.mock.calls.at(-1)?.[0]);
    expect(text).toContain('idle-with-work hands: 1 (HAND-A)');
    expect(text).toContain('stalled holders: 1 (HAND-B)');
    expect(text).toContain('subagent density:');
    expect(text).toContain('re_success_ratio · ');
    expect(text).toContain('repair_to_ready_ratio · ');
    expect(text).toContain('Self-healing rate: ');
    expect(text).toContain('Policy changes passing the simulation gate (7d): 미측정');
    expect(text).toContain('Incidents caught in advance by simulation (7d): 미측정');
    expect(text).toContain('Expectation-table pass rate: 미측정');
    expect(text).not.toContain('HAND-NO-PANE');
    expect(text).toContain('\n');
  } finally { log.mockRestore(); }
});
