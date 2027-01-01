import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { ratchetNames } from '../../land-graph/train/ratchet-baseline.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';
import { boardVersion } from '../../release-loop/board-version.js';
import { wideCheckPath, wideCheckRecords, type WideCheckDue } from './cheap-check.js';
import { launchKey, submit, type DeskStore, type Job, type JobKinds } from './index.js';

export type PrInMainResult = { ok: true; landed: boolean } | { ok: false; error: string };

export interface WideCheckPorts {
  isPrInMain(pr: number, head: string, checkedMain: string): PrInMainResult;
  commentPr(pr: number, body: string): boolean | Promise<boolean>;
  openBoardCell(input: {
    id: string;
    pr: number;
    head: string;
    failingFiles: readonly string[];
    checkedMain: string;
  }): { ok: true; id: string } | { ok: false; error: string };
}

export interface WideCheckConsumeResult {
  ok: boolean;
  error?: string;
  skipped?: 'unmeasured';
  closed: Array<{ pr: number; head: string; status: 'verified' | 'red'; failingFiles?: string[]; boardCellId?: string }>;
  boardOpened: string[];
  wideJobs: Array<{ pr: number; head: string; key: string }>;
  errors: string[];
}

export function extractFailingFiles(run: { out: string; failingFiles?: readonly string[] }): string[] {
  const files = new Set<string>();
  for (const f of run.failingFiles ?? []) if (f) files.add(f);
  for (const name of ratchetNames(run.out)) {
    const file = name.split(' > ')[0]?.trim();
    if (file) files.add(file);
  }
  for (const m of run.out.matchAll(/(?:^|\s)([^\s:'"`]+\.(?:test|spec)\.[cm]?[jt]sx?)(?::|\s|>|$)/gm)) {
    if (m[1]) files.add(m[1]);
  }
  return [...files].sort();
}

export function isPrLandedInMain(repo: string, pr: number, head: string, checkedMain: string, stateRoot?: string): PrInMainResult {
  if (!/^[a-f0-9]{40}$/i.test(checkedMain)) return { ok: false, error: `could not read git commit: invalid main SHA ${checkedMain}` };
  try {
    const log = execFileSync('git', ['-C', repo, 'log', '-n', '400', '--format=%H%x09%s', checkedMain], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const suffix = `(#${pr})`;
    for (const line of log.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const subject = line.slice(tab + 1).trim();
      if (subject.endsWith(suffix)) return { ok: true, landed: true };
    }
    if (/^[a-f0-9]{40}$/i.test(head)) {
      try {
        execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', head, checkedMain], {
          encoding: 'utf8',
          timeout: 10_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { ok: true, landed: true };
      } catch { /* not a direct ancestor; check ledger mergeSha below */ }
    }
    if (stateRoot) {
      const ledgerFile = join(stateRoot, 'land-graph', 'ledger.jsonl');
      if (existsSync(ledgerFile)) {
        const lines = readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const row = JSON.parse(lines[i]!) as { pr?: number; mergeSha?: string; event?: string };
            if (row.pr === pr && typeof row.mergeSha === 'string' && /^[a-f0-9]{40}$/i.test(row.mergeSha)) {
              try {
                execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', row.mergeSha, checkedMain], {
                  encoding: 'utf8',
                  timeout: 10_000,
                  stdio: ['ignore', 'pipe', 'pipe'],
                });
                return { ok: true, landed: true };
              } catch { break; }
            }
          } catch { /* torn line */ }
        }
      }
    }
    return { ok: true, landed: false };
  } catch (e) {
    return { ok: false, error: `could not read git log for ${checkedMain}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function liveWideCheckPorts(stateRoot: string, repo: string): WideCheckPorts {
  return {
    isPrInMain: (pr, head, checkedMain) => isPrLandedInMain(repo, pr, head, checkedMain, stateRoot),
    commentPr: (pr, body) => {
      const res = runGhCliWithResult(['pr', 'comment', String(pr), '--body', body], { cwd: repo, timeoutMs: 15_000 });
      return res.ok;
    },
    openBoardCell: ({ id, pr, head, failingFiles, checkedMain }) => {
      try {
        const version = boardVersion();
        const board = listChecklist(version);
        if (board.items.some(i => i.id === id)) return { ok: true, id };
        const proof = { kind: 'sim', ref: `supervisors/CUT-TESTS-RUN-AFTER-LANDING`, status: 'new' } as const;
        addItem(version, {
          id,
          owner: 'OP',
          priority: 'P1',
          dispatchKind: 'code',
          title: `Omitted post-landing test failure for PR #${pr}`,
          source: `PR #${pr}`,
          origin: { by: 'generator', generator: 'wide-check', purpose: 'work' },
          doneCriterion: `These test files pass on main again: ${failingFiles.join(', ')}`,
          body: `PR #${pr} (${head.slice(0, 12)}) omitted tests failed on main ${checkedMain.slice(0, 12)}: ${failingFiles.join(', ')}`,
          contract: {
            contract: 'goal-contract@1',
            sim: { device: 'supervisors', status: 'exists' },
            core: [{ id: 'C1', claim: `Fix omitted test failure on PR #${pr}: ${failingFiles.join(', ')}`, security4: 'unknown', proof }],
            edges: [{ id: 'E1', case: 'Omitted test failure is reproduced on main', expect: 'pinned', proof }],
            universe: [{ id: 'U1', universe: 'test', event: `Replay omitted failure for PR #${pr}`, proof }],
          },
        });
        return { ok: true, id };
      } catch (e) {
        return { ok: false, error: `could not read or update board for PR #${pr}: ${e instanceof Error ? e.message : String(e)}` };
      }
    },
  };
}

