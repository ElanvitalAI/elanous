// STATE-CONVERGE sim universe — every host is a temp HOME driven by the real python3 op program (the live path minus ssh):
// a fake `launchctl` keeps its env in $HOME/.launchctl-env, a fake install (~/.local/share/elanous/bin/elanous) prints the codex
// account list from $HOME/.accounts and pushes mirrors into the target's file. Expected values are literals (rule 11).
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { lintAgentDir, lintAgentYaml } from './agent-yaml.js';
import { parseStateConverge, revertConvergeEntry, runStateConverge, type ConvergePorts, type ConvergeSpec, type ConvergeTarget, type LedgerEntry } from './state-converge.js';

const REPO = resolve(import.meta.dir, '../../..');
const GUARDIAN = join(REPO, 'graphs', 'loop-agents', 'guardian');
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const PLIST = (args: string[], env: Record<string, string>) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>dev.elanous.els</string><key>ProgramArguments</key><array>${args.map(a => `<string>${a}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('')}</dict></dict></plist>
`;

function world(hosts: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'converge-')); roots.push(root);
  const bin = join(root, 'fakebin'); mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh
F="$HOME/.launchctl-env"; touch "$F"
case "$1" in
  getenv) grep "^$2=" "$F" | tail -1 | cut -d= -f2- ;;
  setenv) grep -v "^$2=" "$F" > "$F.t"; echo "$2=$3" >> "$F.t"; mv "$F.t" "$F" ;;
  unsetenv) grep -v "^$2=" "$F" > "$F.t"; mv "$F.t" "$F" ;;
  kickstart) echo "$3" >> "$HOME/.kickstarts" ;;
esac
exit 0
`);
  chmodSync(join(bin, 'launchctl'), 0o755);
  for (const h of hosts) {
    const home = join(root, h); const inst = join(home, '.local', 'share', 'elanous', 'bin'); mkdirSync(inst, { recursive: true });
    writeFileSync(join(inst, 'elanous'), `#!/bin/sh
case "$1 $2 $3 $4" in
  "brain relay resident --hq") echo resident=yes ;;
  "provider codex account list") cat "$HOME/.accounts" 2>/dev/null ;;
  "agent-mission mirror push "*) T="$SIMROOT/$4"; : > "$T/.accounts"; for a in $(grep -o 'name=[a-z]*' "$HOME/.accounts" | cut -d= -f2); do echo "  $a storeKey=openai-codex:$a  source=mirror" >> "$T/.accounts"; done ;;
  "side supervisor on ") mkdir -p "$HOME/Library/LaunchAgents"; printf '%s' '${PLIST(['/x/elanous', 'side', 'serve'], { PATH: '/usr/bin', COLORTERM: 'truecolor' }).replace(/'/g, '')}' > "$HOME/Library/LaunchAgents/dev.elanous.els.plist" ;;
