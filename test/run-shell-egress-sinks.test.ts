// RUNSHELL-OUTPUT-EGRESS-MASK-SINKS-FU (#39537 / JUD-C HOLD #133114):
// Raw RunShell spill logs stay owner-only (0600); PR title/commit/body/comments/close,
// mail store/coalesce/upward-bus, and outbound router/deferred/direct alerts all redact
// secrets (and URL credentials on PR paths) at the real egress boundaries.
import { afterEach, describe, expect, test } from 'bun:test';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createFileCaptureEngine } from '../src/shell-runner/file-engine.js';
import { makePrManager, type CmdResult, type CmdRunner } from '../src/autopilot/pr-manager.js';
import { dispatchMsgPost } from '../src/skills/tools/ops-ledger.js';
import { MsgStore } from '../src/msg/msg-store.js';
import { postUpwardStatus, readUpwardMailPolicy } from '../src/kit/mail-route/upward-mail.js';
import { readBus, readContextBus } from '../src/op-context-bus/bus.js';
import {
  deferOutbound,
  deliver,
  sendTelegramDirect,
  setInProcessOutbound,
} from '../src/domains/outbound-alert.js';
import { routeOutbound, type ChannelAdapter } from '../src/nexus/outbound/router.js';
import type { UserConfig } from '../src/user-config/types.js';

const SECRET = 'sk-or-v1-abcdef0123456789abcdef0123456789';
const URL_CRED = 'https://alice:supersecretpass@example.com/hook';
const roots: string[] = [];

afterEach(() => {
  setInProcessOutbound(null);
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('regular-seat mail and organ info take distinct redacted egress paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rs-egress-route-'));
  roots.push(root);
  const dbPath = join(root, 'msg', 'messages.db');
  const deps = { openStore: () => new MsgStore(dbPath), divertedRoot: join(root, 'diverted') };
  const regular = await dispatchMsgPost({ from: 'TC-H-1', to: 'EGRESS-TEST', intent: 'info', body: `key=${SECRET}` }, deps);
  const organ = await dispatchMsgPost({ from: 'TC-H-1', to: 'DSP', intent: 'info', body: `key=${SECRET}` }, deps);
  expect(regular.ok).toBe(true);
  expect(organ.ok).toBe(true);
  const store = new MsgStore(dbPath);
  try {
    expect(store.list('EGRESS-TEST').map(row => row.body)).toEqual(['key=sk-or-v1-***']);
    expect(store.list('DSP')).toHaveLength(0);
  } finally {
    store.close();
  }
  expect(organ.output).toContain('bus');
  expect(readContextBus(root).map(row => row.body)).toEqual(['key=sk-or-v1-***']);
});

