// HOST-SOURCE-ONE-LEDGER — `eln host list|get` : the ONE read door for hosts (host@1 rows · kit/host-source). Every reader (scripts,
// graphs, other seats) reads hosts here — never the world ledger file, a host-* policy, els hosts.json or a host-name literal.
// Writes stay the guardian's (writeHost · `eln world host …`); this door is read-only.
import type { Command } from 'commander';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { hostGet, hostList, type HostFilter, type HostLifecycle, type HostRow } from '../kit/host-source/index.js';
import { HOST_LAYOUT_KINDS, hostPathAbsolute, resolveHostPath, type HostLayout } from '../worker/host-layout.js';

export interface HostWorkspaceRow { path: string; owner: string; purpose: string; ttl: string | null }

export function registerHostWorkspace(row: HostWorkspaceRow, configDir = getElanousConfigDir()): void {
  if (!row.path || !row.owner || !row.purpose) throw new Error('workspace path, owner and purpose are required');
  mkdirSync(configDir, { recursive: true });
  appendFileSync(join(configDir, 'workspaces.jsonl'), `${JSON.stringify(row)}\n`, { mode: 0o600 });
}

export function listHostWorkspaces(configDir = getElanousConfigDir()): HostWorkspaceRow[] {
  let text: string;
  try { text = readFileSync(join(configDir, 'workspaces.jsonl'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as HostWorkspaceRow);
}

export interface HostDoorDeps { list?: (q: HostFilter) => HostRow[]; get?: (id: string) => HostRow | null; write?: (s: string) => void; layout?: HostLayout; home?: string }
const maintenanceLabel = (r: HostRow): string => {
  const m = r.maintenance;
  if (!m) return '-';
  if (!m.windowEnd) return `Not placed${m.reason ? `: ${m.reason}` : ': reason unknown'}`;
  return Number.isFinite(Date.parse(m.windowEnd)) ? `Maintenance: returns ${m.windowEnd}` : 'Maintenance: return time unknown';
};
const line = (r: HostRow) => [r.id, r.provider, r.lifecycle, r.health, r.registryHealth ?? '-', r.state, r.serving ? 'serving' : '-', r.costPerHourUsd ?? '-', r.roles.join(','), r.source, maintenanceLabel(r)].join('\t');

export function registerHostDoor(program: Command, deps: HostDoorDeps = {}): void {
  const write = deps.write ?? ((s: string) => console.log(s));
  const host = program.command('host').description('호스트 읽기 문(host@1) — 물리·VM·스팟·Pod 한 줄 모양 · 원장 하나(수호자 기록) · 읽기 전용');
  host.command('workspace').description('호스트 작업대 원장').command('ls').option('--json').action((o: { json?: boolean }) => {
    const rows = listHostWorkspaces();
    write(o.json ? JSON.stringify(rows) : rows.map((r) => [r.path, r.owner, r.purpose, r.ttl ?? '-'].join('\t')).join('\n'));
  });
  host.command('list').description('host@1 행 목록 (기본 active · --all 은 retired 포함)')
    .option('--provider <p>', 'local · gcp · aws · azure · oracle · runpod · unknown')
    .option('--lifecycle <l>', 'owned · on-demand · spot · pod · unknown')
    .option('--role <r>', '역할 또는 능력(capability)')
    .option('--ledger-only', '원장이 채택한 행만(코드 시드·정책 전용 행 제외)')
    .option('--all', 'retired·removed 포함')
    .option('--json')
    .action((o: { provider?: string; lifecycle?: string; role?: string; ledgerOnly?: boolean; all?: boolean; json?: boolean }) => {
      const rows = (deps.list ?? hostList)({ provider: o.provider, lifecycle: o.lifecycle as HostLifecycle | undefined, role: o.role, ledgerOnly: o.ledgerOnly, all: o.all });
      write(o.json ? JSON.stringify(rows) : ['ID\tPROVIDER\tLIFECYCLE\tHEALTH\tREGISTRY\tSTATE\tSERVING\tUSD/H\tROLES\tSOURCE\tPLACEMENT', ...rows.map(line)].join('\n'));
    });
  host.command('get <id>').description('host@1 한 행').option('--json')
    .action((id: string, o: { json?: boolean }) => {
      const r = (deps.get ?? hostGet)(id);
      if (!r) { write(o.json ? 'null' : `host ${id} — 원장에 없음`); process.exitCode = 1; return; }
      write(o.json ? JSON.stringify(r) : line(r));
    });
  // HOME-LEDGER: what lies outside the root on the own machines (kit/home-ledger). Without --tick it reads HQ's ledger only.
  host.command('outside').description('Entries outside the Elanous root on our own machines: the last count per machine and the open rows with their makers · --tick = read the machines now (the HEAL step)')
    .option('--tick', 'read every own machine once, write the ledger and tell the makers of new entries').option('--json')
    .action(async (o: { tick?: boolean; json?: boolean }) => { process.exitCode = await (await import('../kit/home-ledger/run.js')).runHomeLedgerCli(o, write); });
  // HOST-LAYOUT-YAML: the read door for the host layout (graphs/policies/elan-workdir.yaml host_layout) — every shell · ssh line ·
  // brief asks here instead of naming a home directory. Read only: it prints the path, it never creates it.
  host.command('path <kind>').description(`호스트 편제 경로 — kind(${HOST_LAYOUT_KINDS.join('|')}) 의 정본 경로 · 읽기 전용`)
    .option('--owner <owner>', '주인 — 자리·손 id (OP · TF · HAND-11 · fleet)')
    .option('--id <id>', '칸·PR·배치 id')
    .option('--absolute', '~/ 대신 이 머신 홈 절대 경로')
    .option('--json')
    .action((kind: string, o: { owner?: string; id?: string; absolute?: boolean; json?: boolean }) => {
      try {
        const r = resolveHostPath(kind, { owner: o.owner, id: o.id }, deps.layout);
        const path = o.absolute ? hostPathAbsolute(r.path, deps.home) : r.path;
        write(o.json ? JSON.stringify({ ...r, path }) : path);
      } catch (error) {
        write(o.json ? JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) : `host path — ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
}
