import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { receiveHandoff } from '../../../worker/child-work-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M1-WORKGRAPH-RUNTIME',
  title: 'Child harness work-graph runtime and handoff@1',
  async run(ctx) {
    const plain = join(ctx.universeRoot, 'plain');
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(plain, { recursive: true });
    let argv: string[] = [];
    let gitCalls = 0;
    const host: ChildHarnessHost = {
      git() { gitCalls++; throw new Error('git is unavailable in the plain folder'); },
      start(args, _cwd, env) {
        argv = [...args];
        const artifacts = env.ELANOUS_ELAN_ARTIFACTS!;
        mkdirSync(artifacts, { recursive: true });
        writeFileSync(join(artifacts, 'brief.md'), '# Brief\n');
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          writeFileSync(join(artifacts, 'report.brief.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'report.brief', kind: 'doc', title: 'brief', path: 'brief.md', producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: { headline_value: 3 } }));
          child.stdout.emit('data', Buffer.from(`${JSON.stringify({ runId: 'sim-run', status: 'done', path: ['make-doc', 'verify', 'done'] })}\n`));
          child.emit('close', 0);
        }, 2);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    };
    const driver = createChildHarnessFleetDriver(host, { afterDone: null });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'sim', repo: plain, universe: 'test' }), stateRoot: state, configDir: state }, loadElanWorkdirPolicy());
    const ref = (await driver.spawn({ goal: 'Write a brief', owner: 'sim', params: { repo: plain, workdir, deliverable: 'document' } }, policy, () => {})).ref;
    await driver.cleanup!(ref, policy);
    const end = driver.end(ref);
    const handoff = driver.handoff(ref);
    const input = JSON.parse(argv[argv.indexOf('--input') + 1] ?? '{}') as { ask?: string; context?: { workdir?: string } };
    const manifest = handoff ? JSON.parse(readFileSync(handoff.manifestPath, 'utf8')) as { apiVersion?: string } : null;
    const contract = loadHeteroBodyContract();
    const ready = handoff ? receiveHandoff(contract, handoff).outcome : null;
    if (handoff) appendFileSync(join(handoff.manifestPath, '..', 'files', 'brief.md'), 'tampered\n');
    const changed = handoff ? receiveHandoff(contract, handoff) : null;
    const observed = { argv: argv.slice(0, 4), ask: input.ask, workdir: input.context?.workdir, state: end?.state, reason: end?.reason, manifest: manifest?.apiVersion, ready, changed: changed?.outcome, reasons: changed?.reasons, gitCalls };
    ctx.recorder.event('workgraph.handoff', observed);
    const ok = argv.includes('graph') && (argv[argv.indexOf('run') + 1] ?? '').endsWith('graphs/work/run-research.yaml')
      && input.ask === 'Write a brief' && Boolean(input.context?.workdir?.startsWith(`${state}/`)) && end?.state === 'done'
      && manifest?.apiVersion === 'elanous/handoff@1' && ready === 'ready' && changed?.outcome === 'rework'
      && changed.reasons.some((r) => r.includes('brief.md') && r.includes('changed')) && gitCalls === 0;
    return ok ? { ok: true } : { ok: false, reason: 'work graph or handoff contract failed', diff: JSON.stringify(observed) };
  },
}];
