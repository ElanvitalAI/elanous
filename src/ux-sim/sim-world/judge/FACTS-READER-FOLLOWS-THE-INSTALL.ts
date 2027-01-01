// 12-29 02:33:55: a round of twenty minutes started the facts reader from the build it had begun with. Another one was installed meanwhile, so the reader
// stopped after 2 ms with 2,678 pull requests on its list, and nobody read before the next round.
// Ask: the reader that finds another build installed starts the reader of that build once, for the same state; nothing else starts one.
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';
import { liveFactsReader } from '../../../kit/pr-facts/live-reader.js';
import { liveInstallProbe } from '../../../kit/serve-upgrade-watch/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-READER-FOLLOWS-THE-INSTALL', title: 'A facts reader whose build was replaced hands its list to the reader of the installed build',
  async run(ctx) {
    const root = realpathSync(ctx.universeRoot), prefix = join(root, 'install'), started = join(root, 'started.jsonl'), home = join(butlerHome(root), 'facts-reader');
    const build = (name: string, commit: string) => {
      const pkg = join(prefix, 'versions', name, 'node_modules/elanous');
      mkdirSync(join(pkg, 'bin'), { recursive: true });
      writeFileSync(join(prefix, 'versions', name, 'install.json'), JSON.stringify({ version: '0.0.0', commit }));
      writeFileSync(join(pkg, 'bin/elanous.mjs'), `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(started)}, JSON.stringify({ build: ${JSON.stringify(name)}, args: process.argv.slice(2), state: process.env.ELANOUS_STATE_DIR }) + '\\n');`);
      return pkg;
    };
    const old = build('old', 'a'.repeat(40)), now = build('new', 'b'.repeat(40));
    symlinkSync(join(prefix, 'versions/new'), join(prefix, 'current'));
    mkdirSync(home, { recursive: true });
    const want = (prs: number[]) => writeFileSync(join(home, 'wanted.json'), JSON.stringify({ version: '0.0.0', prs, at: '2026-12-29T00:00:00Z' }));
    const starts = () => existsSync(started) ? readFileSync(started, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { build: string; args: string[]; state: string }) : [];
    const settle = async (n: number) => { for (let i = 0; i < 100 && starts().length < n; i++) await Bun.sleep(100); };

    want([41001, 41002]);
    const report = await liveFactsReader(root, liveInstallProbe(old));
    await settle(1);
    ctx.recorder.event('replaced', { report, starts: starts() });
    if (JSON.stringify(starts()) !== JSON.stringify([{ build: 'new', args: ['loop', 'butler', 'facts'], state: root }]))
      return simWorldFailure(JSON.stringify(starts()), 'the reader of the installed build is started once, for the same state');
    if ((JSON.parse(readFileSync(join(home, 'wanted.json'), 'utf8')) as { prs: number[] }).prs.length !== 2) return simWorldFailure('list changed', 'the list stays for the next reader');

    // Edges: nothing left to read; the reader is the installed build itself; a checkout, which no install replaces.
    want([]);
    for (const probe of [liveInstallProbe(old), liveInstallProbe(now), liveInstallProbe(join(root, 'checkout'))]) await liveFactsReader(root, probe);
    await Bun.sleep(500);
    ctx.recorder.event('nothing-to-read', { starts: starts().length });
    return starts().length === 1 ? { ok: true } : simWorldFailure(`${starts().length} starts`, 'a reader without work starts nobody');
  },
}];
