import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { remoteDr } from '../../../kit/res-organs/situation-board-dr.js';
import { loadBoardPolicy } from '../../../kit/res-organs/situation-board-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-BACKUP-READ-NO-HUMAN-LOGIN',
  title: 'Backup freshness without human login',
  async run(ctx) {
    const bin = join(ctx.universeRoot, 'fake-bin');
    const seat = join(ctx.universeRoot, 'seat with spaces');
    const auto = join(seat, 'OP/tools/gcp-auto-env.sh');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(seat, 'OP/tools'), { recursive: true });
    writeFileSync(join(bin, 'gcloud'), `#!/bin/sh
if [ "$EXPECT_ID" != "${'$'}{AUTO_ID:-human}" ]; then echo wrong-identity >&2; exit 1; fi
if [ "$MODE" = expired ]; then echo 'Reauthentication failed: private stderr' >&2; exit 1; fi
if [ "$MODE" = empty ]; then exit 0; fi
if [ "$MODE" = stale ]; then stamp=2026-01-01T00:00:00Z; else stamp=2026-01-01T00:30:00Z; fi
printf '123 %s %s\n' "$stamp" "$4"
`, { mode: 0o755 });
    const saved = { ...process.env };
    const problems: string[] = [];
    try {
      process.env.PATH = `${bin}:${saved.PATH}`;
      process.env.ELANOUS_SEAT_STATE = seat;
      const loaded = loadBoardPolicy();
      const policy = { ...loaded, dr: loaded.dr.filter(d => d.id === 'backup-rpo') };
      const read = () => remoteDr(policy, Date.parse('2026-01-01T01:00:00Z'))[0];
      writeFileSync(auto, 'export AUTO_ID=automation\n');
      process.env.EXPECT_ID = 'automation';
      process.env.MODE = 'fresh';
      const automated = read();
      if (automated?.status !== 'measured') problems.push('automation identity not used');
      if (automated?.ok !== true) problems.push('fresh backup not ok');
      rmSync(auto);
      process.env.EXPECT_ID = 'human';
      if (read()?.ok !== true) problems.push('missing file did not preserve default identity');
      process.env.MODE = 'expired';
      const expired = read();
      if (expired?.status !== 'unreachable' || expired.why !== 'gcloud login expired') problems.push('expired login reason not sanitized');
      process.env.MODE = 'stale';
      const stale = read();
      if (stale?.status !== 'measured' || stale.ok !== false) problems.push('stale backup not broken');
      process.env.MODE = 'empty';
      if (read()?.status !== 'unreachable') problems.push('empty read accepted');
      ctx.recorder.event('backup-read-checks', { problems });
      return problems.length ? simWorldFailure(problems.join('; '), problems.join('; ')) : { ok: true };
    } finally {
      for (const key of ['PATH', 'ELANOUS_SEAT_STATE', 'EXPECT_ID', 'MODE']) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
    }
  },
}];
