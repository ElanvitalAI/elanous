// RNR-ACTION-RIGHTS (0.4.2 P0) — E4 synthetic universe + real liaison-map verification.
// Proves:
//   1. Every domain in graphs/policies/liaison-map.yaml declares A's action_rights (commands · ledgers · policies or explicit non_executing + reason) and lints 0 errors.
//   2. `eln rnr show` displays declared action_rights on domain cards, actor cards, summary list, and --json output.
//   3. Missing or empty action_rights on an A → lint error `rnr-action-rights-missing` + deficit marker in `rnr show`.
//   4. Explicit non-executing role (`non_executing: true`) shows its reason when present, and fails lint (`rnr-action-rights-non-executing-reason`) when reason is missing.
//   5. Declarative-only boundary guarantee: forbidden grant/bypass keys are refused at parse time, boundary-expanding commands/policies fail lint (`rnr-action-rights-boundary`),
//      and declaring action_rights never alters existing approval (`decisionRoute` irreversible OP/CROWN) or security (`seat-roles.yaml`) boundaries.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { parse, stringify } from 'yaml';
import { registerRnrCommands } from '../../cli/rnr-cli.js';
import { DEFAULT_ORG, mergeOrg } from '../../org/org-map.js';
import { loadSeatRoles } from '../seat-area/index.js';
import {
  decisionRoute,
  LIAISON_MAP_PATH,
  lintRnr,
  parseLiaisonMap,
  readLoopAgentFacts,
  type LiaisonMap,
} from './index.js';

type Y = Record<string, any>;

const realText = readFileSync(LIAISON_MAP_PATH, 'utf8');
const loopKpis = new Map(
  readLoopAgentFacts(undefined, d => DEFAULT_ORG.duties[d] ?? null).map(l => [l.address.toUpperCase(), Object.keys(l.kpis)]),
);
const ORG = mergeOrg({ duties: { landing: 'TRAIN-MANAGER' } }).org;

function parseEdited(edit: (y: Y) => void): { map: LiaisonMap | null; errors: string[] } {
  const y = parse(realText) as Y;
  edit(y);
  return parseLiaisonMap(stringify(y));
}

/** Give one domain its own rights. A domain written as a YAML alias (stale_owned_cells: *dispatch) is one object with its anchor, so an
 *  edit in place changes both. */
const setRights = (y: Y, id: string, action_rights: unknown): void => { y.rnr.domains[id] = { ...y.rnr.domains[id], action_rights }; };

async function runRnrShow(map: LiaisonMap, args: string[]): Promise<{ out: string[]; errs: string[]; code: number }> {
  const out: string[] = [];
  const errs: string[] = [];
  let code = 0;
  const prog = new Command();
  prog.exitOverride();
  registerRnrCommands(prog, {
    log: s => out.push(s),
    error: s => errs.push(s),
    setExit: c => { code = c; },
    load: () => map,
  });
  await prog.parseAsync(['node', 'x', 'rnr', 'show', ...args]);
  return { out, errs, code };
}

