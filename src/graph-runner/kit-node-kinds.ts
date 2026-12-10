/**
 * KIT-AS-NODE-KIND (0.4.2 P1 · owner OP):
 * In-process executor for first-class `kit:*` graph node kinds (zero shell execution):
 *   - `kit:receipt`      (src/kit/receipt — gate.run / write / append / read)
 *   - `kit:host-pick`    (src/kit/resource-facts — pickHost)
 *   - `kit:reap`         (src/kit/reap — planReap / reapWithReceipt)
 *   - `kit:mail-route`   (src/kit/mail-route — routeHandBlock)
 *   - `kit:trigger-lock` (src/kit/tick-lock — acquireTickLock)
 *   - `kit:secret-lease` (src/kit/credential-keeper + src/kit/guard — metadata & host-lease check, never exposes tokens)
 *   - `kit:brain-supply` (src/kit/brain-door — the guardian's brain probes ⊕ survey · GUARDIAN-BRAIN-ROUTER)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostProbe } from '../guardian-agent/hosts.js';
import { codexAuthMeta, refreshDue } from '../kit/credential-keeper/index.js';
import { evaluateHostLeasePolicy } from '../kit/guard/index.js';
import { routeHandBlock } from '../kit/mail-route/index.js';
import { planReap, readLocalRegistry, reaperAuditPath, reapWithReceipt, type Proc } from '../kit/reap/index.js';
import { appendReceiptRow, readPregateReceipt, readReceiptRows, writePregateReceipt, type PregateLane } from '../kit/receipt/index.js';
import { isRoutePurpose, pickHost, type ResourceFacts, type RoutePurpose } from '../kit/resource-facts/index.js';
import { acquireTickLock } from '../kit/tick-lock/index.js';
import { evaluatePhaseGuard, isWorldPhase, recordWorldPhaseFact } from '../world-phase/index.js';
import type { InProcessHandlerResult } from './in-process-registry.js';

export const BUILTIN_KIT_NODE_NAMES = [
  'receipt',
  'host-pick',
  'reap',
  'mail-route',
  'trigger-lock',
  'secret-lease',
  'phase-guard',
  'brain-supply',
  'cos-capacity',
  'git-ref-hygiene',
] as const;

export type BuiltinKitNodeName = typeof BUILTIN_KIT_NODE_NAMES[number];

export interface ExecuteKitNodeInput {
  readonly kitName: string;
  readonly action?: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly root: string;
  readonly stateRoot?: string;
  readonly receiptRollupAfterArchive?: (day: string) => void;
  readonly artifactsDir: string;
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Execute one built-in `kit:*` graph node strictly in-process (zero bash/shell invocation). */
export async function executeKitNode(req: ExecuteKitNodeInput): Promise<InProcessHandlerResult> {
  const { kitName, inputs, root, artifactsDir } = req;
  const action = asString(inputs.action, req.action ?? '').toLowerCase();

  switch (kitName) {
    case 'git-ref-hygiene': {
      const { liveGitHygiene } = await import('../kit/git-ref-hygiene/index.js');
      const result = await liveGitHygiene();
      return { ok: true, outcome: 'ok', result, evidence: { executor: 'kit', kit: 'git-ref-hygiene' } };
    }
    case 'receipt': {
      const mode = action || 'gate.run';
      if (mode === 'rollup') {
        const { rollupReceiptLedger } = await import('../kit/receipt/rollup.js');
        const stateRoot = req.stateRoot ?? root;
        const ledgerPath = asString(inputs.ledgerPath, join(stateRoot, 'land-graph', 'receipts.jsonl'));
        const result = rollupReceiptLedger(ledgerPath, { afterArchive: req.receiptRollupAfterArchive });
        const statusDir = join(stateRoot, 'land-graph');
        mkdirSync(statusDir, { recursive: true });
        writeFileSync(join(statusDir, 'receipt-rollup-status.json'), JSON.stringify({ at: new Date().toISOString(), ...result }) + '\n');
        return { ok: true, outcome: 'ok', result: { mode, ledgerPath, ...result }, evidence: { executor: 'kit', kit: 'receipt', mode } };
      }
      if (mode === 'read') {
        const dir = asString(inputs.dir);
        const pr = typeof inputs.pr === 'number' ? inputs.pr : undefined;
        const ledgerPath = asString(inputs.ledgerPath);
        if (ledgerPath) {
          const rows = readReceiptRows(ledgerPath);
          return { ok: true, outcome: 'ok', result: { mode, ledgerPath, count: rows.length, rows }, evidence: { executor: 'kit', kit: 'receipt', mode } };
        }
        if (!dir) return { ok: false, outcome: 'fail', error: 'kit:receipt read requires dir or ledgerPath', evidence: { executor: 'kit', kit: 'receipt', mode } };
        const receipt = readPregateReceipt(dir, pr !== undefined ? { expectedPr: pr } : undefined);
        return {
          ok: receipt !== null,
          outcome: receipt !== null ? 'ok' : 'fail',
          result: { mode, receipt },
          ...(receipt === null ? { error: `unreadable receipt at ${dir}` } : {}),
          evidence: { executor: 'kit', kit: 'receipt', mode },
        };
      }
      if (mode === 'write') {
        const seatState = asString(inputs.seatState, join(artifactsDir, 'seat-state'));
        const lane: PregateLane = asString(inputs.lane) === 'PREGATE-RED' ? 'PREGATE-RED' : 'PREGATE-GREEN';
        const pr = Number(inputs.pr ?? 0);
        const head = asString(inputs.head);
        const host = asString(inputs.host, 'sim-host');
        if (!Number.isSafeInteger(pr) || pr <= 0 || !head) {
          return { ok: false, outcome: 'fail', error: 'kit:receipt write requires positive integer pr and head', evidence: { executor: 'kit', kit: 'receipt', mode } };
        }
        const status = asString(inputs.status, lane === 'PREGATE-GREEN' ? 'LIGHT_PASS_NOT_FULL_GATE' : 'RED');
        const dir = asString(inputs.dir, join(seatState, 'RES', 'evidence', lane, `${pr}-${head.slice(0, 12)}-${host}`));
        const receiptPath = writePregateReceipt(dir, {
          pr,
          head,
          host,
          status,
          ...(Array.isArray(inputs.focused) ? { focused: inputs.focused.map(String) } : {}),
        });
        return { ok: true, outcome: 'ok', result: { mode, dir, receiptPath, lane, pr, head, host, status }, evidence: { executor: 'kit', kit: 'receipt', mode } };
      }
      // Default (`gate.run` / `append`): append a durable receipt row to ledgerPath (or artifactsDir/receipts.jsonl).
      const ledgerPath = asString(inputs.ledgerPath, join(artifactsDir, 'kit-receipts.jsonl'));
      const row: Record<string, unknown> = {
        at: new Date().toISOString(),
        kind: mode,
        ...(inputs.pr !== undefined ? { pr: inputs.pr } : {}),
        ...(inputs.head !== undefined ? { head: inputs.head } : {}),
        ...(inputs.host !== undefined ? { host: inputs.host } : {}),
        status: asString(inputs.status, 'PASS'),
        ...(inputs.details !== undefined ? { details: inputs.details } : {}),
      };
      appendReceiptRow(ledgerPath, row);
      return {
        ok: true,
        outcome: 'ok',
        result: { mode, ledgerPath, row },
        evidence: { executor: 'kit', kit: 'receipt', mode },
      };
    }

    case 'host-pick': {
      const rawPurpose = asString(inputs.purpose, 'pregate');
      if (!isRoutePurpose(rawPurpose)) {
        return { ok: false, outcome: 'fail', error: `kit:host-pick unsupported purpose '${rawPurpose}'`, evidence: { executor: 'kit', kit: 'host-pick' } };
      }
      const purpose: RoutePurpose = rawPurpose;
      const facts = inputs.facts as ResourceFacts | undefined;
      const exclude = Array.isArray(inputs.exclude) ? inputs.exclude.map(String) : undefined;
      const needCpu = typeof inputs.needCpu === 'number' && Number.isFinite(inputs.needCpu) ? inputs.needCpu : undefined;
      const probeMap = asRecord(inputs.probeMap) as Record<string, HostProbe | undefined>;
      const leaseFullList = Array.isArray(inputs.leaseFull) ? new Set(inputs.leaseFull.map(String)) : undefined;
      const picked = pickHost(purpose, {
        ...(facts ? { facts } : {}),
        ...(exclude ? { exclude } : {}),
        ...(needCpu !== undefined ? { needCpu } : {}),
        ...(Object.keys(probeMap).length > 0 ? {
          probe: (host: string): HostProbe => probeMap[host] ?? { host, reachable: false, load1: null, ncpu: null, why: 'no probe fixture' },
        } : {}),
        ...(leaseFullList ? { leaseFull: leaseFullList } : {}),
      });
      return {
        ok: picked.host !== null,
        outcome: picked.host !== null ? 'ok' : 'fail',
        result: picked,
        ...(picked.host === null ? { error: picked.why } : {}),
        evidence: { executor: 'kit', kit: 'host-pick', purpose },
      };
    }

    case 'reap': {
      const host = asString(inputs.host, 'sim-host');
      const stateRoot = asString(inputs.stateRoot, root);
      const procs = Array.isArray(inputs.procs) ? (inputs.procs as Proc[]) : [];
      const selfPid = typeof inputs.selfPid === 'number' ? inputs.selfPid : process.pid;
      const nowMs = typeof inputs.nowMs === 'number' ? inputs.nowMs : Date.now();
      const dryRun = inputs.dryRun !== false;
      const registry = readLocalRegistry(stateRoot);
      const self = new Set<number>([selfPid]);
      const candidates = planReap(procs, registry, nowMs, { self });
      if (dryRun) {
        return {
          ok: true,
          outcome: 'ok',
          result: { host, dryRun: true, candidateCount: candidates.length, candidates },
          evidence: { executor: 'kit', kit: 'reap', dryRun: true },
        };
      }
      const res = reapWithReceipt({
        host,
        stateRoot,
        by: asString(inputs.by, 'kit:reap'),
        procs,
        registry,
        nowMs,
        self,
      }, {
        kill: (_h, list) => ({ killed: list.map((c) => c.pid), skipped: [] }),
      });
      return {
        ok: true,
        outcome: 'ok',
        result: {
          host,
          dryRun: false,
          candidateCount: res.planned.length,
          killed: res.killed,
          skipped: res.skipped,
          alreadyReaped: res.alreadyReaped,
          auditPath: reaperAuditPath(stateRoot),
        },
        evidence: { executor: 'kit', kit: 'reap', dryRun: false },
      };
    }

    case 'mail-route': {
      const seat = asString(inputs.seat, 'WORKER-1');
      const defaultTo = asString(inputs.defaultTo, 'OP');
      const cause = asString(inputs.cause) || undefined;
      const reason = asString(inputs.reason) || undefined;
      const detail = asString(inputs.detail) || undefined;
      const cell = asString(inputs.cell) || undefined;
      const routed = routeHandBlock({ seat, defaultTo, cause, reason, detail, cell });
      return {
        ok: true,
        outcome: 'ok',
        result: routed,
        evidence: { executor: 'kit', kit: 'mail-route', root: routed.root },
      };
    }

    case 'trigger-lock': {
      const home = asString(inputs.home, join(artifactsDir, 'locks'));
      const fileName = asString(inputs.fileName, 'tick.lock');
      const pid = typeof inputs.pid === 'number' ? inputs.pid : process.pid;
      const staleMs = typeof inputs.staleMs === 'number' ? inputs.staleMs : undefined;
      const autoRelease = inputs.release !== false;
      const taken = acquireTickLock(home, new Date(), {
        pid,
        fileName,
        ...(staleMs !== undefined ? { staleMs } : {}),
      });
      if (taken.held) {
        return {
          ok: false,
          outcome: 'fail',
          error: `trigger-lock already held by pid ${taken.pid} since ${taken.at}`,
          result: { held: true, acquired: false, holderPid: taken.pid, at: taken.at, lockPath: join(home, fileName) },
          evidence: { executor: 'kit', kit: 'trigger-lock', held: true },
        };
      }
      if (autoRelease) taken.release();
      return {
        ok: true,
        outcome: 'ok',
        result: { held: false, acquired: true, released: autoRelease, pid, lockPath: join(home, fileName) },
        evidence: { executor: 'kit', kit: 'trigger-lock', held: false },
      };
    }

    case 'secret-lease': {
      const host = asString(inputs.host, 'sim-host');
      const consumer = asString(inputs.consumer, 'graph-runner');
      const purpose = asString(inputs.purpose, 'pregate');
      const authHome = asString(inputs.authHome);
      const beforeH = typeof inputs.beforeH === 'number' ? inputs.beforeH : 24;
      const afterDays = typeof inputs.afterDays === 'number' ? inputs.afterDays : 7;
      const lease = evaluateHostLeasePolicy({ host, consumer, purpose });
      const meta = authHome ? codexAuthMeta(authHome) : null;
      const refreshDueReason = meta
        ? refreshDue({ provider: 'openai-codex', expiresAt: meta.expiresAt, lastRefresh: meta.lastRefresh, refreshable: meta.refreshable, home: authHome }, Date.now(), { beforeH, afterDays })
        : null;
      return {
        ok: lease.allowed,
        outcome: lease.allowed ? 'ok' : 'fail',
        result: {
          host,
          consumer,
          purpose,
          lease,
          // Metadata only (connected · expiresAt · lastRefresh · refreshable); secret token values never leave the kit.
          credentialMeta: meta,
          refreshDueReason,
        },
        ...(lease.allowed ? {} : { error: `host lease denied: ${lease.reason ?? 'restricted'}` }),
        evidence: { executor: 'kit', kit: 'secret-lease', allowed: lease.allowed },
      };
    }

    case 'phase-guard': {
      const mode = action || 'guard';
      const stateRoot = asString(inputs.stateRoot, asString(inputs.root, root));
      const ledgerPath = asString(inputs.ledgerPath, asString(inputs.path));
      const policyPath = asString(inputs.policyPath);
      if (mode === 'write' || mode === 'publish') {
        const phase = asString(inputs.phase);
        if (!isWorldPhase(phase)) {
          return {
            ok: false,
            outcome: 'fail',
            error: `kit:phase-guard write requires valid world.phase (got '${phase}')`,
            evidence: { executor: 'kit', kit: 'phase-guard', mode },
          };
        }
        const written = recordWorldPhaseFact({
          phase,
          source: asString(inputs.source, 'release'),
          seat: asString(inputs.seat) || undefined,
          ref: asString(inputs.ref) || undefined,
          root: stateRoot || undefined,
          path: ledgerPath || undefined,
        });
        return {
          ok: written.ok,
          outcome: written.ok ? 'ok' : 'fail',
          result: { mode, ...written },
          ...(written.ok ? {} : { error: 'failed to write world.phase fact' }),
          evidence: { executor: 'kit', kit: 'phase-guard', mode, phase },
        };
      }
      const deny = Array.isArray(inputs.deny) ? inputs.deny.map(String) : [];
      const decision = evaluatePhaseGuard({
        deny,
        root: stateRoot || undefined,
        path: ledgerPath || undefined,
        policyPath: policyPath || undefined,
        graphId: asString(inputs.graphId, 'scheduled-graph'),
        runId: asString(inputs.runId, 'kit-phase-guard'),
        logToDb: inputs.logToDb !== false,
      });
      return {
        ok: true,
        outcome: decision.outcome,
        result: decision,
        evidence: {
          executor: 'kit',
          kit: 'phase-guard',
          mode: 'guard',
          phase: decision.phase,
          outcome: decision.outcome,
        },
      };
    }

    case 'cos-capacity': {
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const { capacityGraphStep } = await import('../kit/cos-capacity/supervisor.js');
      const result = capacityGraphStep(asString(inputs.stateRoot, elanousStateRoot()), action);
      return { ok: true, outcome: 'ok', result, evidence: { executor: 'kit', kit: 'cos-capacity', action } };
    }
    case 'bottleneck-doctor': {
      const { runDoctorKit } = await import('../kit/bottleneck-doctor/node.js');
      return runDoctorKit(action, inputs, root);
    }

    case 'chaos-drill': {
      const { runChaosKit } = await import('../kit/chaos-drill/node.js');
      return runChaosKit(action, inputs, root);
    }

    case 'brain-supply': {
      const { liveSupplyPorts, runBrainSupplyNode } = await import('../kit/brain-door/supply-node.js');
      const r = await runBrainSupplyNode(action, inputs, liveSupplyPorts());
      return { ok: r.ok, outcome: r.outcome, result: r.result, ...(r.error ? { error: r.error } : {}), evidence: { executor: 'kit', kit: 'brain-supply', action } };
    }

    default:
      return {
        ok: false,
        outcome: 'fail',
        error: `unknown kit node '${kitName}'`,
        evidence: { executor: 'kit', kit: kitName },
      };
  }
}
