// Done when: a PASS does not auto-ready a draft marked elanous:do-not-land or [verification · do-not-land].
// Done when: the land graph does not land a ready PR marked by either the label or the title.
// Done when: an unmarked PASS still auto-readies, and an unmarked ready PR can land.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, type Facts, type PrInfo } from '../../../land-graph/land-graph.js';
import { runCapsulePregate, type CapsulePregatePorts } from '../../../worker/capsule-pregate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DO-NOT-LAND-MARK',
  title: 'Verification PR marks block pregate readiness and landing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fake-github');
    mkdirSync(root, { recursive: true });
    const org = join(root, 'org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const base: PrInfo = { number: 42390, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'verification', author: 'TC', files: ['src/example.ts'], labels: [] };
    const cases: { name: string; pr: PrInfo; marked: boolean }[] = [
      { name: 'label', pr: { ...base, labels: ['elanous:do-not-land'] }, marked: true },
      { name: 'title', pr: { ...base, title: '[verification · do-not-land] example' }, marked: true },
      { name: 'ordinary', pr: base, marked: false },
    ];
    const failures: string[] = [];
    for (const item of cases) {
      const file = join(root, `${item.name}.json`);
      writeFileSync(file, JSON.stringify({ ...item.pr, draft: true }));
      const readPr = (): PrInfo => JSON.parse(readFileSync(file, 'utf8')) as PrInfo;
      let readyCalls = 0;
      const ports: CapsulePregatePorts & { readPr: typeof readPr } = {
        readPr,
        isGitCheckout: () => true,
        run: async () => ({ code: 0, stdout: '{"status":"LIGHT_PASS_NOT_FULL_GATE"}\n' }),
        ready: async () => { readyCalls++; writeFileSync(file, JSON.stringify({ ...readPr(), draft: false })); return true; },
      };
      const outcome = await runCapsulePregate({ pr: 42390, checkout: root, home: root, hostname: 'worker', hqHost: 'hq', env: {}, policy: { enabled: true, hostEnv: [], skipOnHq: true, args: ['--light'], timeoutMin: 1, readyStatuses: ['LIGHT_PASS_NOT_FULL_GATE'] } }, ports);
      const facts: Facts = { org: { path: org }, pr: item.pr, receipt: { dir: root, head: item.pr.head, host: 'worker', focused: ['src/example.test.ts'], rawDir: root }, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false };
      const land = decide(facts);
      ctx.recorder.event('mark-observation', { case: item.name, readyCalls, state: outcome.state, draft: readPr().draft, land: land.action });
      if (item.marked && (readyCalls !== 0 || !readPr().draft)) failures.push(`pregate auto-readies ${item.name}-marked PR`);
      if (item.marked && land.action === 'land') failures.push(`land graph lands ${item.name}-marked PR`);
      if (!item.marked && (readyCalls !== 1 || readPr().draft || land.action !== 'land')) failures.push('unmarked PR no longer follows the normal ready and land path');
    }
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('; ') } : { ok: true };
  },
}];
