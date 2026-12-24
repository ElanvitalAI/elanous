// KIT ops-work · census — «인지될 때마다» 장치 (대표 12-01 12:5x «하나씩 인지될 때마다 바꾸고» · 세계 원장 원칙 «미등록 실행 = 이상»).
//
// S: 운영 스크립트 239개 중 무엇이 지금 도는지는 crontab · launchd · 프로세스 표를 사람이 grep 해야 알았다.
// C: 원장에 없는 스크립트가 돌아도 아무 사건이 없었다 — 이전이 «한 번에 다» 가 아니면 잊힌다.
// Q: 원장 밖 실행을 보는 즉시 주인에게 «이것을 원장에 올려라» 가 가게 하려면?
// A: 한 틱 = 세 출처(crontab 줄 · launchd ProgramArguments · ps 명령 줄)에서 seat-state/*/tools 스크립트 경로를 뽑고 →
//    원장에 있는 경로(그래프 노드가 호출하는 도구와 그 하위 도구 ⊕ 허용 목록)를 빼고 → 남은 경로마다 사건 `unregistered-ops-script:<path>`(주인 GUARDIAN ·
//    구독 OP · 연락 지도) 를 연다. 사건 본문 = 출처 ⊕ 제안 주인(ops-work.yaml census.owners) ⊕ 1단계 처방(host-schedule-run 레시피로
//    감싸 등록 → 즉시 원장 편입) ⊕ 2단계(그래프로 다듬기). 한 틱 상한(max_per_tick) — 나머지는 다음 틱.
//
// 세 얼굴: 관측 = 사건 원장(kit/incident) ⊕ 그래프 런 출력(발견 전부) / 판단 근거 = ops-work.yaml census ⊕ 그래프 노드 입력 /
//   수복과 인계 = 수호자 사건 → 제안 주인 카드 → 등록되면 다음 틱에 사건이 해소된다(resolve).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listOpsWork, loadOpsWorkPolicy, type OpsWorkEntry, type OpsWorkPolicy } from './index.js';
import { startedHere } from '../../version/node-script.js';

export type CensusSource = 'crontab' | 'launchd' | 'process';
export interface CensusSighting { readonly path: string; readonly source: CensusSource; readonly line: string }
export interface CensusFinding extends CensusSighting { readonly proposedOwner: string; readonly key: string }

/** `~/x` · `$HOME/x` · `~/x` → one absolute spelling under `home` (so the same script from two sources is one finding). */
export function normalizeScriptPath(raw: string, home: string): string {
  return raw.replace(/^~(?=\/)/u, home).replace(/^\$HOME(?=\/)/u, home);
}

/** Every ops-script path in one text (crontab line · plist args · ps command) — the policy's script pattern. */
export function scriptPaths(text: string, policy: OpsWorkPolicy, home: string): string[] {
  const re = new RegExp(policy.census.scriptPattern.source, 'gu');
  return [...new Set([...text.matchAll(re)].map(m => normalizeScriptPath(m[0], home)))];
}

/** The proposed owner of a script path — the first census.owners rule matching its file name, else owner_default. */
export function proposedOwner(path: string, policy: OpsWorkPolicy): string {
  const name = path.split('/').at(-1) ?? path;
  return policy.census.owners.find(o => o.match.test(name))?.owner ?? policy.census.ownerDefault;
}

/** Paths the ledger knows: tools graph nodes call (`uses`) ⊕ the policy allow list ⊕ — through
 *  `read` — every seat-state tool those scripts call in turn (static closure: a sibling file name or a full seat-state path on a
 *  non-comment line). A registered graph's helpers are not «unregistered» (review #41316 MF2 · rail-now.sh · grok-mirror-once.sh ·
 *  land-name-diff-check.py · enqueue-*-preflight.sh → enqueue-*-remote.sh · isolation-merge-check.sh). `read` null = no closure. */
