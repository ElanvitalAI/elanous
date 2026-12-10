// HOST-SOURCE-ONE-LEDGER — `eln host list|get` : the ONE read door for hosts (host@1 rows · kit/host-source). Every reader (scripts,
// graphs, other seats) reads hosts here — never the world ledger file, a host-* policy, els hosts.json or a host-name literal.
// Writes stay the guardian's (writeHost · `eln world host …`); this door is read-only.
import type { Command } from 'commander';
import { hostGet, hostList, type HostFilter, type HostLifecycle, type HostRow } from '../kit/host-source/index.js';

export interface HostDoorDeps { list?: (q: HostFilter) => HostRow[]; get?: (id: string) => HostRow | null; write?: (s: string) => void }
const line = (r: HostRow) => [r.id, r.provider, r.lifecycle, r.health, r.registryHealth ?? '-', r.state, r.serving ? 'serving' : '-', r.costPerHourUsd ?? '-', r.roles.join(','), r.source].join('\t');

export function registerHostDoor(program: Command, deps: HostDoorDeps = {}): void {
  const write = deps.write ?? ((s: string) => console.log(s));
  const host = program.command('host').description('호스트 읽기 문(host@1) — 물리·VM·스팟·Pod 한 줄 모양 · 원장 하나(수호자 기록) · 읽기 전용');
  host.command('list').description('host@1 행 목록 (기본 active · --all 은 retired 포함)')
    .option('--provider <p>', 'local · gcp · aws · azure · oracle · runpod · unknown')
    .option('--lifecycle <l>', 'owned · on-demand · spot · pod · unknown')
    .option('--role <r>', '역할 또는 능력(capability)')
    .option('--ledger-only', '원장이 채택한 행만(코드 시드·정책 전용 행 제외)')
    .option('--all', 'retired·removed 포함')
    .option('--json')
    .action((o: { provider?: string; lifecycle?: string; role?: string; ledgerOnly?: boolean; all?: boolean; json?: boolean }) => {
      const rows = (deps.list ?? hostList)({ provider: o.provider, lifecycle: o.lifecycle as HostLifecycle | undefined, role: o.role, ledgerOnly: o.ledgerOnly, all: o.all });
      write(o.json ? JSON.stringify(rows) : ['ID\tPROVIDER\tLIFECYCLE\tHEALTH\tREGISTRY\tSTATE\tSERVING\tUSD/H\tROLES\tSOURCE', ...rows.map(line)].join('\n'));
    });
  host.command('get <id>').description('host@1 한 행').option('--json')
    .action((id: string, o: { json?: boolean }) => {
      const r = (deps.get ?? hostGet)(id);
      if (!r) { write(o.json ? 'null' : `host ${id} — 원장에 없음`); process.exitCode = 1; return; }
      write(o.json ? JSON.stringify(r) : line(r));
    });
}
