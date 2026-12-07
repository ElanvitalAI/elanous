export type WatchStream = 'ta' | 'self-dev';

interface RunReceipt {
  readonly id: string;
  readonly source: string;
  readonly stream: WatchStream;
  readonly startedAt: number;
  readonly installSha: string;
  readonly version: string;
  readonly engine: string;
  readonly mode: 'live' | 'shadow';
  readonly result: 'success' | 'failure' | 'pending';
}

interface FailureReceipt {
  readonly failedRunId: string;
  readonly cause: string;
  readonly resolution:
    | { readonly kind: 'repair'; readonly repairSource: string; readonly verification: RunReceipt }
    | { readonly kind: 'revert'; readonly prSource: string; readonly approvalSource: string };
}

export interface GraphDefaultWatchEvidence {
  readonly install: {
    readonly sha: string;
    readonly version: string;
    readonly publication: { readonly sha: string; readonly version: string; readonly at: number; readonly source: string };
    readonly installSource: string;
  };
  readonly runs: readonly RunReceipt[];
  readonly inventories: Readonly<Record<WatchStream, {
    readonly from: number;
    readonly through: number;
    readonly runIds: readonly string[];
    readonly source: string;
  }>>;
  readonly failures: readonly FailureReceipt[];
  readonly independent: {
    readonly sha: string;
    readonly installSource: string;
    readonly runSources: Readonly<Record<string, string>>;
    readonly source: string;
  };
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const streams = ['ta', 'self-dev'] as const;

export function assessGraphDefaultWatch(evidence: GraphDefaultWatchEvidence) {
  const { install, independent } = evidence;
  const { publication } = install;
  const issues: string[] = [];
  const matchesInstall = (run: RunReceipt) => run.installSha === install.sha && run.version === install.version;
  if (!/^[a-f0-9]{40}$/.test(install.sha) || install.version !== '0.4.7' ||
      publication.sha !== install.sha || publication.version !== install.version ||
      (publication.at + 9 * HOUR) % DAY !== 6 * HOUR ||
      !publication.source.trim() || !install.installSource.trim() || publication.source === install.installSource) {
    issues.push('Publication and installation must attest to the same 06:00 KST release');
  }

  const live = evidence.runs
    .filter(run => run.mode === 'live' && run.startedAt >= publication.at)
    .sort((a, b) => a.startedAt - b.startedAt);
  const first = live[0]?.startedAt ?? publication.at;
  const through = first + DAY;
  const runs = live.filter(run => run.startedAt < through);
  const runIds = new Set(runs.map(run => run.id));
  if (runIds.size !== runs.length) issues.push('Duplicate run receipt');

  const firstRunIds: Partial<Record<WatchStream, string>> = {};
  for (const stream of streams) {
    const inventory = evidence.inventories[stream];
    const observed = runs.filter(run => run.stream === stream);
    if (observed[0]) firstRunIds[stream] = observed[0].id;
    const listed = new Set(inventory.runIds);
    if (!observed.length || !inventory.source.trim() || !(inventory.from <= publication.at) ||
        !(inventory.through >= through) || listed.size !== inventory.runIds.length ||
        listed.size !== observed.length || observed.some(run => !listed.has(run.id))) {
      issues.push(`Incomplete ${stream} inventory for the first 24 hours`);
    }
  }
  for (const run of runs) {
    if (!run.id.trim() || !run.source.trim() || !matchesInstall(run)) {
      issues.push(`Run ${run.id} does not attest to the installed release`);
    }
  }

  const failed = runs.filter(run => run.result === 'failure');
  const unresolved = failed.filter(run => {
    const receipts = evidence.failures.filter(entry => entry.failedRunId === run.id);
    if (receipts.length !== 1 || !receipts[0].cause.trim()) return true;
    const { resolution } = receipts[0];
    switch (resolution.kind) {
      case 'revert':
        return !resolution.prSource.trim() || !resolution.approvalSource.trim() ||
          resolution.prSource === resolution.approvalSource;
      case 'repair': {
        const verification = resolution.verification;
        return !resolution.repairSource.trim() || !verification.source.trim() ||
          !verification.id.trim() || verification.id === run.id ||
          !(verification.startedAt > run.startedAt) || verification.stream !== run.stream ||
          verification.mode !== 'live' || verification.engine !== 'graph' ||
          verification.result !== 'success' || !matchesInstall(verification);
      }
      default:
        return true;
    }
  }).map(run => run.id);
  const nonGraph = runs.filter(run => run.engine !== 'graph').length;
  const pending = runs.filter(run => run.result === 'pending').length;
  if (nonGraph) issues.push('Non-graph engine selected');
  if (pending) issues.push('Run result missing');
  if (unresolved.length) issues.push(`Unhandled failures: ${unresolved.join(', ')}`);
  if (!independent.source.trim() || independent.source === install.installSource ||
      independent.source === publication.source || independent.sha !== install.sha ||
      independent.installSource !== install.installSource ||
      Object.keys(independent.runSources).length !== runs.length ||
      runs.some(run => independent.runSources[run.id] !== run.source || independent.source === run.source)) {
    issues.push('Independent verdict must cite the same installation and run receipts');
  }
  return {
    ok: issues.length === 0, issues, firstRunIds, first, through,
    total: runs.length, success: runs.length - failed.length - pending, failure: failed.length,
    nonGraph, pending, unresolved: unresolved.length,
  };
}
