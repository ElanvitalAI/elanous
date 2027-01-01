import { join } from 'node:path';
import { appendJsonl, readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { selfBreachLogPath } from '../../kit/elan-organ/lever-pulls.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { mainRedStatePath, defaultSilenceSourcesPolicy, evaluateMainRedSilence, type MainRedSilence } from '../../kit/silence-sources/index.js';
import type { Incident } from './main-red-state.js';
import { webBuildPath, type WebBuildRow } from './main-web-build.js';

const sha = /^[a-f0-9]{40}$/i;
const edge = (root: string, head: string) => join(root, 'land-rail', 'fast-main', head + '.json');

// Only confirmed squash receipts, linked by the actual Git parent, can extend a verdict.
export function recordFastMain(root: string, head: string, parent: string) {
  if (sha.test(head) && sha.test(parent)) writeJsonAtomic(edge(root, head), { parent });
}

/** `head` and the commits that fast landings link it to, newest first. Stops at `until`. */
export function fastAncestors(root: string, head: string, until?: string): Set<string> {
  const path = new Set<string>();
  while (sha.test(head) && !path.has(head)) {
    path.add(head);
    if (head === until) break;
    head = readJson<{ parent: string }>(edge(root, head))?.parent ?? '';
  }
  return path;
}

function fastPath(root: string, head: string, ancestor: string) {
  const path = fastAncestors(root, head, ancestor);
  return path.has(ancestor) ? path : undefined;
}

export function mainStatus(root: string, now: Date, head: string) {
  const row = readJson<Incident>(mainRedStatePath(root));
  const age = (+now - Date.parse(row?.checkedAt ?? '')) / 60_000;
  const limit = opsNumber('main-red.yaml#status_max_age_min', root);
  const recent = age >= 0 && age <= limit;
  const path = recent && row?.status === 'green' ? fastPath(root, head, row.head) : undefined;
  const red = recent && sha.test(head) && row?.head === head && row.status === 'red' &&
    Number.isFinite(Date.parse(row.redSince ?? '')) && Array.isArray(row.failingChecks) && row.failingChecks.length;
  const checkStatus = path ? (row?.head === head ? 'green' : 'green-at-ancestor') : red ? 'red' : 'stale';
  const build = readJson<WebBuildRow>(webBuildPath(root));
  // The last build answers for main until a newer one builds: main moves on while a build runs, and is not green again by moving.
  const web = build?.ok === false ? build : undefined;
  const status = web ? 'web-broken' as const : checkStatus;
  const startRow = readJson<WebBuildRow>(webBuildPath(root, 'start'));
  const start = startRow?.ok === false ? startRow : undefined;
  const webSummary = web ? `The web screen does not build since ${web.since ?? web.at}; last good ${web.broken?.after ?? 'unknown'}; ${web.first ? `first bad ${web.first.commit}${web.first.pr ? ` (#${web.first.pr})` : ''}` : `between ${web.between?.good ?? web.broken?.after ?? 'unknown'} and ${web.between?.bad ?? web.commit}`}.` : undefined;
  const summary = [webSummary, start && `Main cannot start with root packages since ${start.since ?? start.at}; last good ${start.broken?.after ?? 'unknown'}.`].filter(Boolean).join('\n') || undefined;
  // A moved tip excuses an old GREEN only for a while: 21 empty checks in 23 min were filed as «info» and nobody heard (12-22 14:14).
  const overdue = age >= defaultSilenceSourcesPolicy().sources.mainRed.silenceMin;
  const movedGreen = age >= 0 && !overdue && sha.test(head) && sha.test(row?.head ?? '') && row?.head !== head && row?.status === 'green'
    && !!row.checkedAt && Number.isFinite(Date.parse(row.checkedAt)) && !row.failingChecks?.length && !row.redSince;
  return { row, age, limit, status, checkStatus, web, start, summary, stale: checkStatus === 'stale', movedGreen, overdue, path };
}

// Independent of the verification tick. Neither a claim nor a linked PR excuses stale evidence.
export function watchMainStatus(root: string, now: Date, head: string): MainRedSilence | null {
  const { row, age, limit, stale, movedGreen, overdue } = mainStatus(root, now, head);
  if (!stale) return evaluateMainRedSilence(row, now);
  const actor = 'TRAIN-MANAGER';
  const kpi = 'main_status_stale';
  const why = overdue && row?.status === 'green'
    ? `🚨 No new GREEN main for ${Math.round(age)} min (last ${row.head.slice(0, 12)}). Landing and installs wait for it.`
    : 'LAND main status stale. Verify origin/main before using RED or GREEN.';
  const incident = { at: now.toISOString(), actor, kpi, head, observedHead: row?.head, checkedAt: row?.checkedAt,
    value: Number.isFinite(age) ? age : null, target: limit, result: movedGreen ? 'info' : 'intent', requestId: `main-verify:${head}`, lever: 'main-verify', why };
  const file = join(root, 'land-graph', 'main-red-kpi.json');
  const prior = readJson<typeof incident>(file);
  if (prior?.kpi !== kpi || prior.result !== incident.result || (!overdue && prior.head !== head) || prior.checkedAt !== row?.checkedAt) {
    appendJsonl(movedGreen ? join(root, 'land-graph', 'main-status-info.jsonl') : selfBreachLogPath(root, actor), incident);
    writeJsonAtomic(file, { ...incident, breaches: movedGreen ? [] : [kpi] });
  }
  return { source: 'main-red', head: head || 'unknown', status: 'stale', ageMin: incident.value ?? 0,
    silent: !movedGreen, claimed: false, ownerSeat: actor, failingChecks: [], summary: why,
    // Again every hour while it lasts.
    ...(overdue && row?.status === 'green' ? { alert: { key: `main-green-overdue:${row.head}:${Math.floor(age / 60)}`, to: defaultSilenceSourcesPolicy().sources.mainRed.escalateTo } } : {}) };
}
