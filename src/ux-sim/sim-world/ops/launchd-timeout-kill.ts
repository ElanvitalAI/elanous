import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderStandbyServicePlist, standbyHqServiceSpecs } from '../../../hq/standby-services.js';
import { renderLaunchdPlist } from '../../../nexus/install/launchd.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function programArguments(xml: string): string[] {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1] ?? '';
  return Array.from(array.matchAll(/<string>(.*?)<\/string>/g), match => match[1]!);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAUNCHD-TIMEOUT-KILL',
  title: 'Launchd loop timeouts kill stuck children after five seconds',
  async run(ctx) {
    const home = ctx.universeRoot;
    const train = standbyHqServiceSpecs({ home, platform: 'darwin' }).find(s => s.label === 'com.elanous.train-manager')!;
    const render = (programArgumentsOverride: string[]) =>
      programArguments(renderStandbyServicePlist({ ...train, programArguments: programArgumentsOverride }));
    const timed = render(['timeout', '1', '/bin/sh', 'stuck.sh']);
    const nexus = programArguments(renderLaunchdPlist({
      workingDirectory: home, stdoutPath: join(home, 'out'), stderrPath: join(home, 'err'),
      command: ['/opt/bin/gtimeout', '--signal=TERM', '-k', '30', '20s', 'eln', 'loop', 'run', 'train-manager'],
    }));
    const plain = render(['eln', 'loop', 'run', 'train-manager']);
    ctx.recorder.event('launchd.arguments', { timed, nexus, plain });
    if (JSON.stringify([timed, nexus, plain]) !== JSON.stringify([
      ['timeout', '-k', '5', '1', '/bin/sh', 'stuck.sh'],
      ['/opt/bin/gtimeout', '-k', '5', '--signal=TERM', '20s', 'eln', 'loop', 'run', 'train-manager'],
      ['eln', 'loop', 'run', 'train-manager'],
    ])) return simWorldFailure('Unexpected launchd ProgramArguments');

    // Fake launchd executes the rendered argv. A finite sleep bounds even a broken timeout.
    writeFileSync(join(home, 'stuck.sh'), "trap '' TERM\necho ready\nexec /bin/sleep 12\n");
    const start = performance.now();
    const result = spawnSync(timed[0]!, timed.slice(1), { cwd: home, encoding: 'utf8' });
    const elapsed = performance.now() - start;
    ctx.recorder.event('launchd.timeout', { elapsed, status: result.status, signal: result.signal, error: result.error?.message });
    return result.stdout?.trim() === 'ready' && elapsed >= 5900 && (result.signal === 'SIGKILL' || result.status === 137)
      ? { ok: true }
      : simWorldFailure('TERM-resistant loop did not reach SIGKILL after its grace period');
  },
}];
