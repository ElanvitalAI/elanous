// CLI-SPAWN-LIGHT — the POSIX single-quote word, alone in a leaf module. `task-hand.ts` statically reaches ~1,700 modules
// (goal author · harness seams · pty registry · typescript); `usage` and `parent-host` only needed this one function, so
// importing it from task-hand made every `eln usage …` spawn load the whole task-agent graph (measured 1,948 → 247 modules).
export function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
}
