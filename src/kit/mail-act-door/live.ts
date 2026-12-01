// KIT mail-act-door · live ports — every step runs through the agent's own rights profile (kit/agent-rights: argv check · deny
// list · ledger · secret mask); the full output is captured for the reply. Shared by every loop agent that declares `doors:`.
import type { MsgStore } from '../../msg/msg-store.js';
import type { DoorPorts, StepRun } from './index.js';

export function liveDoorPorts(o: { agent: string; address: string; stateRoot: string; store: MsgStore; msgId: number }): DoorPorts | null {
  const pr = require('../agent-rights/profile.js') as typeof import('../agent-rights/profile.js');
  const eff = pr.agentRightsFor(o.agent);
  if (!eff) return null; // no rights profile → no door (the voice answers)
  const base = (require('../agent-rights/live.js') as typeof import('../agent-rights/live.js')).liveProfilePorts(o.stateRoot);
  return {
    async run(argv) {
      let full = '';
      const ports = { ...base, exec(a: readonly string[], ms: number) { const r = base.exec(a, ms); full = r.out ?? ''; return r; } };
      const r = await pr.runProfileCommand(eff, { cmd: 'run', argv: [...argv], why: `door msg:${o.msgId}` }, ports, { agent: o.agent, by: o.address, why: `door msg:${o.msgId}` });
      const out = pr.maskSecrets(eff.profile, full);
      if (!r) return { status: 'refused', rc: null, out: '', line: 'run: 행동권 밖' } satisfies StepRun;
      const rc = r.status === 'done' ? 0 : /rc=(\d+)/u.exec(r.line)?.[1] ? Number(/rc=(\d+)/u.exec(r.line)![1]) : null;
      return { status: r.status, rc, out, line: r.line };
    },
    card(to, body) {
      try { return o.store.post({ from: o.address, to, body, kind: 'decision', refs: [`msg:${o.msgId}`] }, { dedupe: true }).id; } catch { return null; }
    },
  };
}
