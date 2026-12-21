import { JUDGE_BUTLER_KIND } from '../../elan-sim/judge-butler-binder.js';
import { registeredScenes, runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const agent = 'judge-butler';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46079-PROOF',
  title: 'Judge Butler routes landed cells by receipt and requests a HOLD owner once',
  async run({ recorder, universeRoot }) {
    const files = registeredScenes(agent);
    for (const name of ['JUDGE-BUTLER-LANDED', 'JUDGE-BUTLER-QUIET', 'JUDGE-BUTLER-UNOWNED-HOLD']) {
      const file = files.find(f => f.endsWith('/' + name + '.yaml'));
      if (!file) return simWorldFailure(`unregistered scene: ${name}`);
      const { receipt, errors } = await runElanSimFile(file, agent, { universeRoot });
      if (!receipt || receipt.scene !== name || receipt.kind !== JUDGE_BUTLER_KIND || receipt.verdict !== 'pass') {
        return simWorldFailure(`${name}: ${JSON.stringify(receipt ?? errors)}`);
      }
      const events = receipt.ticks.flatMap(t => t.events);
      recorder.event('judge-butler.tick', { name, events });
      if (name === 'JUDGE-BUTLER-LANDED') {
        if (!events.some(e => e.row === 'landed-receipt-green' && e.detail === 'SIM-RECEIPT')
          || !events.some(e => e.row === 'landed-no-receipt-evidence' && e.detail === 'SIM-MISSING')
          || !events.some(e => e.kind === 'refused' && e.detail.startsWith('SIM-MISSING:'))) {
          return simWorldFailure(`wrong landed targets: ${JSON.stringify(events)}`);
        }
      } else if (name === 'JUDGE-BUTLER-QUIET') {
        if (events.length) return simWorldFailure(`idle effects: ${JSON.stringify(events)}`);
      } else {
        const [first, repeat] = receipt.ticks;
        const mail = first?.events.find(e => e.kind === 'mail' && e.row === 'hold-unowned-mail');
        if (!mail?.detail.includes('HOLD-SIM') || mail.to !== 'OP' || !repeat?.woke || repeat.events.length) {
          return simWorldFailure(`expected one HOLD-SIM request across two wakes: ${JSON.stringify(events)}`);
        }
      }
    }
    return { ok: true };
  },
}];
