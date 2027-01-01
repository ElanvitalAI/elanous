import { join } from 'node:path';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { liveSiteVault } from '../../../browser-companion/site-vault.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getSecretAsync, resetBackendRegistry, setSecretAsync } from '../../../nexus/config/secrets/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SITE-PASSWORD-PENDING-RECOVERY',
  title: 'Pending site credentials survive restart for user resolution',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const source = getElanousConfigDirOverrideSource();
    const previousDir = source ? getElanousConfigDir() : undefined;
    const host = 'recovery.invalid', old = 'synthetic-old-password', user = 'synthetic-user';
    const logs: string[] = [], prompts: unknown[] = [];
    let hub: CompanionHub | undefined, ext: ReturnType<typeof createCompanion> | undefined;
    let next = '';
    try {
      setElanousConfigDir(join(ctx.universeRoot, 'vault'));
      const rules = parseCompanionPolicy().credentials;
      await setSecretAsync(`site:${host}:username`, user);
      await setSecretAsync(`site:${host}:password`, old);
      const vault = liveSiteVault(rules);
      const revision = await vault.rotate!(host, async (previous, generated) => {
        if (previous !== old || !generated || generated === old) throw new Error('Expected old and distinct new credential at submission');
        next = generated;
        throw new Error('Synthetic interruption after submission');
      }).catch(() => undefined);
      if (revision !== undefined || !next) throw new Error('Expected interrupted submission');
      resetBackendRegistry();
      const restarted = liveSiteVault(rules);
      const saved = await restarted.read(host);
      if (saved.username !== user || saved.password !== old) throw new Error('Expected saved sign-in unchanged after restart');
      const marker = await getSecretAsync(`site:${host}:password:pending`);
      const row = marker && await getSecretAsync(marker);
      const kept = row && JSON.parse(row) as { previous?: string; next?: string };
      if (!kept || kept.previous !== old || kept.next !== next) throw new Error('Expected both submitted credential values in recovery slot');
      const tabs = [{ id: 1, url: 'https://unrelated.invalid/', title: 'Synthetic tab', groupId: -1, windowId: 1, active: true }];
      hub = new CompanionHub({ home: join(ctx.universeRoot, 'home'), port: 0, vault: restarted, log: line => logs.push(line) });
      const { port, code } = hub.start();
      ext = createCompanion({ chrome: fakeChrome(tabs).chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port } });
      ext.subscribe(status => { if (status.consent) prompts.push(status.consent); });
      await ext.connect(code);
      await waitFor(() => prompts.length > 0);
      const question = JSON.stringify(prompts);
      if (!question.includes(host) || !question.includes('accept the new password')) throw new Error('Expected a question about the pending site after restart');
      const prompt = ext.status().consent;
      if (!prompt || !await ext.answerConsent(prompt.requestId, 'always')) throw new Error('Expected an uncertain answer to remain pending');
      await waitFor(() => logs.some(line => line.includes('outcome=pending')));
      if (!(await restarted.has(host)).pendingRotation) throw new Error('Expected uncertainty to retain the pending marker');
      await setSecretAsync(`site:${host}:password`, 'synthetic-other-password');
      if ((await restarted.settleRotation!(host, true)).outcome !== 'kept-other') throw new Error('Expected conflicting saved sign-in to remain untouched');
      resetBackendRegistry();
      if (!(await liveSiteVault(rules).has(host)).pendingRotation) throw new Error('Expected conflict to remain pending after another restart');
      const output = JSON.stringify({ logs, prompts });
      if (output.includes(old) || output.includes(next)) throw new Error('Expected no credentials in logs or prompts');
      ctx.recorder.event('recovery', { savedSignIn: 'unchanged', credentialsRetained: true, restartQuestion: true, uncertainty: 'pending', conflict: 'pending' });
      return { ok: true };
    } catch {
      return { ok: false, diff: 'Pending credential recovery did not satisfy the restart and conflict checks.' };
    } finally {
      await ext?.stop(); hub?.stop();
      resetBackendRegistry();
      if (source && previousDir) setElanousConfigDir(previousDir, source); else resetElanousConfigDir();
    }
  },
}];
