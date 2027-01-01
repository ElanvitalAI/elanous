import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  BUILTIN_JEV_SITES_FILE, jevSite, jevSitesOverrideFile, readJevSites,
} from '../../../kit/jev-decide/sites.js';
import { movedEntries, named, OLD_ENTRY_HELP } from '../old-entries.js';
import type { SimWorldScenario } from '../types.js';

// The questions asked on 2026-12-31, by whom they are for. A new one, and a new file of them, is allowed.
const SITES = {
  ...named(`
    model-tier.task-tier memory-write-gate memory-recall
  `, 'member'),
  ...named(`
    seat-dispatch.ceo-intent boundary-shadow mail-route.hand-classify mail-queue.triage question-gate.classify tool-guard-axis elan.dsp.lease-holder elan.guardian.review-slots elan.train.same-cell elan.autopilot.auth-loop elan.organ.budget-out elan.organ.escalate elan.organ.aggregate-conflict elan.hand.approval guardian.vm-autoscale guardian.kpi-capacity guardian.spot-workers lane-triage loop-agent.smart-judge
  `, 'hq-seat'),
};

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-JEV-SITES-D198B6',
  title: 'Jev assembles responsibility modules and preserves legacy overrides',
  async run(ctx) {
    const override = jevSitesOverrideFile(join(ctx.universeRoot, 'jev'));
    mkdirSync(dirname(override), { recursive: true });
    const files = [relative(process.cwd(), BUILTIN_JEV_SITES_FILE), override];
    const builtin = readJevSites(files);
    const moduleCount = builtin.source.length - 1;
    const audiences = Object.fromEntries(Object.entries(builtin.sites).map(([id, site]) => [id, site.audience]));
    const moved = movedEntries(SITES, audiences);
    if (!moduleCount || moved.length || builtin.problems.length) {
      return { ok: false, reason: 'module-load', diff: JSON.stringify({ moved, moduleCount, problems: builtin.problems, help: OLD_ENTRY_HELP }) };
    }
    // The comparison itself: one question more is no change, an old one for somebody else or gone is.
    const { 'lane-triage': _gone, ...without } = audiences;
    const seen = [{ ...audiences, 'question-of-tomorrow': 'member' }, { ...audiences, 'lane-triage': 'somebody-else' }, without].map(now => movedEntries(SITES, now).join());
    if (seen.join('|') !== '|lane-triage|lane-triage') return { ok: false, reason: 'comparison', diff: `An added question must differ from a changed one: ${seen.join('|')}` };
    if (!builtin.sites['memory-recall']?.questions.useful || !builtin.sites['guardian.vm-autoscale']?.questions.action) {
      return { ok: false, reason: 'missing-built-in-rows', diff: 'Expected the memory recall and Guardian VM questions' };
    }

    // A legacy state event replaces the sites map and leaves defaults and breaker intact.
    writeFileSync(override, 'sites: {synthetic-site: {audience: hq-seat}}\n');
    const overridden = readJevSites(files);
    const unknown = jevSite('unlisted', overridden);
    if (overridden.problems.length || Object.keys(overridden.sites).join() !== 'synthetic-site'
      || overridden.sites['synthetic-site']?.audience !== 'hq-seat'
      || unknown.declared || Object.keys(unknown.questions).length
      || unknown.audience !== 'member' || unknown.timeoutMs !== 5_000 || unknown.threshold !== 0.9
      || overridden.breaker.creditCooldownMs !== 1_800_000 || overridden.breaker.rateLimitCooldownMs !== 60_000
      || overridden.breaker.cardTo !== 'OP') {
      return { ok: false, reason: 'legacy-override', diff: JSON.stringify({ unknown, problems: overridden.problems }) };
    }
    ctx.recorder.event('jev-sites-modules', { moduleCount, sites: Object.keys(builtin.sites).length, override: 'synthetic-site' });
    return { ok: true };
  },
}];
