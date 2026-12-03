// kit/elan-organ/live-wiring — the live ports of driveLiveOrgan (ELAN-ORGAN-LIVE-STARTELAN). Everything here is wiring to parts that
// already exist; the decisions live in live.ts · tick.ts · brain.ts · aggregate.ts.
//   door      = src/worker/assign.ts assignWork (one pick · one lease row · door 'door' · via fleet · families = the Elan's brain family)
//               — its fleet backend IS startElan, so the lease row names the Elan (`elan:<id>`) and its brain
//   start     = src/loop-agent/v5/elan-cli.ts openTemplateElan (the `eln elan run` path: template lint · world · own ledger claim · own
//               memory · workdir contract read from the world · organs on params.model = the brain)
//   artifacts = the Elan run's bodies (<workdir.runDir>/bodies/*/artifacts/*.artifact.json · artifact.ts)
//   brain     = brain.ts over uses.yaml loop-voice ⊕ catalog.yaml ⊕ brains.yaml
//   tick      = store.ts runOrganTick (state · channel · memory · missing-organ rows) · events → events-g<n>.jsonl
//   aggregate = aggregate.ts runAggregate (graph runner · Jev elanDecide)
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { OrganSpec } from './spec.js';
import type { LiveArtifact, LiveElanHandle, LiveOrganDeps } from './live.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from './brain.js';
import { appendOrganEvent, organDir, runOrganTick } from './store.js';
import { readArtifactEnvelopes } from './artifact.js';

/** Every envelope the Elan's bodies wrote (each body's artifacts dir under the run dir). Refused files are logged, never dropped silently. */
export function runArtifacts(runDir: string | null | undefined, log?: (event: string, data: Record<string, unknown>) => void): LiveArtifact[] {
  if (!runDir) return [];
  const bodies = join(runDir, 'bodies');
  if (!existsSync(bodies)) return [];
  const out: LiveArtifact[] = [];
  for (const b of readdirSync(bodies)) {
    const r = readArtifactEnvelopes(join(bodies, b, 'artifacts'));
    out.push(...r.envelopes);
    for (const x of r.refused) log?.('elan.organ.artifact-refused', { file: x.file, errors: x.errors });
  }
  return out;
}

export async function liveOrganDeps(spec: OrganSpec, stateRoot: string, opts: { readonly cwd?: string; readonly print?: (line: string) => void } = {}): Promise<LiveOrganDeps> {
  const { assignWork, goalCell, liveAssignParts } = await import('../../worker/assign.js');
  const { releaseLease } = await import('../../nexus/cell-writer-lease.js');
  const { openTemplateElan } = await import('../../loop-agent/v5/elan-cli.js');
  const { lintAgentDir } = await import('../../loop-agent/v3/agent-yaml.js');
  const { loopVoicePolicy } = await import('../../loop-agent/role-llm.js');
  const { elanDecide } = await import('../elan-resident/decide.js');
  const { runAggregate } = await import('./aggregate-package.js');
  const parts = liveAssignParts();
  if (!parts.policy) throw new Error('worker-fleet.yaml assign policy is missing — the assignment door cannot open');
  const policy = parts.policy;
  const voice = loopVoicePolicy(); const routes = liveRouteLookup(); const families = loadBrainFamilies();
  const templateBrain = new Map<string, string | null>();
  const brainOfTemplate = (t: string): string | null => {
    if (!templateBrain.has(t)) {
      const lint = lintAgentDir(join(import.meta.dir, '..', '..', '..', 'graphs', 'loop-agents', '_templates', t), {});
      templateBrain.set(t, lint.compiled?.brain ?? null);
    }
    return templateBrain.get(t)!;
  };
  const owner = `organ:${spec.id}`;
  const key = (lease: string): string => `organ:${spec.id}:${lease}`;
  const log = (event: string, data: Record<string, unknown>): void => { try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loops.elan', event, data); } catch { /* logging never blocks */ } };
  return {
    door: {
      async open(need, brain, start) {
        let handle: LiveElanHandle | null = null;
        const r = await assignWork({ target: { goal: need.units?.join(' · ') ?? need.lease, key: key(need.lease) }, door: 'door', via: 'fleet', families: [brain.family], owner }, {
          policy, leases: parts.store, silenceMin: parts.silenceMin, census: () => null, now: () => Date.now(),
          backends: { fleet: async () => {
            const h = await start();
            if ('refused' in h) return { ok: false, detail: h.refused };
            handle = h;
            return { ok: true, worker: `elan:${h.elan}`, detail: `${brain.route} (${brain.channel}) → ${brain.model}` };
          } },
        });
        if (!r.ok || !handle) return { refused: r.ok ? 'the door answered no Elan' : `${r.why}: ${r.detail}` };
        return { body: r.worker, handle };
      },
      release(_organ, lease) { releaseLease(parts.store, { version: goalCell(key(lease)).version, cell: goalCell(key(lease)).id, seat: owner, nowMs: Date.now() }); },
    },
    async start(req) {
      const opened = await openTemplateElan(req.template, { goal: req.goal, doneWhen: [], owner, parent: `${owner}:${req.lease}`, hints: [] }, { model: req.brain.model, ...(opts.cwd ? { cwd: opts.cwd } : {}) });
      if ('refused' in opened) return opened;
      const h = opened.handle;
      return { elan: h.id, stop: (why: string) => h.stop(why),
        done: h.done.then(r => ({ verdict: r.verdict, reason: r.reason, artifacts: runArtifacts(r.workdir?.runDir, log) })) };
    },
    brainOf: (need) => elanBrain({ member: need.brain ?? null, template: need.template ? brainOfTemplate(need.template) : null, agent: need.template ?? spec.id }, voice, routes, families),
    tick: (facts, now, deps) => runOrganTick(spec, stateRoot, facts, now, deps),
    decide: (i) => elanDecide(i),
    aggregate: (i) => runAggregate({ ...i, root: organDir(stateRoot, spec.id), decide: (d) => elanDecide(d) }),
    emit: (line) => { appendOrganEvent(stateRoot, line); opts.print?.(`${line.seq} ${line.type}${line.say ? ` — ${line.say}` : ''}`); },
    now: () => new Date(),
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
    log,
  };
}