function appendWideCheckRow(stateRoot: string, row: WideCheckDue): void {
  const path = wideCheckPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}

function isOpen(row: WideCheckDue): boolean {
  return !row.status || row.status === 'due';
}

export function scheduleOverdueWideChecks(
  stateRoot: string,
  store: DeskStore,
  kinds: JobKinds,
  now: number,
): { ok: boolean; error?: string; submitted: Array<{ pr: number; head: string; key: string }> } {
  const wideKind = kinds.kinds.get('wide-check');
  if (!wideKind || !wideKind.overdueMin) return { ok: false, error: 'could not read wide-check job kind', submitted: [] };
  const overdueMs = wideKind.overdueMin * 60_000;
  const submitted: Array<{ pr: number; head: string; key: string }> = [];
  let ledgerError: string | undefined;

  store.withLock('wide-check-due', () => {
    const ledger = wideCheckRecords(stateRoot);
    if (!ledger.ok) { ledgerError = ledger.error; return; }
    for (const row of ledger.rows) {
      if (!isOpen(row)) continue;
      const atMs = Date.parse(row.at);
      if (!Number.isFinite(atMs) || now - atMs < overdueMs) continue;
      const params: Record<string, string> = {
        pr: String(row.pr),
        head: row.head,
        main: row.main,
      };
      const omitted = [...new Set([...(row.omitted ?? []), ...(row.late ?? [])])];
      if (omitted.length) params.only = ['wide', ...omitted].join(' ');
      const expectedKey = launchKey(wideKind, { pr: params.pr!, head: params.head! });
      if (row.wideJobKey === expectedKey || store.read(expectedKey)) {
        if (!row.wideJobKey) appendWideCheckRow(stateRoot, { ...row, wideJobKey: expectedKey });
        continue;
      }
      const { job } = submit(store, kinds, { kind: 'wide-check', by: 'wide-check-consumer', params }, now);
      appendWideCheckRow(stateRoot, { ...row, wideJobKey: job.key });
      submitted.push({ pr: row.pr, head: row.head, key: job.key });
    }
  });

  if (ledgerError) return { ok: false, error: ledgerError, submitted };
  return { ok: true, submitted };
}