esac
exit 0
`);
    chmodSync(join(inst, 'elanous'), 0o755);
  }
  const exec = (t: ConvergeTarget, program: string): string | null => {
    if (!hosts.includes(t.id)) return null; // a host that does not answer (ssh down)
    const r = spawnSync('python3', ['-'], { input: program, encoding: 'utf8', timeout: 20_000, env: { ...process.env, HOME: join(root, t.id), PATH: `${bin}:${process.env.PATH}`, SIMROOT: root } });
    return r.status === 0 ? r.stdout : null;
  };
  const home = (h: string, ...p: string[]) => join(root, h, ...p);
  const put = (h: string, rel: string, body: string) => { const p = home(h, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body); };
  const read = (h: string, rel: string) => (existsSync(home(h, rel)) ? readFileSync(home(h, rel), 'utf8') : null);
  return { root, exec, home, put, read };
}

function ports(w: ReturnType<typeof world>, at: string, ledgerHosts: string[], sent: Record<string, string> = {}, self?: string) {
  const posts: Array<{ key: string; to: string; body: string }> = []; const ladders: Array<{ det: string; obs: unknown[] }> = [];
  const p: ConvergePorts = {
    at, nowMs: Date.parse(at), stateRoot: w.root, ledgerHosts: () => ledgerHosts, selfHost: () => self ?? null, exec: (t, prog) => w.exec(t, prog), sent,
    mark: (k, v) => { sent[k] = v; }, post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
    ladder: (det, obs) => { ladders.push({ det, obs: [...obs] }); },
  };
  return { p, posts, ladders, sent };
}
const ledgerOf = (root: string): LedgerEntry[] => { const f = join(root, 'loop-agents', 'guardian', 'host-baseline', 'LEDGER.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l) as LedgerEntry) : []; };

test('guardian host-baseline (the shipped plugin YAML): synthetic drift on three hosts → converged E4 · backup · ledger · revert · down host = incident only', () => {
  const lint = lintAgentDir(GUARDIAN);
  expect(lint.errors).toEqual([]);
  const spec = lint.compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!;
  const w = world(['hostd', 'hostc', 'hostb']);
  // the 12-01 drift, synthesized: hostc pins the codex account (zshenv ⊕ launchctl) · its els plist has no COLORTERM · hostb has
  // no ACCESS_ONLY and no els server · hostc mirrors 2 of the owner's 3 accounts
  for (const h of ['hostd', 'hostc', 'hostb']) w.put(h, '.zshenv', 'export COLORTERM=truecolor\n');
  // WORKER-HOST-SSH-MESH-5-1: the shipped baseline calls the shared mesh op. The sim stands in for it (records the argv, exits 0).
  const mesh = join(w.root, 'fakebin', 'mesh-check');
  writeFileSync(mesh, '#!/bin/sh\necho "$@" >> "$SIMROOT/mesh-calls"\nexit 0\n');
  chmodSync(mesh, 0o755);
  for (const h of ['hostd', 'hostc', 'hostb']) symlinkSync(mesh, join(w.root, h, 'mesh-check'));
  w.put('hostd', '.accounts', 'default name=default storeKey=openai-codex\n  name=acct3 storeKey=openai-codex:acct3\n  name=acct2 storeKey=openai-codex:acct2\n');
  w.put('hostc', '.zshenv', 'export COLORTERM=truecolor\nexport ELANOUS_CODEX_ACCOUNT=acct3\nexport ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1\n');
  w.put('hostc', '.launchctl-env', 'ELANOUS_CODEX_ACCOUNT=acct3\nELANOUS_REMOTE_CODEX_ACCESS_ONLY=1\n');
  w.put('hostc', 'Library/LaunchAgents/dev.elanous.els.plist', PLIST(['/x/elanous', 'side', 'serve', '--http', '100.1.2.3:8790'], { PATH: '/usr/bin' }));
  w.put('hostc', '.accounts', '  default storeKey=openai-codex  source=mirror\n  acct3 storeKey=openai-codex:acct3  source=mirror\n');
  w.put('hostb', '.launchctl-env', '');
  w.put('hostb', '.accounts', '  default storeKey=openai-codex  source=mirror\n  acct3 storeKey=openai-codex:acct3  source=mirror\n  acct2 storeKey=openai-codex:acct2  source=mirror\n');

  const a = ports(w, '2026-12-01T01:00:00.000Z', ['hostc', 'hostb', 'hosta'], {}, 'hostd');
  const r = runStateConverge(spec, a.p);
  const st = Object.fromEntries(r.results.map(x => [`${x.target}:${x.item}`, x.status]));
  expect(r.unreachable).toEqual(['hosta']);
  expect(st['hostc:no-codex-account-pin-zshenv']).toBe('converged');
  expect(st['hostc:no-codex-account-pin-launchctl']).toBe('converged');
  expect(st['hostc:els-plist-colorterm']).toBe('pending-restart'); // disk fixed · no maintenance window → no restart
  expect(st['hostc:codex-mirror-complete']).toBe('converged');
  expect(st['hostb:remote-codex-access-only-zshenv']).toBe('converged');
  expect(st['hostb:remote-codex-access-only-launchctl']).toBe('converged');
  expect(st['hostb:els-server-installed']).toBe('converged');
  expect(st['hostb:els-server-http-remote']).toBe('no-fix'); // supervisor.ts --http is the FU — one card, not a fake fix
  expect(st['hostd:els-plist-colorterm']).toBe('ok'); // no els plist on self → not applicable, never drift
  expect(st['hostc:worker-ssh-mesh']).toBe('ok'); // YAML baseline invoked the shared mesh op (sense read: ok)
  expect(st['hostb:worker-ssh-mesh']).toBe('ok');
  expect(st['hostd:worker-ssh-mesh']).toBeUndefined(); // self is not a remote target
  expect(Object.keys(st).some(k => k.startsWith('hosta:'))).toBe(false); // the down host claims no drift
  // the target disk says so
  expect(w.read('hostc', '.zshenv')).toContain('# [converge no-codex-account-pin-zshenv 2026-12-01T01:00:00.000Z] export ELANOUS_CODEX_ACCOUNT=acct3');
  expect(w.read('hostc', '.launchctl-env')).toBe('ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1\n');
  expect(w.read('hostb', '.zshenv')).toBe('export COLORTERM=truecolor\nexport ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1\n');
  expect(w.read('hostc', 'Library/LaunchAgents/dev.elanous.els.plist')).toContain('<key>COLORTERM</key>');
  expect(w.read('hostc', '.accounts')!.split('\n').filter(l => l.includes('source=mirror'))).toHaveLength(3);
  expect(w.read('hostc', '.kickstarts')).toBeNull();
  const meshFile = join(w.root, 'mesh-calls');
  if (!existsSync(meshFile)) throw new Error('mesh-check stand-in was never executed — baseline did not invoke it');
  const meshCalls = readFileSync(meshFile, 'utf8').trim().split('\n');
  expect(meshCalls.filter(l => l.includes('--mode mesh-check') && l.includes('--host hostc') && l.includes('--peer hostd'))).toHaveLength(1);
  expect(meshCalls.filter(l => l.includes('--host hostb') && l.includes('--peer hostd'))).toHaveLength(1);
  expect(meshCalls.some(l => l.includes('--host hostd'))).toBe(false); // the baseline does not mesh-check itself
  // backup on the target ⊕ one ledger line per change
  expect(readdirSync(w.home('hostc')).filter(f => f.startsWith('.zshenv.converge-bak.'))).toHaveLength(1);
  const led = ledgerOf(w.root);
  expect(led.map(e => `${e.target}:${e.item}`).sort()).toEqual(['hostb:els-server-installed', 'hostb:remote-codex-access-only-launchctl', 'hostb:remote-codex-access-only-zshenv', 'hostc:els-plist-colorterm', 'hostc:no-codex-account-pin-launchctl', 'hostc:no-codex-account-pin-zshenv', 'hostd:codex-mirror-complete']);
  expect(led.find(e => e.item === 'no-codex-account-pin-launchctl')!.prev).toBe('acct3');
  // cards: the no-fix item per host · the REL notice for the pending restart · the KPI names what is left
  expect(a.posts.filter(p => p.to === 'OP').map(p => p.key)).toEqual(['state-converge:hostb:els-server-http-remote:nofix:2026-12-01']);
  expect(a.posts.filter(p => p.to === 'REL').map(p => p.body)).toEqual(['[수호자·기준선관 · 재기동 대기] hostc els 서버 plist 를 고쳤다(els-plist-colorterm · ∅ → truecolor · applies at next restart) — 다음 레일 재기동 때 적용.']);
  expect(r.kpi.ok).toBe(false);
  expect(r.kpi.value).toBe('호스트 3/4 (미응답 hosta) · 어긋남 남음 1 (hostb:els-server-http-remote) · 수렴 7');
  expect((a.ladders.find(l => l.det === 'baseline-probe')!.obs as Array<{ subject: string; normal: boolean }>).filter(o => !o.normal).map(o => o.subject)).toEqual(['hosta']);

  // second sweep: idempotent — nothing new on disk, no new ledger line, the card throttled
  const b = ports(w, '2026-12-01T02:00:00.000Z', ['hostc', 'hostb', 'hosta'], a.sent, 'hostd');
  const r2 = runStateConverge(spec, b.p);
  expect(r2.results.filter(x => x.status !== 'ok').map(x => `${x.target}:${x.item}:${x.status}`)).toEqual(['hostb:els-server-http-remote:no-fix']);
  expect(ledgerOf(w.root)).toHaveLength(7);
  expect(b.posts).toEqual([]);

  // revert = the ledger line's backup / previous value, on its target
  const exec = (h: string) => (prog: string) => w.exec({ id: h, self: false }, prog);
  expect(revertConvergeEntry(led.find(e => e.item === 'no-codex-account-pin-zshenv')!, exec('hostc'))).toBe(true);
  expect(revertConvergeEntry(led.find(e => e.item === 'no-codex-account-pin-launchctl')!, exec('hostc'))).toBe(true);
  expect(w.read('hostc', '.zshenv')).toBe('export COLORTERM=truecolor\nexport ELANOUS_CODEX_ACCOUNT=acct3\nexport ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1\n');
  expect(w.read('hostc', '.launchctl-env')).toContain('ELANOUS_CODEX_ACCOUNT=acct3');
}, 30_000); // Two sweeps and the revert spawn local Python and shell subprocesses.

// ── generality: another (fake) plugin uses the same kind with its own rights profile ────────────────────────────────────

const JANITOR_RIGHTS = `rights:
  default: allow
  deny:
    money: { to: CROWN, rules: [{ re: 'compute\\s+instances\\s+create', why: new VM }] }
    security: { to: OP, rules: [{ re: '(TOKEN|SECRET)\\w*\\s*=', why: secret into config }] }
    irreversible: { to: OP, rules: [{ re: '\\brm\\s+-[a-z]*[rf]', why: delete }] }
