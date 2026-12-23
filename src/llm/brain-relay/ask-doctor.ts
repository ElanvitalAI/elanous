// ASK-THE-DOCTOR at the relay: the door bodies already use, with the key they already have. It answers one question about the goal that runs on
// the asking server. It lists nothing, starts nothing and moves nothing. The server is the one the tailnet names, never one the body names.
import { askPolicy, type AskAnswer, type AskPolicy } from '../../kit/ask-doctor/index.js';
import { collectFrom, readPeers, type CollectDeps } from './collect-peer.js';
import type { BrainRelayDeps } from './server.js';

const refuse = (code: string, status: number) => ({ ok: false as const, code, status });

async function answerInItsOwnProcess(input: Record<string, unknown>, signal: AbortSignal): Promise<AskAnswer> {
  if (!process.argv[1]) return refuse('ask-worker-unknown', 503);
  const child = Bun.spawn([process.execPath, process.argv[1], 'mission', '__ask-doctor'], { stdin: Buffer.from(JSON.stringify(input)), stdout: 'pipe', stderr: 'ignore', signal });
  const text = await new Response(child.stdout).text();
  if (await child.exited !== 0) return refuse('ask-worker-failed', 502);
  return JSON.parse(text) as AskAnswer;
}

export function makeDoctorDoor(deps: CollectDeps & { readonly answer?: typeof answerInItsOwnProcess; readonly policy?: () => AskPolicy; readonly now?: () => number } = {}): NonNullable<BrainRelayDeps['askDoctor']> {
  const asked = new Map<string, number[]>(), active = new Set<string>(), now = deps.now ?? Date.now;
  /** `own` = a spot's own key. ask-doctor.yaml says which spots may ask with it. */
  return async (peer, body, signal, own = false) => {
    const p = (deps.policy ?? askPolicy)(), minuteAgo = now() - 60_000, recent = (asked.get(peer) ?? []).filter(t => t > minuteAgo); // not-policy: the minute of `per_minute`
    if (own && !p.spot) return refuse('spot-scope', 403);
    if (Buffer.byteLength(JSON.stringify(body)) > p.maxBytes) return refuse('question-too-long', 413);
    if (recent.length >= p.perMinute || active.has(peer)) return refuse('ask-rate', 429);
    for (const [k, at] of asked) if (at.at(-1)! <= minuteAgo) asked.delete(k);
    asked.set(peer, [...recent, now()]); active.add(peer);
    try {
      const gate = AbortSignal.any([signal, AbortSignal.timeout(p.answerMs + 10_000)]); // not-policy: room to start the process and read the page
      const peers = await (deps.peers ?? readPeers)(gate), host = peers.find(x => x.ips.includes(peer))?.hostName;
      if (!host) return refuse('peer-unknown', 403);
      if (own && p.spot !== 'all' && host !== p.spot) return refuse('spot-scope', 403);
      const ours = await collectFrom(peer, host, { ...deps, peers: async () => peers }, gate);
      if (!ours.ok) return refuse(ours.code, ours.status);
      const { goal, stage, tail, tried, claim } = body;
      const said = await (deps.answer ?? answerInItsOwnProcess)({ host, question: { goal, stage, tail, tried, claim } }, gate);
      return said.ok ? { ok: true, says: said.says } : refuse(said.code, said.status);
    } finally { active.delete(peer); }
  };
}
