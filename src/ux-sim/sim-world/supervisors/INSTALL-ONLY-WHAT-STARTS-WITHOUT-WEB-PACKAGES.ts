import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { checkMainWebBuild, webBuildPath, type WebBuildIo } from '../../../land-graph/train/main-web-build.js';
import { verifiedGreenMain } from '../../../loops/rail-landing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'INSTALL-ONLY-WHAT-STARTS-WITHOUT-WEB-PACKAGES';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Install only a main that starts with root packages',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'state');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('config', 'user.email', 'scene@example.invalid'); git('config', 'user.name', 'Scene');
    const land = (text: string) => {
      mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, 'src', 'entry.ts'), text);
      git('add', 'src/entry.ts'); git('commit', '-qm', text); return git('rev-parse', 'HEAD');
    };
    const now = new Date();
    let answer: Awaited<ReturnType<WebBuildIo['build']>> = { rc: 0, out: '' };
    const io: WebBuildIo = { clock: () => now, changed: () => ['src/entry.ts'], build: async () => answer };
    const good = land('good'); recordGreen(root, good, now);
    if (verifiedGreenMain(root, repo) !== good || await checkMainWebBuild(root, good, io, 'start') !== 'green') return simWorldFailure('C1: initial green missing');
    const bad = land('imports react from apps'); recordGreen(root, bad, now);
    if (verifiedGreenMain(root, repo) !== good) return simWorldFailure('C1: unmeasured source was chosen');
    const row = readFileSync(webBuildPath(root, 'start'), 'utf8');
    writeFileSync(webBuildPath(root, 'start'), JSON.stringify({ ...JSON.parse(row), at: new Date(0).toISOString() }));
    if (verifiedGreenMain(root, repo) !== bad) return simWorldFailure('E1: a check that no longer runs holds installs back');
    writeFileSync(webBuildPath(root, 'start'), row);
    answer = undefined;
    const before = readFileSync(webBuildPath(root, 'start'), 'utf8');
    if (await checkMainWebBuild(root, bad, io, 'start') !== 'unmeasured' || readFileSync(webBuildPath(root, 'start'), 'utf8') !== before) return simWorldFailure('E1: no answer was recorded');
    answer = { rc: 1, out: "Cannot find package 'react'" };
    if (await checkMainWebBuild(root, bad, io, 'start') !== 'red' || verifiedGreenMain(root, repo) !== good) return simWorldFailure('C1: broken main was chosen');
    if (!mainStatus(root, now, bad).summary?.includes('cannot start with root packages')) return simWorldFailure('C1: status omitted the start failure');
    const repair = land('repair'); recordGreen(root, repair, now);
    // start-red-then-silent: the check stops after its red answer
    if (verifiedGreenMain(root, repo) !== good) return simWorldFailure('E3: an unmeasured commit after a red one was chosen while the check runs');
    const red = readFileSync(webBuildPath(root, 'start'), 'utf8');
    writeFileSync(webBuildPath(root, 'start'), JSON.stringify({ ...JSON.parse(red), at: new Date(0).toISOString() }));
    if (verifiedGreenMain(root, repo) !== repair) return simWorldFailure('E3: a silent check holds every commit after its red one');
    recordGreen(root, bad, now);
    if (verifiedGreenMain(root, repo) === bad) return simWorldFailure('E3: the commit seen not to start was chosen');
    recordGreen(root, repair, now);
    writeFileSync(webBuildPath(root, 'start'), red);
    answer = { rc: 0, out: '' };
    if (await checkMainWebBuild(root, repair, io, 'start') !== 'green' || verifiedGreenMain(root, repo) !== repair) return simWorldFailure('E2: repair was not chosen');
    if (mainStatus(root, now, repair).start) return simWorldFailure('E2: status still says broken');
    return { ok: true };
  },
}];
