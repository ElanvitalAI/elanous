import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { orgAuthorities, type OrgChart, type OrgPolicy, type OrgRegistrySnapshot } from './org-contract.js';

const policyUrl = new URL('../../graphs/policies/agent-rights/org-profiles.yaml', import.meta.url);
const cellMarker = /<!--\s*org-cell:\s*([^<>\r\n]+?)\s*-->/g;

export function loadOrgPolicy(): OrgPolicy {
  const profiles = parse(readFileSync(policyUrl, 'utf8'))?.profiles as Partial<OrgPolicy> | undefined;
  for (const [index, authority] of orgAuthorities.entries()) {
    const profile = profiles?.[authority];
    if (profile?.level !== `L${index}` || !Array.isArray(profile.allowedActions)
      || !profile.allowedActions.every(action => typeof action === 'string' && action.trim())) {
      throw new Error(`Invalid organization policy profile: ${authority}`);
    }
  }
  return profiles as OrgPolicy;
}

export function buildOrgChart(snapshot: OrgRegistrySnapshot, policy: OrgPolicy, doc = ''): OrgChart {
  const cells: OrgChart['cells'] = [];
  const diagnostics: OrgChart['diagnostics'] = [];
  const registered = new Set<string>();
  const bodies = new Set<string>();
  for (const row of snapshot.rows) {
    if (registered.has(row.id)) throw new Error(`Duplicate organization registry ID: ${row.id}`);
    registered.add(row.id);
    if (row.kind === 'loop' && row.definitionId) bodies.add(row.definitionId);
    const { level, allowedActions } = policy[row.authority];
    cells.push({ ...row, level, allowedActions, color: row.active ? 'green' : 'gray' });
  }
  const documented = new Set<string>();
  for (const [, rawId] of doc.matchAll(cellMarker)) {
    const id = rawId.trim();
    if (!registered.has(id)) diagnostics.push({ severity: 'RED', code: 'unregistered-cell', id });
    else if (documented.has(id)) diagnostics.push({ severity: 'RED', code: 'duplicate-cell', id });
    documented.add(id);
  }
  for (const id of new Set(snapshot.definitions)) {
    if (!bodies.has(id)) diagnostics.push({ severity: 'RED', code: 'bodyless-definition', id });
  }
  cells.sort((a, b) => a.level.localeCompare(b.level) || a.id.localeCompare(b.id));
  return { cells, diagnostics };
}

function markdownCell(value: string): string {
  return value.replace(/[\\|`*_<>\[\]~]/g, '\\$&').replace(/[\r\n]/g, ' ');
}

export function renderOrgChart(chart: OrgChart): string {
  const lines = [
    '# Organization chart',
    '',
    '| Level | Instance | Kind | Authority | L0 address | Status |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const cell of chart.cells) {
    lines.push(`| ${cell.level} | <!-- org-cell: ${cell.id} --> ${markdownCell(cell.id)} | ${cell.kind === 'seat' ? 'Seat session' : 'Loop agent'} | ${cell.authority} | ${markdownCell(cell.l0 ?? '—')} | ${cell.active ? '🟢 Active' : '⚪ Inactive'} |`);
  }
  return lines.join('\n');
}
