// Partial evidence: local probe failures and offline-host handoff through the guardian ladder.
import { failureClassOf, isTransportFail, loadHostObservationPolicy, selfProbe } from '../../../kit/host-liveness/observations.js';
import { loadHostHealPolicy, runHostHeal, tcpAfterOf, type HealPorts } from '../../../kit/host-liveness/host-heal-act.js';
import { loadSuperCoverPolicy, superCoverTick, type CoverPorts } from '../../../kit/elan-organ/super-cover.js';
import type { OwedRx } from '../../../kit/elan-organ/rx-actor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELANGRAM-SSH-DOWN-HEAL-PROOF',
  title: 'Local SSH errors and an offline host follow distinct guardian paths',
  async run(ctx) {
    const policy = loadHostObservationPolicy();
    const now = new Date('2026-12-18T00:00:00Z');
    const probe = (code: string, tailnet: 'online' | 'offline') => selfProbe('elangram', policy, now, {
      tailnet: () => tailnet, lanIp: () => null,
      ssh: (() => ({ status: null, stderr: '', error: Object.assign(new Error('spawn failed'), { code }) })) as never,
    }).find(row => row.signal === 'ssh')!;
    const broken = probe('ENOENT', 'offline');
    const timeout = probe('ETIMEDOUT', 'online');
    const offline = selfProbe('elangram', policy, now, {
      tailnet: () => 'offline', lanIp: () => null,
      ssh: (() => ({ status: 255, stderr: 'port 22: Connection timed out' })) as never,
    });
    const events: { event: string }[] = [...offline];
    const hands: string[] = [];
    let rx: OwedRx | null = null;
    const ports: HealPorts = {
      reup: () => ({ ok: false, detail: 'no LAN path' }),
      routeAway: () => ({ ok: false, detail: 'not called' }),
      delegate: (host, due, why) => {
        hands.push(`${host} ${due} ${why}`);
        rx = { kind: 'rx', id: `host-heal:${host}:delegate:2026-12-18`, elan: 'HOST-LIVENESS', kpi: 'host_health', symptom: `${host} down — ${why}`,
          actor: 'RES', door: 'host-heal delegate', due, verify: `probe:host-health:${host}=ready`, succession: [], step: 0,
          status: 'open', at: now.toISOString(), organ: 'guardian' };
        return true;
      },
      record: rows => { events.push(...rows); },
    };
    const ssh = offline.find(row => row.signal === 'ssh')!;
    const cls = failureClassOf(ssh);
    const run = () => runHostHeal({ now, stateRoot: ctx.universeRoot, policy: loadHostHealPolicy(), downHealth: 'down', events, ports,
      hosts: [{ host: 'elangram', health: 'down', downSince: now.toISOString(), lanAddress: null,
        evidence: cls ? { class: cls, alt: 'none', at: ssh.at } : null }] });
    const first = run(); const second = run();
    const lanProbe = selfProbe('windows-sim', policy, now, {
      tailnet: () => 'offline', lanIp: () => '192.168.7.25',
      ssh: ((_cmd: string, args: string[]) => args.some(a => a.startsWith('HostName='))
        ? { status: 0, stderr: '' } : { status: 255, stderr: 'port 22: Connection timed out' }) as never,
    }).find(row => row.signal === 'ssh')!;
    const attempts: string[] = []; const lanEvents: { event: string }[] = [];
    const lanRun = runHostHeal({ now, stateRoot: ctx.universeRoot + '/lan', policy: loadHostHealPolicy(), downHealth: 'down', events: lanEvents,
      ports: { ...ports, reup: (host, lan) => { attempts.push(`${host} ${lan}`); return { ok: false, detail: 'repair failed' }; },
        record: rows => { lanEvents.push(...rows); } },
      hosts: [{ host: 'windows-sim', health: 'down', downSince: now.toISOString(), lanAddress: null,
        evidence: { class: 'tailnet-offline', alt: /alt=(\S+)/u.exec(lanProbe.detail ?? '')?.[1] ?? null, at: lanProbe.at } }] });
    const lanHands: string[] = [];
    const lanNext = runHostHeal({ now: new Date('2026-12-18T00:01:00Z'), stateRoot: ctx.universeRoot + '/lan', policy: loadHostHealPolicy(), downHealth: 'down', events: lanEvents,
      ports: { ...ports, delegate: (_host, _due, why) => { lanHands.push(why); return true; }, record: rows => { lanEvents.push(...rows); } },
      hosts: [{ host: 'windows-sim', health: 'down', downSince: now.toISOString(), lanAddress: null,
        evidence: { class: 'tailnet-offline', alt: /alt=(\S+)/u.exec(lanProbe.detail ?? '')?.[1] ?? null, at: lanProbe.at } }] });
    const cards: string[] = [];
    const coverPorts: CoverPorts = {
      subs: () => [], stalled: () => false, escalatedAt: () => null, owedBy: () => [], delegateRows: () => rx ? [rx] : [],
      flow: () => null, subLevers: () => [], subLeverHour: () => ({ refused: null, pulls: 0 }), notePull: () => {},
      relaunch: () => ({ ok: false, why: 'not available' }), direct: () => () => ({ ok: false, why: 'no reachable repair path' }),
      authority: () => ({ owner: 'GUARDIAN', perHourMax: 4, undo: 'none' }),
      card: (_to, _from, _key, body) => { cards.push(body); return true; }, upOf: () => 'OP', cardRow: () => true, cardPending: () => true,
    };
    const cover = () => superCoverTick({ stateRoot: ctx.universeRoot, super: 'GUARDIAN', now: new Date('2026-12-18T00:31:00Z'),
      policy: loadSuperCoverPolicy(), ports: coverPorts });
    cover(); cover();
    const verificationEvents = [{ ...timeout, at: '2026-12-18T00:00:01.000Z' }, { ...broken, at: '2026-12-18T00:00:02.000Z' }];
    const checks = [broken.detail?.includes('class=probe-command-failed') === true, isTransportFail(broken, policy) === false,
      timeout.detail?.includes('class=tailnet-tcp-blocked') === true, isTransportFail(timeout, policy) === true,
      offline[1]?.detail?.includes('class=tailnet-offline') === true,
      first[0]?.step === 'delegate' && first[0]?.ok === true, second[0]?.step === null,
      hands.length === 1 && hands[0]?.includes('power button') === true && hands[0]?.includes('Wake unavailable/unmeasured') === true,
      cards.length === 1 && cards[0]?.includes('power button') === true && cards[0]?.includes('Wake unavailable/unmeasured') === true,
      tcpAfterOf(verificationEvents, 'elangram')(now) === null,
      lanProbe.detail?.includes('alt=lan-ok(192.168.7.25)') === true && lanRun[0]?.step === 'reup' && lanRun[0]?.ok === false && attempts.join(',') === 'windows-sim 192.168.7.25',
      lanNext[0]?.step === 'delegate' && lanHands[0]?.includes('power on (LAN SSH answered)') === true && lanHands[0]?.includes('reup attempt failed') === true];
    ctx.recorder.event('probe-failure', { checks, first, second });
    return checks.every(Boolean) ? { ok: true } : { ok: false, diff: `probe failure checks: ${checks.join(',')}` };
  },
}];
