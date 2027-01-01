// The strict GitRun proof supplies only the landed-local declaration in its isolated fixture.
// These runtime imports are exercised by the real scene below, not by that type-only check.
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { gitMainLandReads } from '../../../land-graph/post-land-main.js';
import type { GitRun } from '../../../land-graph/landed-local.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { simWorldScenarios as original } from './goal-post-land-core-58518-proof.js';
// POST-LAND-CORE-58518-REST-E1 — Preserve delivered PR 58518 repairs and non-reported mail routing.
// Tests only: PR #58518 already delivered the four supervisor scene repairs; this scene pins them (E1)
// and proves synthetic inputs outside the reported failures keep their current results at intakeOrganMail (C1/U1).
// @ts-ignore isolated GitRun proof fixture does not copy node declarations
import { mkdirSync } from 'node:fs';
// @ts-ignore isolated GitRun proof fixture does not copy node declarations
import { join } from 'node:path';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { readRx } from '../../../kit/elan-ledger/index.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { intakeOrganMail, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { simWorldScenarios as mail424015 } from '../supervisors/TC-MAIL-424015.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { simWorldScenarios as mail452104 } from '../supervisors/tc-mail-452104.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { simWorldScenarios as mail483281 } from '../supervisors/tc-mail-483281.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { simWorldScenarios as mail492274 } from '../supervisors/tc-mail-492274.js';
// @ts-ignore isolated GitRun proof fixture does not copy product modules
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'POST-LAND-CORE-58518-REST-E1',
    title: 'Preserve delivered PR 58518 repairs, main land outcomes, and non-reported mail routing',
    async run(ctx) {
      const root = join(ctx.universeRoot, `${ctx.seed}-${ctx.engine}`);
      mkdirSync(root, { recursive: true });
      const recorder = typeof (ctx.recorder as any).wrapSeams === 'function'
        ? ctx.recorder
        : { ...ctx.recorder, wrapSeams: <T extends object>(seams: T): T => seams };
      const sceneCtx = { ...ctx, recorder };

      const git: GitRun = () => ({ status: 0, stdout: '\x01abc123\x022026-12-18T06:40:00Z\x02Alice\x02Normal change (#42)\x02\n3\t2\tdocs/example.md\0' });
      const actual = gitMainLandReads(git).lands(Date.parse('2026-12-18T00:00:00Z'));
      const expected = { ok: true, lands: [{ pr: 42, sha: 'abc123', at: '2026-12-18T06:40:00Z', author: 'Alice', files: ['docs/example.md'], fileStats: [{ path: 'docs/example.md', added: 3, deleted: 2, renamed: false }] }] };
      ctx.recorder.event('ordinary-main-land', { actual });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'ordinary main land changed', diff: JSON.stringify(actual) };
      const previous = original.find((scene: any) => scene.id === 'GOAL-POST-LAND-CORE-58518-PROOF');
      if (!previous) return { ok: false, reason: 'previous proof missing', diff: 'GOAL-POST-LAND-CORE-58518-PROOF' };
      const result = await previous.run(sceneCtx);
      if (result.ok !== true) return { ok: false, reason: 'previous post-land outcomes changed', diff: JSON.stringify(result) };

      // E1: the piece of POST-LAND-CORE-58518 already delivered stays as it is.
      for (const [id, scenarios] of [
        ['TC-MAIL-424015', mail424015],
        ['TC-MAIL-452104', mail452104],
        ['TC-MAIL-483281', mail483281],
        ['TC-MAIL-492274', mail492274],
      ] as const) {
        const scene = scenarios.find((s: any) => s.id === id);
        if (!scene) return simWorldFailure(`E1-missing-${id}`, `Delivered PR 58518 scene ${id} missing`);
        const res = await scene.run({ ...sceneCtx, universeRoot: join(root, `e1-${id}`) });
        if (!res.ok) return simWorldFailure(`E1-${id}: ${res.diff ?? res.reason}`, res.reason);
      }

      const spec = loadOrgans().find((o: any) => o.name === 'tc')?.spec;
      if (!spec) return simWorldFailure('tc-organ-missing', 'TC organ spec unavailable');
      const now = new Date('2026-12-29T00:00:00Z');

      // C1 / U1 (1): ack-only reply mail outside the reported failures is acked+seen without a row, cell, or reply.
      const replyRoot = join(root, 'u1-reply');
      mkdirSync(replyRoot, { recursive: true });
      let replyAcked = false;
      let replySeenRequired: boolean | undefined;
      const replyReplies: number[] = [];
      const replyFiled: string[] = [];
      const replyPort: OrganMailPort = {
        unread: () => replyAcked ? [] : [{ id: 585181, from: 'GATE-DESK', kind: 'reply', body: 'Pregate green for unrelated PR #58519' }],
        reply: (_to: any, _from: any, _body: any, id: any) => { replyReplies.push(id); },
        ack: (_addr: any, _id: any, o: any) => { replyAcked = true; replySeenRequired = o?.seenRequired; },
        fileGoal: (cell: any) => { replyFiled.push(cell); return cell; },
      };
      const replyRes = intakeOrganMail(spec, 'tc-super-agent', replyRoot, now, replyPort, undefined, undefined, () => new Set());
      const replyRows = readRx(prescriptionsPath(replyRoot, spec.id));
      if (replyRes.read !== 0 || replyRes.seen !== 1 || replyRes.rows.length !== 0 || !replyAcked || !replySeenRequired || replyReplies.length !== 0 || replyFiled.length !== 0 || replyRows.length !== 0) {
        return simWorldFailure('C1-reply-mail', `unexpected reply mail result: ${JSON.stringify({ replyRes, replyAcked, replySeenRequired, replyReplies, replyFiled, replyRows })}`);
      }

      // C1 / U1 (2): self-addressed mail is ack-only without creating a prescription row or filing a goal.
      const selfRoot = join(root, 'u1-self');
      mkdirSync(selfRoot, { recursive: true });
      let selfAcked = false;
      const selfFiled: string[] = [];
      const selfPort: OrganMailPort = {
        unread: () => selfAcked ? [] : [{ id: 585182, from: 'TC', kind: 'request', body: 'Self-check notice outside 58518' }],
        reply: () => {},
        ack: () => { selfAcked = true; },
        fileGoal: (cell: any) => { selfFiled.push(cell); return cell; },
      };
      const selfRes = intakeOrganMail(spec, 'tc-super-agent', selfRoot, now, selfPort, undefined, undefined, () => new Set());
      const selfRows = readRx(prescriptionsPath(selfRoot, spec.id));
      if (selfRes.read !== 0 || selfRes.seen !== 1 || selfRes.rows.length !== 0 || !selfAcked || selfFiled.length !== 0 || selfRows.length !== 0) {
        return simWorldFailure('C1-self-mail', `unexpected self mail result: ${JSON.stringify({ selfRes, selfAcked, selfFiled, selfRows })}`);
      }

      // C1 / U1 (3): recognized-cause mail outside the reported failures delegates once, verifies row, and stays idempotent on repeat.
      const causeRoot = join(root, 'u1-recognized-cause');
      mkdirSync(causeRoot, { recursive: true });
      let causeAcked = false;
      const causeFiled: Array<{ cell: string; owner: string; source: number | string; body: string }> = [];
      const causePort: OrganMailPort = {
        unread: () => causeAcked ? [] : [{
          id: 585183,
          from: 'COS',
          kind: 'request',
          refs: ['incident:supply-hole:SOLAR-OPTIMIZE'],
          body: 'Synthetic non-58518 supply-hole request',
        }],
        reply: () => {},
        ack: () => { causeAcked = true; },
        fileGoal: (cell: any, _title: any, owner: any, source: any, body: any) => {
          causeFiled.push({ cell, owner, source, body });
          return cell;
        },
      };
      const causeFirst = intakeOrganMail(spec, 'tc-super-agent', causeRoot, now, causePort, undefined, undefined, () => new Set());
      const causeSecond = intakeOrganMail(spec, 'tc-super-agent', causeRoot, now, causePort, undefined, undefined, () => new Set());
      const causeRow = readRx(prescriptionsPath(causeRoot, spec.id)).find((r: any) => r.id === 'tc:mail#585183');
      if (causeFirst.read !== 1 || causeSecond.read !== 0 || !causeAcked || causeFiled.length !== 1 ||
          causeFiled[0]?.cell !== 'TC-CAUSE-SOLAR-OPTIMIZE-1' || causeFiled[0]?.owner !== 'TC' || causeFiled[0]?.source !== 585183 ||
          causeFiled[0]?.body !== 'Synthetic non-58518 supply-hole request\n\nmsg:585183' ||
          causeRow?.status !== 'verified' || causeRow.actor !== 'DSP' || causeRow.door !== 'fleet-goal') {
        return simWorldFailure('C1-recognized-cause', `unexpected recognized-cause result: ${JSON.stringify({ causeFirst, causeSecond, causeAcked, causeFiled, causeRow })}`);
      }

      // C1 / U1 (4): a reply failure on an unrecognized request leaves the mail unread rather than acking or filing it.
      const replyFailRoot = join(root, 'u1-reply-fail');
      mkdirSync(replyFailRoot, { recursive: true });
      let replyFailAcked = false;
      const replyFailFiled: string[] = [];
      const replyFailPort: OrganMailPort = {
        unread: () => replyFailAcked ? [] : [{ id: 585184, from: 'AUD', kind: 'request', body: 'Unrecognized ask when reply fails' }],
        reply: () => { throw new Error('reply transport down'); },
        ack: () => { replyFailAcked = true; },
        fileGoal: (cell: any) => { replyFailFiled.push(cell); return cell; },
      };
      const replyFailRes = intakeOrganMail(spec, 'tc-super-agent', replyFailRoot, now, replyFailPort, undefined, undefined, () => new Set());
      const replyFailRow = readRx(prescriptionsPath(replyFailRoot, spec.id)).find((r: any) => r.id === 'tc:mail#585184');
      if (replyFailRes.read !== 1 || replyFailRes.rows.length !== 1 || replyFailRes.rows[0] !== 'tc:mail#585184' || replyFailAcked || replyFailFiled.length !== 0 || replyFailRow?.status !== 'open' || replyFailRow.why !== 'cause not known') {
        return simWorldFailure('C1-reply-fail', `reply failure should leave mail unread and row open: ${JSON.stringify({ replyFailRes, replyFailAcked, replyFailFiled, replyFailRow })}`);
      }

      ctx.recorder.event('post-land-core-58518-rest-e1', {
        e1Scenes: ['TC-MAIL-424015', 'TC-MAIL-452104', 'TC-MAIL-483281', 'TC-MAIL-492274'],
        c1Inputs: ['reply', 'self', 'recognized-cause', 'reply-fail'],
      });
      return { ok: true };
    },
  },
];
