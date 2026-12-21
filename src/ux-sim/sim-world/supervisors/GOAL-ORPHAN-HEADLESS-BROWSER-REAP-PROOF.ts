import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_ID, GUARDIAN_SUPERVISOR, GUARDIAN_DEMOTERS, planGuardian, runGuardian } from '../../../guardian-agent/body.js';
import { auditReap, parsePs, reaperAuditPath } from '../../../kit/reap/index.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ORPHAN-HEADLESS-BROWSER-REAP-PROOF',
  title: 'Only an isolated orphan browser group with a disposable profile gets TERM and a verified receipt',
  async run(ctx) {
    const dir = '/private/tmp/elanous-cdp-A12bCd';
    const cmd = `/opt/chrome --headless=new --user-data-dir=${dir}`;
    const host = ctx.world;
    const rows = [
      `20 1 20 15-00:00:00 1.5 ${cmd}`,
      '21 20 20 15-00:00:00 200 /opt/chrome --type=renderer',
      `30 88 30 15-00:00:00 1 ${cmd}`,
      `40 1 40 15-00:00:00 1 ${cmd.replace(dir, '/Users/u/Library/Chrome')}`,
      `50 1 50 01-00:00:00 1 ${cmd}`,
      `60 1 60 15-00:00:00 1 ${cmd}`,
      '61 88 60 15-00:00:00 1 /bin/sh',
      `70 1 70 15-00:00:00 1 ${cmd} --user-data-dir=/home/u`,
      `80 1 80 15-00:00:00 1 ${cmd}/../home`,
    ];
    for (const mode of ['gone', 'survivor', 'changed', 'unreadable', 'port']) {
      const root = join(ctx.universeRoot, mode);
      const initial = rows.map(s => mode === 'port' ? s.replace('/opt/chrome --headless=new', 'chromium --remote-debugging-port=0') : s);
      const view = { now: new Date('2026-12-20T17:00:00Z'), probes: [], hands: null, ready: null,
        procs: new Map([[host, parsePs(initial.join('\n'))]]), registry: new Map() };
      const listed = planGuardian(view).reap.get(host)?.map(c => c.pid);
      const signals: string[] = [];
      const report = runGuardian(view, {
        memory: fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS }),
        kill() { throw new Error('Unexpected exact PID kill'); }, post: () => null, writeRoute() {},
        audit: row => auditReap(root, row),
        browserShell: (_, script) => {
          const signal = script.match(/kill [^;|]+/u)?.[0]?.trim();
          if (signal) signals.push(signal);
          const table = signal ? initial.slice(mode === 'survivor' ? 1 : 2) : initial;
          const text = table.map(s => s.replace(/^(\S+ \S+ \S+ \S+ \S+) /u, '$1 123 sim ')).join('\n');
          return { ok: !(signal && mode === 'unreadable'), out: 'sim\n' + (mode === 'changed' ? text.replace('20 1 20', '20 88 20') : text) };
        },
      }, new Set(['sanitize']));
      const path = reaperAuditPath(root);
      const facts = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
      const actual = { listed, signals, reaped: report.reaped[host], facts };
      ctx.recorder.event('browser-reap', { mode, actual });
      const gone = mode === 'gone' || mode === 'port';
      const fact = facts[0];
      if (String(listed) !== '20' || JSON.stringify(signals) !== JSON.stringify(mode === 'changed' ? [] : ['kill -TERM -20']) ||
          report.reaped[host] !== Number(gone) || facts.length !== Number(gone) ||
          (gone && (fact.pid !== 20 || fact.ageH !== 360 || fact.cpu !== 1.5 || fact.userDataDir !== dir))) {
        return { ok: false, diff: `${mode}: expected only group 20, verified receipts=${Number(gone)}, got ${JSON.stringify(actual)}` };
      }
    }
    return { ok: true };
  },
}];
