// CALLER-BREAK-NAMES-ITS-LANDING — a landing changed a function and a file that calls it broke. Real: the round of the types of main, its goals and
// the reading of imports. Synthetic: the landings, the text of two files and the answer of the checker.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { checkMainTypes, mainTypesLog, type MainTypesIo, type MainTypesLand } from '../../../land-graph/train/main-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const CALLER = 'src/shop/caller.ts', BROKE = `${CALLER}: error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.`;
const TEXT = "import { size } from '../kit/size.js';\nexport { rows } from './rows';\nexport const n = size('x');\n";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CALLER-BREAK-NAMES-ITS-LANDING', title: 'A caller nobody touched breaks after a landing, and its repair goal names the landing that changed what it imports',
  async run(ctx) {
    const round = async (lands: MainTypesLand[], source?: MainTypesIo['source']) => {
      const root = mkdtempSync(join(ctx.universeRoot, 'caller-')), now = new Date('2026-12-24T00:00:00Z');
      let errors: string[] = [], landed: MainTypesLand[] = [];
      const io: MainTypesIo = { clock: () => new Date(now), lands: () => landed, check: async () => ({ errors, host: 'sim-server' }), ...(source ? { source } : {}) };
      await checkMainTypes(root, sha(1), io);
      now.setTime(+now + 11 * 60_000); errors = [BROKE]; landed = lands;
      await checkMainTypes(root, sha(2), io);
      const said = failures(root).filter(r => r.ref?.startsWith('main-types:')).map(r => r.evidence ?? '');
      const row = JSON.parse(readFileSync(mainTypesLog(root), 'utf8').trim().split('\n').at(-1)!) as { callers?: string[] };
      return { goals: said.length, said: said.join(), callers: row.callers ?? [] };
    };
    const far = { sha: sha(11), pr: 11, files: ['src/other/far.ts'] }, cause = { sha: sha(12), pr: 12, files: ['src/kit/size.ts'] }, own = { sha: sha(13), pr: 13, files: [CALLER] }, other = { sha: sha(14), pr: 14, files: ['src/shop/rows.ts'] };
    const read = (_: string, f: string) => (f === CALLER ? TEXT : undefined);
    const broken = await round([far, cause], read), touched = await round([cause, own], read), stranger = await round([far], read), two = await round([cause, other], read);
    const unread = await round([far, cause], () => { throw new Error('git is gone'); });
    ctx.recorder.event('main-types.callers', { broken, touched, stranger, two, unread });
    if (!/imports: #12 /u.test(broken.said) || broken.said.includes('#11') || broken.callers[0] !== CALLER) return simWorldFailure(`the goal does not name the landing that broke the caller: ${JSON.stringify(broken)}`);
    if (broken.said.includes('not certain') || !/not certain.*imports: #12 \S+ #14 /u.test(two.said)) return simWorldFailure(`two possible causes are not both named as uncertain: ${JSON.stringify(two)}`);
    if (!touched.said.includes('Commits: #13 ') || touched.said.includes('#12') || touched.callers.length) return simWorldFailure(`a landing that touched the file itself is no longer the one named: ${JSON.stringify(touched)}`);
    if (stranger.goals !== 1 || stranger.said.includes('#11')) return simWorldFailure(`a landing with no part in it was named, or the error has no goal: ${JSON.stringify(stranger)}`);
    if (unread.goals !== 1 || unread.said.includes('#12')) return simWorldFailure(`a file that cannot be read stopped the goal, or a name was guessed: ${JSON.stringify(unread)}`);
    return { ok: true };
  },
}];
