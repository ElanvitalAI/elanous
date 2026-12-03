// kit/mail-door/voice-door — an agent's outgoing voice goes through ONE door: the front seat (OP · its L0) gets only the
// first-class lines its agent.yaml names; every other line goes to the door seat (COS · the 30-min bundle) — GUARDIAN-FULL-ELAN
// (대표 12-03 «OP 수신 = COS 한 문 · 일급만 직행»). Shared: any resident agent declares `voice.door` and wraps its post port.
//
// S: 12-02 the guardian mailed OP 78 times in 3.5 h from nine `mail → l0` card kinds (reattach · fuel · keys · remote creds ·
//    baseline …); the COS-INBOX-GATE guard (op-inbound-budget.yaml · expires 12-09) folds the overflow at the store, after the fact.
// C: the sender kept «OP first» as its default — each card kind decided its own target, and «budget · security» had no list.
// Q: how does one agent say, in YAML, which of its lines are first-class and send the rest to the door without touching each card?
// A: `voice.door: { to: COS, first_class: [<key prefix>, …] }` · the post port is wrapped once: a line to a front seat whose key
//    starts with a first-class prefix passes; any other line to a front seat goes to `to` (body marked with the seat it was for).
// 세 얼굴: 관측 = the msg store (the line's to · its «원래 OP» mark) ⊕ debug.log mail.voice-door / 판단 근거 = agent.yaml voice.door /
//   수복과 인계 = a rerouted line is never dropped (the door seat bundles it · the store keeps the key's dedupe).

export interface VoiceDoorSpec { readonly to: string; readonly firstClass: readonly string[] }
export type PostPort = (key: string, to: string, body: string) => number | null;

/** Pure: where one line goes. `front` = the seats the door guards (the agent's L0 and OP). */
export function voiceDoorRoute(spec: VoiceDoorSpec, front: ReadonlySet<string>, key: string, to: string): { to: string; rerouted: boolean; why: string } {
  const seat = to.trim().toUpperCase();
  if (!front.has(seat)) return { to, rerouted: false, why: 'not a front seat' };
  const hit = spec.firstClass.find(p => key.startsWith(p));
  if (hit) return { to, rerouted: false, why: `first-class ${hit}` };
  if (seat === spec.to.trim().toUpperCase()) return { to, rerouted: false, why: 'already the door seat' };
  return { to: spec.to, rerouted: true, why: `door ${spec.to}` };
}

/** Wrap a post port with the door. Rerouted bodies carry «[→ <door> 문 · 원래 <seat>]» so the door seat knows whose line it is. */
export function withVoiceDoor(spec: VoiceDoorSpec | null | undefined, front: readonly string[], post: PostPort): PostPort {
  if (!spec) return post;
  const seats = new Set(front.map(s => s.trim().toUpperCase()).filter(Boolean));
  return (key, to, body) => {
    const r = voiceDoorRoute(spec, seats, key, to);
    if (!r.rerouted) return post(key, to, body);
    try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('mail', 'voice-door', { key, from: to, to: r.to }); } catch { /* observation only */ }
    return post(key, r.to, `[→ ${r.to} 문 · 원래 ${to}] ${body}`);
  };
}
