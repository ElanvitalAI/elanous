// SPOT-PULL-NOTICE-FAST — a spot of the pull road tells the relay that it is taken back; this brings the word to the listener at HQ in seconds.
// S: a spot that HQ reaches says it over a connection of its own (spot-move.ts). Q: who says it for a spot without a way in from HQ?
// A: the spot told the relay already. One connection to the relay's account waits for that word, for all such spots together, and looks at the
//    store read-only. There is no question while no such spot runs, and the connection closes. Nothing is changed at the relay.
// The cloud's own queue (cloud-notices.ts) says the same thing: 20 s and 44 s after the notice on 12-29. Who is first does it, once.
// 세 얼굴: 관측 = the server's last answer in spot-move-heard.json ⊕ `spot-move` heard / 판단 근거 = the machine number and the name in the notice /
//          수복과 인계 = a line that breaks is opened again; the queue and the guardian's round hear the notice as before.
import type { SpotNotice } from './spot-move.js';

/** One open connection: an answer, or null when it gave none. */
export interface RelayLine { ask(script: string): Promise<string | null>; close(): void }
const IDLE_MS = 5000; // not-policy: the listener asks again every second while such a server runs

type Asked = { readonly host: string; readonly instance: string; readonly done: (said: SpotNotice | null, heard: boolean) => void };

export class RelayNotices {
  private waiting: Asked[] = [];
  /** Every notice the relay told, also of a server nobody asked about yet: one that appears while a question is open must not wait for the next. */
  private readonly told = new Map<string, { readonly host: string; readonly notice: SpotNotice | null }>();
  private busy = false;
  private idle: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly line: RelayLine, private readonly script: (known: readonly string[]) => string) {}
  /** The notice of this server, or null when the relay has none until the end of the question. `answered` = the relay did answer. */
  ask(host: string, instance: string, answered?: () => void): Promise<SpotNotice | null> {
    return new Promise(ok => {
      this.waiting.push({ host, instance, done: (said, heard) => { if (heard) answered?.(); ok(said); } });
      if (this.settle() && !this.busy) { this.busy = true; clearTimeout(this.idle); setTimeout(() => void this.rounds(), 0); }   // the servers of one pass share the first question
    });
  }
  /** Answers everybody whose notice was told. True = somebody still waits. */
  private settle(): boolean {
    this.waiting = this.waiting.filter(w => { const t = this.told.get(w.instance); if (t?.host !== w.host || !t.notice) return true; w.done(t.notice, true); return false; });
    return this.waiting.length > 0;
  }
  private async rounds(): Promise<void> {
    while (this.waiting.length) {
      const now = new Set(this.waiting), text = await this.line.ask(this.script([...this.told.keys()])).catch(() => null), said = text === null ? null : readRelayNotices(text);
      for (const [instance, t] of said ?? []) this.told.set(instance, t);
      this.settle();
      for (const w of this.waiting) if (now.has(w)) w.done(null, said !== null);
      this.waiting = this.waiting.filter(w => !now.has(w));
    }
    this.busy = false;
    this.idle = setTimeout(() => this.line.close(), IDLE_MS); this.idle.unref?.();
  }
  close(): void { clearTimeout(this.idle); this.line.close(); }
}

/** Machine → the server it names and its notice (null = nothing HQ can use). Null = no answer of the relay. A notice that names another server counts for none. */
export function readRelayNotices(text: string): Map<string, { readonly host: string; readonly notice: SpotNotice | null }> | null {
  try {
    const rows = JSON.parse(text.trim()) as Array<{ instance: string; notice: { schema?: unknown; host?: unknown; provider?: string; noticeAt?: string; goneBy?: string } | null }>;
    return new Map(rows.map(({ instance, notice: n }) => [instance, { host: String(n?.host), notice: n?.schema === 1 && Number.isFinite(Date.parse(n.noticeAt ?? '')) && Number.isFinite(Date.parse(n.goneBy ?? ''))
      ? { noticeAt: n.noticeAt!, goneBy: n.goneBy!, ...(n.provider ? { provider: n.provider } : {}) } : null }] as const));
  } catch { return null; }
}
