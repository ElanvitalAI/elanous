import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import type { CanaryPublication } from '../../../kit/pr-steward/fleet-canary.js';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import { git } from '../fleet/spot-edge-conductor.js';

test('only verified canary drafts reach gh, harvest 3/3 and close without landing', async () => {
  const root = mkdtempSync('/tmp/rail-pr-');
  try {
    const bin = join(root, 'gh'), log = join(root, 'creates');
    writeFileSync(bin, `#!/bin/sh
echo "$PROBE $@" >> "$HOME/creates"
echo "https://sim.invalid/pull/$PROBE"
`, { mode: 0o755 });
    const run = (cwd: string, n: number, args: string[], canary?: CanaryPublication) =>
      runGhCliWithResult(args, { cwd, bin, canary, env: { HOME: root, PATH: process.env.PATH, PROBE: String(n),
        ELANOUS_STATE_DIR: root, ELANOUS_TA_RUN_ID: 'sim-rail', ELANOUS_PR_CREATE_GATE: 'on' } });
    let mixed: (() => void) | undefined;
    const rows = await canaryScene(root, 'spot', (repo, n, args, publication) => {
      if (!publication) throw Error('Missing HQ publication');
      const result = run(repo, n, args, publication);
      if (!result.ok) throw Error(result.stderr.toString());
      if (args[6]!.endsWith('-1')) mixed = () => {
        const ordinary = [...args];
        ordinary[6] = 'fleet/ordinary';
        expect(run(repo, n, ordinary).stderr.toString()).toContain('create refused: no cell id');
        expect(run(repo, n, args).ok).toBe(false);
        expect(run(repo, n, ordinary, publication).ok).toBe(false);
        expect(run(repo, n, args.filter(a => a !== '--draft'), publication).ok).toBe(false);
        // Advance the real synthetic remote after harvest. Keep the marker alongside an unrelated edit.
        git(repo, ['checkout','--detach',publication.head]);
        writeFileSync(join(repo, 'outside.txt'), 'unexpected');
        git(repo, ['add','outside.txt']);
        git(repo, ['commit','-qm','mixed probe']);
        git(repo, ['push',publication.remote,'HEAD:refs/heads/' + args[6]]);
        const head = git(repo, ['rev-parse','HEAD']).trim();
        expect(run(repo, n, args, { ...publication, head }).stderr.toString()).toContain('unexpected paths');
      };
      return result.stdout.toString();
    });
    expect(rows.filter(r => r.stage === 'S10' && r.reason === 'ok')).toHaveLength(3);
    expect(mixed).toBeDefined();
    mixed!();
    const creates = readFileSync(log, 'utf8').trim().split('\n').filter(line => /^\d pr create /.test(line));
    expect(creates).toHaveLength(3);
    expect(creates.map(line => line.split(' ')[0]).sort()).toEqual(['1', '2', '3']);
    expect(creates.every(line => /^\d pr create --draft /.test(line))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
