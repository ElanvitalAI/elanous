import { spawn } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import { describe, expect, test } from 'bun:test';
import { createSecretPrompt } from './secret-prompt.js';

function runPipedSecretPrompt(message: string, pipedStdin: string, confirmReply?: string, confirmFd = '3', recording = true) {
  const guardMod = new URL('../security/vault-sidechannel.ts', import.meta.url).href;
  const promptMod = new URL('./secret-prompt.ts', import.meta.url).href;
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, EXPECTED_SECRET: pipedStdin.trimEnd() };
    if (confirmReply !== undefined) env.ELANOUS_SECRET_CONFIRM_FD = confirmFd;
    else delete env.ELANOUS_SECRET_CONFIRM_FD;
    const useExtraFd = confirmReply !== undefined && Number(confirmFd) >= 3;
    const child = spawn(process.execPath, ['-e', `
      import { createSecretPrompt } from ${JSON.stringify(promptMod)};
      import { registerSecretRecorder } from ${JSON.stringify(guardMod)};
      if (${recording}) registerSecretRecorder();
      const value = await createSecretPrompt()(${JSON.stringify(message)});
      if (value !== process.env.EXPECTED_SECRET) { console.error('mismatch'); process.exit(2); }
      console.log('piped-ok');
    `], { env, stdio: useExtraFd ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout?.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr?.on('data', chunk => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
    if (useExtraFd) (child.stdio[3] as NodeJS.WritableStream).end(confirmReply);
    child.stdin?.end(pipedStdin);
  });
}

describe('createSecretPrompt', () => {
  test('collects a complete hidden multi-line .env paste through its blank-line terminator', async () => {
    const input = new PassThrough();
    let outputText = '';
    const output = new Writable({ write(chunk, _encoding, callback) { outputText += chunk.toString(); callback(); } });
    const prompt = createSecretPrompt(input, output, { confirm: async () => true });
    const result = prompt('.env 형식 키를 붙여 넣고 빈 줄로 끝내세요: ');
    await new Promise(resolve => setImmediate(resolve));
    input.end('ANTHROPIC_API_KEY=secret-one\nOPENAI_API_KEY=secret-two\n\n');

    expect(await result).toBe('ANTHROPIC_API_KEY=secret-one\nOPENAI_API_KEY=secret-two');
    expect(outputText).toBe('.env 형식 키를 붙여 넣고 빈 줄로 끝내세요: \n');
    expect(outputText).not.toContain('secret-one');
    expect(outputText).not.toContain('secret-two');
  });

  test('reads piped single secret and .env via real stdin when separate confirmation FD approves', async () => {
    const single = await runPipedSecretPrompt('Secret value: ', 'piped-secret-token\n', 'yes\n');
    expect(single.code).toBe(0);
    expect(single.stdout).toContain('piped-ok');
    expect(single.stdout).not.toContain('piped-secret-token');

    const envPaste = await runPipedSecretPrompt('.env paste: ', 'ANTHROPIC_API_KEY=piped-one\nOPENAI_API_KEY=piped-two\n\n', 'yes\n');
    expect(envPaste.code).toBe(0);
    expect(envPaste.stdout).toContain('piped-ok');
    expect(envPaste.stdout).not.toContain('piped-one');
    expect(envPaste.stdout).not.toContain('piped-two');
  });

  test('a piped key is taken without a question while nothing is known to record', async () => {
    const piped = await runPipedSecretPrompt('Secret value: ', 'piped-secret-token\n', undefined, '3', false);
    expect(piped.code).toBe(0);
    expect(piped.stdout).toContain('piped-ok');
  });

  test('while recording, fails closed on piped stdin when separate confirmation is missing, declined, or points to stdin', async () => {
    const missing = await runPipedSecretPrompt('Secret value: ', 'piped-secret-token\n');
    expect(missing.code).not.toBe(0);

    const declined = await runPipedSecretPrompt('Secret value: ', 'piped-secret-token\n', 'no\n');
    expect(declined.code).not.toBe(0);

    const stdinFd = await runPipedSecretPrompt('Secret value: ', 'yes\n', 'yes\n', '0');
    expect(stdinFd.code).not.toBe(0);
  });
});