describe('RNR-ACTION-RIGHTS — E4 synthetic universe & real map contract', () => {
  test('real liaison-map declares action_rights on every domain with 0 lint errors/action-rights warnings and renders in rnr show', async () => {
    const parsed = parseLiaisonMap(realText);
    expect(parsed.errors).toEqual([]);
    const map = parsed.map!;

    for (const d of map.rnr.domains.values()) {
      expect(d.actionRights.declared, `domain ${d.id}`).toBe(true);
      if (d.actionRights.nonExecuting) {
        expect(d.actionRights.nonExecutingReason, `domain ${d.id}`).toBeTruthy();
      } else {
        expect(d.actionRights.commands.length, `domain ${d.id} commands`).not.toBe(0);
        expect(d.actionRights.ledgers.length, `domain ${d.id} ledgers`).not.toBe(0);
        expect(d.actionRights.policies.length, `domain ${d.id} policies`).not.toBe(0);
      }
    }

    const findings = lintRnr({ map, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG });
    expect(findings.filter(f => f.level === 'error')).toEqual([]);
    expect(findings.filter(f => f.code.startsWith('rnr-action-rights-'))).toEqual([]);

    // Domain card shows executing action rights (commands · ledgers · policies).
    const landCard = await runRnrShow(map, ['착지']);
    expect(landCard.code).toBe(0);
    expect(landCard.out.find(l => l.startsWith('행동권(선언)'))).toBe(
      '행동권(선언) 명령 eln work block · eln release checklist list · eln msg post · 원장 land-graph · fed-state · pregate-receipts · 정책 graphs/policies/ta-land.yaml · graphs/policies/stage-slots.yaml · graphs/policies/sim-at-land.yaml',
    );

    // Explicit non-executing domain shows reason cleanly.
    const moveCard = await runRnrShow(map, ['본부 이사']);
    expect(moveCard.code).toBe(0);
    expect(moveCard.out.find(l => l.startsWith('행동권(선언)'))).toBe(
      '행동권(선언) 비실행(실행은 R(GUARDIAN · federation up)에 위임 · A(OP)는 이사 계획과 비가역 결정(D)만 담당)',
    );

    // Actor card shows both executing rights and explicit non-executing reasons for OP.
    const opCard = await runRnrShow(map, ['OP']);
    expect(opCard.code).toBe(0);
    const opRights = opCard.out.find(l => l.startsWith('행동권(선언)')) ?? '';
    expect(opRights).toContain('명령 eln rnr show · eln federation lint · eln msg post');
    expect(opRights).toContain('비실행 본부 이사(');
    expect(opRights).toContain('행정(');

    // Summary view lists every domain with compact action-rights status and 0 deficits.
    const summary = await runRnrShow(map, []);
    expect(summary.code).toBe(0);
    expect(summary.out.length).toBe(map.rnr.domains.size);
    expect(summary.out.some(l => l.includes('행동권 결손!'))).toBe(false);
    expect(summary.out.some(l => l.startsWith('착지 — ') && l.includes('행동권 명령 3·원장 3·정책 3'))).toBe(true);
    expect(summary.out.some(l => l.startsWith('본부 이사 — ') && l.includes('행동권 비실행('))).toBe(true);

    // JSON output carries structured actionRights.
    const jsonRes = await runRnrShow(map, ['착지', '--json']);
    expect(jsonRes.code).toBe(0);
    const arr = JSON.parse(jsonRes.out.join('\n')) as Array<{ id: string; actionRights: Record<string, unknown> }>;
    expect(arr).toHaveLength(1);
    expect(arr[0]!.id).toBe('착지');
    expect(arr[0]!.actionRights).toMatchObject({
      declared: true,
      nonExecuting: false,
      nonExecutingReason: null,
      commands: ['eln work block', 'eln release checklist list', 'eln msg post'],
      ledgers: ['land-graph', 'fed-state', 'pregate-receipts'],
    });
  });

  test('E4: missing or empty action_rights on an A produces lint RED and deficit marker in rnr show', async () => {
    // Missing action_rights completely.
    const missing = parseEdited(y => { delete y.rnr.domains['레일'].action_rights; });
    expect(missing.errors).toEqual([]);
    const missingErrors = lintRnr({ map: missing.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error');
    expect(missingErrors.map(f => f.code)).toEqual(['rnr-action-rights-missing']);
    expect(missingErrors[0]!.message).toContain('rnr.레일');
    expect(missingErrors[0]!.message).toContain('RELEASE-ROCKET');

    const railDomainCard = await runRnrShow(missing.map!, ['레일']);
    expect(railDomainCard.out.find(l => l.startsWith('행동권(선언)'))).toBe('행동권(선언) 결손(미선언 · lint 빨강)');
    const railActorCard = await runRnrShow(missing.map!, ['RELEASE-ROCKET']);
    expect(railActorCard.out.find(l => l.startsWith('행동권(선언)'))).toContain('결손 레일(미선언) (lint 빨강)');
    const summaryMissing = await runRnrShow(missing.map!, []);
    expect(summaryMissing.out.find(l => l.startsWith('레일 — '))).toContain('행동권 결손!');

    // Declared empty object without non_executing: true.
    const empty = parseEdited(y => { setRights(y, '배정', { commands: [], ledgers: [], policies: [] }); });
    expect(empty.errors).toEqual([]);
    const emptyErrors = lintRnr({ map: empty.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error');
    expect(emptyErrors.map(f => f.code)).toEqual(['rnr-action-rights-missing']);

    // Partial declaration (missing ledgers) emits warning identifying the gap.
    const partial = parseEdited(y => {
      setRights(y, '배정', {
        commands: ['eln work next'],
        policies: ['graphs/policies/dispatch.yaml'],
      });
    });
    expect(partial.errors).toEqual([]);
    const partialFindings = lintRnr({ map: partial.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG });
    expect(partialFindings.filter(f => f.level === 'error')).toEqual([]);
    expect(partialFindings.filter(f => f.code === 'rnr-action-rights-partial')).toHaveLength(1);
    expect(partialFindings.find(f => f.code === 'rnr-action-rights-partial')?.message).toContain('ledgers');
  });

  test('E4: explicit non-executing role passes with reason and fails lint when reason is omitted', async () => {
    const withReason = parseEdited(y => {
      y.rnr.domains['구현'].action_rights = {
        non_executing: true,
        reason: '직접 코드 수정은 R(HANDS·TA)가 수행 · A(RUN-DOCTOR)는 진단과 복구 라우팅만 감독',
      };
    });
    expect(withReason.errors).toEqual([]);
    const clean = lintRnr({ map: withReason.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG });
    expect(clean.filter(f => f.level === 'error')).toEqual([]);
    const card = await runRnrShow(withReason.map!, ['구현']);
    expect(card.out.find(l => l.startsWith('행동권(선언)'))).toBe(
      '행동권(선언) 비실행(직접 코드 수정은 R(HANDS·TA)가 수행 · A(RUN-DOCTOR)는 진단과 복구 라우팅만 감독)',
    );

    const noReason = parseEdited(y => {
      y.rnr.domains['구현'].action_rights = { non_executing: true, reason: '   ' };
    });
    expect(noReason.errors).toEqual([]);
    const red = lintRnr({ map: noReason.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error');
    expect(red.map(f => f.code)).toEqual(['rnr-action-rights-non-executing-reason']);
    const badCard = await runRnrShow(noReason.map!, ['구현']);
    expect(badCard.out.find(l => l.startsWith('행동권(선언)'))).toBe('행동권(선언) 비실행(사유 미기재 · lint 빨강)');
  });

  test('E4: declarative-only boundary — refuses grant/bypass keys, flags boundary-expanding commands/policies, and never widens seat/approval boundaries', () => {
    // 1. Forbidden grant/bypass keys in YAML are refused structurally at parse time.
    for (const forbiddenKey of ['grant', 'bypass_approval', 'override_security', 'allow_merge', 'skip_review']) {
      const res = parseEdited(y => {
        y.rnr.domains['착지'].action_rights[forbiddenKey] = true;
      });
      expect(res.map, `key ${forbiddenKey}`).toBeNull();
      expect(res.errors.some(e => e.includes(`forbidden key «${forbiddenKey}»`)), `key ${forbiddenKey}`).toBe(true);
    }

    // 2. Boundary-expanding commands fail lint (`rnr-action-rights-boundary`).
    for (const badCmd of ['gh pr merge 41000', 'git push --force origin main', 'eln git commit --no-verify', 'pkill -f elanous', 'eln release self-green']) {
      const parsed = parseEdited(y => {
        y.rnr.domains['착지'].action_rights.commands = [badCmd];
      });
      expect(parsed.errors).toEqual([]);
      const errs = lintRnr({ map: parsed.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error');
      expect(errs.map(f => f.code), `cmd ${badCmd}`).toEqual(['rnr-action-rights-boundary']);
    }

    // 3. Wildcard or outside-repo policy paths fail lint (`rnr-action-rights-boundary`).
    for (const badPolicy of ['*', '**', 'all', '/etc/passwd', '~/.ssh/config']) {
      const parsed = parseEdited(y => {
        y.rnr.domains['착지'].action_rights.policies = [badPolicy];
      });
      expect(parsed.errors).toEqual([]);
      const errs = lintRnr({ map: parsed.map!, loopKpis, org: ORG, defaultOrg: DEFAULT_ORG }).filter(f => f.level === 'error');
      expect(errs.map(f => f.code), `policy ${badPolicy}`).toEqual(['rnr-action-rights-boundary']);
    }

    // 4. Declaring action_rights does NOT alter existing approval (`decisionRoute`) or seat-role (`seat-roles.yaml`) boundaries.
    const rolesBefore = loadSeatRoles();
    const mutated = parseEdited(y => {
      y.rnr.domains['착지'].action_rights = {
        commands: ['eln work block', 'eln msg post'],
        ledgers: ['land-graph'],
        policies: ['graphs/policies/ta-land.yaml'],
      };
    });
    const rolesAfter = loadSeatRoles();
    expect(rolesAfter).toEqual(rolesBefore);
    expect(decisionRoute(mutated.map!.rnr, '착지', '직권 착지')).toEqual({ by: ['OP', 'CROWN'], irreversible: true });
    expect(decisionRoute(mutated.map!.rnr, '레일', '판 발행')).toEqual({ by: ['OP'], irreversible: true });
    expect(decisionRoute(mutated.map!.rnr, 'LLM 배분', '비용 상한')).toEqual({ by: ['CROWN'], irreversible: true });
  });
});
