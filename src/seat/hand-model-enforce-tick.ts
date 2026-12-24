// HAND-MODEL-ENFORCE — guardian 5-minute model-compliance tick runner (graphs/triggers/hand-model-enforce.yaml).
// Observes running hand tabs via els panes listing, runs enforceHandModelPolicy against the live supply plan
// (llm/hands.yaml), raises/resolves deduped OP incidents for non-switchable cards (claude/other runtime,
// long-turn, no-pick), and atomically writes {stateRoot}/loop-agents/guardian/hand-model-enforce.json for
// the guardian KPI `out_of_policy_model_tabs` (at_most 0).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { llmPackView } from '../kit/resource-facts/llm-pack.js';
import {
  HAND_MODEL_ENFORCE_BY,
  enforceHandModelPolicy,
  handModelTabRowFromPane,
  readUsedShareLive,
  type HandModelEnforceReceipt,
  type HandModelTabRow,
  type HandModelVerdict,
} from './hand-model-enforce.js';
import type { pickHandModel } from './model-by-difficulty.js';
import { startedHere } from '../version/node-script.js';

export const HAND_MODEL_ENFORCE_INCIDENT_DOMAIN = 'hand-model-enforce';
export const HAND_MODEL_ENFORCE_INCIDENT_PREFIX = 'hand-model-enforce:';

export const handModelEnforceSnapshotPath = (stateRoot = elanousStateRoot()): string =>
  join(stateRoot, 'loop-agents', 'guardian', 'hand-model-enforce.json');

export interface HandModelEnforceSnapshot {
  readonly at: string;
  readonly stage: string;
  readonly outOfPolicy: number;
  readonly switches: number;
  readonly cards: number;
  readonly line: string;
  readonly lines: readonly string[];
  readonly receipts: readonly HandModelEnforceReceipt[];
  readonly verdicts: readonly HandModelVerdict[];
}

/** Atomic snapshot write for guardian KPI `out_of_policy_model_tabs`. Never throws. */
export function writeHandModelEnforceSnapshot(
  snapshot: HandModelEnforceSnapshot,
  path = handModelEnforceSnapshotPath(),
): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(snapshot, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
    return true;
  } catch {
    return false;
  }
}

export interface HandModelEnforceTickOptions {
  readonly stage?: string;
  readonly now?: Date;
  readonly root?: string;
  readonly stateRoot?: string;
  readonly snapshotPath?: string;
  readonly panes?: readonly Record<string, unknown>[];
  readonly rows?: readonly HandModelTabRow[];
  readonly usedShare?: (provider: string) => number | null;
  readonly claudeLaunchModel?: string;
  readonly opSeat?: string;
  readonly pick?: typeof pickHandModel;
  readonly incidentIo?: IncidentIo | null;
}

export interface HandModelEnforceTickResult {
  readonly outcome: 'ok' | 'fail';
  readonly stage: string;
  readonly outOfPolicy: number;
  readonly switches: number;
  readonly cards: number;
  readonly raised: number;
  readonly resolved: number;
  readonly line: string;
  readonly snapshotPath: string;
  readonly snapshot: HandModelEnforceSnapshot;
}

function stageOf(): string {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!p || !existsSync(p)) return 'manual';
    const ctx = JSON.parse(readFileSync(p, 'utf8')) as { input?: { stage?: string } };
    return ctx.input?.stage ?? 'manual';
  } catch {
    return 'manual';
  }
}

function defaultClaudeLaunchModel(): string {
  try {
    const claudeHands = llmPackView('claude-hands') as { claude_code?: { launch?: { model?: string } } };
    return claudeHands?.claude_code?.launch?.model ?? 'opus';
  } catch {
    return 'opus';
  }
}