export async function consumeWideCheckAfterMain(opts: {
  stateRoot: string;
  store: DeskStore;
  kinds: JobKinds;
  checkedMain: string;
  run: { rc: number; out: string; failingFiles?: readonly string[] };
  now: number;
  ports: WideCheckPorts;
  signal?: AbortSignal;
}): Promise<WideCheckConsumeResult> {
  const { stateRoot, store, kinds, checkedMain, run, now, ports, signal } = opts;
  const result: WideCheckConsumeResult = { ok: true, closed: [], boardOpened: [], wideJobs: [], errors: [] };

  const initial = wideCheckRecords(stateRoot);
  if (!initial.ok) return { ...result, ok: false, error: initial.error };
  const openRows = initial.rows.filter(isOpen);
  if (!openRows.length) return result;

  if ((run.rc !== 0 && run.rc !== 1) || run.out.includes('RATCHET_INCOMPLETE')) {
    return { ...result, skipped: 'unmeasured' };
  }

  const failingFiles = run.rc === 1 ? extractFailingFiles(run) : [];
  const isoNow = new Date(now).toISOString();

  for (const row of openRows) {
    if (signal?.aborted) break;
    // yield to the event loop so main-status timers run between rows
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (signal?.aborted) break;
    const inMain = ports.isPrInMain(row.pr, row.head, checkedMain);
    if (!inMain.ok) {
      result.errors.push(inMain.error);
      continue;
    }
    if (!inMain.landed) continue;

    if (run.rc === 0) {
      let commented = false;
      try {
        commented = await ports.commentPr(
          row.pr,
          `Post-landing wide check verified on main ${checkedMain.slice(0, 12)} (GREEN; ${row.tests}/${row.of} pre-land tests, omitted tests covered).`,
        );
      } catch { commented = false; }

      let wrote = false;
      store.withLock('wide-check-due', () => {
        const cur = wideCheckRecords(stateRoot);
        if (!cur.ok) { result.errors.push(cur.error); return; }
        const latest = cur.rows.find(r => r.pr === row.pr && r.head === row.head);
        if (!latest || !isOpen(latest)) return;
        appendWideCheckRow(stateRoot, {
          ...latest,
          status: 'verified',
          closedAt: isoNow,
          checkedMain,
          prCommented: commented,
        });
        wrote = true;
      });
      if (wrote) result.closed.push({ pr: row.pr, head: row.head, status: 'verified' });
      continue;
    }

    const omittedSet = new Set([...(row.omitted ?? []), ...(row.late ?? [])]);
    const omittedFailingFiles = omittedSet.size > 0
      ? failingFiles.filter(f => omittedSet.has(f))
      : row.tests < row.of ? failingFiles : [];

    let commented = false;
    try {
      commented = await ports.commentPr(
        row.pr,
        `Post-landing wide check RED on main ${checkedMain.slice(0, 12)}: failing files: ${failingFiles.join(', ') || 'unknown'}.`,
      );
    } catch { commented = false; }

    let boardCellId: string | undefined;
    if (omittedFailingFiles.length > 0) {
      const cellId = `WIDE-CHECK-RED-${row.pr}`;
      const opened = ports.openBoardCell({
        id: cellId,
        pr: row.pr,
        head: row.head,
        failingFiles: omittedFailingFiles,
        checkedMain,
      });
      if (opened.ok) {
        boardCellId = opened.id;
        result.boardOpened.push(opened.id);
      } else {
        result.errors.push(opened.error);
      }
    }

    let wrote = false;
    store.withLock('wide-check-due', () => {
      const cur = wideCheckRecords(stateRoot);
      if (!cur.ok) { result.errors.push(cur.error); return; }
      const latest = cur.rows.find(r => r.pr === row.pr && r.head === row.head);
      if (!latest || !isOpen(latest)) return;
      appendWideCheckRow(stateRoot, {
        ...latest,
        status: 'red',
        closedAt: isoNow,
        checkedMain,
        failingFiles,
        omittedFailingFiles,
        ...(boardCellId ? { boardCellId } : {}),
        prCommented: commented,
      });
      wrote = true;
    });
    if (wrote) result.closed.push({ pr: row.pr, head: row.head, status: 'red', failingFiles, ...(boardCellId ? { boardCellId } : {}) });
  }

  if (signal?.aborted) {
    if (result.errors.length) result.ok = false;
    return result;
  }
  const overdue = scheduleOverdueWideChecks(stateRoot, store, kinds, now);
  if (!overdue.ok && overdue.error) result.errors.push(overdue.error);
  result.wideJobs.push(...overdue.submitted);
  if (result.errors.length) result.ok = false;
  return result;
}

