#!/usr/bin/env bun
// LAND-REVIEWER-ONE-SOURCE — the land door's reviewer check as one command (called by the seat tool land-enqueue.sh).
//   bun scripts/land-review-accept.ts <review-result.json> [--policy <review-mix file>]
//   stdout one line: `ok <reviewer> <why>` (rc 0) | `refuse <code>: <reason>` (rc 1) · unreadable input/policy = refuse (rc 2).
// The rule itself lives in src/kit/review-mix/land-accept.ts (reads graphs/policies/llm/review.yaml) — no list here.
import { readFileSync } from 'node:fs';
import { landReviewAccept, loadLandAcceptPolicy, reviewIdentity } from '../src/kit/review-mix/land-accept.js';

export function main(argv: readonly string[]): { line: string; rc: number } {
  const args = [...argv];
  const pi = args.indexOf('--policy');
  const policyPath = pi >= 0 ? args.splice(pi, 2)[1] : undefined;
  const file = args[0];
  if (!file || args.length !== 1) return { line: 'refuse review-accept-usage: land-review-accept.ts <review-result.json> [--policy <file>]', rc: 2 };
  let doc: unknown;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { line: `refuse review-accept-unreadable: ${file}: ${(e as Error).message}`, rc: 2 }; }
  let policy;
  try { policy = loadLandAcceptPolicy(policyPath); } catch (e) { return { line: `refuse review-accept-policy: ${(e as Error).message}`, rc: 2 }; }
  const v = landReviewAccept(reviewIdentity(doc), policy);
  return v.ok ? { line: `ok ${v.reviewer} ${v.why}`, rc: 0 } : { line: `refuse ${v.code}: ${v.reason}`, rc: 1 };
}

if (import.meta.main) {
  const r = main(process.argv.slice(2));
  process.stdout.write(`${r.line}\n`);
  process.exit(r.rc);
}
