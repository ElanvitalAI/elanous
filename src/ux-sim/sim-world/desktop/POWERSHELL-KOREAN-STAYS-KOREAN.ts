import { runPowerShellText } from '../../../platform/win-ps-text.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { SpawnSyncOptionsWithBufferEncoding, SpawnSyncReturns } from 'node:child_process';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERSHELL-KOREAN-STAYS-KOREAN',
  title: 'Korean survives redirected PowerShell text and mixed native output',
  async run(ctx) {
    const filename = '견적서';
    const script = "Write-Output '견적서'; [Console]::In.ReadToEnd()";
    const cp949 = Buffer.from([0xb0, 0xdf, 0xc0, 0xfb, 0xbc, 0xad]);
    const output = Buffer.concat([Buffer.from('견적서\r\n'), cp949, Buffer.from('\n'), Buffer.from([0xff, 0x0a]), Buffer.from('견적서')]);
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      if (actual !== expected) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    for (const version of ['5.1', '7.4']) {
      let called = false;
      const run = (file: string, args: readonly string[], options: SpawnSyncOptionsWithBufferEncoding): SpawnSyncReturns<Buffer> => {
        called = true;
        check(`${version} executable`, /(?:^|[\\/])powershell\.exe$/i.test(file), version === '5.1');
        if (version !== '5.1') check(`${version} executable name`, file, 'pwsh.exe');
        const index = args.indexOf('-EncodedCommand');
        const command = index < 0 ? '' : Buffer.from(args[index + 1] ?? '', 'base64').toString('utf16le');
        check(`${version} script`, command.includes(script), true);
        for (const setting of ['[Console]::InputEncoding = $utf8', '[Console]::OutputEncoding = $utf8', '$OutputEncoding = $utf8', '[System.Text.UTF8Encoding]::new($false)']) {
          check(`${version} ${setting}`, command.includes(setting), true);
        }
        check(`${version} legacy default`, command.includes("$PSDefaultParameterValues['*:Encoding'] = 'utf8'"), version === '5.1');
        check(`${version} input`, Buffer.from(options.input as Uint8Array).toString('utf8'), filename);
        return { pid: 1, output: [null, output, Buffer.alloc(0)], stdout: output, stderr: Buffer.alloc(0), status: 0, signal: null };
      };
      const result = runPowerShellText(script, filename, version, version === '5.1' ? 'powershell.exe' : 'pwsh.exe', run);
      check(`${version} process invoked`, called, true);
      check(`${version} status`, result.status, 0);
      check(`${version} output`, result.stdout, '견적서\r\n견적서\n�\n견적서');
    }
    ctx.recorder.event('powershell-korean', { versions: ['5.1', '7.4'], failures });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
