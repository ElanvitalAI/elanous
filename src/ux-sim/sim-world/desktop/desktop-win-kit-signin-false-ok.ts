import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptShell } from '../../../platform/default-shell.js';
import { fakeEnv } from '../../simkit/fake-env.js';
import type { SimWorldScenario } from '../types.js';

// Run the kit's actual WSL probe. Only the login processes and the passwd home are synthetic.
function probe(output: string, codex = false, exit = 0) {
  const kit = readFileSync(new URL('../../../../scripts/windows-setup.ps1', import.meta.url), 'utf8');
  const source = kit.match(/^# Sign-in evidence[^]*?(?=^echo "systemd=)/m)?.[0];
  assert.ok(source);
  const shell = scriptShell();
  assert.ok(shell.found);
  const home = mkdtempSync(join(tmpdir(), 'kit-signin-'));
  try {
    const script = `
getent() { printf 'test:x:1:1::%s:\\n' "$HOME"; }
su() {
  case "$4" in
    'eln login status --json') printf '%s\\n' "$RESULT"; return "$EXIT_CODE" ;;
    'codex login status') return "$CODEX_EXIT" ;;
    *) return 127 ;;
  esac
}
${source}`;
    const stdout = execFileSync(shell.path, [...shell.args, script], {
      encoding: 'utf8',
      env: fakeEnv({ HOME: home, PATH: process.env.PATH ?? '', RESULT: output, EXIT_CODE: String(exit), CODEX_EXIT: codex ? '0' : '1' }),
    });
    const signed = stdout.match(/^signedin=(.*)$/m)?.[1]?.trim();
    const status = stdout.match(/^signinstatus=(.*)$/m)?.[1];
    return { signed, row: `SignIn ${status}`, eln: stdout.match(/^elnstatus=(.*)$/m)?.[1] };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-WIN-KIT-SIGNIN-FALSE-OK',
    title: 'Signed-out provider names never count as sign-in evidence',
    async run(ctx) {
      const result = probe('[{"provider":"openai-codex","signedIn":false},{"provider":"anthropic","signedIn":false},{"provider":"google","signedIn":false}]');
      assert.equal(result.signed, '');
      assert.notEqual(result.row, 'SignIn OK');
      assert.equal(result.row, 'SignIn FAIL');
      assert.equal(result.eln, 'known');
      ctx.recorder.event('kit.signed-out', result);
      return { ok: true };
    },
  },
  {
    id: 'DESKTOP-WIN-KIT-SIGNIN-FALSE-OK-EDGES',
    title: 'Codex alone, absent Claude and unsupported login status',
    async run(ctx) {
      const only = probe('[{"provider":"openai-codex","signedIn":true},{"provider":"claude","signedIn":false}]');
      assert.deepEqual(only, { signed: 'ChatGPT(Codex)', row: 'SignIn OK', eln: 'known' });
      assert.deepEqual(probe('[{"provider":"anthropic","signedIn":true},{"provider":"gemini","signedIn":true}]'),
        { signed: 'Claude Google(Gemini)', row: 'SignIn OK', eln: 'known' });
      const old = probe('openai-codex (no tokens on file)');
      assert.deepEqual(old, { signed: '', row: 'SignIn FAIL', eln: 'unknown' });
      assert.deepEqual(probe('[]'), { signed: '', row: 'SignIn FAIL', eln: 'known' });
      assert.deepEqual(probe('[{"provider":"google","signedIn":"false"}]'), old);
      assert.deepEqual(probe('[{"provider":"google","signedIn":true}]', false, 1), old);
      assert.deepEqual(probe('', true, 1), { signed: 'ChatGPT(Codex)', row: 'SignIn OK', eln: 'unknown' });
      ctx.recorder.event('kit.signin-edges', { only, old });
      return { ok: true };
    },
  },
];
