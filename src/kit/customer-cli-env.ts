import rawPolicy from '../../graphs/policies/customer-cli-env.yaml';
import rawProviderPick from '../../graphs/policies/provider-pick.yaml';
import { SERVICE_KEY_CATALOG } from '../setup/service-key-catalog.js';
import { parseProviderPickPolicy } from './provider-pick/model.js';

export type CustomerCli = 'codex' | 'higgsfield';

/** Filter after all caller overrides. Names are compared case-insensitively on every OS. */
export function customerCliEnv(base: Record<string, string | undefined>, cli: CustomerCli): Record<string, string> {
  const policy = rawPolicy as { elanous_allow: string[]; own_key: Record<CustomerCli, string | null> };
  const keys = new Set([
    ...SERVICE_KEY_CATALOG.flatMap(item => item.envNames),
    ...Object.values(parseProviderPickPolicy(rawProviderPick).capabilities)
      .flatMap(cap => cap.providers.flatMap(provider => provider.keyRef ? [provider.keyRef] : [])),
  ].map(name => name.toUpperCase()));
  const allowed = new Set(policy.elanous_allow.map(name => name.toUpperCase()));
  const own = policy.own_key[cli]?.toUpperCase();
  const out: Record<string, string> = Object.fromEntries(Object.entries(base).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  for (const name of Object.keys(out)) {
    const upper = name.toUpperCase();
    // Policy mistakes must not turn a credential into an allowed Elanous setting.
    if ((upper.startsWith('ELANOUS_') && (!allowed.has(upper) || /(?:KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL)/.test(upper)))
      || (keys.has(upper) && upper !== own)) delete out[name];
  }
  return out;
}
