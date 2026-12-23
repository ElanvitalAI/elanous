// FU-MAIN-EDD04FBA0B179A6BC722 — RECOVERY test failure 68CFB284643F9F6206B0-2077 (dr-failover-door request evidence)
// Drives the real door tick path against fake devices in ctx.universeRoot: same-second malformed requests keep
// separate quarantined evidence, and empty {} / [] requests are quarantined, logged, and alerted with exit code 1
// and no failover. Mirrors the unit tests in src/hq/dr-failover-door.test.ts (DR-REQUEST-EVIDENCE-KEPT).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drFailoverDoorMain, type DoorPorts } from '../../../hq/dr-failover-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-EDD04FBA0B179A6BC722',
    title: 'Same-second malformed DR requests keep separate evidence; empty {} / [] are quarantined, logged, alerted, exit 1, no failover',
    async run(ctx) {
      const home = ctx.universeRoot;
      const cfg = join(home, '.elanous-hqcfg');
      const dr = join(home, '.elanous-hq/dr');
      const decisions = join(dr, 'decisions');
      const reqPath = join(dr, 'failover-request.json');
      mkdirSync(cfg, { recursive: true });
      mkdirSync(decisions, { recursive: true });
      writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'dream', standby: 'backup' } }));

      const now = Date.parse('2026-12-22T10:00:00+09:00') / 1000;
      writeFileSync(
        join(home, '.elanous-hq/lease.json'),
        JSON.stringify({ holder: 'office', generation: 16, renewedAt: now - 3600 }),
      );

      let starts = 0;
      const messages: string[] = [];
      const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
      const ports: DoorPorts = {
        home,
        env: {},
        now: () => now,
        readText: (path) => readFileSync(path, 'utf8'),
        async send(text) {
          messages.push(text);
          return { sent: true };
        },
        run(cmd, args) {
          if (cmd === 'tailscale' && args[0] === 'status') return ok('{"BackendState":"Running","MagicDNSSuffix":"tn.example"}');
          if (cmd === 'tailscale' && args[0] === 'ping') return { status: 1, stdout: '', stderr: 'ping "office" timed out' };
          if (cmd === 'curl') return { status: 28, stdout: '000', stderr: '' };
          if (cmd === 'gcloud' && args[2] === 'describe') return ok('TERMINATED');
          if (cmd === 'gcloud' && args[2] === 'start') {
            starts++;
            return ok('');
          }
          throw new Error(`Unexpected device call: ${cmd}`);
        },
      };

      async function tickExpect(expectedRc: number, payload: string, label: string) {
        writeFileSync(reqPath, payload);
        const lines: string[] = [];
        const rc = await drFailoverDoorMain(['tick', '--config-dir', cfg], ports, (line) => lines.push(line));
        ctx.recorder.event('dr-request-tick', { label, rc, starts, alerts: messages.length });
        assert.equal(rc, expectedRc, lines.join('\n'));
      }

      // 1. Two malformed request files processed within the same second retain separate evidence.
      await tickExpect(1, '{malformed-first', 'malformed-1');
      await tickExpect(1, '{malformed-second', 'malformed-2');

      const afterMalformed = readdirSync(dr).filter((f) => f.startsWith('failover-request.unreadable-')).sort();
      assert.equal(afterMalformed.length, 2, 'two malformed requests in the same second must keep two separate files');
      assert.deepEqual(
        afterMalformed.map((f) => readFileSync(join(dr, f), 'utf8')).sort(),
        ['{malformed-first', '{malformed-second'],
      );
      assert.equal(existsSync(reqPath), false);
      assert.equal(messages.length, 2);
      assert.equal(starts, 0);
      assert.equal(readdirSync(decisions).length, 0);

      // 2. Empty requests {} and [] are quarantined, logged, and alerted with exit code 1 and 0 failovers.
      await tickExpect(1, '{}', 'empty-object');
      await tickExpect(1, '[]', 'empty-array');

      const afterEmpty = readdirSync(dr).filter((f) => f.startsWith('failover-request.unreadable-')).sort();
      assert.equal(afterEmpty.length, 4, 'empty {} and [] must each be quarantined without overwriting prior evidence');
      assert.deepEqual(
        afterEmpty.map((f) => readFileSync(join(dr, f), 'utf8')).sort(),
        ['[]', '{malformed-first', '{malformed-second', '{}'],
      );
      assert.equal(existsSync(reqPath), false);
      assert.equal(messages.length, 4);
      for (const msg of messages) {
        assert.match(msg, /unreadable/i);
      }
      assert.equal(starts, 0);
      assert.equal(readdirSync(decisions).length, 0);

      const ledgerRows = readFileSync(join(dr, 'failover-door.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { action?: string; setAside?: string });
      const unreadableRows = ledgerRows.filter((row) => row.action === 'request-unreadable');
      assert.equal(unreadableRows.length, 4);
      assert.deepEqual(unreadableRows.map((row) => row.setAside).sort(), afterEmpty);

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0 });
      return { ok: true };
    },
  },
];
