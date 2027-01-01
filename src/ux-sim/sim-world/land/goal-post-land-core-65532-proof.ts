import { chmodSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { intakeOrganMail, liveOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65532-PROOF',
  title: 'Home-relative placement paths cross the remote shell',
  async run(ctx) {
    const root = ctx.universeRoot;
    const bin = join(root, 'bin');
    const home = join(root, 'remote home');
    const ledger = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, 'elanous-work', "repo's space"), { recursive: true });
    mkdirSync(join(home, 'elanous-work', 'work'), { recursive: true });
    mkdirSync(ledger, { recursive: true });
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nfor arg do last=$arg; done\nexec /bin/sh -c "$last"\n');
    chmodSync(join(bin, 'ssh'), 0o755);
    writeFileSync(join(ledger, 'ledger.json'), JSON.stringify({ batches: { 'b-proof': { host: 'host-a', testHost: 'host-b', goals: ['PROOF-CELL'], repoPath: "~/elanous-work/repo's space", workDir: '~/elanous-work/work' } } }));
    const oldPath = process.env.PATH; const oldHome = process.env.HOME;
    try {
      process.env.PATH = `${bin}:${oldPath ?? ''}`; process.env.HOME = home;
      const probe = liveOrganMail().probeHostPaths!;
      const spec = loadOrgans().find(o => o.spec?.id === 'tc')?.spec;
      if (!spec) return simWorldFailure('TC organ missing');
      const mail = { id: 65532, from: 'DSP', kind: 'request', body: 'b-proof(PROOF-CELL 접근 가능한 저장소/시험 호스트 경로)' };
      const port = { unread: () => [mail], reply: () => {}, ack: () => {}, probeHostPaths: probe };
      intakeOrganMail(spec, 'tc-super-agent', root, new Date('2026-12-29T00:00:00Z'), port);
      const rows = readRx(prescriptionsPath(root, 'tc'));
      const why = rows.find(row => row.id === 'tc:mail#65532')?.why ?? '';
      if (!why.includes("호스트=host-a, 저장소=~/elanous-work/repo's space, 시험경로=~/elanous-work/work, 시험호스트=host-b")) return simWorldFailure('home-relative placement must be confirmed', why);
      // U1: Run the real DSP entrance and probe with only the product fix reverted in an isolated source tree.
      const sourceRoot = fileURLToPath(new URL('../../..', import.meta.url));
      const mutantBase = join(root, 'historical');
      const mutantRoot = join(mutantBase, 'src');
      mkdirSync(mutantBase, { recursive: true });
      symlinkSync(join(sourceRoot, '..', 'graphs'), join(mutantBase, 'graphs'));
      symlinkSync(join(sourceRoot, '..', 'node_modules'), join(mutantBase, 'node_modules'));
      for (const [source, target, excluded] of [
        [sourceRoot, mutantRoot, 'kit'],
        [join(sourceRoot, 'kit'), join(mutantRoot, 'kit'), 'elan-organ'],
        [join(sourceRoot, 'kit', 'elan-organ'), join(mutantRoot, 'kit', 'elan-organ'), 'coordinator-mail.ts'],
      ]) {
        mkdirSync(target, { recursive: true });
        for (const name of readdirSync(source)) if (name !== excluded) symlinkSync(join(source, name), join(target, name));
      }
      const source = readFileSync(join(sourceRoot, 'kit', 'elan-organ', 'coordinator-mail.ts'), 'utf8');
      const fixedLine = 'return `test -d ${tilde ? \'"$HOME"\' : \'\'}\'${rest.replaceAll("\'", "\'\\\\\'\'")}\'`;';
      const oldLine = 'return `test -d \'${path.replaceAll("\'", "\'\\\\\'\'")}\'`;';
      if (!source.includes(fixedLine)) return simWorldFailure('could not construct historical product probe');
      const mutantPath = join(mutantRoot, 'kit', 'elan-organ', 'coordinator-mail.ts');
      writeFileSync(mutantPath, source.replace(fixedLine, oldLine));
      const historical = await import(pathToFileURL(mutantPath).href) as typeof import('../../../kit/elan-organ/coordinator-mail.js');
      const historicalMail = { ...mail, id: 65533 };
      const historicalPort = { ...port, unread: () => [historicalMail], probeHostPaths: historical.liveOrganMail().probeHostPaths! };
      historical.intakeOrganMail(spec, 'tc-super-agent', root, new Date('2026-12-29T00:00:00Z'), historicalPort);
      const historicalWhy = readRx(prescriptionsPath(root, 'tc')).find(row => row.id === 'tc:mail#65533')?.why ?? '';
      if (!historicalWhy.includes('경로 미확인')) return simWorldFailure('historical product probe must report existing synthetic paths unconfirmed', historicalWhy);
      // E1: Paths outside the reported successful ~/ case retain their literal outcomes.
      const otherResults = [probe('host-a', [join(home, 'elanous-work', 'work')]), probe('host-b', [join(home, 'missing')]), probe('host-a', ['~/elanous-work/missing']), probe('host-a', ["~/elanous-work/repo's space", '~/elanous-work/missing']), probe('host-b', ['$(exit 0)'])];
      if (JSON.stringify(otherResults) !== '[true,false,false,false,false]') return simWorldFailure('other path inputs keep their results', JSON.stringify(otherResults));
      ctx.recorder.event('placement-shell', { confirmed: true, missing: false });
      return { ok: true };
    } finally {
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    }
  },
}];
