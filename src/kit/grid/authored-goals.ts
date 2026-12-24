// A captain must not take a newly written goal on the body's word alone.
// Inspect the exact committed documents, not the captain's working tree.
import { spawnSync } from 'node:child_process';
import { contractFromDocument } from '../goal-contract/index.js';
import { lintGoalFile, linesOutsideFencedCode, markdownSection } from '../../self-implement/goal-author.js';

export function checkAuthoredGoals(repo: string, base: string, head: string): string | null {
  const run = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const diff = run('diff', '--name-only', '-z', '--diff-filter=ACMRT', base, head);
  if (diff.status !== 0 || diff.error) return 'could not list the written goals';
  for (const file of diff.stdout.split('\0').filter(Boolean)) {
    const namedGoal = /(?:^|\/)GOAL[^/]*\.(?:md|txt)$/iu.test(file) || /(?:^|\/)goals\/[^/]+\.(?:md|txt)$/iu.test(file);
    const read = run('show', `${head}:${file}`);
    if (read.status !== 0 || read.error) return `${file}: could not read the written file`;
    if (!read.stdout.trim()) { if (namedGoal) return `${file}: could not read the written goal`; continue; }
    // Also recognise goal documents outside the conventional folder and name. Both identity
    // fields must appear outside fenced examples, so a manual quoting a goal is not a goal.
    const documentLines = linesOutsideFencedCode(read.stdout).map(line => line.text);
    const identifiedGoal = documentLines.some(line => /^\s*-\s*GoalId\s*:\s*\S/iu.test(line)) && documentLines.some(line => /^\s*-\s*GoalType\s*:\s*\S/iu.test(line));
    if (!namedGoal && !identifiedGoal) continue;
    const parsed = contractFromDocument(read.stdout);
    if ('error' in parsed || parsed.incomplete?.length) return `${file}: goal contract is missing or incomplete`;
    const rows = [...parsed.value.core, ...parsed.value.edges];
    if (rows.some(r => r.proof.kind !== 'sim' || !/^[\w-]+\/[\w-]+$/u.test(r.proof.ref))) return `${file}: every condition must name a scene`;
    // A scene on a contract row is not enough if acceptance lines were omitted from the contract.
    // Exact text avoids silently treating a weaker paraphrase as the same condition.
    const headings = linesOutsideFencedCode(read.stdout).filter(line => line.text.trim() === '## ACCEPTANCE CRITERIA');
    if (headings.length !== 1) return `${file}: expected one acceptance criteria section`;
    const acceptance = markdownSection(read.stdout, 'ACCEPTANCE CRITERIA');
    const lines = (acceptance ?? '').split(/\r?\n/u);
    const criteria: string[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const match = /^(?:[-*+]\s+|\d+[.)]\s+)(\S.*)$/u.exec(line);
      // Unrecognised prose, nested headings, fences and continuation lines are not silently skipped.
      if (!match) return `${file}: every acceptance condition must be a single list item`;
      criteria.push(match[1]!.trim());
    }
    if (!criteria.length) return `${file}: acceptance conditions are missing`;
    const claims = new Set(rows.map(row => 'claim' in row ? row.claim.trim() : row.case.trim()));
    const unmatched = criteria.filter(line => !claims.has(line));
    if (unmatched.length) return `${file}: acceptance condition has no matching scene-backed contract row: ${unmatched[0]!.slice(0, 300)}`;
    try {
      const errors = lintGoalFile(read.stdout, 'grid-authoring', { readReferencedFile: path => {
        if (!/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\\]+$/u.test(path)) return null;
        const referenced = run('show', `${head}:${path}`);
        return referenced.status === 0 && !referenced.error ? referenced.stdout : null;
      } }).filter(f => f.level === 'ERROR');
      if (errors.length) return `${file}: goal check: ${errors.map(f => f.message).join('; ').slice(0, 1200)}`;
    } catch {
      return `${file}: goal check could not finish`;
    }
  }
  return null;
}
