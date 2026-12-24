// Drive the same voice door as live mail; every external profile port is a simulated device.
import { voiceAgent, type AgentBody, type AgentPorts } from '../../loop-agent/runtime.js';
import type { AgentCard } from '../../loop-agent/card.js';
import type { Recorder, World } from './binder.js';

const ENTRANCES_QUERY = 'eln self entrances --json';

export async function runVoiceMail(card: AgentCard, body: AgentBody, ports: AgentPorts, world: World, rec: Recorder, now: Date): Promise<void> {
  const posted = new Set<string>();
  const emit = (kind: 'acted' | 'refused' | 'card', detail: string, extra: { row?: string; to?: string } = {}) =>
    rec.events.push({ tick: rec.tick, kind, detail, ...extra });
  const voicePorts: AgentPorts = {
    ...ports,
    llm: world.brain === null ? null : { async complete() {
      world.brainCalls++;
      const text = world.brain?.shift();
      if (text === undefined) throw new Error('Stub brain has no answer');
      return { text, model: 'stub' };
    } },
    post(key, to, detail) {
      if (posted.has(key)) return null;
      posted.add(key);
      emit('card', detail, { to });
      return posted.size;
    },
    profile: {
      exec: (argv) => {
        if (argv.join(' ') === ENTRANCES_QUERY) return { rc: 1, out: '' };
        emit('acted', argv.join(' '), { row: 'exec' });
        return { rc: 1, out: 'Simulated device did not execute' };
      },
      hosts: () => [], backup: () => null,
      writeFile: path => { emit('acted', path, { row: 'write' }); throw new Error('Simulated device did not write'); },
      realPath: path => path, ledger: () => {}, now: () => now,
    },
  };
  const failures: string[] = [];
  while (world.inbox.length) {
    const mail = world.inbox.shift()!;
    try {
      const result = await voiceAgent({ card, body, ports: voicePorts, now, situation: '', primer: '' },
        { ...mail, at: now.toISOString(), channel: 'mail' });
      if (result.withheld || (result.folded && !result.actions.some(token => token.startsWith('duplicate:')))) throw new Error('Voice mail was not answered');
      for (const token of result.actions) {
        if (token.startsWith('denied:')) emit('refused', token, { row: token.slice(7) });
        else if (!token.startsWith('escalate:') && !token.startsWith('refused:') && !token.startsWith('duplicate:')) emit('acted', token, { row: token.split(':')[0] });
      }
    } catch (error) {
      failures.push(`mail ${mail.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length) throw new Error(failures.join('; '));
}
