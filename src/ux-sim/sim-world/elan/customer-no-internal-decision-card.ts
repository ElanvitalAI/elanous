// CUSTOMER-NO-INTERNAL-DECISION-CARD — the live organ's own question door (liveOrganDeps) and the real decision ledger: on a PC with no
// federation file an organ's trouble makes no decision card, and its question about the result still does; in a federation the trouble
// reaches the decision road as before. The live driver ends an organ whose only unit is stuck, instead of asking for ever.
import { basename, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { inFederation, ORGAN_RECORDED_ONLY } from '../../../kit/elan-organ/blocked-route.js';
import type { OrganHumanAsk } from '../../../kit/elan-organ/live.js';
import { liveOrganDeps } from '../../../kit/elan-organ/live-wiring.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

const ask = (organ: string, node: string): OrganHumanAsk => ({ organ, gen: 1, node, round: 1, title: `Design — ${node}`,
  situation: 'The organ cannot start a part here.', problem: 'backend-failed: Cannot resolve captain union source',
  choices: [{ key: 'retry', label: 'Retry', consequence: 'it tries again' }, { key: 'stop', label: 'Stop', consequence: 'it ends' }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUSTOMER-NO-INTERNAL-DECISION-CARD',
  title: "An organ's own trouble is never a decision card on a customer's PC",
  async run(ctx) {
    const spec = loadOrgans().find(o => o.spec)?.spec;
    if (!spec) return { ok: false, diff: 'no organ is shipped' };
    const cards = async (name: string, federation: boolean, node: string) => {
      const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
      const deps = await liveOrganDeps(spec, root, { federation });
      const said = deps.human!.ask(ask(spec.id, node));
      return { said, cards: new DecisionLedger({ stateDir: root }).list({ status: 'all' }).length };
    };
    const seen = {
      part: await cards('pc-part', false, 'world-blocked'),
      unit: await cards('pc-unit', false, 'unit-blocked:one'),
      result: await cards('pc-result', false, 'sign-off'),
      hqUnit: await cards('hq-unit', true, 'unit-blocked:one'),
    };
    const files = ['federation.yaml', 'workspace.yaml', undefined].map(f => [f ?? 'none', inFederation(f && join('/home/x/.elanous', basename(f)))]);
    ctx.recorder.event('customer-no-internal-card', { seen, files });
    const silent = (r: { said: object; cards: number }) => r.cards === 0 && (r.said as { delegated?: string }).delegated === ORGAN_RECORDED_ONLY;
    const ok = silent(seen.part) && silent(seen.unit) && seen.result.cards === 1 && seen.hqUnit.cards === 1
      && JSON.stringify(files.map(f => f[1])) === '[true,false,false]';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, files }) };
  },
}];
