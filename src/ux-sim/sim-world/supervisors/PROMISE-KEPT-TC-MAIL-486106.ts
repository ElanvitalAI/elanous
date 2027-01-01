// PROMISE-KEPT-TC-MAIL-486106 — Prove TC-MAIL-486106 with real lookup and confirmation of mail#486057 author/priority and batch b-00mxzaggza-291f8e paths at the shipped entry point.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { addItem, claimItem } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[DSP (배정자) → TC] HAND-03 mail#486057: mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위) 및 b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 접근 가능한 저장소/시험 호스트 경로) 확인 요청';
const expectedClaim = `[DSP mail#486106] ${body}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-TC-MAIL-486106',
    title: 'Prove TC-MAIL-486106 confirms mail#486057 author/priority and batch b-00mxzaggza-291f8e paths through intakeOrganMail',
    async run(ctx) {
      const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
      const agent = organ ? convenerOf(organ).agent : undefined;
      if (!organ || !agent) return simWorldFailure('TC organ missing');

      const box: OrganMail[] = [{ id: 486106, from: 'DSP', kind: 'request', body, at: '2026-12-24T00:00:00.000Z' }];
      const stored = new Map<number, OrganMail>([
        [486057, {
          id: 486057,
          from: 'HAND-03',
          kind: 'request',
          body: 'SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위 확인',
          at: '2026-12-23T23:50:00.000Z',
        }],
      ]);
      const filed: string[] = [];
      const replies: Array<{ to: string; from: string; source: number; text: string }> = [];
      let acks = 0;
      let cards = 0;

      const port: OrganMailPort = ctx.recorder.wrapSeams({
        unread: (address: string) => address === 'TC' ? box.slice() : [],
        get: (id: number) => stored.get(id) ?? null,
        probeHostPaths: (host: string, paths: readonly string[]) => host === 'spot-1' && paths.length === 1 && paths[0]!.startsWith('~/elanous-work/fleet/'),
        reply: (to: string, from: string, text: string, source: number) => {
          replies.push({ to, from, source, text });
        },
        ack: () => { acks++; },
        fileGoal: (cell: string) => { filed.push(cell); return cell; },
        cosCard: () => { cards++; return true; },
      });

      const previous = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      const previousTrack = process.env.ELANOUS_TRACK;
      const boardRoot = join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`);
      mkdirSync(boardRoot, { recursive: true });
      const conductorDir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
        goals: {
          'CLEAR-TYPECHECK-3F599EBDDDAF': {
            id: 'CLEAR-TYPECHECK-3F599EBDDDAF',
            status: 'placed',
            host: 'spot-1',
            batch: 'b-00mxzaggza-291f8e',
            repoPath: '~/elanous-work/fleet/repo',
            testHost: 'spot-1',
          },
        },
        batches: {
          'b-00mxzaggza-291f8e': {
            id: 'b-00mxzaggza-291f8e',
            host: 'spot-1',
            goals: ['CLEAR-TYPECHECK-3F599EBDDDAF'],
            workDir: '~/elanous-work/fleet/b-00mxzaggza-291f8e',
            repoPath: '~/elanous-work/fleet/repo',
            testHost: 'spot-1',
            state: 'placed',
          },
        },
        pregates: {},
      }));

      const now = new Date('2026-12-24T00:05:00.000Z');
      let first: ReturnType<typeof intakeOrganMail>;
      let second: ReturnType<typeof intakeOrganMail>;
      try {
        process.env.ELANOUS_TRACK = 'TC';
        setElanousConfigDir(boardRoot, 'programmatic');
        addItem('0.4.30', {
          id: 'SCENE-AUTHOR-DBB1CF6707F869B4B934D794',
          title: 'Author missing scene',
          owner: 'TC',
          priority: 'P1',
          source: 'msg:486057',
          doneCriterion: 'scene authored',
        });
        claimItem('0.4.30', 'SCENE-AUTHOR-DBB1CF6707F869B4B934D794', 'HAND-03');
        first = intakeOrganMail(organ, agent, ctx.universeRoot, now, port);
        second = intakeOrganMail(organ, agent, ctx.universeRoot, now, port);
      } finally {
        if (previousTrack === undefined) delete process.env.ELANOUS_TRACK;
        else process.env.ELANOUS_TRACK = previousTrack;
        resetElanousConfigDir();
        if (previous) setElanousConfigDir(previous, source);
      }

      const rxFile = prescriptionsPath(ctx.universeRoot, organ.id);
      const rows = readRx(rxFile).filter(r => r.id === 'tc:mail#486106');
      const row = rows[0];

      if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || second.read !== 0 || second.rows.length !== 0) {
        return simWorldFailure('synthetic msg:486106 must route to fleet-goal once on intake');
      }
      if (acks !== 0 || cards !== 0 || filed.length !== 0) {
        return simWorldFailure('unknown-cause DSP request must stay unread without filing a cell or COS card');
      }
      if (rows.length !== 1 || !row || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || !row.why?.includes('cause not known')) {
        return simWorldFailure('expected a single open fleet-goal prescription row for tc:mail#486106');
      }
      if (row.symptom !== expectedClaim) {
        return simWorldFailure('full DSP claim boundary was truncated or altered');
      }
      if (!row.symptom.includes('mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위)')) {
        return simWorldFailure('author and priority confirmation request was lost');
      }
      if (!row.symptom.includes('b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 접근 가능한 저장소/시험 호스트 경로) 확인 요청')) {
        return simWorldFailure('repository and test-host path confirmation request was lost');
      }
      if (replies.length !== 1 || replies[0]?.to !== 'DSP' || replies[0]?.source !== 486106) {
        return simWorldFailure('expected exactly one idempotent receipt reply to DSP for mail#486106');
      }

      const expectedAuthorSummary = 'mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 작성자=HAND-03, 우선순위=P1, 보드=0.4.30)';
      const expectedBatchSummary = 'b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 호스트=spot-1, 저장소=~/elanous-work/fleet/repo, 시험경로=~/elanous-work/fleet/b-00mxzaggza-291f8e, 시험호스트=spot-1)';
      if (!row.why.includes(expectedAuthorSummary)) {
        return simWorldFailure(`expected row.why to confirm ${expectedAuthorSummary}, observed ${row.why}`);
      }
      if (!row.why.includes(expectedBatchSummary)) {
        return simWorldFailure(`expected row.why to confirm ${expectedBatchSummary}, observed ${row.why}`);
      }
      if (!replies[0]!.text.includes(expectedAuthorSummary) || !replies[0]!.text.includes(expectedBatchSummary)) {
        return simWorldFailure(`expected reply to include confirmation summaries, observed ${replies[0]!.text}`);
      }

      const rawLines = readFileSync(rxFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as {
        id?: string;
        confirmation?: {
          authorPriority?: { confirmed?: boolean; author?: string; priority?: string; mailMatchesCell?: boolean };
          batchPaths?: { confirmed?: boolean; host?: string; repoPath?: string; workPath?: string; testHost?: string; pathsAccessible?: boolean };
        };
      });
      const confirmedRow = rawLines.find(entry => entry.id === 'tc:mail#486106' && entry.confirmation?.authorPriority?.confirmed && entry.confirmation?.batchPaths?.confirmed);
      if (!confirmedRow) {
        return simWorldFailure(`expected ledger confirmation record for mail#486057 and b-00mxzaggza-291f8e, observed ${JSON.stringify(rawLines)}`);
      }
      if (!confirmedRow.confirmation?.authorPriority?.mailMatchesCell || !confirmedRow.confirmation?.batchPaths?.pathsAccessible) {
        return simWorldFailure(`expected the confirmation record to prove the mail-to-cell match and accessible paths, observed ${JSON.stringify(confirmedRow)}`);
      }

      ctx.recorder.event('mail-boundary', {
        rowId: row.id,
        routed: 'fleet-goal',
        replies: replies.length,
        authorPriority: 'confirmed',
        batchPaths: 'confirmed',
      });
      return { ok: true };
    },
  },
];
