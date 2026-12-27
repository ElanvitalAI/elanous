import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HOST-HOLD-NOTICE-STAYS-WITH-COS', title: 'Host exclusion and return stay in COS',
  async run(ctx) {
    const root = ctx.universeRoot;
    const base = kitPorts(root);
    let held = false;
    let answers = false;
    const ports = { ...base,
      hosts: () => [{ host: 'alpha', hq: false, health: held ? 'unhealthy' : 'healthy', note: null, ...(held ? { holdNote: 'homeostasis:host-facts failed' } : {}) },
        { host: 'beta', hq: false, health: 'healthy', note: null }],
      reachable: (host: string) => host === 'beta' || answers,
      setHealth: (host: string, health: string) => { if (host === 'alpha') held = health === 'unhealthy'; return true; },
    };
    const run = () => runPlaybook('graphs/loop-agents/guardian/homeostasis/host-facts.yaml', 'K-GUARDIAN-DUTY-HOSTS', ports, { owner: 'guardian', duty: 'host-facts', by: 'GUARDIAN', degraded: false, forbidArgv: [] });
    run(); run(); run(); run(); answers = true; run(); run();
    const digest = join(root, 'homeostasis', 'digest.jsonl');
    const rows = existsSync(digest) ? readFileSync(digest, 'utf8').trim().split('\n').map(s => JSON.parse(s) as { to: string; line: string }) : [];
    const cards = join(root, 'homeostasis', 'cards.jsonl');
    const result = { held, rows, cards: existsSync(cards) ? readFileSync(cards, 'utf8') : '' };
    ctx.recorder.event('host-hold', result);
    return !held && rows.length === 2 && rows.every(r => r.to === 'COS') && rows[0]?.line.includes('alpha') && rows[0]?.line.includes('held') && rows[1]?.line.includes('alpha') && rows[1]?.line.includes('returned') && !result.cards.includes('host-excluded:alpha')
      ? { ok: true } : { ok: false, reason: 'exclusion and return must stay in COS', diff: JSON.stringify(result) };
  },
}];
