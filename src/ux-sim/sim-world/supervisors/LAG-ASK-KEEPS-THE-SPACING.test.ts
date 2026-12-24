import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRailInstall } from '../../../kit/elan-organ/rail-install.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';

const now = new Date('2026-12-24T09:04:00Z');
const at = (minutes: number) => new Date(+now - minutes * 60_000);

test.each(['partial', 'old', 'refused', 'failed', 'unreadable', 'damaged', 'boundary', 'crossed'])('lag door spacing: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'lag-spacing-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (args: string[], date = at(65)) => {
      const p = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() } });
      if (p.status !== 0) throw new Error(p.stderr); return p.stdout.trim();
    };
    git(['init', '-q']); git(['commit', '--allow-empty', '-qm', 'installed']);
    const installed = git(['rev-parse', 'HEAD']);
    git(['commit', '--allow-empty', '-qm', 'landed'], at(64));
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const policy = loadRailPolicy().policy!;
    const rail = { stateRoot: root, policy, host: 'hq' };
    const record = (age: number, rc: number | null, refused = false) => {
      const input = { kind: 'rail', door: 'rail-now', actor: refused ? null : { actor: 'TC', basis: 'test' } };
      const opened = openRequest(rail, input, at(age + 2));
      if (!refused && opened.ok) expect(closeRequest(rail, { id: opened.id, kind: 'rail', door: 'rail-now', actor: 'TC' },
        { rc, failedHosts: rc === 5 ? [{ host: 'left-behind', detail: 'offline' }] : [] }, at(age))).toBe(true);
      else expect(opened.ok).toBe(false);
    };
    if (mode === 'partial') record(23, 5);
    if (mode === 'old') record(61, 0);
    if (mode === 'refused') { record(90, 0); record(10, null, true); }
    if (mode === 'failed') { record(90, 0); record(10, 1); }
    if (mode === 'boundary') record(60, 0);
    if (mode === 'crossed') record(59, 0);
    if (mode === 'unreadable') { mkdirSync(join(root, 'stage-ledger')); writeFileSync(join(root, 'stage-ledger/rail.jsonl'), 'broken\n'); }
    if (mode === 'damaged') { record(23, 0); appendFileSync(join(root, 'stage-ledger/rail.jsonl'), 'broken\n'); }
    let asks = 0;
    const obs = { at: now.toISOString(), agent: 'tc', organ: 'tc', seat: 'TC', outcome: 'ok' as const, why: 'tick',
      kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: 0 }, breaches: [], captain: null, membersDown: [], frontRed: null, prescription: null };
    const result = checkRailInstall(obs, root, now, { run: () => { asks++; return true; } },
      { repo, installed, io: { stateRoot: root, policy: loadIncidentPolicy().policy! } });
    expect(result.kpi.opsInstallLagMin).toBe(64);
    expect(result.why).toContain('ops_install_lag_min 64 > 60');
    expect(result.outcome).toBe('breach');
    expect(asks).toBe(['partial', 'boundary', 'crossed'].includes(mode) ? 0 : 1);
    if (mode === 'partial') { expect(result.why).toContain(at(23).toISOString()); expect(result.why).toContain(at(-37).toISOString()); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