export async function consumeWideCheckJobResult(opts: {
  stateRoot: string;
  store: DeskStore;
  job: Pick<Job, 'kind' | 'status' | 'params' | 'result'>;
  receipt: Record<string, unknown> | undefined;
  now: number;
  ports: WideCheckPorts;
}): Promise<void> {
  const { stateRoot, store, job, receipt, now, ports } = opts;
  if (job.kind !== 'wide-check' || job.status !== 'done') return;
  const pr = Number(job.params.pr), head = job.params.head, main = job.params.main ?? '';
  if (!Number.isFinite(pr) || !head) return;
  const rc = job.result?.rc;
  if (rc !== 0 && rc !== 1) return;

  const ledger = wideCheckRecords(stateRoot);
  if (!ledger.ok) return;
  const row = ledger.rows.find(r => r.pr === pr && r.head === head && isOpen(r));
  if (!row) return;

  const failures = Array.isArray(receipt?.failures) ? receipt.failures.filter((s): s is string => typeof s === 'string') : [];
  const failingFiles = [...new Set(failures.map(f => f.split(' > ')[0]!.trim()).filter(Boolean))].sort();
  const isoNow = new Date(now).toISOString();

  if (rc === 0) {
    let commented = false;
    try {
      commented = await ports.commentPr(pr, `Wide check verified on ${main.slice(0, 12)} (GREEN; omitted tests covered).`);
    } catch { commented = false; }
    store.withLock('wide-check-due', () => {
      const cur = wideCheckRecords(stateRoot);
      if (!cur.ok) return;
      const latest = cur.rows.find(r => r.pr === pr && r.head === head && isOpen(r));
      if (!latest) return;
      appendWideCheckRow(stateRoot, { ...latest, status: 'verified', closedAt: isoNow, checkedMain: main, prCommented: commented });
    });
    return;
  }

  const omittedSet = new Set([...(row.omitted ?? []), ...(row.late ?? [])]);
  const omittedFailingFiles = omittedSet.size > 0
    ? failingFiles.filter(f => omittedSet.has(f))
    : row.tests < row.of ? failingFiles : [];

  let commented = false;
  try {
    commented = await ports.commentPr(pr, `Wide check RED on ${main.slice(0, 12)}: failing files: ${failingFiles.join(', ') || 'unknown'}.`);
  } catch { commented = false; }

  let boardCellId: string | undefined;
  if (omittedFailingFiles.length > 0) {
    const opened = ports.openBoardCell({ id: `WIDE-CHECK-RED-${pr}`, pr, head, failingFiles: omittedFailingFiles, checkedMain: main });
    if (opened.ok) boardCellId = opened.id;
  }

  store.withLock('wide-check-due', () => {
    const cur = wideCheckRecords(stateRoot);
    if (!cur.ok) return;
    const latest = cur.rows.find(r => r.pr === pr && r.head === head && isOpen(r));
    if (!latest) return;
    appendWideCheckRow(stateRoot, {
      ...latest,
      status: 'red',
      closedAt: isoNow,
      checkedMain: main,
      failingFiles,
      omittedFailingFiles,
      ...(boardCellId ? { boardCellId } : {}),
      prCommented: commented,
    });
  });
}
