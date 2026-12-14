import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { hostLayoutHomeDirs } from '../../../worker/host-layout.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOME-DIRS-ALLOW-FROM-HOST-LAYOUT';
const generic = ['work', 'tmp', 'temp', 'source', 'mirror', 'log', 'scratchpad', 'docs', 'src', 'development', 'dotfiles', 'backups', 'go', 'bin', 'node_modules', 'outbox'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Guardian home-directory exceptions are derived from the host layout',
  async run({ recorder }) {
    const guardian = resolve(import.meta.dir, '../../../../graphs/loop-agents/guardian');
    const raw = parse(readFileSync(resolve(guardian, 'host-baseline.yaml'), 'utf8'));
    const dirs = raw.items.find((item: { id: string }) => item.id === 'home-dirs-new')?.sense?.dirs;
    const lint = lintAgentDir(guardian);
    const compiled = lint.compiled?.subs.find(s => s.id === 'host-baseline')?.stateConverge?.items.find(i => i.id === 'home-dirs-new');
    const missing = hostLayoutHomeDirs().filter(name => !compiled?.sense.allow?.includes(name));
    const genericExceptions = generic.filter(name => dirs?.allow?.includes(name));
    const pass = dirs?.allow_from === 'host_layout' && lint.errors.length === 0 && !!compiled && missing.length === 0 && genericExceptions.length === 0;
    recorder.event('done-when', { cell: id, synthetic: true, allowFrom: dirs?.allow_from, lintErrors: lint.errors, missing, genericExceptions, pass });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ missing, genericExceptions, lintErrors: lint.errors, allowFrom: dirs?.allow_from }) };
  },
}];