`;
const janitorSpec = (items: string) => `ledger: '{stateRoot}/janitor/LEDGER.jsonl'
targets: { self: box, hosts: [far] }
items:
${items}`;
const fakeAgent = (dir: string) => `apiVersion: elanous/loop-agent@3
manifest: { name: janitor, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate, state-converge], facts: [] }, provides: { agent: janitor, kpis: [drift] } }
identity: { id: janitor, soul: soul.md }
soul: { purpose: keep the boxes tidy, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }
supervisor: { duty: landing }
policies: { drift_max: 0, every: 30, ttl: 5, sla: 60 }
kpis: [{ name: drift, at_most: $policies.drift_max }]
wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] } } } }
body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }
subs:
  - id: tidy
    node: s
    duty: tidy boxes
    actions: [converge, tidy-card]
    kpi: { text: drift 0, name: drift, at_most: $policies.drift_max }
    every_min: $policies.every
    ttl_min: $policies.ttl
    kind: state-converge
    state_converge: { spec: tidy.yaml, rights: rights.yaml, action: converge, card_action: tidy-card }
    detectors:
      - { id: baseline-drift, normal: tidy, normalize: [converge], escalate: { to: l0, sla_min: $policies.sla } }
      - { id: baseline-probe, normal: answers, normalize: [], escalate: { to: l0, sla_min: $policies.sla } }