export function registeredPaths(entries: readonly OpsWorkEntry[], policy: OpsWorkPolicy, vars: { seatState: string; home: string },
  read: ((path: string) => string | null) | null = liveRead): Set<string> {
  const ex = (p: string) => normalizeScriptPath(p.replaceAll('{seatState}', vars.seatState), vars.home);
  // As in guardian adoption, replaces identifies legacy paths to watch. Only actual uses seed the graph helper closure.
  const known = new Set([...entries.flatMap(e => e.uses.map(ex)), ...policy.census.allow.map(ex)]);
  if (!read) return known;
  const queue = [...known];
  for (let guard = 0; queue.length && guard < 500; guard++) {
    const path = queue.shift()!;
    const body = read(path);
    if (body === null) continue;
    const code = body.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
    const dir = path.slice(0, path.lastIndexOf('/'));
    const found = new Set<string>([...scriptPaths(code, policy, vars.home)]);
    for (const m of code.matchAll(/(?<![A-Za-z0-9_.-])([A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:sh|py|ts|mjs))(?![A-Za-z0-9_.-])/gu)) {
      const sibling = `${dir}/${m[1]}`;
      if (read(sibling) !== null) found.add(sibling);
    }
    for (const f of found) if (!known.has(f)) { known.add(f); queue.push(f); }
  }
  return known;
}
const liveRead = (path: string): string | null => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

/** Pure: sightings → findings (unregistered only · one per path · first source wins · stable order by path). */
export function censusFindings(sightings: readonly CensusSighting[], registered: ReadonlySet<string>, policy: OpsWorkPolicy): CensusFinding[] {
  const seen = new Map<string, CensusFinding>();
  for (const s of sightings) {
    if (registered.has(s.path) || seen.has(s.path)) continue;
    seen.set(s.path, { ...s, proposedOwner: proposedOwner(s.path, policy), key: `${policy.census.incident.keyPrefix}${s.path}` });
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** Sightings from the three sources (each read fails soft to nothing — an unreadable source is reported, not guessed). */
export interface CensusReaders { crontab(): string | null; launchd(): string[] | null; processes(): string | null }
export function collectSightings(readers: CensusReaders, policy: OpsWorkPolicy, home: string): { sightings: CensusSighting[]; unread: CensusSource[] } {
  const sightings: CensusSighting[] = []; const unread: CensusSource[] = [];
  const cron = readers.crontab();
  if (cron === null) unread.push('crontab');
  else for (const line of cron.split('\n')) { const t = line.trim(); if (!t || t.startsWith('#')) continue; for (const path of scriptPaths(t, policy, home)) sightings.push({ path, source: 'crontab', line: t.slice(0, 300) }); }
  const plists = readers.launchd();
  if (plists === null) unread.push('launchd');
  else for (const args of plists) for (const path of scriptPaths(args, policy, home)) sightings.push({ path, source: 'launchd', line: args.slice(0, 300) });
  const ps = readers.processes();
  if (ps === null) unread.push('process');
  else for (const line of ps.split('\n')) for (const path of scriptPaths(line, policy, home)) sightings.push({ path, source: 'process', line: line.trim().slice(0, 300) });
  return { sightings, unread };
}

export const liveCensusReaders = (home = homedir()): CensusReaders => ({
  crontab: () => { try { return execFileSync('crontab', ['-l'], { encoding: 'utf8', timeout: 10_000 }); } catch { return null; } },
  launchd: () => {
    const dir = join(home, 'Library', 'LaunchAgents');
    if (!existsSync(dir)) return [];
    try {
      return readdirSync(dir).filter(f => f.endsWith('.plist')).map(f => {
        try { return execFileSync('plutil', ['-convert', 'json', '-o', '-', join(dir, f)], { encoding: 'utf8', timeout: 10_000 }); } catch { return ''; }
      });
    } catch { return null; }
  },
  processes: () => { try { return execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }); } catch { return null; } },
});

