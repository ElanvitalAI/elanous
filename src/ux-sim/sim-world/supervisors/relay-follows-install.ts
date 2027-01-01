// RELAY-FOLLOWS-INSTALL — HQ relay follows install within 30m even when busy
import { strictEqual, ok } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge } from '../../../loop-agent/v3/state-converge.js';
import {
  installRelayAgent,
  relayAgentSpec,
  relayBaseline,
  renderRelayAgentPlist,
  type InstallPorts,
} from '../../../llm/brain-relay/install.js';
import {
  claimSwap,
  residentOps,
  swapDir,
  writeCurrentGen,
  writePeerInfo,
} from '../../../llm/brain-relay/resident.js';
import { swapRelayWithToken } from '../../../llm/brain-relay/swap.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario } from '../types.js';

function writeInstallRoot(root: string, version: string, commit: string) {
  const versionDir = `versions/${version}-${commit}`;
  mkdirSync(join(root, versionDir, 'node_modules', 'elanous', 'bin'), { recursive: true });
  writeFileSync(join(root, versionDir, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '#!/usr/bin/env bun\n');
  writeFileSync(join(root, versionDir, 'install.json'), JSON.stringify({ version, commit }));
  writeFileSync(join(root, 'install.json'), JSON.stringify({ version, commit, versionDir }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELAY-FOLLOWS-INSTALL',
    title: 'HQ relay follows install within 30m even when busy',
    async run(ctx) {
      const root = join(ctx.universeRoot, `relay-follows-${ctx.seed}-${Date.now()}`);
      const home = join(root, 'home');
      const stateDir = join(home, '.elanous-hqstate');
      const relayDir = join(stateDir, 'brain-relay');
      const installRoot = join(root, 'install');
      mkdirSync(relayDir, { recursive: true });

      const full = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents/guardian')).compiled!.subs
        .find(s => s.id === 'host-baseline')!.stateConverge!;
      const spec = { ...full, items: full.items.filter(i => i.id === 'brain-relay-resident') };
      strictEqual(spec.items.length, 1, 'host-baseline.yaml must define brain-relay-resident');

      let now = Date.parse('2026-12-23T12:00:00Z');
      const start = now;
      let target = { version: '0.4.28', commit: 'newbuild0002' };
      writeInstallRoot(installRoot, target.version, target.commit);

      const plists = new Map<string, string>();
      const loaded = new Map<number, { pid: number; gen: number; version: string; buildId: string; startedAt: string; mainListening: boolean }>();
      loaded.set(1, {
        pid: process.ppid,
        gen: 1,
        version: '0.4.27',
        buildId: 'oldbuild0001',
        startedAt: new Date(now - 60_000).toISOString(),
        mainListening: true,
      });
      writeCurrentGen(relayDir, 1);
      writePeerInfo(relayDir, {
        pid: process.ppid,
        gen: 1,
        buildId: 'oldbuild0001',
        handoverUrl: 'http://127.0.0.1:18001',
        startedAt: new Date(now - 60_000).toISOString(),
        mainListening: true,
        running: 2,
        parkedKeys: [],
        occupancy: { backend: {}, payer: {} },
        updatedAt: new Date(now).toISOString(),
      });
      const g1Spec = relayAgentSpec({ home, stateDir, execPath: process.execPath, cliPath: 'sim', gen: 1 });
      plists.set(g1Spec.plistPath, renderRelayAgentPlist(g1Spec));

      const stopped: string[] = [];
      const breaches: string[] = [];
      const token = randomUUID();

      const ports: InstallPorts = {
        platform: 'darwin',
        uid: () => 501,
        token,
        now: () => now,
        sleep: ms => { now += ms; },
        breach: detail => breaches.push(detail),
        read: path => plists.get(path) ?? (existsSync(path) ? readFileSync(path, 'utf8') : null),
        write: (path, text) => { plists.set(path, text); },
        remove: path => { plists.delete(path); },
        probe: () => {
          const owner = [...loaded.values()].find(g => g.mainListening);
          if (!owner) return null;
          return {
            version: owner.version,
            buildId: owner.buildId,
            pid: owner.pid,
            startedAt: owner.startedAt,
            busy: true,
            running: 2,
          };
        },
        probeHandover: url => {
          const m = /:(\d+)$/.exec(url);
          const gen = m ? Number(m[1]) - 18000 : 0;
          const g = loaded.get(gen);
          if (!g) return null;
          return {
            pid: g.pid,
            gen: g.gen,
            version: g.version,
            buildId: g.buildId,
            startedAt: g.startedAt,
            mainListening: g.mainListening,
            busy: true,
          };
        },
        postHandover: (url, path) => {
          const m = /:(\d+)$/.exec(url);
          const gen = m ? Number(m[1]) - 18000 : 0;
          const g = loaded.get(gen);
          if (!g) return { ok: false, error: 'missing gen' };
          if (path.endsWith('/yield')) g.mainListening = false;
          if (path.endsWith('/take')) g.mainListening = true;
          return { ok: true };
        },
        launchctl: ([op, arg1, arg2]) => {
          if (op === 'print') {
            const label = (arg1 ?? '').split('/').at(-1) ?? '';
            const gm = /\.g(\d+)$/.exec(label);
            const gen = gm ? Number(gm[1]) : 0;
            const g = loaded.get(gen);
            if (!g) return { status: 113, stderr: 'Could not find service' };
            return {
              status: 0,
              stderr: '',
              stdout: `gui/501/${label} = {\n\tstate = running\n\tpid = ${g.pid}\n\tenvironment = {\n\t\tELANOUS_STATE_DIR => ${stateDir}\n\t}\n}`,
            };
          }
          if (op === 'bootstrap') {
            const plistPath = arg2 ?? '';
            const gm = /\.g(\d+)\.plist$/.exec(plistPath);
            const gen = gm ? Number(gm[1]) : 0;
            const pid = gen % 2 === 0 ? process.pid : process.ppid;
            const info = {
              pid,
              gen,
              version: target.version,
              buildId: target.commit,
              startedAt: new Date(now).toISOString(),
              mainListening: false,
            };
            loaded.set(gen, info);
            writePeerInfo(relayDir, {
              pid,
              gen,
              buildId: target.commit,
              handoverUrl: `http://127.0.0.1:${18000 + gen}`,
              startedAt: info.startedAt,
              mainListening: false,
              running: 0,
              parkedKeys: [],
              occupancy: { backend: {}, payer: {} },
              updatedAt: info.startedAt,
            });
            return { status: 0, stderr: '' };
          }
          if (op === 'bootout') {
            const label = (arg1 ?? '').split('/').at(-1) ?? '';
            stopped.push(label);
            const gm = /\.g(\d+)$/.exec(label);
            const gen = gm ? Number(gm[1]) : 0;
            loaded.delete(gen);
            return { status: 0, stderr: '' };
          }
          return { status: 0, stderr: '' };
        },
      };

      // C1 + U1: continuously busy relay running old build is flagged stale immediately by resident --hq and replaced by host-baseline within 30m
      const pre = relayBaseline(ports, home, stateDir, installRoot);
      strictEqual(pre.resident, false, 'busy stale relay must fail resident --hq immediately');
      ok(pre.detail.includes('stale'), `expected stale detail, got: ${pre.detail}`);

      const report = runStateConverge(spec, {
        at: new Date(now).toISOString(),
        nowMs: now,
        stateRoot: stateDir,
        sent: {},
        mark: () => {},
        post: () => 1,
        exec: (_target, program) => {
          const payload = JSON.parse(Buffer.from(program.split("'")[1]!, 'base64').toString());
          if (payload.op === 'fix') {
            const r = swapRelayWithToken(
              { home, stateDir, drain: true, execPath: process.execPath, cliPath: 'sim' },
              { ...ports, expectedBuildId: target.commit, installed: { version: target.version, buildId: target.commit } },
              token,
            );
            return JSON.stringify(r.ok ? { line: r.detail } : { error: r.detail });
          }
          const sense = (s: { argv: string[]; count: string }) => {
            if (s.argv.slice(1).join(' ') !== 'brain relay resident --hq') return null;
            const r = relayBaseline(ports, home, stateDir, installRoot);
            return Number(new RegExp(s.count).test(`resident=${r.resident ? 'yes' : 'no'}`));
          };
          return JSON.stringify(payload.senses ? { values: payload.senses.map(sense) } : { value: sense(payload.sense) });
        },
      });
      strictEqual(report.results[0]?.status, 'converged', 'host-baseline brain-relay-resident must converge');
      ok(now - start < 1_800_000, 'busy relay must be replaced within 30 minutes of install');
      strictEqual(stopped.includes('com.elanous.brain-relay.g1'), false, 'overlap handover must not cut g1 open turns');
      strictEqual(relayBaseline(ports, home, stateDir, installRoot).resident, true, 'resident --hq must report current after swap');
      ctx.recorder.event('c1.busy-relay-replaced', { tookMs: now - start, gen: 2 });

      // A new build at age 1s is replaced without a simulated-clock delay.
      // This fixture changes build identity only; it does not establish a ledger or rule change.
      now += 1_000;
      const c2Start = now;
      target = { version: '0.4.29', commit: 'schema0003' };
      writeInstallRoot(installRoot, target.version, target.commit);
      strictEqual(relayBaseline(ports, home, stateDir, installRoot).resident, false, 'schema-changing install must bypass deferral at age 1s');
      const inst2 = await installRelayAgent({ stateDir, home, installRoot, drain: true, execPath: process.execPath, cliPath: 'sim' }, ports);
      strictEqual(inst2.ok, true, inst2.detail);
      strictEqual(inst2.gen, 3);
      ok(now - c2Start < 1_800_000, 'schema-changing install must replace immediately');
      strictEqual(now, c2Start, 'replacement must not defer or poll on the simulated clock');
      strictEqual(relayBaseline(ports, home, stateDir, installRoot).resident, true, 'resident --hq must report current for schema install');
      ctx.recorder.event('c2.schema-install-immediate', { tookMs: now - c2Start, gen: inst2.gen });

      // E1: overdue 30-minute alert fires once + legacy cut records cut turns
      let alertClock = Date.parse('2026-12-23T15:00:00Z');
      const alerts: string[] = [];
      const obsOps = residentOps(join(root, 'obs-30m'), {
        now: () => alertClock,
        installed: { version: '0.4.30', buildId: 'new30m' },
        probe: () => ({ version: '0.4.29', buildId: 'old30m', pid: 99, startedAt: new Date(alertClock - 1000).toISOString(), busy: true, running: 3 }),
        breach: detail => alerts.push(detail),
      });
      strictEqual(obsOps.check().resident, false);
      alertClock += 1_799_999;
      obsOps.check();
      strictEqual(alerts.length, 0, 'no alert before 30 minutes');
      alertClock += 1;
      obsOps.check();
      strictEqual(alerts.length, 1, 'alert fires at 30 minutes');
      obsOps.check();
      strictEqual(alerts.length, 1, 'alert does not duplicate');

      // Exercise the real handler with two held turns; the swap receives its actual status response.
      const turnText = 'orchid zephyr marmalade';
      let releaseTurns!: () => void;
      const turnGate = new Promise<void>(resolve => { releaseTurns = resolve; });
      const relayPolicy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['claude'], turnTimeoutSec: 60, // not-policy: keep the scripted turns open throughout the scene
        backends: { claude: { id: 'claude', route: 'claude', payer: 'claude', maxSessions: 2, enabled: true } } }; // not-policy: two independent cut turns
      const handler = makeBrainRelayHandler({
        start: { pid: 700, version: '0.4.29', buildId: 'legacy-old', startedAt: new Date(now).toISOString() }, // not-policy: fixture identity
        policy: () => relayPolicy, admission: new RelayAdmission(relayPolicy), token: () => token,
        tailnetPeer: () => '100.64.0.7', refOf: () => ({ ref: 'claude:sim', provider: 'claude' }),
        provider: () => ({ name: 'fixture', defaultModel: 'fixture', available: () => true,
          async *streamChat() { await turnGate; yield { type: 'finish' as const, reason: 'stop' as const }; },
          async *chat() {} }),
        endSession: () => 0, record: () => {},
      });
      const responses = await Promise.all(['one', 'two'].map(capsule => handler.handle(new Request('http://relay/v1/brain/relay', {
        method: 'POST', headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ capsule, backend: 'claude', messages: [{ role: 'user', content: turnText }] }),
      }))));
      ok(responses.every(response => response.ok), 'both turns must be admitted');
      const statusRequest = (authorization: string) => handler.handle(new Request('http://relay/v1/brain/relay/status', { headers: { authorization } }));
      const denied = await statusRequest('Bearer wrong');
      strictEqual(denied.ok, false, 'status must still require authorization');
      const statusResponse = await statusRequest(`Bearer ${token}`);
      const statusText = await statusResponse.text();
      const actualStatus = JSON.parse(statusText) as { runningTurns: { id: string; began: string }[] };
      strictEqual(actualStatus.runningTurns.length, responses.length, 'status lists each running turn');
      ok(actualStatus.runningTurns.every(t => Object.keys(t).sort().join(',') === 'began,id'), 'status contains only id and began');
      for (const word of turnText.split(' ')) ok(!statusText.includes(word), 'status must not contain turn text');

      // Legacy g0 -> g1: one current relay with a list and one old relay without it.
      for (const withList of [true, false]) {
        const legacyHome = join(root, withList ? 'legacy-home-list' : 'legacy-home-old');
        const legacyState = join(legacyHome, '.elanous-hqstate');
        const legacyRelayDir = join(legacyState, 'brain-relay');
        mkdirSync(legacyRelayDir, { recursive: true });
        writeFileSync(join(legacyRelayDir, 'url'), 'http://127.0.0.1:18100\n700\n');
        const legacyPlists = new Map<string, string>();
        const g0Spec = relayAgentSpec({ home: legacyHome, stateDir: legacyState, execPath: process.execPath, cliPath: 'sim', gen: 0 });
        legacyPlists.set(g0Spec.plistPath, renderRelayAgentPlist(g0Spec));
        let legacyNow = Date.parse('2026-12-23T16:00:00Z');
        let g0Alive = true;
        let g1Up = false;
        const legacyPorts: InstallPorts = {
          platform: 'darwin',
          uid: () => 501,
          token,
          spawnSync: (() => ({ status: 0, stdout: withList ? statusText : JSON.stringify({ pid: 700, slots: [{ running: 2 }] }), stderr: '' })) as unknown as typeof import('node:child_process').spawnSync, // not-policy: old relay fixture reports two turns
          drainMs: 500,
          now: () => legacyNow,
          sleep: ms => { legacyNow += ms; },
          breach: () => {},
          installed: { version: '0.4.30', buildId: 'legacy-new' },
          expectedBuildId: 'legacy-new',
          read: p => legacyPlists.get(p) ?? (existsSync(p) ? readFileSync(p, 'utf8') : null),
          write: (p, t) => { legacyPlists.set(p, t); },
          remove: p => { legacyPlists.delete(p); },
          probe: () => g0Alive ? { version: '0.4.29', buildId: 'legacy-old', pid: 700, startedAt: new Date(legacyNow - 10_000).toISOString(), busy: true, running: 2 } : null,
          probeHandover: () => g1Up ? { pid: 701, gen: 1, version: '0.4.30', buildId: 'legacy-new', startedAt: new Date(legacyNow).toISOString(), mainListening: false, busy: false } : null,
          postHandover: () => ({ ok: true, url: 'http://127.0.0.1:18100' }),
          launchctl: ([op]) => {
            if (op === 'bootstrap') g1Up = true;
            if (op === 'bootout') g0Alive = false;
            return { status: 0, stderr: '' };
          },
        };
        const legacyRes = await installRelayAgent({ stateDir: legacyState, home: legacyHome, firstCut: true, drain: true, execPath: process.execPath, cliPath: 'sim' }, legacyPorts);
        strictEqual(legacyRes.ok, true, legacyRes.detail);
        const facts = readFileSync(join(legacyRelayDir, 'resident.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        const firstSwap = facts.find(f => f.event === 'first-swap');
        ok(firstSwap, 'legacy swap must record first-swap fact');
        strictEqual(firstSwap.cut, 2, 'cut turns must be recorded when always-busy legacy relay is replaced');
        strictEqual(firstSwap.cut, responses.length, 'cut count must match the running turns');
        const cuts = facts.filter(f => f.event === 'turn-cut');
        if (withList) {
          strictEqual(cuts.length, actualStatus.runningTurns.length);
          for (const turn of actualStatus.runningTurns) {
            const row = cuts.find(f => f.id === turn.id);
            ok(row, 'each relay-generated id must have a cut record');
            strictEqual(row.at, new Date(legacyNow).toISOString());
            strictEqual(row.reason, 'legacy-relay-swap');
            strictEqual(Object.keys(row).sort().join(','), 'at,event,id,reason');
          }
        } else {
          strictEqual(cuts.length, 1);
          strictEqual(cuts[0].count, responses.length);
          strictEqual(cuts[0].detail, 'ids not known');
          strictEqual('id' in cuts[0], false, 'an old relay cannot supply an id');
        }
        for (const word of turnText.split(' ')) ok(!JSON.stringify(facts).includes(word), 'no ledger record may contain turn text');
      }
      releaseTurns();
      await Promise.all(responses.map(response => response.text()));
      const after = await (await statusRequest(`Bearer ${token}`)).json() as { runningTurns: unknown[] };
      strictEqual(after.runningTurns.length, 0, 'finished turns leave status');

      // Ensure swap lock is clean
      const release = claimSwap(swapDir(home));
      ok(release !== null, 'swap lock must be released after install');
      release?.();

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, timeMs: now - start });
      return { ok: true };
    },
  },
];
