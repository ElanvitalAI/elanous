import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { acpLlmPoolFor, disposeAcpLlmPools } from '../../../llm/acp-llm/pool-registry.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { fitSeats, seatPools } from '../../../llm/brain-relay/seats.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { startBrainRelay } from '../../../llm/brain-relay/serve.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const makePolicy = (agy: number, claude = 2): RelayPolicy => ({
  ...RELAY_OFF,
  enabled: true,
  order: ['agy', 'codex', 'claude'],
  backends: Object.fromEntries(
    Object.entries({ agy, codex: 3, claude }).map(([id, maxSessions]) => [id, { id, route: id, payer: id, maxSessions, enabled: true }]),
  ),
});

const poolFact = (workers: number) => ({ workers, memoryCapMb: 2048 });
const seatMap = (p: RelayPolicy) => Object.fromEntries(Object.values(p.backends).map(b => [b.id, b.maxSessions]));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-POOL-SEATS',
  title: 'Relay admitted seats, memory fit, and ACP pool worker count stay one number',
  async run(ctx) {
    // C1: the shipped relay's authenticated status reports the eleven shared agy/codex/claude seats.
    // The default pack is product input; no expected seat count is installed into the scene's state.
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot, 'flag');
    const token = 'relay-pool-seats-scene-token';
    let live: Awaited<ReturnType<typeof startBrainRelay>> | undefined;
    try {
      live = await startBrainRelay({ hostname: '127.0.0.1', port: 0, token, allowLoopback: true, advertise: null });
      const response = await fetch(`${live.url}/v1/brain/relay/status`, { headers: { authorization: `Bearer ${token}` } });
      const status = await response.json() as { enabled?: boolean; slots?: { backend: string; max: number }[] };
      const selected = (status.slots ?? []).filter(s => ['agy', 'codex', 'claude'].includes(s.backend));
      const total = selected.reduce((n, s) => n + s.max, 0);
      if (response.status !== 200 || !status.enabled || selected.length !== 3 || total !== 11) {
        return { ok: false, reason: 'C1 live relay did not report eleven shared seats', diff: JSON.stringify({ http: response.status, status, total }) };
      }
      ctx.recorder.event('relay-live-eleven-seats', { slots: selected, total });
    } finally {
      live?.stop();
      await disposeAcpLlmPools();
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    }

    // C1: seats of the ledger stand while memory holds them (16); a host short of memory gets fewer seats and RelayAdmission reports the smaller number
    const fullMem = seatMap(fitSeats(makePolicy(16), { agy: poolFact(3), claude: poolFact(0) }, 64 * 1024));
    if (fullMem.agy !== 16 || fullMem.codex !== 3 || fullMem.claude !== 2) {
      return { ok: false, reason: 'C1 fullMem fitSeats mismatch', diff: JSON.stringify(fullMem) };
    }

    const lowMemPolicy = fitSeats(makePolicy(16), { agy: poolFact(3), claude: poolFact(0) }, 5 * 1024);
    const lowMemSeats = seatMap(lowMemPolicy);
    const admittedMax = new RelayAdmission(lowMemPolicy).snapshot().find(s => s.backend === 'agy')?.max;
    if (lowMemSeats.agy !== 5 || lowMemSeats.codex !== 3 || lowMemSeats.claude !== 1 || admittedMax !== 5) {
      return { ok: false, reason: 'C1 lowMem fitSeats/RelayAdmission mismatch', diff: JSON.stringify({ lowMemSeats, admittedMax }) };
    }

    // E1: 0 available memory still keeps at least 1 seat
    const zeroMem = seatMap(fitSeats(makePolicy(16), { agy: poolFact(0), claude: poolFact(0) }, 0));
    if (zeroMem.agy !== 1 || zeroMem.claude !== 1) {
      return { ok: false, reason: 'E1 zero-memory floor mismatch', diff: JSON.stringify(zeroMem) };
    }

    // C1 + U1: 4+ agy conversations answered concurrently when pool resizes; shrinking waits for busy turns then holds smaller number
    let started = 0;
    const fakeAgent = () => {
      started++;
      return { alive: true, pid: started, start: async () => {}, stop: async () => {}, whenExited: () => new Promise(() => {}) } as never;
    };
    const pool = new AcpLlmPool(
      { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never },
      { createAgent: fakeAgent, policy: { ...defaultPoolPolicy(), maxWorkers: 3 } } as never,
    );
    try {
      const held = await Promise.all([pool.lease(), pool.lease(), pool.lease()]);
      if (held.length !== 3) return simWorldFailure('Expected 3 initial leases', 'Expected 3 initial leases');
      const fourth = pool.lease();
      await Promise.resolve();
      const beforeResize = pool.stats();
      if (beforeResize.busy !== 3 || beforeResize.waiting !== 1) {
        return { ok: false, reason: 'E1 4th lease did not wait at 3 seats', diff: JSON.stringify(beforeResize) };
      }
      pool.resize(4);
      await fourth;
      const afterGrow = pool.stats();
      if (afterGrow.workers !== 4 || afterGrow.busy !== 4 || afterGrow.waiting !== 0) {
        return { ok: false, reason: 'C1 pool.resize(4) did not admit 4th conversation', diff: JSON.stringify(afterGrow) };
      }

      pool.resize(2);
      void pool.lease().catch(() => {});
      await Promise.resolve();
      const waitingOnShrink = pool.stats();
      if (waitingOnShrink.workers !== 4 || waitingOnShrink.waiting !== 1) {
        return { ok: false, reason: 'E1 shrink while busy mismatch', diff: JSON.stringify(waitingOnShrink) };
      }
    } finally {
      await pool.dispose();
    }

    // Live relay policy sizes the real pools
    try {
      const fitted = seatPools(makePolicy(5, 4));
      const agyWorkers = acpLlmPoolFor('agy').policy.maxWorkers;
      const claudeWorkers = acpLlmPoolFor('claude').policy.maxWorkers;
      if (agyWorkers !== fitted.backends.agy!.maxSessions || claudeWorkers !== fitted.backends.claude!.maxSessions) {
        return { ok: false, reason: 'C1 seatPools did not resize real pools', diff: JSON.stringify({ agyWorkers, claudeWorkers, fitted: seatMap(fitted) }) };
      }
      ctx.recorder.event('relay-pool-seats', { fullMem, lowMemSeats, zeroMem, agyWorkers, claudeWorkers });
    } finally {
      await disposeAcpLlmPools();
    }

    return { ok: true };
  },
}];
