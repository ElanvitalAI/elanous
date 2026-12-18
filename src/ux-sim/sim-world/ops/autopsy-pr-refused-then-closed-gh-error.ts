import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { classifyDeath, liveDeps } from '../../../loop-agent/bodies/autopsy.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-PR-REFUSED-THEN-CLOSED-GH-ERROR',
  title: 'GitHub errors remain visible without attributing PR closure to a refusal',
  async run(ctx) {
    const root = ctx.universeRoot;
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const row = { mode: 'live', head: String(ctx.seed).padStart(40, '0'), event: 'refused', at: '2026-12-17T01:00:00Z' } as const;
    const prs = [1, 2, 3, 4, 5, 6, 7, 8];
    for (const pr of prs) appendLedger(root, { ...row, pr, cls: 'gh-error', why: 'pr re-read failed' });
    appendLedger(root, { ...row, pr: 9, cls: 'stale-head', why: 'head changed' });
    const closed = [...prs, 9].map(number => ({ number, closedAt: '2026-12-17T02:00:00Z', mergedAt: null, comments: [{ body: 'Duplicate' }] }));
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify(closed)}'\n`, { mode: 0o755 });
    const path = process.env.PATH;
    const repo = process.env.GH_REPO;
    const { policies } = readGraphBody('autopsy-agent').card;
    try {
      process.env.PATH = bin;
      process.env.GH_REPO = 'simulation/test';
      const { deaths } = await withPolicies(policies, async () => liveDeps(root).deaths(new Date('2026-12-17T03:00:00Z')));
      const classes = new Map(deaths.map(d => [d.id, classifyDeath(d).cls]));
      const errors = deaths.filter(d => classifyDeath(d).cls === 'land:gh-error').map(d => d.ref);
      ctx.recorder.event('autopsy', { classes: Object.fromEntries(classes), errors });
      if (errors.length !== 8 || prs.some(pr => !errors.includes(`pr:${pr}`) || classes.get(`pr:${pr}`) !== 'pr:duplicate')
        || classes.get('pr:9') !== 'pr:refused-then-closed:stale-head') {
        return simWorldFailure('Incorrect GitHub error or closure attribution', JSON.stringify([...classes]));
      }
      return { ok: true };
    } finally {
      if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
      if (repo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = repo;
    }
  },
}];
