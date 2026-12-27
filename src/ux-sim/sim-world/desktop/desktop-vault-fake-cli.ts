// A stand-in process for DESKTOP-VAULT-SCREEN; state on disk is encrypted, and values travel over stdin.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { encryptSecretBundle, decryptSecretBundle } from '../../../nexus/config/secrets/transfer.js';
import { SECRETS_VERSION } from '../../../nexus/config/types.js';

const path = process.env.ELN_SIM_VAULT_FILE;
const vaultPassphrase = 'isolated-scene-vault-passphrase';
if (!path) throw new Error('isolated vault required');
if (process.env.ELN_SIM_VAULT_LOCKED === '1') process.exit(1);
const args = process.argv.slice(2);
const input = await Bun.stdin.text();
const values: Record<string, string> = existsSync(path) ? (await decryptSecretBundle(readFileSync(path, 'utf8'), vaultPassphrase)).secrets : {};
let result: object;
if (args[1] === 'list') result = { entries: Object.entries(values).map(([storedName, value]) => {
  const name = storedName.replace(/^app:([^:]+):/, 'app/$1/');
  const internal = name.startsWith('app/') || name.startsWith('site:');
  return { name, service: name.startsWith('ANTHROPIC_API_KEY') ? 'anthropic-api' : null, last4: internal ? null : value.slice(-4), storage: 'fake', scope: internal ? 'internal' : 'personal' };
}) };
else if (args[1] === 'test') result = { status: values[args[2]!] ? 'verified' : 'missing' };
else if (args[1] === 'rm') { delete values[args[2]!]; await writeFileSync(path, await encryptSecretBundle({ version: SECRETS_VERSION, secrets: values }, vaultPassphrase)); result = { status: 'removed' }; }
else if (args[1] === 'check-and-save') {
  const ask = JSON.parse(input) as { value: string; service?: string; replace?: string; saveWithoutChecking?: boolean };
  if (ask.value.includes('sim-invalid')) result = { status: 'invalid' };
  else if (!ask.value.startsWith('sk-ant-') && !ask.service) result = { status: 'choose-provider' };
  else if (process.env.ELN_SIM_VAULT_OFFLINE === '1' && !ask.saveWithoutChecking) result = { status: 'unavailable', service: 'anthropic-api' };
  else {
    const name = ask.replace ?? (Object.hasOwn(values, 'ANTHROPIC_API_KEY') ? 'ANTHROPIC_API_KEY_2' : 'ANTHROPIC_API_KEY');
    values[name] = ask.value;
    writeFileSync(path, await encryptSecretBundle({ version: SECRETS_VERSION, secrets: values }, vaultPassphrase));
    result = { status: 'saved', name, ...(ask.saveWithoutChecking ? { unchecked: true } : {}) };
  }
} else if (args[1] === 'export') {
  const ask = JSON.parse(input) as { passphrase: string; confirmation: string };
  if (ask.passphrase !== ask.confirmation) throw new Error('invalid');
  const file = args[args.indexOf('--to') + 1]!;
  writeFileSync(file, await encryptSecretBundle({ version: SECRETS_VERSION, secrets: values }, ask.passphrase), { flag: 'wx' });
  result = { status: 'exported', count: Object.keys(values).length };
} else if (args[1] === 'import') {
  const ask = JSON.parse(input) as { passphrase: string; confirmedConflicts?: string[]; expectedBundleHash?: string };
  const contents = readFileSync(args[2]!, 'utf8');
  const bundleHash = createHash('sha256').update(contents).digest('hex');
  if (ask.expectedBundleHash && ask.expectedBundleHash !== bundleHash) throw new Error('bundle changed');
  const bundle = await decryptSecretBundle(contents, ask.passphrase);
  const conflicts = Object.keys(bundle.secrets).filter((name: string) => Object.hasOwn(values, name));
  if (args.includes('--preview')) result = { status: 'preview', count: Object.keys(bundle.secrets).length, conflicts, bundleHash };
  else {
    if (JSON.stringify(ask.confirmedConflicts) !== JSON.stringify(conflicts)) throw new Error('conflicts changed');
    Object.assign(values, bundle.secrets);
    writeFileSync(path, await encryptSecretBundle({ version: SECRETS_VERSION, secrets: values }, vaultPassphrase));
    result = { status: 'imported' };
  }
} else throw new Error('unexpected operation');
process.stdout.write(JSON.stringify(result));