export async function runHandModelEnforceTick(
  opts: HandModelEnforceTickOptions = {},
): Promise<HandModelEnforceTickResult> {
  const stage = opts.stage ?? 'manual';
  const now = opts.now ?? new Date();
  const root = opts.root ?? effectiveInstanceRoot();
  const stateRoot = opts.stateRoot ?? elanousStateRoot();
  const snapshotPath = opts.snapshotPath ?? handModelEnforceSnapshotPath(stateRoot);

  let rows: HandModelTabRow[];
  if (opts.rows !== undefined) {
    rows = [...opts.rows];
  } else {
    const panes = opts.panes ?? (await (await import('../els/federation-client.js')).federationListing())?.panes ?? [];
    rows = panes
      .map(pane => handModelTabRowFromPane(pane, root, { nowMs: now.getTime() }))
      .filter((row): row is HandModelTabRow => row !== null);
  }

  const out = enforceHandModelPolicy(rows, {
    root,
    usedShare: opts.usedShare ?? readUsedShareLive(),
    claudeLaunchModel: opts.claudeLaunchModel ?? defaultClaudeLaunchModel(),
    opSeat: opts.opSeat ?? 'OP',
    now,
    dry: stage !== 'live',
    ...(opts.pick ? { pick: opts.pick } : {}),
  });

  const cardVerdicts = out.verdicts.filter((v): v is Extract<HandModelVerdict, { kind: 'card' }> => v.kind === 'card');
  const switchVerdicts = out.verdicts.filter((v): v is Extract<HandModelVerdict, { kind: 'switch' }> => v.kind === 'switch');

  let raised = 0;
  let resolved = 0;
  if (stage === 'live') {
    const io =
      opts.incidentIo !== undefined
        ? opts.incidentIo
        : liveIncidentIo(stateRoot, msgStoreMail('loop:guardian'), { domain: HAND_MODEL_ENFORCE_INCIDENT_DOMAIN });
    if (io) {
      const activeKeys = new Set<string>();
      for (const v of cardVerdicts) {
        const key = `${HAND_MODEL_ENFORCE_INCIDENT_PREFIX}${v.seat}`;
        activeKeys.add(key);
        const res = raise(
          io,
          {
            key,
            owner: opts.opSeat ?? 'OP',
            by: 'GUARDIAN',
            detail: v.card,
            refs: [`seat:${v.seat}`, `why:${v.why}`],
            actionRequired: true,
          },
          now,
        );
        if (res.outcome === 'opened') raised += 1;
      }
      for (const inc of readIncidents(io)) {
        if (inc.state === 'resolved') continue;
        if (!inc.key.startsWith(HAND_MODEL_ENFORCE_INCIDENT_PREFIX)) continue;
        if (activeKeys.has(inc.key)) continue;
        if (resolveIncident(io, inc.key, { by: HAND_MODEL_ENFORCE_BY, why: 'tab returned to supply-plan model or exited' }, now)) {
          resolved += 1;
        }
      }
    }
  }

  const snapshot: HandModelEnforceSnapshot = {
    at: now.toISOString(),
    stage,
    outOfPolicy: out.outOfPolicy,
    switches: switchVerdicts.length,
    cards: cardVerdicts.length,
    line: out.lines[0] ?? `정책 밖 모델 탭 ${out.outOfPolicy}`,
    lines: out.lines,
    receipts: out.receipts,
    verdicts: out.verdicts,
  };
  const wrote = writeHandModelEnforceSnapshot(snapshot, snapshotPath);
  if (out.outOfPolicy > 0 || raised > 0 || resolved > 0) {
    debug.log('hand-model-enforce', 'hand-model-enforce.tick', {
      stage,
      outOfPolicy: out.outOfPolicy,
      switches: switchVerdicts.length,
      cards: cardVerdicts.length,
      raised,
      resolved,
    });
  }
  return {
    outcome: wrote ? 'ok' : 'fail',
    stage,
    outOfPolicy: out.outOfPolicy,
    switches: switchVerdicts.length,
    cards: cardVerdicts.length,
    raised,
    resolved,
    line: snapshot.line,
    snapshotPath,
    snapshot,
  };
}

if (startedHere(import.meta)) {
  runHandModelEnforceTick({ stage: stageOf() }).then(
    r => console.log(JSON.stringify({ outcome: r.outcome, stage: r.stage, outOfPolicy: r.outOfPolicy, switches: r.switches, cards: r.cards, raised: r.raised, resolved: r.resolved, line: r.line })),
    e => {
      console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) }));
      process.exitCode = 1;
    },
  );
}
