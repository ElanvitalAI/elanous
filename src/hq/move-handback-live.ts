/**
 * Live ports for graphs/hq/move-handback.yaml — each port runs one operator command from the run input file
 * (`commands.<port>`) and reads the JSON object printed on its last stdout line. Commands are effects only
 * (eln CLI · ssh · systemctl · launchctl); every judgement stays in move-handback.ts. Hosts and paths live in the
 * input file (seat-state), never in this file. Values are passed as DR_* environment variables, never interpolated.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeskJob, HandbackApply, HandbackPorts, HandbackInput, MailPrint, Observed, Step } from './move-handback.js';

export const HANDBACK_PORT_COMMANDS = [
  'observe', 'homeItems', 'universe', 'trialStart', 'crownRaise', 'crownStatus', 'finalSync', 'handbackPlan', 'handbackApply',
  'manualHandback', 'lease', 'startServices', 'pollers', 'stopPoller', 'entryRetarget', 'workFlow', 'trainHosts',
  'cleanup', 'listJobs', 'cancelJobs', 'submitJobs', 'mailAfter', 'mailReplay', 'standbyApply', 'stopVms', 'backToCloud',
] as const;
export type HandbackPortCommand = typeof HANDBACK_PORT_COMMANDS[number];
/** Optional commands — absent in older run files (MOVE-HANDBACK-PREFLIGHT 12-14: backup once after the return). */
export const HANDBACK_OPTIONAL_COMMANDS = ['backupOnce'] as const;
export type HandbackOptionalCommand = typeof HANDBACK_OPTIONAL_COMMANDS[number];

export interface HandbackRunFile {
  readonly input: HandbackInput;
  readonly commands: Readonly<Record<HandbackPortCommand, string>> & Readonly<Partial<Record<HandbackOptionalCommand, string>>>;
  /** Per-command timeout (seconds); default 300 · handbackApply/manualHandback default 900. */
  readonly timeoutSec?: Readonly<Partial<Record<HandbackPortCommand | HandbackOptionalCommand, number>>>;
  readonly crownPollSec?: number;
}

export function loadHandbackRunFile(path: string): HandbackRunFile {
  const doc = JSON.parse(readFileSync(path, 'utf8')) as HandbackRunFile;
  if (!doc.input?.from || !doc.input?.to || !doc.input?.gapStartIso) throw new Error(`${path}: input.from · input.to · input.gapStartIso required`);
  const missing = HANDBACK_PORT_COMMANDS.filter((name) => typeof doc.commands?.[name] !== 'string' || !doc.commands[name].trim());
  if (missing.length) throw new Error(`${path}: commands missing: ${missing.join(', ')}`);
  return doc;
}

export type CommandRunner = (command: string, env: Record<string, string>, timeoutSec: number) => { status: number | null; stdout: string; stderr: string };

