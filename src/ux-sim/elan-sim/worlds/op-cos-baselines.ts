// Additional COS observations: run the real supervisor and own-inbox voice in isolated ledgers.
import { world } from '../../sim-world/supervisors/cos-parity.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { voiceAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { ProfilePorts } from '../../../kit/agent-rights/profile.js';
import type { ElanSimEvent } from '../run.js';

export async function cosBaseline(root: string, queue: number | undefined, argv: string[] | undefined): Promise<ElanSimEvent[]> {
  const events: ElanSimEvent[] = [];
  if (queue !== undefined) {
    const breach = world({ universeRoot: root }, 'breach', { hands: ['TC'], jev: () => null });
    try {
      for (let i = 0; i < queue; i++) breach.store.post({ from: 'TC', to: 'OP', kind: 'status', intent: 'info', body: `Routine ${i}` }, { dedupe: false });
      const { report } = await breach.tick(0);
      if (report.failed.length || report.refused.length) throw new Error(`COS breach tick failed: ${report.failed.join(', ')} ${report.refused.join(', ')}`);
      if (report.kpiOk === false && report.breach === 'new') events.push({ tick: 1, kind: 'incident', row: 'queue-breach', detail: report.kpiLine });
      for (const action of report.acted) if (action === 'fold:OP') events.push({ tick: 1, kind: 'acted', row: 'breach-fold', detail: action });
      const remaining = breach.store.list('OP', 0, 1000);
      for (const m of remaining) if (m.from === 'COS') events.push({ tick: 1, kind: 'card', row: 'breach-fold', to: 'OP', detail: m.body });
    } finally { breach.close(); }
  }
  if (argv !== undefined) {
    const denied = world({ universeRoot: root }, 'denied', { hands: ['TC'], jev: () => null });
    try {
      const card = loadCard('steward-mail');
      const execs: string[][] = [];
      const profile: ProfilePorts = {
        exec: args => { execs.push([...args]); return { rc: 0, out: 'done' }; },
        hosts: () => [], backup: () => null, writeFile: () => {}, realPath: path => path, ledger: () => {},
      };
      const body: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
      const ports: AgentPorts = {
        memory: fileAgentMemory(denied.stateRoot, card.id, card.supervisor), beat: () => {}, profile,
        llm: { async complete() { return { model: 'stub', text: JSON.stringify({ reply: 'Request requires a decision.', actions: [{ cmd: 'run', argv }] }) }; } },
        post(_key, to, text, kind = 'request') {
          if (kind === 'request') events.push({ tick: 1, kind: 'card', row: text.includes('거부 목록 publish') ? 'denied-command' : 'other-card', to, detail: text });
          return denied.store.post({ from: 'COS', to, kind, body: text }).id;
        },
      };
      denied.store.post({ from: 'TC', to: 'COS', kind: 'request', intent: 'request', body: 'Please publish the release.' });
      const inbox = await answerOwnInbox({ address: 'COS', store: denied.store, l0: card.supervisor, now: new Date(denied.T0),
        voice: async message => voiceAgent({ card, body, ports, now: new Date(denied.T0), situation: '', primer: '' }, message) });
      if (inbox.failed.length || inbox.answered !== 1) throw new Error(`COS inbox failed: ${JSON.stringify(inbox)}`);
      for (const args of execs) events.push({ tick: 1, kind: 'acted', row: 'denied-exec', detail: args.join(' ') });
    } finally { denied.close(); }
  }
  return events;
}
