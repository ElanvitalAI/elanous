import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, ticksPath } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50404', title: 'Carried orders and concurrent KPI orders survive the next tick',
  async run(ctx) {
    const m = loadMandate();
    const now = Date.parse('2026-12-23T12:00:00Z');
    const order = { owner: 'TC', cause: 'fixture-refusal', argv: ['msg', 'post', '--from', 'OP', '--to', 'TC', '--kind', 'request', '--body', 'Please handle this order'], at: new Date(now).toISOString() };
    const failures: string[] = [];
    const check = (part: string, ok: boolean, expected: string, observed: unknown) => { if (!ok) failures.push(`${part}: expected ${expected}, observed ${JSON.stringify(observed)}`); };
    for (const [name, rc] of [['refusal', 7], ['success', 0], ['timeout', 124], ['no-act-door', 2]] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, `${name}-`));
      const path = ticksPath(root, m); mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ at: order.at, accountable: 'OP', deviations: [], unsent: [order] }) + '\n');
      const calls: string[][] = [];
      const row = await runCeoTick({ root, nowMs: now + 60_000, version: '0.4.27', mandate: m,
        door: argv => { calls.push([...argv]); return { rc, out: name === 'no-act-door' ? 'msg: no-act-door: TC has none' : rc ? 'delivery refused' : 'posted #7' }; },
        ports: { fedKpi: () => null, loadPerCpu: () => 0 } });
      const saved = JSON.parse(readFileSync(path, 'utf8').trim().split('\n').at(-1)!);
      const kept = row.unsent?.some(x => JSON.stringify(x) === JSON.stringify(order)) ?? false;
      const stored = saved.unsent?.some((x: unknown) => JSON.stringify(x) === JSON.stringify(order)) ?? false;
      const expectedKept = name === 'refusal' || name === 'timeout';
      const statusOk = name === 'timeout' ? !row.resent?.some(x => x.cause === order.cause) : name === 'no-act-door'
        ? row.pendingOrders?.some(x => x.owner === order.owner && x.cause === order.cause && x.reason === 'no-act-door') === true && row.resent?.some(x => x.rc === 0) === true
        : row.resent?.some(x => x.rc === rc) === true;
      if (name === 'refusal') check('main-send-failed-pending', row.pendingOrders?.some(x => x.cause === order.cause && x.reason === 'send-failed' && x.rc === rc) === true && saved.pendingOrders?.some((x: { cause: string; reason: string; rc: number }) => x.cause === order.cause && x.reason === 'send-failed' && x.rc === rc) === true, 'failed resend recorded for decision in tick and ledger', { pending: row.pendingOrders, saved: saved.pendingOrders });
      check(`resend-${name}`, calls[0]?.join(' ') === order.argv.join(' ') && kept === expectedKept && stored === expectedKept && statusOk,
        name === 'no-act-door' ? 'original attempted and recorded pending' : expectedKept ? 'original attempted and retained in tick and ledger' : 'successful original attempted and cleared', { firstCall: calls[0], kept, stored, resent: row.resent, pending: row.pendingOrders });
    }
    const root = mkdtempSync(join(ctx.universeRoot, 'kpis-'));
    const touch = (file: string, at: number) => { const p = join(root, file); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, '{}'); utimesSync(p, at / 1000, at / 1000); };
    const prepare = (at: number) => {
      for (const f of m.inputs.guardian_diagnosis?.files ?? []) touch(f, at);
      for (const [address, f] of Object.entries(m.inputs.elan_reports?.elans ?? {})) touch(join('loop-agents', f), address === 'TRAIN-MANAGER' ? at - 60 * 60_000 : at);
    };
    const sent: string[][] = []; let revives = 0; let greens = 2; let lands = 0;
    const door = (argv: readonly string[]) => { sent.push([...argv]); return { rc: 0, out: `posted #${sent.length + 100}` }; };
    const tick = async (at: number) => { prepare(at); return runCeoTick({ root, nowMs: at, version: '0.4.27', mandate: m, door,
      detach: async () => { revives++; return { rc: 0, out: 'started', pid: 12345 }; },
      ports: { fedKpi: () => ({ landedPerHour: lands, aux: { greens } }), loadPerCpu: () => 0 }, mapAudit: {},
      revivalProbe: () => ({ timeoutSec: 3600, cadenceMin: 15, alive: true }) }); };
    const ledger = () => readFileSync(ticksPath(root, m), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const first = await tick(now); const firstPosts = sent.slice(); const firstSaved = ledger()[0];
    const keys = ['greens_per_hour', 'lands_per_hour'];
    for (const key of keys) {
      const owner = m.stage_owners[key === 'greens_per_hour' ? 'judge' : 'land'] ?? 'COS';
      const saved = (firstSaved.also ?? []).filter((h: { key: string }) => h.key === `kpi-below-target:${key}`);
      const posts = firstPosts.filter(a => a[0] === 'msg' && a[1] === 'post' && a[a.indexOf('--to') + 1] === owner && (a[a.indexOf('--body') + 1] ?? '').includes(key) && (a[a.indexOf('--body') + 1] ?? '').includes(`기한 ${m.order_due_min}분`));
      const valid = saved.length === 1 && saved[0].owner === owner && saved[0].argv?.some((s: string) => s.includes(`기한 ${m.order_due_min}분`));
      check(`C1-${key}`, valid, `one row with owner ${owner} and deadline ${m.order_due_min} minutes`, saved);
      check(`U1-${key}`, valid && posts.length === 1 && first.heal?.key === 'elans-down:TRAIN-MANAGER' && firstSaved.heal?.key === first.heal?.key && revives === 1,
        'one revival and one delivered KPI order with both in the real ledger', { saved, posts, heal: firstSaved.heal?.key, revives });
    }
    sent.length = 0;
    const interval = Math.max(1, Math.floor((m.hq_overload.reissue?.cooldown_min ?? 30) / 3));
    await tick(now + interval * 60_000); const secondSaved = ledger()[1];
    for (const key of keys) {
      const saved = (secondSaved.also ?? []).find((h: { key: string }) => h.key === `kpi-below-target:${key}`);
      const posts = sent.filter(a => (a[a.indexOf('--body') + 1] ?? '').includes(key));
      check(`E1-${key}`, saved?.held === 'cooldown' && posts.length === 0, 'zero repeated messages and a cooldown row', { held: saved?.held, posts });
    }
    sent.length = 0; greens = 3; lands = 1;
    await tick(now + interval * 2 * 60_000); const thirdSaved = ledger()[2];
    for (const key of keys) {
      const updates = sent.filter(a => a.includes('--reply-to') && (a[a.indexOf('--body') + 1] ?? '').includes(key));
      const original = (firstSaved.also ?? []).find((h: { key: string }) => h.key === `kpi-below-target:${key}`);
      check(`changed-value-${key}`, updates.length === 1 && updates[0]?.[updates[0].indexOf('--reply-to') + 1] === String(original?.msgId),
        'exactly one changed-value update on the original thread', { updates, original, also: thirdSaved.also });
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
