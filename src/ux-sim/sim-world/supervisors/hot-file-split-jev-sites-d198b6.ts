import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  BUILTIN_JEV_SITES_FILE, jevSite, jevSitesOverrideFile, readJevSites,
} from '../../../kit/jev-decide/sites.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-JEV-SITES-D198B6',
  title: 'Jev assembles responsibility modules and preserves legacy overrides',
  async run(ctx) {
    const override = jevSitesOverrideFile(join(ctx.universeRoot, 'jev'));
    mkdirSync(dirname(override), { recursive: true });
    const files = [relative(process.cwd(), BUILTIN_JEV_SITES_FILE), override];
    const builtin = readJevSites(files);
    const moduleCount = builtin.source.length - 1;
    if (moduleCount !== 15 || Object.keys(builtin.sites).length !== 22 || builtin.problems.length) {
      return { ok: false, reason: 'module-load', diff: JSON.stringify({ moduleCount, problems: builtin.problems }) };
    }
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
