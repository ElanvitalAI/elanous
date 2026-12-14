import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-OWNER-MIRROR-MISSING-FILE',
  title: 'Access-only explicit universes read the host owner mirror',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'host');
    const state = join(ctx.universeRoot, 'isolated');
    const relative = 'remote-parent-credentials/cli-mirror/auth.json';
    const host = join(home, '.elanous', relative);
    const own = join(state, relative);
    mkdirSync(join(home, '.elanous', 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
    mkdirSync(join(state, 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
    const expires = 4102444800000;
    const token = `e30.${Buffer.from('{"exp":4102444800}').toString('base64url')}.sig`;
    const mirror = JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', tokens: { accessToken: token, refreshToken: '', refresh_token: '', expiresAt: expires, tokenType: 'Bearer' } } } });
    writeFileSync(host, mirror);
    const mod = join(process.cwd(), 'src/oauth/codex-owner-mirror.ts');
    const script = `import {codexOwnerMirrorAuthPath,readCodexOwnerAccessMirror} from ${JSON.stringify(mod)}; console.log(JSON.stringify([codexOwnerMirrorAuthPath(),readCodexOwnerAccessMirror('openai-codex').tokens.accessToken]));`;
    const probe = () => spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1', ELANOUS_LLM_MODE: 'real', ELANOUS_TEST_HOME: '', CODEX_HOME: '', ELANOUS_REMOTE_CODEX_MIRROR_PATH: '' } });
    const first = probe();
    writeFileSync(own, mirror);
    const second = probe();
    const ok = first.status === 0 && second.status === 0 && first.stdout.trim() === JSON.stringify([host, token]) && second.stdout.trim() === JSON.stringify([own, token]);
    ctx.recorder.event('mirror-probes', { missingHostFallback: first.status === 0, ownMirror: second.status === 0 });
    return ok ? { ok: true } : { ok: false, diff: 'synthetic host fallback or own mirror precedence failed' };
  },
}];
