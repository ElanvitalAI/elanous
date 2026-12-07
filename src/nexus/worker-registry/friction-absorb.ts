import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import policy from '../../../graphs/policies/browser-friction.yaml';
import { parseContractPolicy } from '../../browser-contract/contract.js';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { writeFileAtomic0600 } from '../config/secrets/vault/meta.js';
import { cellDoor, parseChecklistBulkFile } from '../../release-loop/checklist.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { createBrowserLedger, parseBrowserWorkerPolicy } from './browser-providers.js';

type GapKind = 'failure' | 'slowness' | 'missing-feature' | 'overflow';
type Event = { provider: string; kind: GapKind; feature?: string };
type Group = { provider: string; kind: GapKind; count: number };
type Feature = { provider: string; feature: string; count: number };
type Draft = { id: string; title: string; done: string; source: string };

function parseContractRow(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function readContractLedger(path: string): Record<string, unknown>[] {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return contents.split('\n').flatMap(rawLine => {
    const line = rawLine.trim();
    if (!line.endsWith('}')) return [];
    const row = parseContractRow(line);
    if (row) return [row];
    // An append after a partial write can leave a complete row at the end of a malformed line.
    for (let start = line.indexOf('{', 1); start !== -1; start = line.indexOf('{', start + 1)) {
      const recovered = parseContractRow(line.slice(start));
      if (recovered) return [recovered];
    }
    return [];
  });
}

function gapKind(code: string): GapKind {
  if (code === 'slow' || code === 'timeout') return 'slowness';
  if (code === 'missing-feature' || code === 'unsupported-extension') return 'missing-feature';
  return 'failure';
}

function readEvents(root: string): Event[] {
  const workerPolicy = parseBrowserWorkerPolicy();
  const contract = parseContractPolicy();
  const workers = createBrowserLedger(join(root, workerPolicy.ledgerDir)).readFriction().flatMap((row): Event[] => {
    if (!row || typeof row.provider !== 'string' || typeof row.kind !== 'string'
      || !Object.hasOwn(workerPolicy.providers, row.provider)) return [];
    const kind = row.kind === 'overflow' ? 'overflow' : gapKind(row.kind);
    const detail = typeof row.detail === 'string' ? row.detail : '';
    // Legacy worker rows embed these capability identifiers in otherwise free-form messages.
    const feature = detail.startsWith('follow-up command not supported yet:') ? 'follow-up command'
      : detail.startsWith('steer not supported yet:') ? 'steering'
      : detail.startsWith(`${row.provider} CLI has no profile selection`) ? 'CLI profile selection' : undefined;
    return [{ provider: row.provider, kind, ...(kind === 'missing-feature' && feature ? { feature } : {}) }];
  });
  const actions = new Set(Object.values(contract.bodies).flatMap(body =>
    body.kind === 'visit' ? body.actions : Object.keys(body.actions)));
  const bodies = readContractLedger(join(root, contract.ledger.dir, contract.ledger.friction)).flatMap((row): Event[] => {
    if (typeof row.body !== 'string' || typeof row.code !== 'string' || !Object.hasOwn(contract.bodies, row.body)) return [];
    const body = contract.bodies[row.body]!;
    const kind = gapKind(row.code);
    const feature = row.code === 'unsupported-extension' ? 'extension compatibility'
      : typeof row.action === 'string' && actions.has(row.action) ? row.action : undefined;
    return [{ provider: body.kind === 'visit' ? body.provider : body.id, kind, ...(kind === 'missing-feature' && feature ? { feature } : {}) }];
  });
  return [...workers, ...bodies];
}

function groupEvents(events: Event[]) {
  const groups = new Map<string, Group>();
  const features = new Map<string, Feature>();
  for (const { provider, kind, feature } of events) {
    const key = `${provider}/${kind}`;
    const group = groups.get(key) ?? { provider, kind, count: 0 };
    group.count++;
    groups.set(key, group);
    if (feature) {
      const featureKey = `${provider}/${feature}`;
      const entry = features.get(featureKey) ?? { provider, feature, count: 0 };
      entry.count++;
      features.set(featureKey, entry);
    }
  }
  return {
    groups: [...groups.keys()].sort().map(key => groups.get(key)!),
    features: [...features.keys()].sort().map(key => features.get(key)!),
  };
}

function draftCell({ provider, feature, count }: Feature): Draft {
  const key = createHash('sha256').update(JSON.stringify([provider, feature])).digest('hex').toUpperCase();
  return {
    id: `BROWSER-GAP-${key.slice(0, 16)}`,
    title: `Draft: Support ${feature} in ${provider}`,
    done: `A regression scene exercises ${feature} on ${provider}, verifies the expected browser result, and records no missing-feature friction for that action.`,
    source: `Browser friction ledgers: ${count} observations of this gap.`,
  };
}

async function writePartnerProse(prompt: string): Promise<string> {
  const { buildCliWorkflowDeps } = await import('../../cli/workflow.js');
  return buildCliWorkflowDeps().callLLM({ prompt });
}

const ok = (result?: unknown) => ({ ok: true, outcome: 'ok', result });

export async function absorbBrowserFriction(root: string, callLLM = writePartnerProse) {
  if (!Number.isSafeInteger(policy.missing_feature_minimum) || policy.missing_feature_minimum < 1) {
    throw new Error('Browser friction policy requires a positive missing-feature threshold.');
  }
  const reportPath = join(root, policy.report_path);
  const draftsPath = join(root, policy.drafts_path);
  let events: Event[] = [];
  let groups: Group[] = [];
  let eligible: Feature[] = [];
  let summary = '';
  let drafts: Draft[] = [];
  const handlers: Record<string, InProcessHandler> = {
    'read-ledgers'() {
      events = readEvents(root);
      return ok({ events: events.length });
    },
    group() {
      const grouped = groupEvents(events);
      groups = grouped.groups;
      eligible = grouped.features.filter(gap => gap.count >= policy.missing_feature_minimum);
      summary = groups.map(({ provider, kind, count }) => `- ${provider} | ${kind} | ${count}`).join('\n')
        || 'No browser friction recorded.';
      const features = grouped.features.map(gap => `- ${gap.provider} | ${gap.feature} | ${gap.count}`).join('\n');
      return ok({ eligible: eligible.length, facts: summary + (features ? '\n\nMissing features\n' + features : '') });
    },
    draft() {
      drafts = eligible.map(draftCell);
      for (const input of parseChecklistBulkFile(drafts.map(row => JSON.stringify(row)).join('\n'), 'jsonl')) cellDoor(input);
      return ok({ drafts: drafts.map(row => row.id) });
    },
    verify({ outputs }) {
      const prose = outputs['partner-report'];
      if (typeof prose !== 'string' || !prose.trim()) return { ok: false, outcome: 'fail', error: 'The model returned an empty partner report.' };
      const report = `# Browser friction report\n\n${prose.trim()}\n\n## Observed counts\n\n${summary}\n`;
      const checklist = drafts.map(row => JSON.stringify(row) + '\n').join('');
      for (const path of [reportPath, draftsPath]) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return withFileLockSync(reportPath + '.lock', () => {
        writeFileAtomic0600(draftsPath, dirname(draftsPath), checklist);
        writeFileAtomic0600(reportPath, dirname(reportPath), report);
        if (readFileSync(reportPath, 'utf8') !== report || readFileSync(draftsPath, 'utf8') !== checklist) {
          return { ok: false, outcome: 'fail', error: 'The partner report or draft checklist could not be verified.' };
        }
        return ok({ reportPath, draftsPath, drafts: drafts.map(row => row.id) });
      });
    },
  };
  const state = await runGraph(resolve(import.meta.dir, '../../../graphs/browser-friction/graph.yaml'), {
    quiet: true, routeGraphEvents: false,
    deps: { root, inProcessHandlers: handlers, callLLM: prompt => groups.length ? callLLM(prompt) : Promise.resolve(summary) },
  });
  if (state.status !== 'done') throw new Error(state.reason || 'Browser friction report failed.');
  return { groups, summary, reportPath, draftsPath, drafts };
}
