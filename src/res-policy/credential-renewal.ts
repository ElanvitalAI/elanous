import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import graph from '../../graphs/credential-renewal.yaml';
import { handlePrefix, renewalRecipes } from '../browser-shared/renewal-recipes.js';
import { nextNode } from '../graph-runner/runner-routing.js';
import { normalizeVaultHost, readVaultMeta, writeFileAtomic0600 } from '../nexus/config/secrets/vault/meta.js';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';
import { selectRenewalBody } from './renewal-body.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { credentialFindings, patrolCard } from './patrol.js';
import type { PatrolRunDeps } from './patrol-run.js';
import type { ResPolicy } from './policy.js';

const { entry_node, edges } = graph as { entry_node: string; edges: Parameters<typeof nextNode>[0] };
const route = (node: string, outcome?: string) => nextNode(edges, node, 'ok', outcome);
const note = 'Complete credential renewal in the browser. Never paste the secret into chat.';

async function replay(dir: string, id: string, selected: (body: { driver: string; instance: string }) => void, browserPolicy?: unknown) {
  let call: ReturnType<typeof bindRecipeBridge> | undefined;
  let opened = false;
  try {
    const steps = renewalRecipes(dir).get(id);
    const capture = steps?.at(-1);
    if (!steps || !capture) return 'blocked';
    const body = selectRenewalBody(browserPolicy);
    call = body.call;
    selected({ driver: body.driver, instance: body.instance });
    const { url, selector } = capture;
    const check = await call('desktop_browser_state', { renewalCheck: true, secretRef: id, url, selector });
    if (check.ok !== true || check.approved !== true) return 'blocked';
    const page = await call('desktop_browser_open', { url });
    if (page.ok !== true || page.handoff) return 'blocked';
    opened = true;
    if (page.url !== new URL(url).origin || page.loading || page.note || page.signIn || page.otpCode || page.confirmation) return 'blocked';
    for (const step of steps) {
      const tool = step.operation === 'fill' ? 'desktop_browser_fill_credential' : 'desktop_browser_capture_secret';
      const receipt = await call(tool, { secretRef: step.name, selector: step.selector });
      if (receipt.ok !== true || receipt.operation !== step.operation || receipt.secretRef !== step.name ||
          receipt.site !== new URL(url).origin || receipt.handoff) return 'blocked';
    }
    opened = false;
    return 'stored';
  } catch { return 'blocked'; } // Never forward bridge errors, page facts or receipts.
  finally {
    if (opened && call) await call('desktop_browser_handoff', { note }).catch(() => {});
  }
}

/** A live patrol tick uses the same expiry warning as the resource card. OAuth refresh belongs to its owner. */
export async function renewExpiringHandles(dir: string, host: string, policy: ResPolicy, now: Date, post: PatrolRunDeps['postCard'], browserPolicy?: unknown) {
  for (const item of readVaultMeta(dir).items) {
    const { id, kind, expiresAt, provider } = item;
    if (!id.startsWith(handlePrefix) || !expiresAt || item.ownerHost !== normalizeVaultHost(host)) continue;
    const warning = credentialFindings(policy, now, { provider, account: id, expiresAt });
    if (!warning.some(f => f.rule === 'credential-expiry')) continue;

    // Claim before browser I/O. A concurrent tick or lost reply must never rotate a one-time token twice.
    const key = createHash('sha256').update(JSON.stringify([id, expiresAt])).digest('hex');
    const ledger = join(dir, 'renewals');
    mkdirSync(ledger, { recursive: true, mode: 0o700 });
    const file = join(ledger, key + '.json');
    let body: { driver: string; instance: string } | undefined;
    const row = (outcome: string) => JSON.stringify({ at: now.toISOString(), id, expiresAt, outcome, body }) + '\n';
    const owner = patrolCard(warning, false)!.to;
    const card = () => post({ to: owner, body: `Renewal needs attention for ${id}. ${note}` }, 'credential-renewal:' + key);
    const lock = await acquireLockAsync(join(ledger, 'browser.lock'));
    try {
      if (existsSync(file)) {
        // An interrupted attempt is uncertain. Escalate through the idempotent card door, never retry capture.
        const previous = JSON.parse(readFileSync(file, 'utf8'));
        if (previous.outcome === 'pending') {
          body = previous.body;
          card();
          writeFileAtomic0600(file, ledger, row('handoff'));
        }
        continue;
      }
      writeFileSync(file, row('pending'), { flag: 'wx', mode: 0o600 });
      let node = route(entry_node, kind);
      let outcome = 'skipped';
      if (node === 'renew') {
        outcome = await replay(dir, id, selected => {
          body = selected;
          writeFileAtomic0600(file, ledger, row('pending'));
        }, browserPolicy);
        node = route(node, outcome);
      }
      if (node === 'handoff') {
        card();
        outcome = 'handoff';
        node = route(node);
      }
      if (!lock.stillHeld()) throw new Error('Renewal lock lost');
      if (node !== 'audit') throw new Error('Invalid renewal graph');
      writeFileAtomic0600(file, ledger, row(outcome));
    } finally { lock.release(); }
  }
}
