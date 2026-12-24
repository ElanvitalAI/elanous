/**
 * TERMINAL-KEEPS-ITS-SCREEN — what a page has read of a shell, so that a new connection goes on from there.
 *
 * The daemon counts what each shell printed. The page keeps how far it got; after a lost line it asks for the rest, and
 * nothing is missing or written twice.
 */
export interface ReadUpTo { shell: string; at: number }
/** `at` = the shell's count after this piece. `from` = the count before it; absent when older output was left out of it. */
export interface OutputPiece { data: string; at?: number; from?: number }

export class TerminalCatchUp {
  private upTo: ReadUpTo | null = null;
  /** Output of a new connection waits until the daemon said where it stands. */
  private held: OutputPiece[] | null = null;

  constructor(private readonly write: (data: string) => void) {}

  get readUpTo(): ReadUpTo | null { return this.upTo; }

  connecting(): void { this.held = []; }

  output(piece: OutputPiece): void {
    if (this.held) this.held.push(piece);
    else this.take(piece);
  }

  /** The daemon answered and its answer is on the screen. `null` = an older daemon that does not count. */
  goOnFrom(upTo: ReadUpTo | null): void {
    this.upTo = upTo;
    const held = this.held ?? [];
    this.held = null;
    for (const piece of held) this.take(piece);
  }

  private take({ data, at, from }: OutputPiece): void {
    if (at === undefined || !this.upTo) { this.write(data); return; }
    const read = this.upTo.at;
    if (at <= read) return;
    this.upTo = { ...this.upTo, at };
    this.write(from !== undefined && from < read ? data.slice(read - from) : data);
  }
}

interface ScreenBefore {
  rows: number;
  buffer: { active: { type?: string; viewportY: number; baseY?: number } };
  snapshot?: () => { rowData: ReadonlyArray<{ text: string }> } | null;
}

/** What goes under the old text when a new shell took the place of the old one. The old program's modes end with it. */
export function newShellLine(term: ScreenBefore, words: string, fixedRows: boolean): string {
  const { active } = term.buffer;
  const line = `${active.type === 'alternate' ? '\x1b[?1049l' : ''}\x1b7\x1b[r\x1b8\x1b[?1000;1002;1003;1004;1006;2004l\x1b[?25h\x1b[0m\r\n\x1b[2m${words}\x1b[0m\r\n`;
  if (!fixedRows) return line;
  // A Windows console writes to numbered rows from the top: the old text goes up into the history, or it would be overwritten.
  const seen = active.type !== 'alternate' && active.viewportY === active.baseY ? term.snapshot?.()?.rowData : undefined;
  const used = seen ? seen.reduce((last, row, y) => (row.text.trim() ? y + 1 : last), 0) + 2 : term.rows;
  return `${line}\x1b[${term.rows};1H${'\n'.repeat(Math.min(used, term.rows))}\x1b[H`;
}
