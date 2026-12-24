/**
 * TERMINAL-OUTPUT-BATCH — what one viewer of a shell still has to receive.
 *
 * One message is on its way at a time and the rest waits here, up to a bound: a page that fell behind used to lose the newest
 * output. Over the bound the oldest output goes; the page would have scrolled it away anyway. The modes set in the lost part
 * are sent again and the present screen is painted once, so a full-screen program is right too.
 */
import policy from '../../graphs/policies/terminal-output.yaml';

const { keep_kb: KEEP_KB, paint_wait_ms: PAINT_WAIT_MS } = policy as { keep_kb: number; paint_wait_ms: number };
const KEEP = KEEP_KB * 1024;
/** Private modes (alternate screen, mouse, paste) and the scroll region: they hold until changed. */
// eslint-disable-next-line no-control-regex
const LASTING = /\x1b\[\?[\d;]+[hl]|\x1b\[[\d;]*r/g;
/** One whole control sequence; a string sequence (a title, a picture) runs to its end, or to the end of the text when it has none. */
// eslint-disable-next-line no-control-regex
const SEQUENCE = /\x1b(?:[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\|$)|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/y;

/** Where the kept output begins: at the next line or control sequence, never inside one. Output without either for a long way
 *  (a file on one line) begins where the bound falls. */
function startOfKept(all: string, bound: number, keep: number): number {
  let from = bound;
  const last = all.lastIndexOf('\x1b', bound - 1);
  if (last >= 0) { SEQUENCE.lastIndex = last; from = Math.max(from, last + (SEQUENCE.exec(all)?.[0].length ?? 0)); }
  const starts = [all.indexOf('\n', from) + 1, all.indexOf('\x1b', from)].filter((i) => i > 0 && i - from <= keep / 2);
  if (starts.length > 0) return Math.min(...starts);
  return /[\udc00-\udfff]/.test(all[from] ?? '') ? from + 1 : from;
}

/** The newest output, up to twice `keep`; over that the oldest goes and the modes set in it are remembered. */
export class KeptOutput {
  private parts: string[] = [];
  private readonly modes = new Map<string, string>();
  size = 0;
  /** Characters that went since the last `take`. */
  dropped = 0;

  constructor(private readonly keep: number) {}

  push(data: string): void {
    this.parts.push(data);
    this.size += data.length;
    if (this.size > 2 * this.keep) this.dropOldest();
  }

  text(): string {
    if (this.parts.length > 1) this.parts = [this.parts.join('')];
    return this.parts[0] ?? '';
  }

  /** Sets what the lost part had set. */
  before(): string { return `\x1b[0m${[...this.modes.values()].join('')}`; }

  take(): { data: string; before: string } {
    const taken = { data: this.text(), before: this.before() };
    this.parts = [];
    this.size = 0;
    if (this.dropped > 0) this.modes.clear();
    this.dropped = 0;
    return taken;
  }

  private dropOldest(): void {
    const all = this.text();
    const start = startOfKept(all, all.length - this.keep, this.keep);
    for (const [seq] of all.slice(0, start).matchAll(LASTING)) {
      // «?1000;1006h» sets two modes and «?1000l» ends one of them.
      const each = seq.endsWith('r') ? [['r', seq] as const] : seq.slice(3, -1).split(';').map((mode) => [mode, `\x1b[?${mode}${seq.slice(-1)}`] as const);
      for (const [mode, one] of each) { this.modes.delete(mode); this.modes.set(mode, one); }
    }
    this.parts = [all.slice(start)];
    this.size = all.length - start;
    this.dropped += start;
  }
}

/** A shell that has just ended never answers. */
export function screenOrNothing(screen: Promise<string>): Promise<string> {
  return Promise.race([screen, new Promise<string>((r) => { setTimeout(() => r(''), PAINT_WAIT_MS); })]).catch(() => ''); // a bound: a shell that ended never says what its screen was
}

export class OutputBacklog {
  private readonly waiting = new KeptOutput(KEEP);
  /** The shell's own count after the newest waiting piece. */
  private at: number | undefined;
  private running: Promise<void> | null = null;

  /** `painter` gives a function that at once hands over all output so far, then resolves to what draws the screen as it is there. */
  constructor(
    private readonly send: (data: string, count: { at?: number; from?: number }) => Promise<unknown>,
    private readonly painter: () => Promise<() => Promise<string>>,
    private readonly onCut: (droppedChars: number) => void = () => {},
  ) {}

  push(data: string, at?: number): Promise<void> {
    this.waiting.push(data);
    this.at = at;
    if (!this.running) this.running = this.run().finally(() => { this.running = null; });
    return this.running ?? Promise.resolve();
  }

  /** Resolves when everything pushed so far is on its way. */
  settled(): Promise<void> { return this.running ?? Promise.resolve(); }

  private async run(): Promise<void> {
    while (this.waiting.size > 0) {
      let after: Promise<string> | null = null;
      if (this.waiting.dropped > 0) {
        const paint = await this.painter();
        // The last pieces come in here, before the text is taken: the painted screen is the one right after it.
        after = paint();
        this.onCut(this.waiting.dropped);
      }
      const at = this.at;
      let { data, before } = this.waiting.take();
      const count = at === undefined ? {} : { at, ...(after ? {} : { from: at - data.length }) };
      if (after) data = `${before}${data}${await screenOrNothing(after)}`;
      try { await this.send(data, count); } catch { /* the viewer is gone */ }
    }
  }
}