# ${dir}
`;

test('generic kind: a fake janitor plugin lints with its own spec ⊕ rights files · one YAML item = one more check (code 0)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'janitor-')); roots.push(dir);
  writeFileSync(join(dir, 'soul.md'), '# janitor\n'); writeFileSync(join(dir, 'rights.yaml'), JANITOR_RIGHTS);
  writeFileSync(join(dir, 'tidy.yaml'), janitorSpec(`  - { id: motd, sense: { file-env: { file: ~/.profile, var: MOTD } }, expect: { equals: hi }, fix: { file-env: { file: ~/.profile, var: MOTD, value: hi } } }\n`));
  const a = lintAgentYaml(fakeAgent(dir), dir);
  expect(a.errors).toEqual([]);
  expect(a.compiled!.subs[0]!.stateConverge!.items.map(i => i.id)).toEqual(['motd']);
  writeFileSync(join(dir, 'tidy.yaml'), janitorSpec(`  - { id: motd, sense: { file-env: { file: ~/.profile, var: MOTD } }, expect: { equals: hi }, fix: { file-env: { file: ~/.profile, var: MOTD, value: hi } } }\n  - { id: lang, sense: { file-env: { file: ~/.profile, var: LANG } }, expect: { equals: C.UTF-8 } }\n`));
  expect(lintAgentYaml(fakeAgent(dir), dir).compiled!.subs[0]!.stateConverge!.items.map(i => i.id)).toEqual(['motd', 'lang']);
  // a deny-list profile only: default must be allow · unknown categories refused
  writeFileSync(join(dir, 'rights.yaml'), 'rights: { default: deny, deny: { money: { rules: [x] }, security: { rules: [x] }, irreversible: { rules: [x] }, fun: { rules: [x] } } }\n');
  const bad = lintAgentYaml(fakeAgent(dir), dir).errors.join(' | ');
  expect(bad).toContain('default must be allow');
  expect(bad).toContain('deny.fun: only money · security · irreversible');
});

test('deny list blocks money · security · irreversible (lint error ⊕ never run ⊕ one card to the decider) · an allowed ssh restart behind an open gate runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'janitor-')); roots.push(dir);
  writeFileSync(join(dir, 'rights.yaml'), JANITOR_RIGHTS);
  const items = `  - { id: vm, sense: { file-exists: { file: ~/vm-up } }, expect: { equals: true }, fix: { run: { argv: [gcloud, compute, instances, create, big] } } }
  - { id: token, sense: { file-env: { file: ~/.zshenv, var: GH_TOKEN } }, expect: { present: true }, fix: { file-env: { file: ~/.zshenv, var: GH_TOKEN, value: abc } } }
  - { id: purge, sense: { file-exists: { file: ~/data } }, expect: { absent: true }, fix: { run: { argv: [rm, -rf, ~/data] } } }
  - id: svc
    on: remote
    sense: { file-exists: { file: ~/svc.conf } }
    expect: { equals: true }
    fix: { run: { argv: [sh, -c, 'echo on > ~/svc.conf'], backup: [~/svc.old] } }
    applies: next-restart
    restart: { gate: { sense: { file-exists: { file: ~/maint } }, expect: { equals: true } }, fix: { run: { argv: [launchctl, kickstart, -k, svc] } } }
