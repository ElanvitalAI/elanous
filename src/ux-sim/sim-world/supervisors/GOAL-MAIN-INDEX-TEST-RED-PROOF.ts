// MAIN-INDEX-TEST-RED (0.4.16 P0 · OP 12-15 23:1x). On main d30d6a96 (msb1) src/index.test.ts failed 23 — every one in
// «harness ask production entry wiring» — and test/session-runtime.test.ts failed 6 (plus 3 ripgrep timeouts on some runs), so any PR
// touching src/index.ts or session-runtime got a focused RED it did not cause (#46715 · #46711). Causes, all on the test side:
//   (c) `harness ask` (local) asks liveAskFleetPlan, which reads this host's world facts (hqHosts() = [] on msb1) and `ssh -G` +
//       dscacheutil with a 2 s timeout → HQ identity «unknown» → refuse_local_on_hq refuses before the wiring under test runs (on HQ
//       itself a 0-slot host overflows to fleet). The wiring tests now pin the plan a verified non-HQ host gets.
//   (a) the manual/summary tests asserted the control posture from before #40040 · #40047 · #40070 (2 families) — seat surfaces now
//       ship SEAT_SEARCH_NATIVE_FAMILY_IDS and self-ops carries memory_save · firecrawl.
//   (c) four real-ripgrep dispatch tests searched the live repo `src` and hit Bun's 5 s deadline at gate load → a fixture tree.
// Scene (pure functions + repo file reads · temp universe):
//   C1 · the posture the fixed tests assert is the product's: control · ops-ui · ops-fleet default families = their host families ⊕
//        the seat search natives, and the control manual renders «## Surface families (7)» with memory_save · firecrawl on self-ops;
//        the pinned ask plan ({ substrate: 'local' }) is exactly planAskFleet's answer for a verified non-HQ host, and the branch the
//        pin bypasses is the «HQ identity unknown» refusal the RED runs printed;
//   E1 · coverage kept, product untouched: no test is deleted; the two test files carry the pin and the fixture with their one-line
//        reasons, the old (2)-family block is gone, and placement stays covered (harness-ask-fleet.test.ts → planAskFleet · sim scene
//        hq-identity-alias-hostname → unknownHq);
//   U1 · test universe only: no live world facts, ssh lookup, ledger or hand is read — the 0-fail run itself is the pregate receipt.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { planAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import {
  buildSessionSurfaceManualSections,
  resolveSessionSurfaceProfile,
  SEAT_SEARCH_NATIVE_FAMILY_IDS,
  summarizeSessionSurface,
} from '../../../session-runtime/index.js';
import { parseFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { unknownHq } from '../../../worker/fleet-hq.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const count = (text: string, needle: string): number => text.split(needle).length - 1;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-INDEX-TEST-RED-PROOF',
  title: 'The index and session-runtime tests assert the current posture and no longer read the host they run on',
  async run(ctx) {
    // C1 — session-runtime posture
    const families = (surface: Parameters<typeof resolveSessionSurfaceProfile>[0]) =>
      summarizeSessionSurface(resolveSessionSurfaceProfile(surface)).defaultFamilies.map(f => f.id);
    const posture = {
      control: same(families({ controlMode: true }), ['ui-inspect', 'self-ops', ...SEAT_SEARCH_NATIVE_FAMILY_IDS]),
      opsUi: same(families({ preferredSurfaceId: 'ops-ui/agent' }), ['ui-inspect', 'self-ops', ...SEAT_SEARCH_NATIVE_FAMILY_IDS]),
      opsFleet: same(families({ preferredSurfaceId: 'ops-fleet/agent' }), ['self-ops', 'fleet-core', ...SEAT_SEARCH_NATIVE_FAMILY_IDS]),
    };
    const manual = buildSessionSurfaceManualSections({
      surface: resolveSessionSurfaceProfile({ controlMode: true }), surfaceSelectionMode: 'fixed', preferredSurfaceId: 'control/agent',
    }).join('\n');
    const manualOk = manual.includes('## Surface families (7)') && !manual.includes('## Surface families (2)')
      && manual.includes('`memory_save`') && manual.includes('`firecrawl`') && manual.includes('Tools: `DocsSearch`');
    // C1 — the pinned ask plan equals the verified non-HQ answer; the bypassed branch is the RED refusal
    const policy = parseFleetBatchPolicy(read('graphs/policies/worker-fleet.yaml')).policy!;
    const host = { hostname: 'gate-host', totalRamMb: 65536, freeRamMb: 32000, cpus: 18, load1: 20 };
    const byHost = { 'gate-host': { idle: 0, working: 4 }, 'worker-b': { idle: 2, working: 0 } };
    const verified = planAskFleet({ requested: 'local', host, hqHost: 'hq-elsewhere', hqIdentity: 'other', byHost, policy });
    const unknown = planAskFleet({ requested: 'local', host, hqHost: null, hqIdentity: 'unknown', byHost, policy });
    const planOk = JSON.stringify(verified) === JSON.stringify({ substrate: 'local' })
      && policy.refuseLocalOnHq === true
      && JSON.stringify(unknown) === JSON.stringify({ substrate: 'fleet', host: null, why: unknownHq });
    // E1 — the test files carry the pin / fixture and their reasons; placement coverage still exists
    const indexTest = read('src/index.test.ts');
    const runtimeTest = read('test/session-runtime.test.ts');
    const wiring = indexTest.slice(indexTest.indexOf("describe('harness ask production entry wiring'"));
    const pinned = wiring.includes("spyOn(askFleet, 'liveAskFleetPlan')") && wiring.includes("{ substrate: 'local' }")
      && wiring.indexOf("spyOn(askFleet, 'liveAskFleetPlan')") < wiring.indexOf("test('") && indexTest.includes('MAIN-INDEX-TEST-RED');
    const fixture = count(runtimeTest, 'path: grepFixtureSrc,') === 5 && runtimeTest.includes('MAIN-INDEX-TEST-RED')
      && !runtimeTest.includes("'## Surface families (2)'") && runtimeTest.includes('...SEAT_SEARCH_NATIVE_FAMILY_IDS');
    const coverage = read('src/self-dev/harness-ask-fleet.test.ts').includes('planAskFleet(')
      && existsSync(join(ROOT, 'src/ux-sim/sim-world/guardian/hq-identity-alias-hostname.ts'))
      && read('src/ux-sim/sim-world/guardian/hq-identity-alias-hostname.ts').includes('HQ identity unknown');
    const outcome = { ...posture, manualOk, planOk, pinned, fixture, coverage };
    ctx.recorder.event('main-index-test-red.proof', outcome);
    return Object.values(outcome).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(outcome) };
  },
}];
