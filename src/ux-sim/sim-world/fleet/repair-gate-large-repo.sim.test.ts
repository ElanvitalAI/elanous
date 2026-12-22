// GIT-LIST-OVER-1MB (12-22): both repair canaries of the first install ended «Repair test inventory unavailable». The gate lists the
// repository's files, the list is 2.1 MB, and the shared git door cut it at Node's default of 1 MB. No repair body could pass.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { defaultSeams } from '../../../self-implement/seams.js';

test('a repair body passes its gate in a repository whose file list is 3 MB', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-large-')), repo = join(root, 'repo'), body = join(root, 'body');
  const git = (args: string[], input?: string) => execFileSync('git', args, { cwd: repo, input, encoding: 'utf8' }).trim();
  try {
    execFileSync('mkdir', ['-p', repo, body]);
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.name', 'SimKit']); git(['config', 'user.email', 'sim@example.invalid']);
    writeFileSync(join(repo, 'probe.txt'), 'pending\n');
    writeFileSync(join(repo, 'probe.txt.test.js'), "import { test } from 'bun:test';\ntest('probe', () => {});\n");
    git(['add', '.']);
    const blob = git(['hash-object', '-w', '--stdin'], 'x\n');
    git(['update-index', '--index-info'], Array.from({ length: 28_000 }, (_, i) => `100644 ${blob}\tdocs/${'long-folder-name/'.repeat(6)}${i}.md\n`).join(''));
    git(['commit', '-qm', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    writeFileSync(join(repo, 'probe.txt'), 'done\n');
    git(['commit', '-qm', 'repair', 'probe.txt']);

    const list = runGitCommand(repo, ['ls-files', '-z'], { encoding: 'utf8' });
    expect([list.status, list.errorCode]).toEqual([0, undefined]);
    expect(list.stdout.length).toBeGreaterThan(3 * 1024 * 1024);
    const cut = runGitCommand(repo, ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1024 }); // a caller's own limit still holds, and says so
    expect([cut.errorCode, cut.stderr.split('\n')[0]]).toEqual(['ENOBUFS', 'git ls-files: output is over the limit of 1024 bytes']);

    writeFileSync(join(body, 'repair-gate.json'), JSON.stringify({ base, capMs: 600_000 }));
    const ran: string[][] = [];
    const gate = await defaultSeams({ repoRoot: repo, repairGateEnv: { ...process.env, ELANOUS_ELAN_BODY: 'child-harness', TMPDIR: body },
      repairRunCmd: async (_cmd, args) => { ran.push(args); return { code: 0, stdout: ' 1 pass\n 0 fail\nRan 1 test across 1 file.\n', stderr: '', timedOut: false }; } }).gate(repo);
    expect([gate.passed, gate.log?.includes('unavailable')]).toEqual([true, false]);
    expect(ran.flat()).toContain('./probe.txt.test.js');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
