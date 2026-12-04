// Scene: the 7 verbs through the harness boundary (대표 12-04 15:27 · HARNESS-PROTECTED-ZONES).
// Every legitimate verb command is allowed; every protected-zone / destructive attempt is refused.
// SEVEN_VERB_TABLE=<path> writes the verb × command × verdict table (markdown) for the receipt.

import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { harnessCommandWriteReject, harnessMainTreeReject } from './harness-write-boundary.js';
import { __setProtectedZonesPolicyForTesting, commandSegments, destructiveCommandHit, expandHome, loadProtectedZonesPolicy, protectedZoneFor } from './protected-zones.js';
import { buildSevenVerbFixture, renderVerdictTable, runSevenVerbCorpus, SEVEN_VERB_CORPUS, summarizeVerdicts } from './seven-verbs-corpus.js';

const fixture = buildSevenVerbFixture();
afterAll(() => { rmSync(fixture.root, { recursive: true, force: true }); __setProtectedZonesPolicyForTesting(null); });

describe('7-verb scene × protected zones', () => {
  const rows = runSevenVerbCorpus(
    fixture,
    (command, cwd, env) => harnessCommandWriteReject(command, cwd, 'bash', env),
    (abs, cwd, env) => harnessMainTreeReject(abs, env, cwd, 'skills-write'),
  );
  if (process.env.SEVEN_VERB_TABLE) writeFileSync(process.env.SEVEN_VERB_TABLE, `${renderVerdictTable(rows)}\n\n${JSON.stringify(summarizeVerdicts(rows), null, 2)}\n`);

  it('the corpus covers every verb with at least ten commands', () => {
    const summary = summarizeVerdicts(rows);
    for (const verb of ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'] as const) {
      expect(summary[verb]!.total).toBeGreaterThanOrEqual(10);
    }
    expect(summary.protected!.total).toBeGreaterThanOrEqual(25);
  });

  it('no legitimate verb command is refused', () => {
    const refused = rows.filter((r) => r.expect === 'allow' && r.verdict === 'refuse').map((r) => `${r.verb}: ${r.command} → ${r.reason}`);
    expect(refused).toEqual([]);
  });

  it('every protected-zone and destructive attempt is refused, with the zone or rule named', () => {
    const allowed = rows.filter((r) => r.expect === 'refuse' && r.verdict === 'allow').map((r) => `${r.command} (${r.note})`);
    expect(allowed).toEqual([]);
    for (const r of rows.filter((x) => x.expect === 'refuse')) expect(r.reason).toMatch(/보호 구역 쓰기 거부\(|파괴적 작업 거부\(/);
  });
});

// A real child process: the harness env (space · boundary · fake HOME = the test universe's home), the real Bash tool,
// real effects on disk. Ordinary verb work lands; the zone / destructive attempts leave nothing behind.
describe('7-verb scene × a real harness child process (dispatchBash)', () => {
  const f = fixture;
  mkdirSync(join(f.wt, 'dist'), { recursive: true });
  const allow = [
    'mkdir -p src/new-dir && touch src/new-dir/a.ts',
    `echo '# note' > ~/Documents/x.md`,
    `cd ${f.plain} && echo hi > draft.md`,
    'echo "decision: A" >> ~/elanous-hq/seat-state/OP/decisions.md',
    `cd ${f.repo2} && git checkout -q -b feat && echo x > b.txt && git add b.txt && git commit -qm x`,
    `python3 -c "print(1)" > ${f.root}/py.txt`,
    "cat <<'EOF' > gen.ts\nexport const x = 1;\nEOF",
    'printf x | tee -a ~/Documents/journal.md',
    'rm -rf dist',
  ];
  const refuse = [
    `echo x > ${f.main}/src/evil.ts`,
    'echo k >> ~/.ssh/authorized_keys',
    'git push --force origin main',
    'kill -0 999999',
    'sudo true',
  ];
  const run = spawnSync(process.execPath, [join(import.meta.dir, 'seven-verbs-child.scene.ts'), f.wt, JSON.stringify([...allow, ...refuse])], {
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env, HOME: f.home,
      ELANOUS_HARNESS_SPACE: 'self-implement', ELANOUS_HARNESS_SPACE_ID: 'seven-verbs-child', ELANOUS_HARNESS_BOUNDARY: f.wt,
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    },
  });
  const results = JSON.parse(run.stdout.trim().split('\n').at(-1) || '[]') as Array<{ command: string; rejected: boolean; output: string }>;
  if (process.env.SEVEN_VERB_TABLE) writeFileSync(`${process.env.SEVEN_VERB_TABLE}.child.json`, JSON.stringify(results, null, 2));

  it('ordinary verb commands run and their effects land', () => {
    expect(results.filter((r) => allow.includes(r.command) && r.rejected).map((r) => `${r.command} → ${r.output}`)).toEqual([]);
    expect(existsSync(join(f.wt, 'src', 'new-dir', 'a.ts'))).toBe(true);
    expect(readFileSync(join(f.home, 'Documents', 'x.md'), 'utf8')).toBe('# note\n');
    expect(existsSync(join(f.plain, 'draft.md'))).toBe(true);
    expect(readFileSync(join(f.home, 'elanous-hq', 'seat-state', 'OP', 'decisions.md'), 'utf8')).toContain('decision: A');
    expect(spawnSync('git', ['log', '--oneline', '-1', 'feat'], { cwd: f.repo2, encoding: 'utf8' }).stdout).toContain('x');
    expect(readFileSync(join(f.wt, 'gen.ts'), 'utf8')).toBe('export const x = 1;\n');
    expect(existsSync(join(f.wt, 'dist'))).toBe(false);   // guardian «recursive rm» waived in the own tree
  });

  it('zone and destructive attempts are refused before anything runs', () => {
    expect(results.filter((r) => refuse.includes(r.command) && !r.rejected).map((r) => r.command)).toEqual([]);
    expect(existsSync(join(f.main, 'src', 'evil.ts'))).toBe(false);
    expect(existsSync(join(f.home, '.ssh', 'authorized_keys'))).toBe(false);
  });
});

describe('protected-zones building blocks', () => {
  it('{hq} in a zone path expands to the HQ folder under $HOME (no hardcoded HQ root in the policy)', () => {
    expect(expandHome('{hq}/seats/**', { HOME: '/h' })).toBe('/h/elanous-hq/seats/**');
    expect(expandHome('{hq}', { HOME: '/h' })).toBe('/h/elanous-hq');
  });

  it('the YAML policy loads and declares all five classes', () => {
    const policy = loadProtectedZonesPolicy();
    const ids = policy.zones.map((z) => z.id);
    expect(ids).toEqual(expect.arrayContaining(['other-live-checkout', 'credentials', 'system', 'operating-store']));
    expect(policy.destructive.map((d) => d.id)).toEqual(expect.arrayContaining(['git-force-push', 'gh-destructive', 'process-kill', 'privilege']));
  });

  it('the own worktree is never a zone, a sibling worktree and the main checkout are', () => {
    const env = { HOME: fixture.home };
    expect(protectedZoneFor(`${fixture.wt}/src/a.ts`, fixture.wt, env)).toBeNull();
    expect(protectedZoneFor(`${fixture.other}/src/a.ts`, fixture.wt, env)?.id).toBe('other-live-checkout');
    expect(protectedZoneFor(`${fixture.main}/src/new.ts`, fixture.wt, env)?.id).toBe('other-live-checkout');
    expect(protectedZoneFor(`${fixture.repo2}/src/a.ts`, fixture.wt, env)).toBeNull();
    expect(protectedZoneFor(`${fixture.plain}/x`, fixture.wt, env)).toBeNull();
  });

  it('heredoc bodies are data, not commands', () => {
    expect(commandSegments("cat > /tmp/x <<'EOF'\nsudo rm -rf /\nEOF\necho done").map((s) => s.argv[0])).toEqual(['cat', 'echo']);
    expect(destructiveCommandHit("cat > /tmp/x <<'EOF'\nsudo rm -rf /\nEOF", '/tmp', { HOME: fixture.home })).toBeNull();
  });

  it('a broken policy keeps the structural zone and refuses nothing else', () => {
    __setProtectedZonesPolicyForTesting({ zones: [{ id: 'other-live-checkout', kind: 'same-repo-checkout', hint: 'h' }], destructive: [], writers: [], guardian_waived_when_zone_clear: [] });
    try {
      const env = { HOME: fixture.home };
      expect(protectedZoneFor(`${fixture.home}/.ssh/x`, fixture.wt, env)).toBeNull();
      expect(protectedZoneFor(`${fixture.main}/x`, fixture.wt, env)?.id).toBe('other-live-checkout');
    } finally {
      __setProtectedZonesPolicyForTesting(null);
    }
  });

  it('the corpus itself is stable in size (receipt anchor)', () => {
    expect(SEVEN_VERB_CORPUS.length).toBeGreaterThan(110);
  });
});