export interface CensusTick { readonly findings: readonly CensusFinding[]; readonly raised: readonly { key: string; outcome: string }[]; readonly deferred: number; readonly unread: readonly CensusSource[]; readonly resolved: readonly string[] }

/** One tick: findings → up to max_per_tick incidents (owner GUARDIAN) · open census incidents whose path is now registered or no
 *  longer seen are resolved. The raise / resolve / open-keys ports are kit/incident live in production. */
export function censusTick(input: {
  sightings: readonly CensusSighting[]; unread: readonly CensusSource[]; registered: ReadonlySet<string>; policy: OpsWorkPolicy;
  openKeys: () => string[]; raise: (f: CensusFinding, detail: string) => string; resolve: (key: string, why: string) => void;
}): CensusTick {
  const { policy } = input;
  const findings = censusFindings(input.sightings, input.registered, policy);
  const raised: { key: string; outcome: string }[] = [];
  for (const f of findings.slice(0, policy.census.incident.maxPerTick)) {
    const detail = `원장에 없는 운영 스크립트 실행 ${f.path} (출처 ${f.source}: ${f.line.slice(0, 120)}) · 제안 주인 ${f.proposedOwner} — ` +
      `1단계 = host-schedule-run 레시피로 감싸 등록(eln schedule migrate --to-triggers --out → 그 YAML 에 ops: { owner: ${f.proposedOwner}, purpose, replaces: [이 경로] } → eln loop trigger register) · ` +
      `2단계 = 단계 노드 그래프로 다듬기(graphs/ops · docs/conductor/OPS-SCRIPTS-TO-GRAPHS.md)`;
    raised.push({ key: f.key, outcome: input.raise(f, detail) });
  }
  const live = new Set(findings.map(f => f.key));
  const resolved: string[] = [];
  // only when every source was read — an unread crontab must not «resolve» what it could not see
  if (!input.unread.length) for (const key of input.openKeys()) {
    if (!key.startsWith(policy.census.incident.keyPrefix) || live.has(key)) continue;
    input.resolve(key, 'registered in the ops ledger or no longer running');
    resolved.push(key);
  }
  return { findings, raised, deferred: Math.max(0, findings.length - raised.length), unread: input.unread, resolved };
}

if (startedHere(import.meta)) {
  const policy = loadOpsWorkPolicy();
  const home = homedir();
  const stateRoot = process.env.ELANOUS_STATE_DIR || (await import('../../instance/resolve.js')).effectiveInstanceRoot();
  const seatState = (await import('../../loops/trigger-cli.js')).seatStateRoot();
  const roots = policy.census.extraRoots.map(r => r.replaceAll('{seatState}', seatState));
  const registered = registeredPaths(listOpsWork(undefined, roots), policy, { seatState, home });
  const { sightings, unread } = collectSightings(liveCensusReaders(home), policy, home);
  const live = await import('../incident/live.js'); const kit = await import('../incident/index.js');
  const io = live.liveIncidentIo(stateRoot, live.msgStoreMail('GUARDIAN'));
  const tick = censusTick({ sightings, unread, registered, policy,
    openKeys: () => (io ? kit.readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key) : []),
    raise: (f, detail) => (io ? kit.raise(io, { key: f.key, owner: policy.census.incident.owner, severity: policy.census.incident.severity, detail, by: 'graph:ops-script-census' }, new Date()).outcome : 'no-policy'),
    resolve: (key, why) => { if (io) kit.resolve(io, key, { by: 'graph:ops-script-census', why }, new Date()); } });
  console.log(JSON.stringify({ outcome: unread.length ? 'partial' : 'ok', findings: tick.findings.length, raised: tick.raised, deferred: tick.deferred, resolved: tick.resolved, unread: tick.unread,
    sample: tick.findings.slice(0, 20).map(f => `${f.source} ${f.path} → ${f.proposedOwner}`) }));
}
