// A-QUOTE-WITH-ESCAPED-TICKS — 12-29 04:48: a member of a pattern answered rightly after 56 seconds and its answer was thrown away. The line it quoted holds backticks; it put the
// line between backticks and wrote the ones inside it as \`. Real look at quoted lines in a real repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerEvidence, rightPlaces } from '../../../kit/grid/evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function quotes(repo: string): unknown {
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  mkdirSync(repo, { recursive: true }); git('init', '-q');
  const line = 'const book = { at: NOWHERE, dir: `~/${NOWHERE}`, turn: 0 };', other = 'const text = "a \\`b\\` c, as it stands in the file";';
  writeFileSync(join(repo, 'a.ts'), `// top\n  ${line}\n${other}\n`); git('add', '.'); git('commit', '-qm', 'a');
  const head = git('rev-parse', 'HEAD'), look = (by: string) => answerEvidence(repo, head, rightPlaces(repo, head, by), 'the lines'), ticks = (s: string) => `\`${s.replaceAll('`', '\\`')}\``;
  // C1: the line with its ticks escaped is the line, also under a number that is one off. As it stands it still counts.
  assert.equal(look(`a.ts:2: ${ticks(line)}`), null); assert.equal(rightPlaces(repo, head, `a.ts:3: ${ticks(line)}`), `a.ts:2: ${ticks(line)}`); assert.equal(look(`a.ts:2: ${line}`), null);
  // C2: a line that itself holds \` is quoted as it stands.
  assert.equal(look(`a.ts:3: ${other}`), null);
  // E1: other words between escaped ticks are refused. E2: another escape is no pardon. E3: a missing part is refused.
  assert.match(look(`a.ts:2: ${ticks(line.replace('turn: 0', 'turn: 1'))}`)!, /quote does not match a\.ts:2/u);
  assert.match(look(`a.ts:2: ${line.replace('{', '\\{')}`)!, /does not match/u); assert.match(look(`a.ts:2: ${ticks(line.slice(0, 30))}`)!, /does not match/u);
  return { head: head.length };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-QUOTE-WITH-ESCAPED-TICKS', title: 'A line quoted with its backticks escaped is the same line', async run(ctx) {
  try { ctx.recorder.event('quotes', { seen: quotes(join(ctx.universeRoot, 'repo')) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a right quote is refused'); }
} }];
