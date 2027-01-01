import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../../elanous-config-dir.js';
import { setSecretAsync, getSecretAsync } from '../../../../nexus/config/secrets/index.js';
import { parseCompanionPolicy } from '../../../../browser-companion/protocol.js';
import { liveSiteVault } from '../../../../browser-companion/site-vault.js';
import { rotatePassword, settlePasswordRotation } from '../../../../browser-companion/password-rotation.js';

const [root, phase] = process.argv.slice(2);
if (!root) throw new Error('Missing universe');
setElanousConfigDir(root);
const host = 'restart.example.test';
const id = `site:${host}:password`;
const vault = liveSiteVault(parseCompanionPolicy().credentials);
if (phase === 'write') {
  await setSecretAsync(`site:${host}:username`, 'restart-user');
  await setSecretAsync(id, 'restart-old');
  let next = '';
  let calls = 0;
  const cdp = async (method: string, params: Record<string, unknown> = {}) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'Runtime.evaluate') return { result: { objectId: 'field' } };
    if (method === 'Runtime.callFunctionOn') {
      if (typeof params.functionDeclaration === 'string' && params.functionDeclaration.includes('const limits = fresh.map')) return { result: { value: null } };
      calls++;
      if (calls <= 2) return { result: { value: host } };
      if (calls === 3) {
        const args = params.arguments as { value: string }[];
        if (args[0]?.value !== 'restart-old') throw new Error('Wrong original password');
        next = args[1]!.value;
      }
      return { result: { value: true } };
    }
    return {};
  };
  await rotatePassword(cdp, host, vault, async () => true, true);
  if (!next || next === 'restart-old') throw new Error('Missing new password');
  writeFileSync(join(root, 'injected-password'), next, { mode: 0o600 });
} else if (phase === 'read') {
  const pending = await vault.listPendingRotations!();
  if (JSON.stringify(pending) !== JSON.stringify([{ site: 'restart.example.test', since: '' }])) throw new Error('Pending rotation missing');
  const saved = await vault.read(host);
  if (saved.username !== 'restart-user' || saved.password !== 'restart-old') throw new Error('Saved sign-in changed');
  const revision = await getSecretAsync(`${id}:pending`);
  if (!revision) throw new Error('Missing pending marker');
  const pair = JSON.parse((await getSecretAsync(revision)) ?? 'null');
  if (pair?.previous !== 'restart-old' || pair?.next !== readFileSync(join(root, 'injected-password'), 'utf8')) throw new Error('Recovery values changed');
  let asked = false;
  // Keep the simulated person's prompt unanswered while observing the real settlement path.
  void settlePasswordRotation(host, vault, () => { asked = true; return new Promise(() => {}); });
  if (!asked || await getSecretAsync(`${id}:pending`) !== revision || (await vault.read(host)).password !== 'restart-old') throw new Error('Unanswered prompt changed pending state');
} else throw new Error('Unknown phase');
