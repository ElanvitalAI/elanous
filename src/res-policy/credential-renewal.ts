import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import graph from '../../graphs/credential-renewal.yaml';
import { recordBrowserRecipeFriction } from '../browser-shared/browser-recipe-friction.js';
import { handlePrefix, renewalRecipes } from '../browser-shared/renewal-recipes.js';
import { debug } from '../debug/log.js';
import { nextNode } from '../graph-runner/runner-routing.js';
import { modifyVaultMeta, normalizeVaultHost, readVaultMeta, sanitizeVaultItemMeta, writeFileAtomic0600 } from '../nexus/config/secrets/vault/meta.js';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';
import { selectRenewalBody } from './renewal-body.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { credentialFindings, patrolCard } from './patrol.js';
import type { PatrolRunDeps } from './patrol-run.js';
import type { ResPolicy } from './policy.js';

type RenewalGraph = { entry?: unknown; edges?: Parameters<typeof nextNode>[0] };
export function renewalStart(value: RenewalGraph): string {
  if (typeof value.entry !== 'string' || !value.entry) throw new Error('Invalid renewal graph: missing entry');
  return value.entry;
}
const note = 'Complete credential renewal in the browser. Never paste the secret into chat.';

async function replay(dir: string, id: string, runId: string, selected: (body: { driver: string; instance: string }) => void, browserPolicy?: unknown) {
  let call: ReturnType<typeof bindRecipeBridge> | undefined;
  let opened = false;
  const recordBrokenRecipe = (reason: string) => {
    recordBrowserRecipeFriction(dirname(dir), runId, id, 'failed', { reason });
  };
  try {
    let steps: ReturnType<typeof renewalRecipes> extends Map<string, infer T> ? T | undefined : never;
    try {
      steps = renewalRecipes(dir).get(id);
    } catch {
      recordBrokenRecipe('invalid-recipe');
      return 'repair';
    }
    const capture = steps?.at(-1);
    if (!steps || !capture) {
      recordBrokenRecipe('missing-recipe');
      return 'repair';
    }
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
          receipt.site !== new URL(url).origin || receipt.handoff) {
        recordBrokenRecipe('step-mismatch');
        return 'blocked';
      }
    }
    opened = false;
    return 'stored';
  } catch { return 'blocked'; } // Never forward bridge errors, page facts or receipts.
  finally {
    if (opened && call) await call('desktop_browser_handoff', { note }).catch(() => {});
  }
}

/** A live patrol tick uses the same expiry warning as the resource card. OAuth refresh belongs to its owner. */
export async function renewExpiringHandles(dir: string, host: string, policy: ResPolicy, now: Date, post: PatrolRunDeps['postCard'], browserPolicy?: unknown, renewalGraph: RenewalGraph = graph) {
  for (const item of readVaultMeta(dir).items) {
    const { id, kind, expiresAt, provider } = item;
    if (!id.startsWith(handlePrefix) || !expiresAt || item.ownerHost !== normalizeVaultHost(host)) continue;
    const warning = credentialFindings(policy, now, { provider, account: id, expiresAt });
    const key = createHash('sha256').update(JSON.stringify([id, expiresAt])).digest('hex');
    const ledger = join(dir, 'renewals');
    const owner = patrolCard(warning.length ? warning : [{ key: `credential-expiry:${id}`, rule: 'credential-expiry', subject: id, severity: 'warn', detail: '' }], false)!.to;
    const card = (reason = '') => post({ to: owner, body: `Renewal needs attention for ${id}.${reason ? ` ${reason}` : ''} ${note}` }, 'credential-renewal:' + key);

    if (!warning.some(f => f.rule === 'credential-expiry')) {
      if (existsSync(ledger)) {
        const lock = await acquireLockAsync(join(ledger, 'browser.lock'));
        try {
          for (const name of readdirSync(ledger).filter(f => f.endsWith('.json'))) {
            const pendingFile = join(ledger, name);
            const previous = JSON.parse(readFileSync(pendingFile, 'utf8'));
            if (previous.id === id && previous.outcome === 'pending') {
              card();
              writeFileAtomic0600(pendingFile, ledger, JSON.stringify({ ...previous, at: now.toISOString(), outcome: 'handoff' }) + '\n');
            }
          }
        } finally { lock.release(); }
      }
      continue;
    }

    // Claim before browser I/O. A concurrent tick or lost reply must never rotate a one-time token twice.
    mkdirSync(ledger, { recursive: true, mode: 0o700 });
    const file = join(ledger, key + '.json');
    let body: { driver: string; instance: string } | undefined;
    let extendedTo: string | undefined;
    let rollback = false;
    const row = (outcome: string) => JSON.stringify({
      at: now.toISOString(), id, expiresAt, outcome, body,
      ...(extendedTo ? { extendedTo } : {}),
      ...(rollback ? { rollback: true } : {}),
    }) + '\n';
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
      let entry: string;
      try { entry = renewalStart(renewalGraph); }
      catch {
        card('Renewal graph is missing its entry step.');
        writeFileAtomic0600(file, ledger, row('handoff'));
        debug.log('credential.renewal', 'invalid-graph', { reason: 'missing entry' });
        continue;
      }
      const route = (node: string, outcome?: string) => nextNode(renewalGraph.edges ?? [], node, 'ok', outcome);
      let node = route(entry, kind);
      let outcome = 'skipped';
      if (node === 'renew') {
        outcome = await replay(dir, id, 'credential-renewal:' + key, selected => {
          body = selected;
          writeFileAtomic0600(file, ledger, row('pending'));
        }, browserPolicy);
        node = route(node, outcome);
      }
      if (node === 'handoff') {
        card();
        if (outcome !== 'repair') outcome = 'handoff';
        node = route(node);
      }
      if (!lock.stillHeld()) throw new Error('Renewal lock lost');
      if (node !== 'audit') throw new Error('Invalid renewal graph');
      if (outcome === 'stored') {
        const extendMs = item.rotateEveryDays ? item.rotateEveryDays * 86_400_000 : (policy.credentials.expiryWarnHours + 24) * 3_600_000;
        const nextExpiry = new Date(now.getTime() + extendMs).toISOString();
        try {
          modifyVaultMeta(dir, id, current => {
            if (!current || current.kind !== 'static') throw new Error('VAULT_ITEM_UNKNOWN');
            const next = sanitizeVaultItemMeta({
              ...current,
              expiresAt: nextExpiry,
              rotatedAt: now.toISOString(),
              updatedAt: now.toISOString(),
            });
            return { next, result: next };
          });
          extendedTo = nextExpiry;
        } catch {
          // Ledger extension failed: roll back renewal outcome to handoff and notify the owner.
          rollback = true;
          outcome = 'handoff';
          card();
          debug.log('credential.renewal', 'ledger-extend.rollback', { id, key });
        }
      }
      writeFileAtomic0600(file, ledger, row(outcome));
    } finally { lock.release(); }
  }
}
