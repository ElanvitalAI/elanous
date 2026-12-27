// A read-only measurement of a proposed shared guard word change against one board snapshot.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import ts from 'typescript';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { checklistDevVersion } from '../release-loop/checklist.js';
import { parseGoalContract } from '../kit/goal-contract/index.js';
import { applyConfigDirFlagFromArgv } from '../cli/config-dir-flag.js';

const GUARD = 'src/worker/wrap-author.ts';
export interface Reach { readonly version: string; readonly total: number; readonly words: Readonly<Record<string, number>> }

/** Locate the shared guard's regexp by syntax, not by searching unrelated door guards. Refuse ambiguous implementations. */
export function guardPattern(source: string): RegExp {
  const file = ts.createSourceFile(GUARD, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let target: ts.Node | undefined;
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === 'guardedWords') target = statement;
    if (!target && ts.isVariableStatement(statement)) {
      const d = statement.declarationList.declarations.find(x => ts.isIdentifier(x.name) && x.name.text === 'guarded');
      if (d) target = d;
    }
  }
  if (!target) throw new Error('shared guard not found');
  const patterns: string[] = [];
  const visit = (node: ts.Node): void => { if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) patterns.push(node.getText(file)); ts.forEachChild(node, visit); };
  visit(target);
  // The other expression is the delimiter separating the goal from its contract and rules.
  const words = patterns.filter(p => !p.includes('CONTRACT') && !p.includes('AGENTS'));
  if (words.length !== 1) throw new Error('shared word expression is unknown');
  const m = /^\/(.*)\/([a-z]*)$/su.exec(words[0]!);
  if (!m) throw new Error('invalid shared word expression');
  return new RegExp(m[1]!, [...new Set((m[2]!.replace(/[gy]/gu, '') + 'g').split(''))].join(''));
}

function matches(pattern: RegExp, goal: string): string[] {
  const text = goal.split(/\n## CONTRACT|\nRules \(read AGENTS\.md/u)[0]!;
  pattern.lastIndex = 0;
  return [...new Set(Array.from(text.matchAll(pattern), m => m[0].toLowerCase()))];
}

/** Fail rather than treating a missing database, release, malformed row or contract as an empty board. */
export function countSharedGuardReach(input: { root: string; version: string; before: string; after: string }): Reach {
  const before = guardPattern(input.before), after = guardPattern(input.after);
  const db = new Database(join(input.root, 'release', 'features.sqlite'), { readonly: true, strict: true });
  try {
    db.exec('PRAGMA busy_timeout = 10000; BEGIN');
    const present = db.query('SELECT 1 FROM imported_versions WHERE version = ? UNION ALL SELECT 1 FROM assignments WHERE version = ? LIMIT 1').get(input.version, input.version);
    if (!present) throw new Error('release board is not known');
    const rows = db.query(`SELECT a.feature_id AS id, COALESCE(a.title_override, f.title) AS title, a.status, a.body, a.done_criterion, a.goal_contract
      FROM assignments a LEFT JOIN features f ON f.id = a.feature_id WHERE a.version = ?`).all(input.version) as Array<Record<string, unknown>>;
    const words: Record<string, number> = Object.create(null) as Record<string, number>;
    let total = 0;
    for (const row of rows) {
      if (typeof row.id !== 'string' || typeof row.title !== 'string' || !['green', 'done', 'yellow', 'red'].includes(String(row.status))) throw new Error('invalid board row');
      if (row.status === 'green' || row.status === 'done') continue;
      if ((row.body !== null && typeof row.body !== 'string') || (row.done_criterion !== null && typeof row.done_criterion !== 'string')) throw new Error('invalid board text');
      if (row.goal_contract !== null) {
        if (typeof row.goal_contract !== 'string') throw new Error('invalid board contract');
        const contract = parseGoalContract(JSON.parse(row.goal_contract));
        if ('error' in contract) throw new Error(`invalid board contract: ${contract.error}`);
        if (contract.value.core.some(c => !['none', 'unknown'].includes(c.security4))) continue;
      }
      // Fleet-conductor's board candidate carries title and done-when into the goal, not the cell id or body.
      const goal = [row.title, row.done_criterion ?? ''].join('\n');
      if (matches(before, goal).length) continue;
      const added = matches(after, goal);
      if (!added.length) continue;
      total++;
      for (const word of added) words[word] = (words[word] ?? 0) + 1;
    }
    db.exec('COMMIT');
    return { version: input.version, total, words: Object.fromEntries(Object.entries(words).sort(([a], [b]) => a.localeCompare(b))) };
  } finally { db.close(); }
}

/** The CLI and ratchet share the same before/after comparison and board read. */
export function currentGuardReach(cwd: string, root = releaseLedgerRoot(), version = checklistDevVersion()): Reach {
  const ref = process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
  const base = execFileSync('git', ['merge-base', ref, 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (!/^[a-f0-9]{40}$/u.test(base)) throw new Error('base is unknown');
  const before = execFileSync('git', ['show', `${base}:${GUARD}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const after = readFileSync(join(cwd, GUARD), 'utf8');
  return countSharedGuardReach({ root, version, before, after });
}

if (import.meta.main) {
  applyConfigDirFlagFromArgv();
  try { console.log(JSON.stringify(currentGuardReach(process.cwd()), null, 2)); }
  catch (e) { console.error(`shared guard reach: unknown — count by hand (${e instanceof Error ? e.message : String(e)})`); process.exitCode = 1; }
}
