import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { formLandRepairUnits, formedPath, readAttempts, readTried, recordFormed, type LandRepairFormDeps } from '../../../kit/elan-organ/form-source.js';
import { loadOrgans, parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { captainFleetOpen } from '../../../kit/elan-organ/live-wiring.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { appendOrganEvent, readOrganEvents, readOrganState, runOrganTick } from '../../../kit/elan-organ/store.js';
import { fileLeaseStore, releaseLease, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import { validateCodeDeliverable } from '../../../worker/code-deliverable.js';
import type { LiveElanEnd } from '../../../kit/elan-organ/live.js';
import type { BodyDoorPort, ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { runLiveOrganCli } from '../../../loop-agent/v5/elan-organ-run.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { elanTemplateDir } from '../../../loop-agent/v5/elan-template-run.js';
import type { RefusedRow } from '../../../kit/elan-organ/sources.js';
import type { SimWorldScenario } from '../types.js';

// One existing scene: real CLI → former → persistent tick → assignment → captain placement → body result.
// External facts/transport/clock are fixtures; no start or completion event is injected.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-LAND-REPAIR-ORGAN-OUTPUT-PROOF',
  title: 'A zero-output land repair shifts once to another body and observes its commit',
  async run(ctx) {
    const priorConfig = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const declared = loadOrgans().find(o => o.name === 'land-repair');
      assert.ok(declared?.spec);
      // Exercise parsing AND execution with the option omitted, preserving all other shipped policies.
      const yaml = readFileSync(join(declared.dir, 'organ.yaml'), 'utf8');
      const parsed = parseOrganSpec(yaml.replace(/^  body_shift_max:.*\n/gmu, ''));
      assert.deepEqual(parsed.errors, []); assert.ok(parsed.spec);
      const spec = parsed.spec;
      assert.equal(spec.form.bodyShiftMax, 1, 'omitted body_shift_max defaults to one');
      assert.equal(spec.form.unitsAtLeast, 3); assert.equal(spec.form.agedFailMin, 60);
      const organ = { ...declared, spec };
      const epoch = Date.parse('2026-12-22T10:00:00Z');
      let minute = 0;
      const now = () => new Date(epoch + minute * 60_000);
      const repo = join(ctx.universeRoot, 'body-repo');
      mkdirSync(repo, { recursive: true });
      const git = (args: readonly string[]) => {
        const r = spawnSync('git', [...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
        assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
      };
      git(['init', '-b', 'fixture']); git(['config', 'user.name', 'Fixture']); git(['config', 'user.email', 'fixture@example.invalid']);
      writeFileSync(join(repo, 'repair.txt'), 'before\n'); git(['add', 'repair.txt']); git(['commit', '-m', 'base']);
      const base = git(['rev-parse', 'HEAD']);
      git(['init', '--bare', join(ctx.universeRoot, 'origin.git')]);
      git(['remote', 'add', 'origin', join(ctx.universeRoot, 'origin.git')]);
      const refusal = (pr: number): RefusedRow => ({ pr, head: base, at: new Date(epoch - 5 * 60_000).toISOString(), cls: 'review-must-fix', why: 'review failed', nextOwner: null });
      let rows = [refusal(77), refusal(78), refusal(79)];
      let moved = false;
      const calls: { host: string; branch: string; minute: number }[] = [];
      const ends: LiveElanEnd[] = [];
      const source = (root: string): LandRepairFormDeps => ({
        rows: () => rows, laneTouched: () => new Set(), tried: () => readTried(root, 'land-repair'),
        attempts: () => readAttempts(root, 'land-repair'), greenReceipt: () => null, needsNewHead: () => true,
        pr: async pr => {
          if (pr === 82) throw new Error('gh unavailable');
          return { state: minute > 0 && pr !== 77 && pr !== 80 && pr !== 81 ? 'CLOSED' : 'OPEN', isDraft: false,
            headRefOid: moved && pr === 77 ? git(['rev-parse', 'HEAD']) : base };
        },
      });
      const noBody: BodyDoorPort = { start: async () => { throw Error('No board cells to adopt'); }, observe: async () => { throw Error('No leases'); }, stop: async () => {} };
      const world: ElanImplementWorld = { now, board: () => ({ version: 'test', cells: [] }), openPrs: () => new Map(),
        weights: () => null, commitsSince: () => { throw Error('No board leases'); }, prescriptions: () => [],
        doors: { 'main-thread': noBody, 'harness-child': noBody, subagent: noBody } };
      const policy = loadAssignPolicy(); assert.ok(policy);
      const voice = loopVoicePolicy(), routes = liveRouteLookup(), families = loadBrainFamilies();
      const reports: Record<string, unknown>[] = [];
      const run = (root: string, missingHost = false) => runLiveOrganCli('land-repair', undefined, 20, true,
        { onReport: r => { reports.push(r); ctx.recorder.event('repair.run', r); } }, {
          now, stateRoot: root, load: () => [organ], repairSource: source(root), implementWorld: world, post: async () => true,
          deps: async current => {
            const leases = fileLeaseStore(join(root, 'leases.jsonl'));
            const owner = 'organ:land-repair', key = (lease: string) => `${root}:${minute}:${lease}`;
            const start = captainCodeStart(async () => { throw Error('Unexpected local fallback'); }, {
              code: template => lintAgentDir(elanTemplateDir(template), {}).compiled?.task?.organs.deliverable === 'code',
              source: () => ({ branch: 'fixture', base }), localHost: 'fixture-captain',
              room: () => ({ slots: { 'fixture-a': 3, 'fixture-b': 3 }, skipped: [] }), sleep: async () => {},
              remote: { leaseMs: 1, ready: async () => true, async run(host, request) {
                assert.ok(request.branch); assert.equal(request.base, base);
                calls.push({ host, branch: request.branch, minute });
                // The transport replacement executes a real local body/commit instead of a remote model.
                let code: LiveElanEnd['code'];
                if (minute > 0 && !missingHost) {
                  const child = spawnSync(process.execPath, ['-e', `
                    import { writeFileSync } from 'node:fs';
                    const git = (...args) => { const r = Bun.spawnSync(['git', ...args]); if (r.exitCode) throw Error(r.stderr.toString()); };
                    git('checkout', '-b', process.argv[1], process.argv[2]);
                    writeFileSync('repair.txt', 'repaired\\n'); git('add', 'repair.txt'); git('commit', '-m', 'repair');
                    git('push', 'origin', process.argv[1]);
                  `, request.branch, base], { cwd: repo, encoding: 'utf8' });
                  assert.equal(child.status, 0, child.stderr);
                  const head = git(['rev-parse', 'HEAD']);
                  code = { kind: 'CODE', branch: request.branch, base, head, files: ['repair.txt'],
                    tests: { head, command: 'git show HEAD:repair.txt', exitCode: 0, receipt: git(['show', 'HEAD:repair.txt']) } };
                  moved = true;
                }
                return { state: 'finished', envelope: { id: request.id!, goal: request.goal, lane: '', workerId: host,
                  left: [], state: 'done', summary: code ? 'committed repair' : 'zero output', ...(code ? { code } : {}) } };
              } },
            });
            const open = captainFleetOpen({ policy, store: leases, silenceMin: writerLeaseSilenceMin(), now: () => now().getTime() }, owner, key, 'fixture-captain');
            return {
              now, sleep: async () => {},
              emit: line => appendOrganEvent(root, line), recoverState: () => readOrganState(root, 'land-repair'),
              tick: (facts, at, ports) => runOrganTick(current, root, facts, at, ports, ports.ownerGeneration, ports.ownerPhase),
              brainOf: need => elanBrain({ member: need.brain, agent: need.template ?? current.id }, voice, routes, families),
              door: { open, release: (_organ, lease) => { const cell = goalCell(key(lease)); releaseLease(leases, { version: cell.version, cell: cell.id, seat: owner, nowMs: now().getTime() }); } },
              start: async request => {
                const handle = await start(request);
                if (!('refused' in handle)) void handle.done.then(end => { ends.push(end); });
                return missingHost && !('refused' in handle) ? { ...handle, host: null } : handle;
              },
            };
          },
        });
      const root = join(ctx.universeRoot, 'generations');
      assert.equal(await run(root), 0);
      const starts = (generation: number) => readOrganEvents(root, 'land-repair', generation).filter(e => e.type === 'node.started');
      assert.equal(starts(1).length, 3, 'generation 0 must actually start');
      assert.equal(git(['rev-parse', 'HEAD']), base);
      assert.equal(readAttempts(root, 'land-repair').get(`77@${base}`)?.n, 1);
      minute = spec.form.repairProgressMin! - 1;
      rows = [refusal(77), refusal(77), refusal(80), refusal(81), refusal(82)];
      assert.equal(await run(root), 0); assert.equal(calls.length, 3, 'no early shift or fresh sub-surge');
      minute = spec.form.repairProgressMin! + 1;
      assert.ok(minute + 5 < spec.form.agedFailMin!, 'no aged-fail escape');
      assert.equal(await run(root), 0);
      assert.equal(starts(2).length, 1, 'duplicate refusal and sub-surge fresh PRs must not be dispatched');
      assert.deepEqual(reports.at(-1)?.units, ['77'], '1 shift + 2 fresh below floor 3 admits only the shift');
      assert.ok(JSON.stringify(reports.at(-1)?.skipped).includes('"pr":82') && JSON.stringify(reports.at(-1)?.skipped).includes('unreadable: gh unavailable'));
      assert.equal(calls.length, 4, 'generation 1 dispatched exactly once');
      const before = starts(1).find(e => e.node === '77')?.placement as { host: string };
      assert.notEqual(calls[3]!.host, before.host, 'placement excludes generation 0 host');
      const result = ends.at(-1)!; assert.equal(result.verdict, 'done');
      const code = validateCodeDeliverable(result.code, base, git);
      assert.equal(Number(git(['rev-list', '--count', `${base}..${code.head}`])), 1, 'generation 1 produced a real commit');
      assert.equal(code.branch, calls[3]!.branch);
      minute += spec.form.repairProgressMin! + 1;
      // Keep the head unchanged to prove the retry cap independently of head advancement.
      moved = false; rows = [refusal(77)];
      assert.equal(await run(root), 0); assert.equal(calls.length, 4);
      const defaultFormation = await formLandRepairUnits({ ...spec, form: { ...spec.form, bodyShiftMax: undefined } }, now(), {
        ...source(root), attempts: () => new Map([[`77@${base}`, { n: 1, lastAt: new Date(epoch).toISOString(), hosts: ['fixture-a'] }]]),
      });
      assert.equal(defaultFormation.form, true, 'unparsed callers get the same default');
      // Historical rows may lack placement. Defer rather than silently running on the same host.
      for (const legacy of [true, false]) {
        const isolated = join(ctx.universeRoot, legacy ? 'legacy' : 'missing-placement');
        if (legacy) recordFormed(isolated, 'land-repair', new Date(epoch).toISOString(), [{ id: '77', head: base }]);
        else {
          minute = 0; rows = [refusal(77), refusal(78), refusal(79)];
          assert.equal(await run(isolated, true), 0);
          assert.ok(readOrganEvents(isolated, 'land-repair', 1).some(e => e.type === 'node.started'));
        }
        minute = spec.form.repairProgressMin! + 1; rows = [refusal(77)];
        const count: number = calls.length;
        assert.equal(await run(isolated), 0); assert.equal(calls.length, count);
        assert.match(JSON.stringify(reports.at(-1)?.skipped), /previous host unknown/);
        assert.equal(readAttempts(isolated, 'land-repair').get(`77@${base}`)?.hostsKnown, false);
        if (legacy) {
          recordFormed(isolated, 'land-repair', new Date(epoch).toISOString(), [{ id: '77', head: base, host: 'fixture-a' }]);
          const mixed = await formLandRepairUnits({ ...spec, form: { ...spec.form, bodyShiftMax: 2 } }, now(), source(isolated));
          assert.equal(mixed.form, false, 'one known host cannot hide another unknown prior host');
          assert.match(JSON.stringify(mixed.skipped), /previous host unknown/);
        }
        ctx.recorder.event('deferred.history', { legacy, rows: readFileSync(formedPath(isolated, 'land-repair'), 'utf8') });
      }
      ctx.recorder.event('land-repair-output', { dispatches: calls, commit: code.head, commits: 1 });
      return { ok: true };
    } finally {
      if (priorConfig) setElanousConfigDir(priorConfig); else resetElanousConfigDir();
    }
  },
}];
