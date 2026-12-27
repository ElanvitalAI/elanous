import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const name = 'RTCU-ELAN-SUPERVISOR';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47977',
  title: 'The shipped sim run rejects a bare name shared by single-scene shards',
  async run({ universeRoot, recorder }) {
    const invoke = (ref: string, world?: string) => new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const state = join(universeRoot, world ?? ref);
      mkdirSync(state, { recursive: true });
      const args = [`--test=${state}`, 'sim', 'run', ref, ...(world ? ['--world', world] : []), '--seeds', '1', '--engine', 'legacy', '--json'];
      const child = spawnElanous(args, { stateDir: state, cwd: process.cwd(), env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout!.on('data', chunk => { out += chunk; });
      child.stderr!.on('data', chunk => { out += chunk; });
      child.on('error', reject);
      child.on('close', code => resolve({ code, out }));
    });
    const [bare, qualified, ordinary] = await Promise.all([invoke(name), invoke(name, 'elan'), invoke('ELS-BATON-AMBIGUOUS-IDENTITY')]);
    const ambiguous = bare.code !== 0 && bare.out.includes('RTCU-ELAN-SUPERVISOR is ambiguous') && bare.out.includes('elan-organ/RTCU-ELAN-SUPERVISOR') && bare.out.includes('elan/RTCU-ELAN-SUPERVISOR');
    const selected = qualified.out.includes('"world":"elan"') && qualified.out.includes('"scenes":["RTCU-ELAN-SUPERVISOR"]');
    const normal = ordinary.code === 0 && ordinary.out.includes('"world":"els"') && ordinary.out.includes('"verdict":"green"');
    const observed = ambiguous ? 'ambiguity error' : bare.out.includes('"world":"elan"') ? 'elan scene selected' : `exit ${bare.code}, ${bare.out.slice(0, 200)}`;
    const failures: string[] = [];
    if (!ambiguous) failures.push(`C1: expected ambiguity error, observed ${observed}`);
    if (!ambiguous || !selected || !normal) failures.push(`E1: expected bare ambiguity, explicit elan selection and ordinary green, observed bare ${observed}, explicit ${selected ? 'elan selected' : 'not selected'}, ordinary ${normal ? 'green' : `exit ${ordinary.code}`}`);
    if (!ambiguous || !selected || !normal) failures.push(`U1: expected shipped CLI ambiguity, explicit elan selection and ordinary green, observed bare ${observed}, explicit ${selected ? 'elan selected' : 'not selected'}, ordinary ${normal ? 'green' : `exit ${ordinary.code}`}`);
    recorder.event('corefix-47977.cli', { bareExit: bare.code, qualifiedExit: qualified.code, ordinaryExit: ordinary.code, ambiguous, selected, normal });
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
