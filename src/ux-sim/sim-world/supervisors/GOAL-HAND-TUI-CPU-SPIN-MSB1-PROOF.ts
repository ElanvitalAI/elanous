import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { probeHost, writeHostFacts } from '../../../guardian-agent/hosts.js';
import { liveAvailabilityPolicy } from '../../../kit/resource-facts/availability.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HAND-TUI-CPU-SPIN-MSB1-PROOF',
  title: 'GUARDIAN names only the continuously idle hot hand in the host row',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'idle-hand-'));
    const host = 'sim-capacity';
    const path = join(root, 'events.jsonl');
    const policy = liveAvailabilityPolicy().tuiCpu!;
    const start = Date.UTC(2026, 0, 1);
    try {
      writeFileSync(path, '');
      mkdirSync(join(root, 'pty'));
      const db = new Database(join(root, 'pty/manifest.db'));
      db.run('CREATE TABLE pty_manifest(id,kind,alive,owner_pid,seat,turn_state,turn_at,started_at,els_pane)');
      for (const [pid, turn] of [[41, 'idle'], [42, 'busy'], [43, 'idle'], [44, 'idle']] as const) {
        db.run("INSERT INTO pty_manifest VALUES (?, 'tui', 1, ?, ?, ?, ?, ?, ?)",
          [`tui:${pid}`, pid, `HAND-${pid}`, turn, start, start, `p${pid}`]);
      }
      const tick = (ms: number) => {
        const now = new Date(start + ms);
        const seconds = ms / 1000;
        const clock = (s: number) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
          .map(n => String(n).padStart(2, '0')).join(':');
        const table = Array.from({ length: policy.topN + 2 }, (_, i) => {
          const pid = 41 + i;
          const cpu = pid === 43 || pid > 45 ? 0 : Math.min(seconds, policy.windowMs / 1000);
          return `${pid} 100 ${clock(cpu)} ${clock(seconds)} bun /bin/elanous.mjs --provider fixture`;
        });
        const ssh = ((_cmd: string, args: string[]) => spawnSync('sh', ['-c', `
          sysctl() { echo 32; }
          cat() { echo 170; }
          date() { echo 'D|${now.getTime() / 1000}'; }
          ps() { printf '%s\\n' '${table.join('\n')}'; }
          ${args.at(-1)}`], { env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } })) as unknown as typeof spawnSync;
        const probe = probeHost(host, { ssh, tailnetPresence: () => 'unknown' });
        writeHostFacts([probe], now, path);
        return foldWorld(readResourceLedger(path), now).actors.find(a => a.id === `host:${host}`)?.meta;
      };
      tick(0);
      const early = tick(policy.windowMs - 1000);
      db.run('UPDATE pty_manifest SET turn_at=? WHERE owner_pid=44', [start + policy.windowMs]);
      db.close();
      const row = tick(policy.windowMs);
      const cleared = tick(policy.windowMs + 1000);
      const breaches = row?.tuiCpuBreaches;
      const top = row?.tuiCpu;
      ctx.recorder.event('guardian.idle-hand', { breaches, top });
      const ok = Array.isArray(early?.tuiCpuBreaches) && early.tuiCpuBreaches.length === 0
        && Array.isArray(cleared?.tuiCpuBreaches) && cleared.tuiCpuBreaches.length === 0
        && Array.isArray(top) && top.length === policy.topN && top[0].pane === 'p41' && top[0].cpuPercent === 100
        && top[1].turn === 'busy' && top[3].turn === 'unknown'
        && Array.isArray(breaches) && breaches.length === 1 && breaches[0].host === host
        && breaches[0].seat === 'HAND-41' && breaches[0].pid === 41;
      return ok ? { ok: true } : { ok: false, reason: 'unexpected idle CPU verdict', diff: JSON.stringify(row) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
