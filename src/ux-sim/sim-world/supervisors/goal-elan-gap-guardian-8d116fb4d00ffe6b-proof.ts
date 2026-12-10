// GOAL-ELAN-GAP-GUARDIAN-8D116FB4D00FFE6B-PROOF — the parent contract scene.
// Replays: host-baseline drift on four hosts, nine items, zero converges, and the
// table offers host-converge. The real pulse (runResidentPulse) is the entry.
// A pick of that action moves the breached KPI. The brain stops naming baseline-converge.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import type { SimWorldScenario } from '../types.js';

const T0 = new Date('2026-11-27T10:00:00.000Z');
const MIN = 60_000;
const at = (m: number) => new Date(T0.getTime() + m * MIN);

const HOSTS = ['minim5', 'msb1', 'minih', 'mbp'] as const;
const NAMED = [
  'minim5:remote-codex-access-only-zshenv',
  'minim5:remote-codex-access-only-launchctl',
  'minim5:els-server-installed',
  'msb1:remote-codex-access-only-zshenv',
  'msb1:remote-codex-access-only-launchctl',
  'msb1:els-server-installed',
  'minih:colorterm-zshenv',
  'mbp:colorterm-zshenv',
  'hq:colorterm-zshenv',
] as const;

function convergePorts() {
  return {
    exec: (t: { id: string }, program: string) => {
      const raw = program.match(/ARGS = '([^']+)'/)?.[1] ?? '';
      const args = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as { op?: string; senses?: Array<{ file?: string }> };
      if (args.op === 'senses' && Array.isArray(args.senses)) {
        return JSON.stringify({ values: args.senses.map((s) => {
          const blob = JSON.stringify(s);
          const item = NAMED.find((k) => k.startsWith(`${t.id}:`))?.split(':')[1] ?? '';
          const hit = !!item && blob.includes(item);
          if (!hit) {
            if (blob.includes('absent')) return null;
            if (blob.includes('dirs')) return 0;
            if (blob.includes('count')) return 1;
            if (blob.includes('true')) return true;
            if (blob.includes('contains') || blob.includes('ProgramArguments')) return '--http';
            return 'truecolor';
          }
          return null;
        }) });
      }
      return JSON.stringify({ ok: true, value: 'ok', line: 'fixed' });
    },
    ledgerHosts: () => [...HOSTS],
    selfHost: () => 'hq',
    appendLedger: () => {},
  };
}

function deps(root: string, now: Date): PulseDeps {
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const probes: HostProbe[] = [
    { host: 'msb1', reachable: true, load1: 4, ncpu: 32 },
    { host: 'minim5', reachable: true, load1: 1.9, ncpu: 18 },
    { host: 'minih', reachable: true, load1: 3.8, ncpu: 14 },
    { host: 'mbp', reachable: true, load1: 4.7, ncpu: 18 },
  ];
  const post = () => 1;
  const view = (): GuardianView => ({ now, probes, procs: new Map([['msb1', []]]), registry: new Map(), ready: null, hands: null });
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} };
  return {
    stateRoot: root,
    now,
    memory,
    probes: () => probes,
    fuelSnapshot: () => ({ ts: now.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 20, status: 'ok' }] }),
    credentials: () => [],
    scanSecrets: () => [],
    refreshFuel: () => {},
    supervisors: () => [{ id: 'op-pulse', owner: 'OP', everyMin: 10, lastAt: new Date(now.getTime() - 3 * MIN).toISOString(), lastStatus: 'done', badSince: null, via: 'trigger' as const }],
    post,
    heavy: () => ({ view: view(), ports, close: () => {} }),
    beat: () => {},
    converge: convergePorts,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-GAP-GUARDIAN-8D116FB4D00FFE6B-PROOF',
  title: '어긋남 9건의 표가 host-converge를 내고 고른 한 건이 KPI를 움직인다',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'elan-gap-guardian-'));
    const first = runResidentPulse(deps(root, T0));
    const choices = first.elan?.facet.organChoices.filter((c) => c.action === 'host-converge') ?? [];
    const before = first.elan?.facet.kpis.find((k) => k.name === 'host_baseline_drift')?.reading;
    const offered = choices.length >= 9
      && choices.some((c) => c.target.startsWith('minim5:'))
      && choices.some((c) => c.target.startsWith('msb1:'));
    const drifted = !!before && before.kind === 'value' && before.value >= 9;
    const picked = choices[0];
    if (!picked) {
      return { ok: false, reason: 'host-converge-missing', diff: `choices=${choices.length}` };
    }
    mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'guardian', 'elan-picks.json'), JSON.stringify({ at: at(61).toISOString(), picks: [picked] }));
    const second = runResidentPulse(deps(root, new Date(at(61).getTime() + 1000)));
    const moved = second.elan?.ranPicks.some((p) => p.startsWith(`host-converge ${picked.target}`) && p.includes(' → ok ')) === true
      && second.elan?.facet.pickResults[`${picked.action}:${picked.target}`]?.ok === true;
    const namedBaseline = second.elan?.facet.organChoices.some((c) => c.action === 'baseline-converge') === true;
    ctx.recorder.event('goal-elan-gap-guardian-proof', {
      choices: choices.length,
      before: before && before.kind === 'value' ? before.value : null,
      target: picked.target,
      moved,
      namedBaseline,
    });
    if (offered && drifted && moved && !namedBaseline) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-converge-still-missing',
      diff: `offered=${offered} drifted=${drifted} moved=${moved} namedBaseline=${namedBaseline}`,
    };
  },
}];