`;
  writeFileSync(join(dir, 'tidy.yaml'), janitorSpec(items));
  const parsed = parseStateConverge({ spec: 'tidy.yaml', rights: 'rights.yaml', action: 'converge', card_action: 'tidy-card' }, dir, v => (typeof v === 'number' ? v : null), { actions: ['converge', 'tidy-card'], detectors: ['baseline-drift', 'baseline-probe'] }, 'state_converge');
  expect(parsed.errors.filter(e => e.includes('is denied by rights')).map(e => e.match(/\((money|security|irreversible):/u)![1])).toEqual(['money', 'security', 'irreversible']);
  const spec = parsed.spec as ConvergeSpec;
  const w = world(['box', 'far']);
  w.put('box', 'data', 'keep me'); w.put('far', 'data', 'keep me'); w.put('far', 'maint', '1'); w.put('far', 'svc.old', 'old');
  const a = ports(w, '2026-12-01T03:00:00.000Z', []);
  const r = runStateConverge(spec, a.p);
  const st = Object.fromEntries(r.results.map(x => [`${x.target}:${x.item}`, x.status]));
  expect([st['box:vm'], st['box:token'], st['box:purge'], st['far:vm'], st['far:token'], st['far:purge']]).toEqual(['denied', 'denied', 'denied', 'denied', 'denied', 'denied']);
  expect([w.read('box', 'data'), w.read('far', 'data'), w.read('box', '.zshenv')]).toEqual(['keep me', 'keep me', null]); // nothing ran
  expect(a.posts.map(p => `${p.to} ${p.key}`).sort()).toEqual([
    'CROWN state-converge:box:vm:deny:2026-12-01', 'CROWN state-converge:far:vm:deny:2026-12-01',
    'OP state-converge:box:purge:deny:2026-12-01', 'OP state-converge:box:token:deny:2026-12-01',
    'OP state-converge:far:purge:deny:2026-12-01', 'OP state-converge:far:token:deny:2026-12-01']);
  // the allowed remote change ⊕ its restart (gate = the maintenance marker on that host) ran there
  expect(st['far:svc']).toBe('converged');
  expect(w.read('far', 'svc.conf')).toBe('on\n');
  expect(w.read('far', '.kickstarts')).toBe('svc\n');
  expect(ledgerOf(w.root)).toEqual([]); // janitor writes its own ledger
  const jl = readFileSync(join(w.root, 'janitor', 'LEDGER.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as LedgerEntry);
  expect(jl.map(e => `${e.target}:${e.item}:${e.ok}`)).toEqual(['far:svc:true', 'far:svc:restart:true']);
  expect(jl[0]!.backup.map(b => b[0])).toEqual([w.home('far', 'svc.old')]);
});

// ── dirs sense (HOST-DIR-POLICY-YAML · 대표 12-01 09:4x «원격 디렉토리 정책부터» — cc2·cx4 류 루트 얼룩 방지) ──

test('dirs sense: 허용 뿌리·dot·파일·심볼릭 건너뛰고 창 밖 낡은 것 무시 — 새 루트 디렉토리 «N: 이름» no-fix 카드 · 스로틀 · shipped home-dirs-new', () => {
  const lint = lintAgentDir(GUARDIAN);
  expect(lint.errors).toEqual([]);   // shipped 정책 YAML 을 포함한 lint
  const shipped = lint.compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!;
  const shippedItem = shipped.items.find(i => i.id === 'home-dirs-new')!;
  expect(shippedItem.on).toBe('all');   // 전 호스트(본부 ⊕ 연방 원장)
  expect(shippedItem.sense).toMatchObject({ kind: 'dirs', root: '~', window_h: 24 });
  expect(shippedItem.sense.allow).toContain('worktrees');
  expect(shippedItem.sense.allow).toContain('Library');   // macOS 기본 뿌리 — 첫 시험의 hostc 픽스처도 Library
  expect(shippedItem.fix).toBe(null);   // fix 없음 = 살아 있는 작업 보존 · 칸마다 사람/수호자 처분
  // parse 엄격: allow 필수 · window_h 양수 필수
  const dir = mkdtempSync(join(tmpdir(), 'dirpol-')); roots.push(dir);
  writeFileSync(join(dir, 'rights.yaml'), JANITOR_RIGHTS);
  const parse = (item: string) => {
    writeFileSync(join(dir, 'spec.yaml'), `ledger: '{stateRoot}/dirpol/LEDGER.jsonl'\ntargets: { self: box, hosts: [far] }\nitems:\n${item}`);
    return parseStateConverge({ spec: 'spec.yaml', rights: 'rights.yaml', action: 'converge', card_action: 'dirpol-card' }, dir, (v: unknown) => (typeof v === 'number' ? v : null), { actions: ['converge', 'dirpol-card'], detectors: ['baseline-drift', 'baseline-probe'] }, 'state_converge');
  };
  const item = (dirs: string) => `  - id: root-dirs\n    why: 루트 생성 금지\n    sense:\n      dirs: ${dirs}\n    expect: { equals: 0 }\n`;
  expect(parse(item(`{ root: '~', window_h: 24 }`)).errors.join(' | ')).toContain('dirs.allow');
  expect(parse(item(`{ root: '~', window_h: 0, allow: [worktrees] }`)).errors.join(' | ')).toContain('window_h');
  const good = parse(item(`{ root: '~', window_h: 24, allow: [worktrees, Library] }`));
  expect(good.errors).toEqual([]);
  const spec = good.spec as ConvergeSpec;
  // 시뮬 우주: 허용 뿌리·dot·파일·심볼릭·창 밖 낡은 것은 조용 — 방금 생긴 루트 얼룩만 «N: 이름» 카드
  const w = world(['box', 'far']);
  w.put('box', 'worktrees/cell-a/.keep', '');                       // 허용 뿌리 아래 체크아웃
  w.put('box', 'Library/Preferences/dev.elanous.els.plist', 'p');   // 허용된 macOS 뿌리
  w.put('box', '.cache/tool-state', 's');                           // dot = 도구 상태 → 건너뛰기
  w.put('box', 'loose.txt', 'a file, not a dir');                   // 파일 → 건너뛰기
  symlinkSync('worktrees', w.home('box', 'aliased-root'));         // 심볼릭 → 건너뛰기
  w.put('box', 'old-bench/.keep', '');                              // 창 밖(낡은) — 위반 아님
  const t = Date.now() / 1000 - 48 * 3600;
  utimesSync(w.home('box', 'old-bench'), t, t);
  w.put('box', 'cc2-axisG/.keep', '');                              // 새 위반(방금 생긴 루트 얼룩)
  w.put('far', 'Library/LaunchAgents/x', 'x');                      // 허용
  w.put('far', 'cx4-scratch/.keep', '');                            // 새 위반(원격 탭 얼룩)
  const a = ports(w, '2026-12-01T04:00:00.000Z', [], {}, 'box');
  const r = runStateConverge(spec, a.p);
  const st = Object.fromEntries(r.results.map(x => [`${x.target}:${x.item}`, x.status]));
  expect(st['box:root-dirs']).toBe('no-fix');
  expect(st['far:root-dirs']).toBe('no-fix');
  expect(r.results.find(x => x.target === 'box' && x.item === 'root-dirs')!.before).toBe('1: cc2-axisG');   // 카드에 실릴 값
  expect(r.results.find(x => x.target === 'far' && x.item === 'root-dirs')!.before).toBe('1: cx4-scratch');
  expect(a.posts.map(p => p.key)).toEqual(['state-converge:box:root-dirs:nofix:2026-12-01', 'state-converge:far:root-dirs:nofix:2026-12-01']);
  expect(a.posts[0]!.body).toContain('cc2-axisG');
  expect(existsSync(join(w.root, 'dirpol', 'LEDGER.jsonl'))).toBe(false);   // fix 없음 = 원장 한 줄도 없다
  const b = ports(w, '2026-12-01T05:00:00.000Z', [], a.sent, 'box');
  runStateConverge(spec, b.p);
  expect(b.posts).toEqual([]);   // card_every_h 스로틀: 1시간 뒤 같은 카드 재발송 없음
  // 낡으면 조용: mtime 가 창 밖으로 나가면 위반 아니다
  utimesSync(w.home('box', 'cc2-axisG'), t, t);
  utimesSync(w.home('far', 'cx4-scratch'), t, t);
  const c = ports(w, '2026-12-01T06:00:00.000Z', [], {}, 'box');
  const r3 = runStateConverge(spec, c.p);
  expect(Object.fromEntries(r3.results.map(x => [`${x.target}:${x.item}`, x.status]))['box:root-dirs']).toBe('ok');
  expect(c.posts).toEqual([]);
});

test('guardian home dirs merges shipped host layout without hiding a new violation', () => {
  const spec = lintAgentDir(GUARDIAN).compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!;
  const item = spec.items.find(i => i.id === 'home-dirs-new')!;
  expect(item.sense.allow).toContain('elanous');
  expect(item.sense.allow).toContain('fleet-repo');
  expect(item.sense.allow).toContain('fleet-work');
  expect(item.sense.allow).toContain('.codex');
  const w = world(['box']);
  w.put('box', 'elanous/.keep', '');
  w.put('box', 'fleet-repo/.keep', '');
  w.put('box', 'fleet-work/.keep', '');
  w.put('box', 'unexpected-new-dir/.keep', '');
  const p = ports(w, '2026-12-01T04:00:00.000Z', [], {}, 'box');
  const r = runStateConverge({ ...spec, items: [item] }, p.p);
  expect(r.results[0]!.before).toBe('1: unexpected-new-dir');
  expect(r.results[0]!.status).toBe('no-fix');
});
