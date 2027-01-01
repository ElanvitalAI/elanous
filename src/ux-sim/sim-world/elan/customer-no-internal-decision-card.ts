// CUSTOMER-NO-INTERNAL-DECISION-CARD — the live organ's own question door (liveOrganDeps) and the real decision ledger: on a PC with no
// federation file an organ's trouble makes no decision card, and its question about the result still does; in a federation the trouble
// is one mail to the one who repairs runs, and no card either. The live driver ends an organ whose only unit is stuck, instead of asking for ever.
import { basename, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { debug } from '../../../debug/log.js';
import type { LogRecord } from '../../../mss/logging/record.js';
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
    const mails = new Map<string, string>();
    const partLog: LogRecord[] = [];
    const cards = async (name: string, federation: boolean, node: string) => {
      const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
      const deps = await liveOrganDeps(spec, root, { federation, mail: (to, ref, body) => { mails.set(ref, `${to}\n${body}`); return mails.size; } });
      const unregister = name === 'pc-part' ? debug.registerSink({ name: 'customer-part-scene', emit: record => partLog.push(record) }) : () => {};
      let said: ReturnType<NonNullable<typeof deps.human>['ask']>;
      try {
        said = deps.human!.ask(ask(spec.id, node)); if (node.startsWith('unit-')) deps.human!.ask({ ...ask(spec.id, node), gen: 2 });   // the next formation meets it again
      } finally { unregister(); }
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
    const ok = silent(seen.part) && silent(seen.unit) && seen.result.cards === 1 && seen.hqUnit.cards === 0 && 'delegated' in seen.hqUnit.said
      && mails.size === 1 && [...mails.values()].every(m => /^(?!OP|CROWN|CEO)\S+\n/u.test(m) && m.includes(': one') && m.includes('Cannot resolve captain union source'))
      && JSON.stringify(files.map(f => f[1])) === '[true,false,false]';
    const trouble = partLog.filter(r => r.category === 'loops.elan' && r.event === 'elan.organ.trouble-recorded');
    const expectedLog = { organ: spec.id, gen: 1, node: 'world-blocked', why: ask(spec.id, 'world-blocked').problem };
    if (trouble.length !== 1 || JSON.stringify(trouble[0]?.data) !== JSON.stringify(expectedLog)) {
      return { ok: false, diff: `expected one elan.organ.trouble-recorded entry ${JSON.stringify(expectedLog)}; observed ${JSON.stringify(trouble)}` };
    }
    const hqRoot = join(ctx.universeRoot, 'hq-part'); mkdirSync(hqRoot, { recursive: true });
    const hqMails: { to: string; body: string }[] = [];
    const hqDeps = await liveOrganDeps(spec, hqRoot, { federation: true, mail: (to, _ref, body) => { hqMails.push({ to, body }); return hqMails.length; } });
    const hqPart = hqDeps.human!.ask(ask(spec.id, 'world-blocked'));
    const hqCards = new DecisionLedger({ stateDir: hqRoot }).list({ status: 'all' }).length;
    if (!('delegated' in hqPart) || hqCards !== 0 || hqMails.length !== 1 || !/^(?!OP$|CROWN$|CEO$)\S+$/u.test(hqMails[0]!.to) || !hqMails[0]!.body.includes('Cannot resolve captain union source') || !hqPart.delegated.startsWith(`${hqMails[0]!.to} (`)) {
      return { ok: false, diff: `expected HQ part refusal delegated to its owner with one mail and no cards; observed ${JSON.stringify({ hqPart, hqCards, hqMails })}` };
    }
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, files, mails: [...mails] }) };
  },
}];
