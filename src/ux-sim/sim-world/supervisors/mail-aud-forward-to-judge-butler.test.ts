// MAIL-AUD-FORWARD-TO-JUDGE-BUTLER-1 — Real-entrypoint RED baseline test for AUD forwarding & org-change notice routing.
// Exercises real `openMsgStore`, `addressVerdict`, `stewardRoute`, `cosDoorVerdict`, `readOrgChangePack`, and `simCli`
// against an isolated temp `--config-dir` without modifying production code.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addressVerdict, readMailAddressBook } from '../../../kit/mail-door/addresses.js';
import { cosDoorVerdict, readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { readStewardMailPolicy, stewardRoute } from '../../../kit/mail-route/steward-mail.js';
import { loadOrgChangePack } from '../../../kit/org-change/index.js';
import { organId } from '../../../loop-agent/organ-id.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { resolvePostShape } from '../../../msg/post-discipline.js';
import { simCli } from '../../in-process-cli.js';

test(
  'MAIL-AUD-FORWARD-TO-JUDGE-BUTLER-1 records origin/main C1 RED baseline and E1 control through real mail handlers',
  async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'mail-aud-baseline-'));
    const store = new MsgStore(join(configDir, 'msg', 'messages.db'), { addressBook: 'live', cosDoor: 'live' });
    try {
      const book = readMailAddressBook();
      const smPolicy = readStewardMailPolicy();
      const cosPolicy = readCosDoorPolicy();
      const orgPack = loadOrgChangePack();
      expect(cosPolicy).not.toBeNull();
      expect(orgPack.pack).not.toBeNull();

      // 1) Direct reply to AUD via real simCli (`--config-dir`) and MsgStore: verifies AUD is not forwarded to JUDGE-BUTLER.
      const cliReply = await simCli(
        ['--config-dir', configDir, 'msg', 'post', '--no-coalesce', '--from', 'OP', '--to', 'AUD', '--kind', 'report', '--body', 'ACK org-change'],
        { mode: 'spawn', stateRoot: configDir, configRoot: configDir, allowPaths: [['msg', 'post']], timeoutMs: 30_000 }, // 출처: 내부 문서 `ELAN-COORDINATOR` · CLI 실측 2s (여유 상한)
      );
      expect(cliReply.exitCode, `${cliReply.stdout}\n${cliReply.stderr}`).toBe(0);
      const storedReply = store.list('AUD')[0];
      const bookVerdict = addressVerdict(book, { from: 'OP', to: 'AUD', kind: 'report', seatTurn: false });

      // 2) Real AUD org-change notice built from `graphs/policies/org-change.yaml` (`card_kind: urgent`, no `needsReply: false`).
      const notice = store.post({
        from: 'AUD',
        to: orgPack.pack!.cardTo,
        kind: orgPack.pack!.cardKind,
        intent: 'info',
        refs: ['org-change:layout-s1'],
        body: '[보직 변경 · AUD] els layout — 1건',
      });
      const smVerdict = stewardRoute(
        {
          id: notice.id,
          from: notice.from,
          to: notice.to,
          body: notice.body,
          kind: notice.kind ?? null,
          intent: notice.intent ?? null,
          needsAck: notice.needsAck ?? null,
          priority: null,
          crownDirective: null,
          originDelegated: null,
          fromKind: null,
          refs: notice.refs ?? [],
          replyTo: null,
          doneWhen: null,
          deadlineAt: null,
        },
        smPolicy,
      );
      const cosVerdict = cosDoorVerdict(
        cosPolicy!,
        notice,
        smVerdict ? { verdict: smVerdict.verdict, reason: smVerdict.reason } : null,
        60_000, // 출처: 내부 문서 `ELAN-COORDINATOR` · live steward 신선도 1분 픽스처
      );

      // 3) E1 out-of-condition control: legacy SUPERVISOR-AUDITOR alias still forwards to AUD, and real P0 decision still wakes.
      const legacyAlias = store.post({
        from: 'TC',
        to: 'SUPERVISOR-AUDITOR',
        kind: 'request',
        body: 'audit check',
      });
      const postShape = resolvePostShape({
        from: 'AUD',
        to: orgPack.pack!.cardTo,
        kind: orgPack.pack!.cardKind,
        intent: 'info',
      }, 'cli');
      const noticeNeedsReply = postShape.ok ? postShape.needsReply : null;
      const c1Satisfied =
        storedReply?.to === 'AUD' &&
        noticeNeedsReply === false &&
        notice.needsAck === false &&
        smVerdict?.verdict !== 'wake-now';

      console.log(
        JSON.stringify({
          cell: 'MAIL-AUD-FORWARD-TO-JUDGE-BUTLER-1',
          c1Verdict: c1Satisfied ? 'green' : 'red',
          audAddressRow: book.rows.get('AUD') ?? null,
          replyToAudTo: storedReply?.to ?? null,
          orgCardKind: orgPack.pack!.cardKind,
          orgNoticeNeedsAck: notice.needsAck ?? null,
          orgPostShapeNeedsReply: noticeNeedsReply,
          stewardRoute: smVerdict ? { verdict: smVerdict.verdict, reason: smVerdict.reason } : null,
          cosDoor: cosVerdict,
          e1LegacyAliasTo: legacyAlias.to,
          e1LegacyAliasRefs: legacyAlias.refs ?? [],
        }),
      );

      // ALIAS-OWNER-WAKE (671b62ea95, 12-10): the fix this cell wanted landed — mail for the demoted AUD body goes to its owner loop
      expect(bookVerdict).toMatchObject({ action: 'forward', to: organId('JUDGE-BUTLER') });
      expect(storedReply).toBeUndefined();
      expect(store.list(organId('JUDGE-BUTLER'))[0]?.refs).toContain('forwarded-from:AUD');
      expect(orgPack.pack!.cardKind).toBe('urgent');
      expect(notice.needsAck).toBe(false);
      expect(noticeNeedsReply).toBe(false);
      expect(smVerdict).toMatchObject({ verdict: 'wake-now', reason: 'p0' });
      expect(cosVerdict).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
      expect(c1Satisfied).toBe(false);
      // E1 out-of-condition alias still routes SUPERVISOR-AUDITOR -> AUD.
      expect(legacyAlias.to).toBe('AUD');
      expect(legacyAlias.refs).toEqual(['forwarded-from:SUPERVISOR-AUDITOR']);
    } finally {
      store.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  },
  60_000,
);
