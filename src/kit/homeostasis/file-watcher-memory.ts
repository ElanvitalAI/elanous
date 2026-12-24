/** Parse one macOS top MEM value and uptime; malformed, missing or ambiguous output is unreadable. */
export function parseFileWatcherMemory(output: string): { gb: number; uptime: string } | null {
  const lines = output.trim().split('\n').map(line => line.trim());
  if (lines.length !== 2 || !lines[1] || !/\bup\b/u.test(lines[1])) return null;
  const match = /^(\d+(?:\.\d+)?)([KMGTP])(?:\+)?$/u.exec(lines[0] ?? '');
  if (!match) return null;
  const scale: Record<string, number> = { K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024, P: 1024 ** 2 };
  const gb = Number(match[1]) * scale[match[2]!]!;
  return Number.isFinite(gb) ? { gb, uptime: lines[1] } : null;
}
