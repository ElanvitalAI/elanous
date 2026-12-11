// OP-ORDER-HAND-TUI-FALSE-STALE: the 12-11 HQ (four hand TUIs alive and working ⊕ the remote hands' ssh door starting bun ~95/min) must
// give the OP CEO tick the cause ssh-fallback (the real culprit) and send 0 orders while its cell is open — never «손 TUI — 멈춘·중복 손
// 세션 정리». A stalled TUI still is a cause, and the same cause to the same owner is not reissued inside the cooldown.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ceoTick, groupLoadCauses, loadMandate, type CeoFacts, type HqProc, type HqTui } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

const SSH_CELL = 'HQ-REMOTE-HANDS-403-SSH-FALLBACK';
const fail = (diff: string) => ({ ok: false as const, diff });

function world(): { procs: HqProc[]; tuis: HqTui[] } {
  const tuiCmd = '/Users/x/.bun/bin/bun /Users/x/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs --provider openai-codex --resume s';
  const tuis: HqTui[] = [
    { seat: 'HAND-02', pid: 15255, kind: 'eln', stalled: false, working: false, idleMin: 1 },
    { seat: 'HAND-04', pid: 9577, kind: 'eln', stalled: false, working: true, idleMin: 0.2 },
    { seat: 'HAND-05', pid: 54616, kind: 'eln', stalled: false, working: false, idleMin: 3 },
    { seat: 'HAND-06', pid: 7572, kind: 'eln', stalled: false, working: false, idleMin: 2 },
  ];
  const procs: HqProc[] = [{ pid: 1, ppid: 0, pcpu: 0, cmd: '/sbin/launchd' }, ...tuis.map((t, n) => ({ pid: t.pid, ppid: 1, pcpu: [34, 54, 56, 30][n]!, cmd: tuiCmd }))];
  for (let n = 0; n < 95; n++) {
    const b = 20_000 + n * 3;
    procs.push({ pid: b, ppid: 1, pcpu: 0, cmd: 'sshd-session: joosung [postauth]' }, { pid: b + 1, ppid: b, pcpu: 0, cmd: 'sshd-session: joosung@notty' },
      { pid: b + 2, ppid: b + 1, pcpu: 1.8, cmd: '/Users/x/.bun/bin/bun /Users/x/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs work hq-tool seat-mail-rest --surface tui' });
  }
  return { procs, tuis };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ORDER-HAND-TUI-FALSE-STALE',
    title: 'OP CEO tick: working hand TUIs are never a load cause · the ssh door is · an open cell / cooldown / decline holds the reissue',
    async run(ctx) {
      const m = loadMandate();
      const w = world();
      ctx.recorder.step('s1-working-tuis-plus-ssh-door');
      const samples = groupLoadCauses(m.hq_overload, w.procs, [], w.tuis);
      const hand = samples.find(s => s.cause === 'hand-tuis');
      const ssh = samples.find(s => s.cause === 'ssh-fallback');
      if (!hand || hand.value !== 0 || hand.count !== 0) return fail(`S1 working TUIs counted: ${JSON.stringify(hand)}`);
      if (!ssh || ssh.value !== 1.7 || ssh.count !== 95) return fail(`S1 ssh-fallback expected 1.7 cores / 95, got ${JSON.stringify(ssh)}`);

      ctx.recorder.step('s2-live-tick-open-cell-zero-orders');
      const root = join(ctx.universeRoot, `op-hand-tui-false-stale-${ctx.seed}-${ctx.engine}`);
      rmSync(root, { recursive: true, force: true });
      for (const f of [...(m.inputs.guardian_diagnosis?.files ?? []), ...Object.values(m.inputs.elan_reports?.elans ?? {}).map(x => `loop-agents/${x}`)]) {
        mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), '{}');
      }
      const sent: string[][] = [];
      const row = await runCeoTick({ root, nowMs: Date.now(), version: '0.4.12', mandate: m,
        ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.4,
          hqCauses: (mm) => groupLoadCauses(mm.hq_overload, w.procs, [], w.tuis), openCells: (ids) => ids.filter(id => id === SSH_CELL) },
        door: (argv) => { sent.push([...argv]); ctx.recorder.seam('op-mandate.door', { argv }, { rc: 0, out: '#1' }); return { rc: 0, out: '#1' }; } });
      if (sent.length !== 0) return fail(`S2 expected 0 orders, sent ${JSON.stringify(sent)}`);
      if (row.heal?.key !== 'hq-overload:ssh-fallback') return fail(`S2 expected cause ssh-fallback, got ${row.heal?.key}`);
      const held = (row.heal.orders ?? []).map(o => `${o.cause}:${o.held}`);
      if (held.join() !== `ssh-fallback:open-cell:${SSH_CELL}`) return fail(`S2 held ${JSON.stringify(held)}`);
      if (readTicks(root, m).length !== 1) return fail('S2 tick row not persisted');

      ctx.recorder.step('s3-stalled-tui-cause-then-cooldown');
      const stalled: HqTui[] = [...w.tuis.slice(0, 3), { ...w.tuis[3]!, stalled: true, idleMin: 30 }];
      const base: CeoFacts = { guardianDiagnosisAgeMin: 5, opThinkAgeMin: 3, guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
        hq: { loadPerCpu: 2.4, rebooting: false, causes: groupLoadCauses(m.hq_overload, w.procs.filter(p => !p.cmd.startsWith('sshd') && !p.cmd.includes('hq-tool')).map(p => (p.pid === 7572 ? { ...p, pcpu: 250 } : p)), [], stalled) },
        elans: [], kpis: [{ name: 'lands_per_hour', stage: 'land', value: 50, target: 50 }], patterns: [], budgetOverrun: null };
      const now = Date.parse('2026-12-12T00:00:00Z');
      const t1 = ceoTick({ facts: base, mandate: m, prev: [], nowMs: now, version: '0.4.12' });
      if ((t1.heal?.orders ?? []).map(o => `${o.cause}:${o.owner}:${o.held ?? 'sent'}`).join() !== 'hand-tuis:RUN-DOCTOR:sent') return fail(`S3 stalled HAND-06 expected one hand-tuis order, got ${JSON.stringify(t1.heal?.orders)}`);
      if (!t1.heal!.orders![0]!.order.includes('HAND-06(7572 stalled)')) return fail(`S3 order does not name the stalled session: ${t1.heal!.orders![0]!.order}`);
      const t2 = ceoTick({ facts: base, mandate: m, prev: [{ ...t1, at: new Date(now - 30 * 60_000).toISOString(), heal: { ...t1.heal!, key: 'x' } }], nowMs: now, version: '0.4.12' });
      if ((t2.heal?.orders ?? []).map(o => o.held).join() !== 'cooldown') return fail(`S3 expected the reissue held by cooldown, got ${JSON.stringify(t2.heal?.orders)}`);

      ctx.recorder.event('simkit.metric', { ordersSent: sent.length, sshCores: ssh.value, sshProcs: ssh.count, handTuiCores: hand.value });
      return { ok: true };
    },
  },
];
