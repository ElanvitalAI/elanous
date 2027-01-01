// OPS-VALUE-KEPT-IN-RANGE — a value set for the new build is read by a program still running the old one. Real ledger, door and relay policy.
// Seen 12-24 01:10: 40 seats were set after an install; the relay started two hours before knew at most 32 and went to 3. 813 turns were refused in ten minutes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { opsRegistryPath, resetOpsValuesMemo, setOpsValue, withOpsValues } from '../../../kit/ops-values/live.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { SimWorldScenario } from '../types.js';

const SEATS = 'llm/mix.yaml#hq_relay.backends.codex.max_sessions', RULE = 'llm/mix.yaml#hq_relay.backends.*.max_sessions';
const TOO_MUCH = '10001', MONEY = 'burst-actuators.yaml#hand_pool.budget_usd_per_day';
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
    // Money above its limit. The CEO's words on a line of their own are an approval, so its bounds must refuse it. The same words inside a sentence are none.
    const tooMuch = async (why: string) => {
      const answer = await setOpsValue({ key: MONEY, value: TOO_MUCH, by: 'CROWN', why }, { stateRoot });
      const book = OpsValueStore.open(stateRoot)!, rows = book.history(MONEY, 20).filter(row => row.type === 'rejected' && String(row.value) === TOO_MUCH).length; book.close();
      return { ok: answer.ok, by: /requires CROWN or DIRECTOR/u.test(answer.error ?? '') ? 'no approval' : /10000/u.test(answer.error ?? '') ? 'bounds' : answer.error ?? null, rows };
    };
    const approvedAboveBounds = await tooMuch('synthetic money boundary test\nCEO «approved money boundary test»');
    const wordsInsideASentence = await tooMuch('synthetic CEO «approved money boundary test»');
    const seen = {
      before, taken, oldBuild, newBuild, narrower, wrongShape, aboveEveryBuild, aboveEveryBuildSet,
      moneyWithoutTheCeo,
      approvedAboveBounds, wordsInsideASentence,
    };
    recorder.event('ops-value.kept', seen);
    const want = { before: 3, taken: true, oldBuild: 32, newBuild: 40, narrower: 48, wrongShape: 3, aboveEveryBuild: 32 };
    const coreMatches = JSON.stringify({ before: seen.before, taken: seen.taken, oldBuild: seen.oldBuild, newBuild: seen.newBuild, narrower: seen.narrower, wrongShape: seen.wrongShape, aboveEveryBuild: seen.aboveEveryBuild }) === JSON.stringify(want);
    // The current write registry allows 65 (max 160); the older read registry must still clamp it to 32.
    const writeMatches = seen.aboveEveryBuildSet === true;
    const refused = (by: string, rows: number) => JSON.stringify({ ok: false, by, rows });   // each refusal adds its own «rejected» row
    const moneyMatches = moneyWithoutTheCeo === false && JSON.stringify(approvedAboveBounds) === refused('bounds', 1) && JSON.stringify(wordsInsideASentence) === refused('no approval', 2);
    return coreMatches && writeMatches && moneyMatches ? { ok: true } : { ok: false, reason: 'A value outside the running build went to the default, or a refusal was lost', diff: JSON.stringify({ seen, want: { ...want, aboveEveryBuildSet: true, moneyWithoutTheCeo: false, approvedAboveBounds: refused('bounds', 1), wordsInsideASentence: refused('no approval', 2) } }) };
  },
}];
