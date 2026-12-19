/** Authorization kernel for a tailnet helper. The caller must obtain `peer` from
 * the accepted socket, never from the request body, and resolve it with whois
 * on every request. This module does not start a listener or execute requests. */
export interface TailnetIdentity { node: string; user: string; tags: string[] }
export interface TailnetPolicy {
  owner: string;
  allowedNodes: readonly string[];
  allowedTags: readonly string[];
  /** Users whose access to this device has been approved by its owner. */
  consents: readonly string[];
  /** When present the administrator's list replaces the local list. */
  admin?: { allowedNodes: readonly string[]; allowedTags: readonly string[] };
}
export interface TailnetRequest { peer: string; verb: string; args: readonly string[] }
export interface TailnetAuthDeps {
  whois(peer: string): Promise<TailnetIdentity>;
  audit(result: 'allow' | 'deny'): void;
}

/** Fail closed on malformed identities, lookup failures and unknown verbs. */
export async function authorizeTailnetRequest(request: TailnetRequest, policy: TailnetPolicy, deps: TailnetAuthDeps): Promise<boolean> {
  let allowed = false;
  try {
    const identity = await deps.whois(request.peer);
    const list = policy.admin ?? policy;
    const validIdentity = typeof identity.node === 'string' && identity.node.length > 0 &&
      typeof identity.user === 'string' && identity.user.length > 0 && Array.isArray(identity.tags) &&
      identity.tags.every(tag => typeof tag === 'string');
    const validVerb = request.verb === 'scenario' || request.verb === 'remote-support' || request.verb === 'vm-control';
    // VM arguments are data, not a command line. Reject metacharacters and option-like values.
    const validArgs = Array.isArray(request.args) && request.args.every(arg => typeof arg === 'string') &&
      (request.verb !== 'vm-control' || request.args.every(arg => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(arg)));
    allowed = validIdentity && validVerb && validArgs && list.allowedNodes.includes(identity.node) &&
      identity.tags.some(tag => list.allowedTags.includes(tag)) &&
      (identity.user === policy.owner || policy.consents.includes(identity.user));
  } catch {
    allowed = false;
  }
  // An audit failure must also prevent the operation.
  try { deps.audit(allowed ? 'allow' : 'deny'); } catch { return false; }
  return allowed;
}
