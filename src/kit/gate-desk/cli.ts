// `eln job` — GATE-DESK's first-class door (내부 문서 `GATE-INTAKE` §7): submit · status · collect · cancel for any
// requester, dispatch (the gate-desk trigger graph's node) and run (the detached runner the desk launches).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { Job } from './index.js';
import { fileListLateLine } from './landed-files.js';
import { deskRoot } from './paths.js';
import { formatReclaimLosses, kstDay, readReclaimLosses } from './reclaim-loss.js';

const openDeskStore = async (stateRoot: string) => (await import('./index.js')).fileDeskStore(deskRoot(stateRoot));
const line = (j: Job): string => `${j.key} · ${j.kind} · ${j.status}${j.host ? ` @${j.host}` : ''} · try ${j.attempt} · by ${j.by}${j.result ? ` · rc ${j.result.rc ?? '-'}${j.result.why ? ` (${j.result.why})` : ''}` : ''}${j.kind === 'cheap-check' && j.result?.outTail?.includes('Changed executable lines tested:') ? ` · ${j.result.outTail.split('\n').find(s => s.startsWith('Changed executable lines tested:'))}` : ''}${j.result?.receiptPath ? ` · ${j.result.receiptPath}` : ''}`;
/** What the last desk pass said about late file lists, as the closing line of the whole list. */
const lastLate = (): string => {
  try {
    const late = fileListLateLine((JSON.parse(readFileSync(join(deskRoot(effectiveInstanceRoot()), 'last-dispatch.json'), 'utf8')) as { fileListLate?: { count: number; oldestMin: number; why: string } }).fileListLate);
    return late && `\n${late.slice(3)}`;
  } catch (error) { debug.log('gate-desk', 'the last pass could not be read', { error: String(error) }); return ''; }
};
const params = (pairs: readonly string[]): Record<string, string> => Object.fromEntries(pairs.map((p) => {
  const i = p.indexOf('=');
  if (i <= 0) throw new Error(`--param ${p}: expected name=value`);
  return [p.slice(0, i), p.slice(i + 1)];
}));
const out = (json: boolean | undefined, value: unknown, text: () => string) => { process.stdout.write(`${json ? JSON.stringify(value) : text()}\n`); };

