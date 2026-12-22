import { expect, test } from 'bun:test';
import policyFile from '../../graphs/policies/browser-external-vault.yaml';
import facts from '../ux-sim/sim-world/browser/bitwarden-vault.facts.yaml';
import { bitwardenSiteVault, type BitwardenPolicy } from './bitwarden-vault.js';
import { liveSiteVault } from './site-vault.js';
import { parseCompanionPolicy } from './protocol.js';

const defaults = policyFile.bw as BitwardenPolicy;
const rules = parseCompanionPolicy().credentials;
test('rejects remote endpoints, embedded credentials and unknown providers', () => {
  for (const endpoint of [facts.page, defaults.endpoint.replace('http:', 'https:'), `${defaults.endpoint}/nested`]) {
    expect(() => bitwardenSiteVault(rules, { ...defaults, endpoint })).toThrow('Bitwarden sign-in unavailable');
  }
  const endpoint = new URL(defaults.endpoint);
  endpoint.password = facts.password;
  expect(() => bitwardenSiteVault(rules, { ...defaults, endpoint: endpoint.href })).toThrow('Bitwarden sign-in unavailable');
  expect(() => liveSiteVault(rules, { ...policyFile, provider: 'unknown' })).toThrow();
});

test('an unmapped or malformed binding never reads the vault', async () => {
  const host = new URL(facts.page).hostname;
  const vault = bitwardenSiteVault(rules, { ...defaults, items: { [host]: '../item' } });
  expect(await vault.has(host)).toEqual({ username: false, password: false });
  await expect(vault.read(host)).rejects.toThrow('Bitwarden sign-in unavailable');
  expect(await vault.has('constructor')).toEqual({ username: false, password: false });
});