describe('RUNSHELL-OUTPUT-EGRESS-MASK-SINKS-FU: 0600 spill logs + PR/mail/outbound egress redaction', () => {
  test('FileCaptureEngine writes spilled raw RunShell output to a 0600 file inside a 0700 directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rs-spill-mode-'));
    roots.push(root);
    const engine = createFileCaptureEngine({
      maxMemoryBytes: 16, // 출처: #39537 force immediate spill to disk
      tmpDir: () => root,
    });
    const handle = engine.run(
      { command: ['bash', '-lc', `printf 'raw-secret=%s-padding-to-trigger-spill\\n' '${SECRET}'`], mode: 'inline', cwd: root },
      { getCwd: () => root },
    );
    const result = await handle.result;
    expect(result.exitCode).toBe(0);
    expect(result.outputFilePath).toBeDefined();
    const spillFile = result.outputFilePath!;
    const fileMode = statSync(spillFile).mode & 0o777;
    const dirMode = statSync(dirname(spillFile)).mode & 0o777;
    expect(fileMode).toBe(0o600);
    expect(dirMode).toBe(0o700);
    expect(readFileSync(spillFile, 'utf8')).toContain(SECRET);
  });

  test('makePrManager redacts secrets & URL creds in upsertPr (create + edit title/commit/body/comment) and closePr', () => {
    const calls: string[][] = [];
    const responses: Record<string, CmdResult> = {
      'rev-list': { ok: true, out: '1' },
      'pr list --head': { ok: true, out: 'https://github.com/o/r/pull/42\n' },
      'pr view https://github.com/o/r/pull/42 --json isDraft': { ok: true, out: 'false\n' },
    };
    const run: CmdRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      const joined = [cmd, ...args].join(' ');
      for (const [pattern, res] of Object.entries(responses)) {
        if (joined.includes(pattern)) return res;
      }
      return { ok: true, out: '' };
    };
    const manager = makePrManager(run);
    const outcome = manager.upsertPr({
      branch: 'hand-agy-4/egress-test',
      worktreePath: '/wt',
      title: `PR title leak ${SECRET} ${URL_CRED}`,
      body: `RunShell summary:\nAuthorization: Bearer ${SECRET}\nkey=${SECRET}\nurl=${URL_CRED}`,
      base: 'main',
      commitMessage: `commit leak ${SECRET}`,
      reuseComment: `re-run output key=${SECRET}`,
    });
    expect(outcome.ok).toBe(true);

    const commitCall = calls.find((c) => c[0] === 'git' && c.includes('commit'));
    expect(commitCall).toBeDefined();
    const commitMsg = commitCall![commitCall!.indexOf('-m') + 1]!;
    expect(commitMsg).not.toContain(SECRET);

    const editCall = calls.find((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'edit');
    expect(editCall).toBeDefined();
    const sentBody = editCall![editCall!.indexOf('--body') + 1]!;
    expect(sentBody).not.toContain(SECRET);
    expect(sentBody).not.toContain('supersecretpass');
    expect(sentBody).toContain('sk-or-v1-***');

    const commentCall = calls.find((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'comment');
    expect(commentCall).toBeDefined();
    const sentComment = commentCall![commentCall!.indexOf('--body') + 1]!;
    expect(sentComment).not.toContain(SECRET);

    // New PR creation path: title and body both masked
    const createCalls: string[][] = [];
    const createRun: CmdRunner = (cmd, args) => {
      createCalls.push([cmd, ...args]);
      const joined = [cmd, ...args].join(' ');
      if (joined.includes('rev-list')) return { ok: true, out: '1' };
      if (joined.includes('pr create')) return { ok: true, out: 'https://github.com/o/r/pull/99\n' };
      return { ok: true, out: '' };
    };
    const creator = makePrManager(createRun);
    const created = creator.upsertPr({
      branch: 'hand-agy-4/egress-create',
      worktreePath: '/wt',
      title: `feat: leak ${SECRET}`,
      body: `body leak ${SECRET}`,
      base: 'main',
      commitMessage: `commit ${SECRET}`,
    });
    expect(created.ok).toBe(true);
    const createCall = createCalls.find((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'create');
    expect(createCall).toBeDefined();
    expect(createCall![createCall!.indexOf('--title') + 1]).not.toContain(SECRET);
    expect(createCall![createCall!.indexOf('--body') + 1]).not.toContain(SECRET);

    // closePr comment masked
    expect(creator.closePr('https://github.com/o/r/pull/99', `closing note ${SECRET} ${URL_CRED}`)).toBe(true);
    const closeCall = createCalls.find((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'close');
    expect(closeCall).toBeDefined();
    const closeComment = closeCall![closeCall!.indexOf('--comment') + 1]!;
    expect(closeComment).not.toContain(SECRET);
    expect(closeComment).not.toContain('supersecretpass');
  });

  test('MsgStore, dispatchMsgPost, coalesceInto, and postUpwardStatus redact secrets at every mail write boundary', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rs-mail-egress-'));
    roots.push(root);
    const dbPath = join(root, 'msg', 'messages.db');

    // 1. dispatchMsgPost (body + doneWhen)
    const result = await dispatchMsgPost(
      {
        from: 'TC-H-1',
        // A regular seat keeps this info message on the mail path; organ info goes to the context bus.
        to: 'EGRESS-TEST',
        intent: 'info',
        body: `RunShell diagnostic: key=${SECRET}`,
        doneWhen: `check key=${SECRET}`,
      },
      {
        openStore: () => new MsgStore(dbPath),
        divertedRoot: join(root, 'diverted'),
      },
    );
    expect(result.ok).toBe(true);

    // 2. Direct MsgStore.post + coalesceInto (covers CLI `eln msg post` and `MsgAsk`)
    const store = new MsgStore(dbPath);
    try {
      const direct = store.post({ from: 'HAND-1', to: 'TC', kind: 'info', body: `cli leak ${SECRET}` });
      expect(direct.body).not.toContain(SECRET);
      expect(direct.body).toContain('sk-or-v1-***');

      const coalesced = store.coalesceInto('HAND-1', 'TC', `coalesced leak ${SECRET}`, 60_000);
      expect(coalesced).not.toBeNull();
      expect(coalesced!.body).not.toContain(SECRET);

      const mailRows = store.list('EGRESS-TEST');
      expect(mailRows).toHaveLength(1);
      expect(mailRows[0]!.body).toBe('RunShell diagnostic: key=sk-or-v1-***');
      expect(mailRows[0]!.doneWhen).toBe('check key=sk-or-v1-***');
    } finally {
      store.close();
    }

    // 3. postUpwardStatus bus boundary
    const policy = readUpwardMailPolicy();
    expect(policy).not.toBeNull();
    postUpwardStatus(root, policy!, { from: 'TC', body: `upward leak ${SECRET}` }, 'tc');
    const busEntries = readBus(root, 'tc');
    expect(busEntries.length).toBeGreaterThan(0);
    expect(busEntries[0]!.body).not.toContain(SECRET);
    expect(busEntries[0]!.body).toContain('sk-or-v1-***');
  });

  test('outbound deliver, routeOutbound (+spill), deferOutbound, and sendTelegramDirect redact secrets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rs-outbound-egress-'));
    roots.push(root);

    // 1. deliver() in-process daemon boundary
    const sent: Array<[string, string]> = [];
    setInProcessOutbound(async (text, kind) => {
      sent.push([text, kind]);
      return true;
    });
    expect(deliver(`RunShell alert: Authorization: Bearer ${SECRET}`, 'alert')).toBe('daemon');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).not.toContain(SECRET);
    expect(sent[0]![0]).toContain('Bearer ***');

    // 2. routeOutbound (/v1/outbound fanout + spillLongContent)
    const spillInputs: string[] = [];
    const adapterTexts: string[] = [];
    const fakeAdapter: ChannelAdapter = {
      type: 'discord',
      capabilities: {
        send: true, receive: false, thread: false, topic: false, persona: false, channelLifecycle: false,
        permissions: false, commands: false, attachments: false, buttons: false, choices: false,
        deliveryConfirmation: false, rateLimit: false,
      },
      send: async (_ch, msg) => {
        adapterTexts.push(msg.text);
        return { type: 'discord', ok: true };
      },
    };
    const cfg = {
      raw: { outbound: { channels: [{ type: 'discord', webhookUrl: 'https://example.invalid/wh' }], routes: { alert: ['discord'] } } },
    } as unknown as UserConfig;
    const routed = await routeOutbound(
      cfg,
      { text: `router leak ${SECRET}`, markdown: false, kind: 'alert' },
      {
        dedup: false,
        adapters: new Map([['discord', fakeAdapter]]),
        spill: (text) => {
          spillInputs.push(text);
          return { spilled: false, text };
        },
      },
    );
    expect(routed.delivered).toBe(true);
    expect(spillInputs[0]).not.toContain(SECRET);
    expect(adapterTexts[0]).not.toContain(SECRET);
    expect(adapterTexts[0]).toContain('sk-or-v1-***');

    // 3. deferOutbound queue file
    const deferredPath = join(root, 'deferred.jsonl');
    expect(deferOutbound(`deferred leak ${SECRET}`, 'alert', null, deferredPath)).toBe(true);
    expect(readFileSync(deferredPath, 'utf8')).not.toContain(SECRET);

    // 4. sendTelegramDirect
    const tgTexts: string[] = [];
    const tgCfg = {
      telegram: {
        botToken: '100:main-token',
        channels: [
          { name: 'main', roles: ['system'], botToken: '100:main-token', chatId: 111 },
          { name: 'report', roles: ['report'], botToken: '200:report-token', chatId: 456 },
        ],
      },
    } as unknown as UserConfig;
    const tgOk = sendTelegramDirect(`direct tg leak ${SECRET}`, 'alert', {
      config: tgCfg,
      sendRaw: (_tok, _chat, body) => {
        tgTexts.push(body);
        return true;
      },
    });
    expect(tgOk).toBe(true);
    expect(tgTexts[0]).not.toContain(SECRET);
    expect(tgTexts[0]).toContain('sk-or-v1-***');
  });
});
