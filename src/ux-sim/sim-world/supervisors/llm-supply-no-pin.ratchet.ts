// LLM-SUPPLY-NO-PIN ratchet — a literal account pin in a launch path is a new violation. Scans source files for
// `export ELANOUS_CODEX_ACCOUNT=…` / `ELANOUS_CODEX_ACCOUNT=…` assignments that pin a literal account name in
// scripts/templates (launch paths), ignoring tests, fixtures, and the documented person-pin helper texts.
import { readFileSync } from 'node:fs';

/** A literal pin the ratchet caught: file path + offending line. */
export interface LiteralPinHit { path: string; line: string }

const ALLOWED = /(?:\.test\.ts|\.sim\.test\.ts|\/__fixtures__\/|knowhow|\.md$)/;
const PIN = /^\s*(?:export\s+)?ELANOUS_CODEX_ACCOUNT=(['"]).+?\1|^\s*(?:export\s+)?ELANOUS_CODEX_ACCOUNT=\w+/;

/** Return every launch-path line that pins a literal codex account. `paths` are worktree-relative, `read` fetches content. */
export function literalAccountPinRatchet(paths: readonly string[], lines?: readonly string[]): LiteralPinHit[] {
  const hits: LiteralPinHit[] = [];
  for (const path of paths) {
    if (ALLOWED.test(path)) continue;
    const content = lines ? lines.join('\n') : readFileSync(path, 'utf8');
    for (const line of content.split('\n')) {
      if (PIN.test(line)) hits.push({ path, line: line.trim() });
    }
  }
  return hits;
}