export const bashRunner: CommandRunner = (command, env, timeoutSec) => {
  const r = spawnSync('bash', ['-c', command], { encoding: 'utf8', timeout: timeoutSec * 1000, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
};

const lastJson = (stdout: string): Record<string, unknown> | null => {
  const lines = stdout.trim().split('\n').reverse();
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try { return JSON.parse(t) as Record<string, unknown>; } catch { /* keep looking */ }
  }
  return null;
};

function withFile<T>(value: unknown, fn: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'hq-handback-'));
  try {
    const f = join(dir, 'payload.json');
    writeFileSync(f, JSON.stringify(value), { mode: 0o600 });
    return fn(f);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function liveHandbackPorts(file: HandbackRunFile, run: CommandRunner = bashRunner): HandbackPorts {
  const base = { DR_FROM: file.input.from, DR_TO: file.input.to, DR_GAP_START: file.input.gapStartIso };
  const call = (name: HandbackPortCommand | HandbackOptionalCommand, extra: Record<string, string> = {}): Record<string, unknown> => {
    const timeout = file.timeoutSec?.[name] ?? (name === 'handbackApply' || name === 'manualHandback' || name === 'backToCloud' || name === 'backupOnce' ? 900 : 300);
    const r = run(file.commands[name] ?? '', { ...base, ...extra }, timeout);
    const json = lastJson(r.stdout);
    if (!json) throw new Error(`${name}: rc=${r.status ?? 'timeout'} no JSON line · ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`);
    return json;
  };
  const step = (j: Record<string, unknown>): Step => ({ ok: j.ok === true, measurement: String(j.measurement ?? ''), ...(typeof j.code === 'string' ? { code: j.code } : {}) });
  const prints = (v: unknown): MailPrint[] => Array.isArray(v) ? v.filter((m): m is MailPrint => !!m && typeof (m as MailPrint).print === 'string') : [];
  const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
  return {
    observe: () => {
      const j = call('observe');
      const o: Observed = {
        holder: typeof j.holder === 'string' ? j.holder : null, generation: num(j.generation),
        fromReachable: j.fromReachable === true, toReachable: j.toReachable === true,
        tailAgeMin: num(j.tailAgeMin), mirrorAgeMin: num(j.mirrorAgeMin),
        fromMail: prints(j.fromMail), toGapMail: prints(j.toGapMail),
      };
      return o;
    },
    homeItems: () => { const j = call('homeItems'); return { from: (j.from as string[]) ?? [], to: (j.to as string[]) ?? [] }; },
    universe: () => { const j = call('universe'); return { instance: String(j.instance ?? 'unknown'), llm: String(j.llm ?? 'unknown'), measurement: String(j.measurement ?? '') }; },
    trialStart: () => { const j = call('trialStart'); return { up: num(j.up) ?? 0, total: num(j.total) ?? 4, failed: (j.failed as string[]) ?? [] }; },
    crownRaise: (summary) => { const j = call('crownRaise', { DR_SUMMARY: summary }); if (typeof j.decisionId !== 'string') throw new Error(`crownRaise: no decisionId · ${String(j.error ?? '').slice(-300)}`); return { decisionId: j.decisionId }; },
    crownWait: async (decisionId, deadlineMs) => {
      for (;;) {
        const j = call('crownStatus', { DR_DECISION_ID: decisionId });
        if (j.status === 'decided') return j.choice === 'yes' ? 'yes' : 'no';
        if (Date.now() >= deadlineMs) return 'timeout';
        await new Promise((r) => setTimeout(r, (file.crownPollSec ?? 20) * 1000)); // wait-reason: the approval is a file a person writes; it is looked at again after the pause the graph file names
      }
    },
    finalSync: () => { const j = call('finalSync'); return { ...step(j), conflicts: num(j.conflicts) ?? 0 }; },
    handbackPlan: () => { const j = call('handbackPlan'); return { from: String(j.from ?? ''), to: String(j.to ?? ''), ok: j.ok === true, ...(typeof j.failedStep === 'string' ? { failedStep: j.failedStep } : {}), measurement: String(j.measurement ?? '') }; },
    handbackApply: () => { const j = call('handbackApply'); const r: HandbackApply = { ...step(j), ...(typeof j.failedStep === 'string' ? { failedStep: j.failedStep } : {}), ...(num(j.mailMerged) !== null ? { mailMerged: num(j.mailMerged)! } : {}) }; return r; },
    manualHandback: (_i, generation) => step(call('manualHandback', { DR_GENERATION: String(generation) })),
    lease: () => { const j = call('lease'); return { holder: typeof j.holder === 'string' ? j.holder : null, generation: num(j.generation) }; },
    startServices: () => { const j = call('startServices'); return { ...step(j), up: num(j.up) ?? 0, total: num(j.total) ?? 4 }; },
    pollers: () => { const j = call('pollers'); return Object.fromEntries(Object.entries(j).filter(([, v]) => typeof v === 'number')) as Record<string, number>; },
    stopPoller: (host) => step(call('stopPoller', { DR_HOST: host })),
    entryRetarget: () => step(call('entryRetarget')),
    workFlow: (_i, since) => { const j = call('workFlow', { DR_SINCE: since }); return { review: num(j.review) ?? 0, pregate: num(j.pregate) ?? 0, land: num(j.land) ?? 0 }; },
    trainHosts: () => { const j = call('trainHosts'); return (j.hosts as string[]) ?? []; },
    cleanup: () => { const j = call('cleanup'); return { items: ((j.items as Array<Record<string, unknown>>) ?? []).map((i) => ({ name: String(i.name), ...step(i) })) }; },
    ...(file.commands.backupOnce?.trim() ? { backupOnce: () => step(call('backupOnce')) } : {}),
    listJobs: (_i, side) => {
      const rows = call('listJobs', { DR_SIDE: side }).jobs;
      return Array.isArray(rows) ? rows.filter((j): j is DeskJob => !!j && typeof (j as DeskJob).key === 'string' && typeof (j as DeskJob).kind === 'string') : [];
    },
    cancelJobs: (_i, keys) => withFile(keys, (f) => step(call('cancelJobs', { DR_KEYS_FILE: f }))),
    submitJobs: (_i, jobs) => withFile(jobs, (f) => { const j = call('submitJobs', { DR_JOBS_FILE: f }); return { ...step(j), submitted: num(j.submitted) ?? 0, ownerSkipped: num(j.ownerSkipped) ?? 0 }; }),
    mailAfter: () => prints(call('mailAfter').rows),
    mailReplay: (_i, rows) => withFile(rows, (f) => step(call('mailReplay', { DR_ROWS_FILE: f }))),
    standbyApply: (_i, choice) => step(call('standbyApply', { DR_CHOICE: choice })),
    stopVms: () => step(call('stopVms')),
    backToCloud: () => step(call('backToCloud')),
  };
}
