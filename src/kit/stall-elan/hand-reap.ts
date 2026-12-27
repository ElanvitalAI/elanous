import { renameSync, appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pn } from '../../loop-agent/policy-context.js';
import type { HandView } from '../hand-stall/index.js';
import { selfBreachLogPath } from '../elan-organ/lever-pulls.js';
import { withHandActionLease } from '../elan-resident/hand-action-lease.js';
import { harvest, verified, type Snapshot } from './hand-harvest.js';
import { triagePolicy, triageWindow } from './triage-policy.js';
const minute = 60_000;
const actor = 'RUN-DOCTOR';
const append = (file: string, row: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(row) + '\n');
};
interface Episode {
  seat: string; address: string; cells: string[]; since: number; probe?: number; request?: number;
  kind?: string; notified?: number; stopped?: boolean; healed?: boolean;
  attempted?: boolean; saved?: Snapshot[]; released?: boolean; ended?: number; reaped?: boolean; error?: string;
}
export interface ReapDoors {
  tabs?: ReadonlyMap<string, import('../../fed-state/ledger.js').Fact>;
  replaceTab?: (f: import('../../fed-state/ledger.js').Fact) => Promise<void>;
  hub: string; clock?(): number;
  paths(v: HandView): string[]; committed?(v: HandView, since: number): boolean;
  nudge(v: HandView): Promise<void>;
  release(seat: string, cell: string): void;
  spawn?(): Promise<void>;
  close(v: HandView): Promise<void>;
  post(key: string, to: string, body: string): unknown;
  mail: { seat: string; cell?: string; deadline?: number; request?: number; body?: string; at: number }[];
}
export async function reapHands(root: string, views: readonly HandView[], now: number, d: ReapDoors) {
  const home = join(root, 'loop-agents', 'run-doctor'), log = join(home, 'hand-reap.jsonl');
  const policy = triagePolicy(), limit = policy.stuck_hand_reap_minutes!;
  const window = triageWindow(now, policy), checkpoint = join(home, 'triage-window.json');
  const cycle: { kind: string; hand: string; action: string; result: string }[] = [];
  const grace = Math.min(limit, Math.max(1, pn('stuck_hand_recovery_min'))) * minute;
  const silence = Math.max(1, pn('stuck_hand_progress_min')) * minute;
  const timeout = Math.max(1, pn('hand_screen_timeout_sec')) * 1000;
  const cutoff = now - Math.max(1, pn('window_h')) * 3_600_000;
  const episodes = new Map<string, Episode>(), seen = new Map<string, number>(), managed = new Set<string>();
  const remember = (e: Episode) => episodes.set(JSON.stringify([e.seat, e.address, e.since]), e);
  if (existsSync(log)) for (const [index, line] of readFileSync(log, 'utf8').split('\n').entries()) if (line) {
    let row: Episode & { seen?: number };
    try { row = JSON.parse(line); }
    catch (error) { throw new Error(`Invalid hand-reap log at line ${index + 1}: ${String(error)}`); }
    if (typeof row.seen === 'number') seen.set(JSON.stringify([row.seat, row.address, row.cells]), row.seen);
    else remember(row);
  }
  const pendingReplacement = [...episodes.values()].filter(e => e.stopped && !e.ended && e.kind === 'session-dead');
  if (existsSync(checkpoint) && !pendingReplacement.length) {
    const previous = JSON.parse(readFileSync(checkpoint, 'utf8'));
    if (previous.window === window) return { kpi: previous.kpi as Record<string, number | null>, breach: Boolean(previous.breach),
      detail: String(previous.detail), managed: new Set<string>(previous.managed) };
  }
  for (const e of pendingReplacement.filter(e => !views.some(v => v.seat === e.seat && v.address === e.address))) {
    managed.add(e.seat);
    await withHandActionLease(root, e.seat, new Date(now), async () => {
      try {
        if (!d.spawn) throw Error('Missing spawn door');
        await d.spawn();
        e.healed = true; e.reaped = true; e.ended = d.clock?.() ?? now; delete e.error;
      } catch (err) { e.error = String(err); }
      remember(e); append(log, e);
    });
  }
  for (const v of views) {
    const { seat, address } = v;
    if (!/^HAND-[A-Z0-9-]+$/.test(seat) || v.status?.state === 'WAITING_APPROVAL' || v.approval) continue;
    const tab = d.tabs?.get(seat);
    if (tab?.state === 'quarantined' && tab.ref === address && d.replaceTab) {
      managed.add(seat);
      await withHandActionLease(root, seat, new Date(now), async () => {
        try { await d.replaceTab!(tab); }
        catch (err) { d.post('hand-tab:' + address + ':' + tab.run, 'OP', seat + ' remains quarantined: ' + String(err).slice(0, 200)); }
      });
      continue;
    }
    if (v.quarantined) continue;
    const cells = [...(v.ledger?.heldCells ?? [])].sort();
    const prior = [...episodes.values()].filter(e => e.seat === seat);
    for (const stale of prior.filter(e => !e.ended && !e.address && address && e.kind === 'lease-conflict')) {
      stale.ended = now; stale.healed = true; append(log, stale);
    }
    const old = prior.find(e => !e.ended && e.address === address);
    const progress = Math.max(v.lastOutputAtMs ?? 0, v.progress ?? 0);
    const last = Math.max(progress, ...prior.map(e => e.ended ?? 0));
    const mail = d.mail.filter(m => m.seat === seat && (!m.cell || cells.includes(m.cell)));
    const request = mail.find(m => m.request && m.at > last && !prior.some(e => e.request === m.request));
    const report = request ?? mail.find(m => m.request && old?.request === m.request && m.at > progress);
    const current = v.screen?.trim().split('\n').at(-1);
    const evidence = [v.status?.state, v.status?.reason, v.status?.detail, report?.body, current].join(' ');
    const peer = v.block?.on ?? v.hand?.owner;
    const waiting = !v.ledger?.reply && (/^HAND-/.test(peer ?? '') || /waiting[- ]peer|waiting for HAND-/i.test(evidence));
    if ((v.block || v.hand) && !waiting && old?.kind !== 'waiting-peer') continue;
    const claims = [...(v.claims ?? [])].sort((a,b) => a.priority.localeCompare(b.priority));
    const deadline = mail.some(m => m.deadline && m.deadline > last && m.deadline <= now);
    const detected = !address ? 'lease-conflict' : waiting ? 'waiting-peer'
      : claims.length > 1 || /lease.conflict|duplicate claim|single execution line/i.test(evidence) ? 'lease-conflict'
      : /rate.limit|too many requests|HTTP 429/i.test(evidence) ? 'rate-limited'
      : /path.mismatch/i.test(evidence) || /\/Users\//.test(evidence) && (v.platform === 'linux' || /linux/i.test(evidence)) ? 'path-mismatch'
      : /session.dead|No user exists for uid|OSStatus.*-26276|(?:stale|old|dead).*launchd|launchd.*(?:expired|dead|stale)/i.test(evidence) ? 'session-dead'
      : deadline || /deadline.missed|missed deadline/i.test(evidence) ? 'deadline-missed'
      : v.frozen || /frozen.pane/i.test(evidence) ? 'frozen-pane' : undefined;
    const seenKey = JSON.stringify([seat, address, cells]);
    const priorSeen = seen.get(seenKey);
    const knownSeen = priorSeen !== undefined && (!last || priorSeen > last) ? priorSeen : undefined;
    // Counted from the first sight of these cells on this hand: the age of its status says nothing about cells it took a minute ago.
    let firstSeen = knownSeen;
    if (firstSeen === undefined && !old && !detected && !progress && v.heartbeat && cells.length) {
      firstSeen = now;
      seen.set(seenKey, now);
      append(log, { seat, address, cells, seen: now });
    }
    const observed = v.block?.sinceMs ?? v.hand?.sinceMs ?? report?.at ?? v.status?.since ?? now;
    const since = waiting ? observed : Math.min(detected && !deadline ? observed : Infinity, ...mail.map(m => m.deadline && m.deadline > last ? m.deadline : Infinity),
      request?.at ?? Infinity, v.frozen ? v.status?.since ?? now : Infinity,
      progress ? progress + silence : Infinity, v.heartbeat ? (progress ? v.heartbeat + silence : (firstSeen !== undefined ? firstSeen + silence : Infinity)) : Infinity);
    if (!old && !detected && (!cells.length && !request || since > now)) continue;
    const kind = (old?.released ? old.kind : detected ?? old?.kind) ?? 'frozen-pane';
    const row = { kind, hand: seat, action: 'wait', result: 'pending' };
    cycle.push(row);
    managed.add(seat);
    const lease = await withHandActionLease(root, seat, new Date(now), async () => {
      const e: Episode = old ?? { seat, address, cells, since, request: request?.request };
      const save = () => { remember(e); append(log, e); };
      const finish = (result: string) => { e.ended = now; e.healed = true; delete e.error; row.result = result; save(); };
      const route = (to: string, text: string) => {
        const receipt = d.post(kind + ':' + seat + ':' + now, to, seat + ' ' + text);
        if (receipt === false || receipt === null) throw Error('Handoff refused');
        delete e.error; e.notified = now; row.result = 'sent';
      };
      if (old?.kind === 'waiting-peer' && !waiting && !detected && (v.ledger?.reply || v.screen || progress > e.since || !report && !peer && !e.request)) return finish('peer wait cleared');
      if (!e.released && old && !detected && e.notified && (v.screen || progress > e.since || e.kind === 'lease-conflict' && v.claims)) return finish('cleared');
      if (e.kind !== kind) { delete e.notified; delete e.error; }
      if (request) e.request = request.request;
      e.kind = kind;
      if (!e.released && !['session-dead', 'deadline-missed', 'frozen-pane'].includes(kind)) {
        try {
          if (kind === 'lease-conflict') {
            if (e.notified && now - e.notified < policy.backoff_min! * minute) return;
            row.action = 'release-lower-priority';
            const lower = claims.at(-1);
            if (!lower || !claims[0]?.priority || claims.filter(c => c.priority === lower.priority).length !== 1) {
              row.action = 'handoff'; route('DSP', 'Resolve conflicting claims without a unique priority order.');
            } else {
              d.release(seat, lower.cell);
              return finish('released ' + lower.cell);
            }
          } else if (kind === 'waiting-peer') {
            if (!e.notified && now - (v.block?.sinceMs ?? v.hand?.sinceMs ?? e.since) > policy.peer_min! * minute) {
              row.action = 'handoff'; route('DSP', 'Reassign after peer wait ' + cells.join(', '));
            }
          } else if (!e.notified || now - e.notified >= policy.backoff_min! * minute) {
            row.action = kind === 'rate-limited' ? 'backoff-reroute' : 'repair-path';
            route('GUARDIAN', kind === 'rate-limited' ? 'Back off and switch to an available subscription route.' : 'Rebuild the workspace path from the Linux host home.');
          }
        } catch (err) { e.error = String(err); row.result = e.error; }
        save(); return;
      }
      const result = (outcome: string) => ({ ok: true, outcome, result: { outcome }, evidence: { seat } });
      const effect = (fn: () => unknown, ok = 'ok', fail = 'fail') => async () => {
        try { await fn(); return result(ok); }
        catch (err) { e.error = String(err); return result(fail); }
      };
      const { runGraph } = await import('../../graph-runner/runner.js');
      const run = await runGraph(join(import.meta.dir, '../../../graphs/loop-agents/run-doctor/hand-reap.yaml'), {
        quiet: true, input: { seat, address, cells }, deps: { root, inProcessHandlers: {
          detect() {
            if (e.released) { row.action = 'resume-close'; return result('resume'); }
            if (kind === 'session-dead' && detected && !e.probe && !/working/i.test(v.activity ?? v.status?.state ?? '')) { row.action = 'harvest-stop-spawn'; return result('reap'); }
            if (!e.probe) { row.action = 'recover'; return result('probe'); }
            // A live heartbeat is not work progress; it must not reset the recovery deadline.
            if (progress > e.probe || d.committed?.(v, e.probe) || JSON.stringify(cells) !== JSON.stringify(e.cells)) {
              finish('recovered'); return result('wait');
            }
            if (now < Math.min(e.probe + grace, e.since + limit * minute)) return result('wait');
            row.action = 'harvest-reassign'; return result('reap');
          },
          nudge: effect(async () => { await d.nudge(v); e.probe = now; delete e.error; save(); row.result = 'sent'; }),
          preserve: effect(() => {
            delete e.saved;
            e.attempted = true; save();
            e.saved = harvest(d.hub, d.paths(v), 'OP/harvest/' + seat + '/' + (cells[0] ?? 'unassigned'), timeout);
          }, 'saved', 'refused'),
          verify: effect(() => {
            if (!e.saved || !verified(d.hub, e.saved, timeout)) { delete e.saved; throw Error('Harvest readback failed'); }
            save();
          }),
          release: effect(() => {
            if (!e.saved?.length) throw Error('Missing harvest');
            for (const cell of cells) d.release(seat, cell);
            e.released = true; save();
          }),
          close: effect(async () => {
            if (!e.released || !e.saved?.length || cells.some(c => !e.cells.includes(c))) throw Error('Unsafe close');
            if (e.ended || !verified(d.hub, e.saved, timeout)) throw Error('Work changed before close');
            if (e.cells.length && !e.notified) {
              const receipt = d.post('reassign:' + seat + e.since, 'DSP', 'Reassign ' + e.cells.join(', ') + ' from ' + seat);
              if (receipt === false || receipt === null) throw Error('Reassignment refused');
              e.notified = now; save();
            }
            if (!e.stopped) { await d.close(v); e.stopped = true; save(); }
            if (e.kind === 'session-dead') {
              if (!d.spawn) throw Error('Missing spawn door');
              await d.spawn();
            }
            e.healed = true; row.result = 'reaped';
            e.ended = d.clock?.() ?? now; e.reaped = true; delete e.error; save();
          }),
          autopsy: effect(save),
        } },
      });
      if (run.status !== 'done' && !e.error) { e.error = run.nodes.at(-1)?.error ?? run.status; save(); }
      if (e.error) row.result = e.error;
    });
    if (!lease.acquired) row.result = lease.reason;
  }
  const rows = [...episodes.values()].filter(e => !e.ended || e.ended >= cutoff);
  const durations = rows.filter(e => e.reaped).map(e => (e.ended! - e.since) / minute).sort((a,b) => a-b);
  const attempts = rows.filter(e => e.attempted);
  // Count settled episodes, failed actions and overdue waits. Sending a request alone is not a heal.
  // An empty outcome window is unmeasured, not a successful recovery.
  const outcomes = rows.filter(e => e.healed || e.reaped || e.error || !e.ended && now - e.since > limit * minute);
  const kpi = {
    heal_success_ratio: outcomes.length ? outcomes.filter(e => e.healed || e.reaped).length / outcomes.length : null,
    stuck_hand_reap_minutes: durations[Math.ceil(durations.length * 0.9) - 1] ?? 0,
    stuck_hands_open: new Set(rows.filter(e => !e.ended).map(e => e.seat)).size,
    harvested_commit_ratio: attempts.length ? attempts.filter(e => e.saved?.length).length / attempts.length : 1,
  };
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'hand-reap-kpi.json'), JSON.stringify(kpi));
  const kpis = [kpi.heal_success_ratio !== null && kpi.heal_success_ratio < policy.heal_success_ratio_min! && 'heal_success_ratio',
    kpi.stuck_hand_reap_minutes > limit && 'stuck_hand_reap_minutes',
    kpi.stuck_hands_open > policy.stuck_hands_open_max! && 'stuck_hands_open',
    kpi.harvested_commit_ratio < Math.min(1, Math.max(0, pn('harvested_commit_ratio_min'))) && 'harvested_commit_ratio'].filter(Boolean);
  const breach = kpis.length > 0;
  const detail = JSON.stringify(kpi) + ' ' + rows.filter(e => !e.ended).map(e => [e.seat, e.kind, e.error ?? 'pending'].join(' ')).join(', ');
  if (breach) {
    const ref = d.post('hand-reap-breach:' + window, 'OP', detail);
    for (const name of kpis) append(selfBreachLogPath(root, actor), { actor, at: new Date(now).toISOString(), kpi: name, lever: 'stuck-hand-reap', result: 'escalated', ref, why: detail });
  }
  append(join(home, 'hand-triage.jsonl'), { at: new Date(now).toISOString(), scanned: views.length, cycle, kpi });
  const temp = checkpoint + '.' + process.pid;
  writeFileSync(temp, JSON.stringify({ window, managed: [...managed], kpi, breach, detail }));
  renameSync(temp, checkpoint);
  return { managed, kpi, breach, detail };
}