export function registerJobCommands(program: Command): void {
  const job = program.command('job').description('GATE-DESK (게이트 접수처) — submit a gate job and collect its receipt later: submit · status · collect · cancel (kinds: graphs/policies/job-kinds.yaml)');
  job.command('submit').description('Submit a job (idempotent by launchKey — the same request returns the same job) · returns at once')
    .requiredOption('--kind <kind>').requiredOption('--by <address>').option('--param <name=value>', 'job parameter (repeat)', (v: string, acc: string[]) => [...acc, v], [] as string[]).option('--json')
    .action(async (o: { kind: string; by: string; param: string[]; json?: boolean }) => {
      const input = params(o.param);
      // Version-scoped sim jobs can become checklist evidence. Only the butler submits them after resolving the landing and cell.
      if (o.kind === 'sim-scene' && Object.hasOwn(input, 'version')) throw new Error('version-scoped sim-scene jobs are submitted by the judge-butler');
      const { liveDeskStore, liveSubmitAsk, loadJobKinds } = await import('./live.js');
      const store = liveDeskStore(effectiveInstanceRoot());
      const kinds = loadJobKinds();
      // PREGATE-REREQUEST-INTENT-TOKEN (C3): read the same-head receipt before asking — a tokenless re-ask of a head that has a GREEN
      // readable here is answered by it (nothing queued). A re-ask that wants a new run says why: --param regate=<reason> · infra_retry=<n>.
      // PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU: the ask time is now (a token ask runs over a GREEN written before it) · the answer is
      // written as this requester's done job (rc 0 · the receipt) — never a cancelled / failed job reported as answered.
      const nowMs = Date.now();
      // PREGATE-STALE-HEAD-AUTOCANCEL: the door also cancels this PR's old-head jobs now (the desk pass does the rest)
      const { answered: known, submitted } = liveSubmitAsk(store, kinds, effectiveInstanceRoot(), { kind: o.kind, by: o.by, params: input }, nowMs);
      if (known) {
        out(o.json, { ...known.job, answered: true, answeredBy: known.receipt, why: known.why, reused: true, requeued: false }, () => `answered ${line(known.job)} · ${known.why} · ${known.receipt}`);
        return;
      }
      const r = submitted!;
      out(o.json, { ...r.job, reused: r.reused, requeued: r.requeued }, () => `${r.reused ? 'reused' : r.requeued ? 'requeued' : 'queued'} ${line(r.job)}`);
    });
  job.command('status [key]').description('One job, or every job (filter --by)').option('--by <address>').option('--json')
    .action(async (key: string | undefined, o: { by?: string; json?: boolean }) => {
      const store = await openDeskStore(effectiveInstanceRoot());
      const rows = key ? [store.read(key)].filter((j): j is Job => !!j) : store.list().filter((j) => !o.by || j.by === o.by);
      out(o.json, rows, () => `${rows.length ? rows.map(line).join('\n') : 'no jobs'}${key ? '' : lastLate()}`);
    });
  job.command('wait <keys...>').description('Wait for all named jobs to reach terminal states').option('--timeout <seconds>', 'maximum wait in seconds', '3600').option('--json')
    .action(async (keys: string[], o: { timeout: string; json?: boolean }) => {
      try {
        if (!/^\d+(?:\.\d+)?$/.test(o.timeout)) throw new Error('invalid timeout in seconds');
        const { waitForJobs } = await import('../../cli/job-wait.js');
        const rows = await waitForJobs(deskRoot(effectiveInstanceRoot()), keys, Number(o.timeout) * 1000);
        if (!rows) { process.stderr.write('job wait: timeout\n'); process.exitCode = 75; return; }
        out(o.json, rows, () => rows.map(line).join('\n'));
        if (rows.some(row => row.status !== 'done' || row.result?.rc !== 0)) process.exitCode = 1;
      } catch (error) {
        const reason = (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ');
        process.stderr.write(`job wait: ${reason}\n`);
        process.exitCode = 1;
      }
    });
  job.command('collect').description('Terminal jobs of this requester not collected yet (marks them · a second collector gets none)').requiredOption('--by <address>').option('--json')
    .action(async (o: { by: string; json?: boolean }) => {
      const { collect, fileDeskStore } = await import('./index.js');
      const rows = collect(fileDeskStore(deskRoot(effectiveInstanceRoot())), o.by);
      out(o.json, rows, () => rows.length ? rows.map(line).join('\n') : 'nothing to collect');
    });
  job.command('cancel <key>').option('--by <address>', 'Cancellation actor').option('--why <reason>', 'Cancellation reason').option('--json')
    .action(async (key: string, o: { by?: string; why?: string; json?: boolean }) => {
      const [{ inferSeatFromCwdOrEnv }, { cancelDeskJob }, { loadRunnerGrace }] = await Promise.all([
        import('../../instance/work-root.js'),
        import('./runner.js'),
        import('./live.js'),
      ]);
      const by = o.by?.trim() || inferSeatFromCwdOrEnv(process.cwd(), process.env) || 'unknown';
      if (!/^[A-Za-z0-9._-]+$/u.test(by)) throw new Error('job cancel: invalid actor address');
      const j = await cancelDeskJob(await openDeskStore(effectiveInstanceRoot()), key,
        { by, ...(o.why ? { why: o.why } : {}) }, (loadRunnerGrace() + 1) * 1000);
      out(o.json, j, () => (j ? line(j) : `no job ${key}`));
    });
  job.command('dispatch').description('One desk pass: reap lost runs · launch queued jobs inside the guardian room (detached) · gc — never waits on a run').option('--json')
    .action(async (o: { json?: boolean }) => {
      const { liveDispatch } = await import('./live.js');
      const r = liveDispatch(effectiveInstanceRoot());
      out(o.json, { outcome: 'ok', ...r }, () => `launched ${r.launched.length} · reaped ${r.reaped.length} · running ${r.running} · queued ${Object.entries(r.queued).map(([k, v]) => `${k} ${v.count} (oldest ${v.oldestMin}m)`).join(' · ') || '0'} · room ${Object.entries(r.room).map(([k, v]) => `${k} ${v}`).join(' · ') || '-'}${fileListLateLine(r.fileListLate)}${r.waiting?.length ? `\n${r.waiting.map(w => `${w.key} · ${w.why}`).join('\n')}` : ''}`);
    });
  // GATE-DESK 2b: the scale contract in one screen — the desk's last demand per lane ⊕ the newest capacity ledger rows
  job.command('capacity').description('Scale contract (GATE-INTAKE §6): demand per lane (last desk tick) ⊕ the newest request · response · supply (being made · ready by when) · room · cooldown rows')
    .option('--rows <n>', 'ledger rows to show', '12').option('--json')
    .action(async (o: { rows: string; json?: boolean }) => {
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { supplyLine } = await import('../capacity-door/spot-supply.js');
      const { capacityLedgerPath, deskCapacityLine, deskRoot, readCapRows, readTickProgress, tickProgressNote } = await import('./live.js');
      const root = effectiveInstanceRoot();
      const last = (() => { try { return JSON.parse(readFileSync(join(deskRoot(root), 'last-scale.json'), 'utf8')) as Parameters<typeof deskCapacityLine>[0]; } catch { return null; } })();
      const rows = readCapRows(capacityLedgerPath(root)).slice(-Math.max(1, Number(o.rows) || 12));
      const nowMs = Date.now();
      const ageMin = last && Number.isFinite(Date.parse(last.at)) ? Math.round((nowMs - Date.parse(last.at)) / 60_000) : null; // not-policy: ms → min
      const progress = readTickProgress(root); // r1: a tick in a step now, or one that never finished (killed · threw)
      const progressNote = tickProgressNote(progress, nowMs);
      out(o.json, { last, ageMin, progress, progressNote: progressNote || null, rows }, () => [
        deskCapacityLine(last, nowMs, progressNote),
        ...rows.map((r) => `${r.at.slice(0, 16)} ${r.type} ${r.type === 'request' ? `${r.kind} ${r.lane} ${r.slots}` : r.type === 'response' ? `${r.requestId} ${r.decision} ${r.grantedSlots} ${r.hosts.join(',') || '-'}` : r.type === 'cooldown' ? `${r.host} → ${r.until}` : ''} · ${r.type === 'supply' ? supplyLine(r, new Date(nowMs)) : r.why}`)].join('\n'));
    });
  job.command('losses [day]').description('Spot-reclaimed job losses for one KST day (YYYY-MM-DD, default today)').option('--json')
    .action((day: string | undefined, o: { json?: boolean }) => {
      const summary = readReclaimLosses({ root: deskRoot(effectiveInstanceRoot()) }, day ?? kstDay());
      out(o.json, summary, () => formatReclaimLosses(summary));
    });
  job.command('run <key>').description('(desk-launched runner) run one running job once on its host and finish it').option('--attempt <number>', 'attempt assigned by dispatch').option('--json')
    .action(async (key: string, o: { json?: boolean; attempt?: string }) => {
      const { parseJobRunAttempt, runJobOnce } = await import('./live.js');
      const attempt = parseJobRunAttempt(o.attempt);
      const root = effectiveInstanceRoot();
      const { fileDeskStore, TERMINAL } = await import('./index.js');
      const kind = fileDeskStore(deskRoot(root)).read(key)?.kind;
      const j = kind === 'review-repair'
        ? await (await import('./review-repair.js')).runReviewRepair(root, key, attempt)
        : kind === 'receipt-probe' ? await (await import('../host-readiness/receipt-roundtrip.js')).runProbe(root, key, attempt)
        : runJobOnce(root, key, Date.now, { expectedAttempt: attempt });
      out(o.json, j, () => (j ? line(j) : `no job ${key}`));
      if (j && TERMINAL.has(j.status) && j.status !== 'done') process.exitCode = 1;
    });
}
