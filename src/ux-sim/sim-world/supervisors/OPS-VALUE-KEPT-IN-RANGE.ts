// OPS-VALUE-KEPT-IN-RANGE — a value set for the new build is read by a program still running the old one. Real ledger, door and relay policy.
// Seen 12-24 01:10: 40 seats were set after an install; the relay started two hours before knew at most 32 and went to 3. 813 turns were refused in ten minutes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { opsRegistryPath, resetOpsValuesMemo, setOpsValue, withOpsValues } from '../../../kit/ops-values/live.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { SimWorldScenario } from '../types.js';

const SEATS = 'llm/mix.yaml#hq_relay.backends.codex.max_sessions', RULE = 'llm/mix.yaml#hq_relay.backends.*.max_sessions';
const MONEY = 'burst-actuators.yaml#hand_pool.budget_usd_per_day';
type Rule = { min: number; max: number };

/** The registry as an older build has it. */
function oldRegistry(root: string, range: Rule): string {
  const doc = parse(readFileSync(opsRegistryPath(), 'utf8')) as { keys: Record<string, object> };
  doc.keys[RULE] = { ...doc.keys[RULE], ...range };
  const f = join(root, `registry-${range.min}-${range.max}.yaml`); writeFileSync(f, stringify(doc)); return f;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-KEPT-IN-RANGE',
  title: 'A value above what the running build knows is cut to its limit, never to the default',
  async run({ universeRoot, recorder }) {
    const stateRoot = join(universeRoot, 'state'); mkdirSync(stateRoot, { recursive: true });
    const mix = { hq_relay: { backends: { codex: { max_sessions: 3 } } } };
    const seats = (range: Rule) => (withOpsValues('llm/mix.yaml', mix, { stateRoot, registryPath: oldRegistry(universeRoot, range) }) as typeof mix).hq_relay.backends.codex.max_sessions;
    const set = async (key: string, value: string) => (await setOpsValue({ key, value, by: 'OP', why: 'synthetic' }, { stateRoot })).ok;
    const before = seats({ min: 0, max: 32 });
    const taken = await set(SEATS, '40');
    const oldBuild = seats({ min: 0, max: 32 }), newBuild = seats({ min: 0, max: 64 }), narrower = seats({ min: 48, max: 64 });
    // Written past the door: a wrong shape still falls to the default, and money is still held by its own bounds.
    const store = OpsValueStore.open(stateRoot)!;
    store.set(SEATS, 7.5, 'OP', 'synthetic', null, new Date().toISOString()); store.close(); resetOpsValuesMemo();
    const wrongShape = seats({ min: 0, max: 32 });
    const aboveEveryBuildSet = await set(SEATS, '65');
    const aboveEveryBuild = seats({ min: 0, max: 32 });
    const moneyWithoutTheCeo = await set(MONEY, '900');
    const moneyWithApproval = await setOpsValue({ key: MONEY, value: '10001', by: 'CROWN', why: 'synthetic CEO «approved money boundary test»' }, { stateRoot });
    const moneyRow = OpsValueStore.open(stateRoot)!;
    const moneyEvents = moneyRow.history(MONEY, 20);
    moneyRow.close();
    const seen = {
      before, taken, oldBuild, newBuild, narrower, wrongShape, aboveEveryBuild, aboveEveryBuildSet,
      moneyWithoutTheCeo,
      moneyWithApproval: moneyWithApproval.ok,
      moneyApprovalError: moneyWithApproval.error,
      moneyRejectedEvent: moneyEvents.some(event => event.type === 'rejected' && event.value === 10001),
    };
    recorder.event('ops-value.kept', seen);
    const want = { before: 3, taken: true, oldBuild: 32, newBuild: 40, narrower: 48, wrongShape: 3, aboveEveryBuild: 32 };
    const coreMatches = JSON.stringify({ before: seen.before, taken: seen.taken, oldBuild: seen.oldBuild, newBuild: seen.newBuild, narrower: seen.narrower, wrongShape: seen.wrongShape, aboveEveryBuild: seen.aboveEveryBuild }) === JSON.stringify(want);
    // The current write registry allows 65 (max 160); the older read registry must still clamp it to 32.
    const writeMatches = seen.aboveEveryBuildSet === true;
    const moneyMatches = seen.moneyWithoutTheCeo === false && seen.moneyWithApproval === false && seen.moneyRejectedEvent === true;
    return coreMatches && writeMatches && moneyMatches ? { ok: true } : { ok: false, reason: 'A value outside the running build went to the default, or a refusal was lost', diff: JSON.stringify({ seen, want: { ...want, aboveEveryBuildSet: true, moneyWithoutTheCeo: false, moneyWithApproval: false, moneyRejectedEvent: true } }) };
  },
}];
