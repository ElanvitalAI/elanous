// BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C1 — All ten BROWSER-TEN-JOBS-BESIDE-ASIDE jobs run through the real browser door against a browser double.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { browserChatApproval } from '../../../browser-shared/browser-chat-approval.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type JobResult = Record<string, unknown>;
const JOB_KEYS = ['job1.', 'job2.', 'job3.', 'job4.', 'job5.', 'job6.', 'job7.', 'job8.', 'job9.', 'job10.'] as const;
type JobKey = (typeof JOB_KEYS)[number];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C1',
    title: 'All ten BROWSER-TEN-JOBS-BESIDE-ASIDE jobs run through the real browser door against a browser double',
    async run(ctx) {
      const root = join(ctx.universeRoot, `ten-jobs-${ctx.seed}`);
      const desktopDir = join(root, '.elanous', 'desktop');
      mkdirSync(desktopDir, { recursive: true });
      writeFileSync(join(desktopDir, 'browser-bridge.json'), JSON.stringify({ port: 45199, token: 'ten-jobs-double', pid: process.pid }));

      const runTenJobs = async (omit?: JobKey): Promise<string[]> => {
        const failures: string[] = [];
        const check = (name: string, actual: unknown, expected: unknown) => {
          if (!omit) ctx.recorder.event('browser-ten-jobs.check', { name, pass: JSON.stringify(actual) === JSON.stringify(expected) });
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
          }
        };

        const tabsBySpace = new Map<string, Array<{ tabId: string; url: string; title: string }>>();
        let currentUrl = 'about:blank';
        let tabCounter = 0;

        setDesktopBrowserDeps({
          home: () => root,
          paneId: () => undefined,
          fetchImpl: async (url, init) => {
            const action = url.split('/').pop() ?? '';
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            const space = typeof body.spaceMember === 'string' ? body.spaceMember : 'default';

            if (action === 'open') {
              currentUrl = String(body.url ?? '');
              const list = tabsBySpace.get(space) ?? [];
              const tabId = `tab-${++tabCounter}`;
              if (body.newTab) list.push({ tabId, url: currentUrl, title: `Page ${tabCounter}` });
              else if (list.length === 0) list.push({ tabId, url: currentUrl, title: `Page ${tabCounter}` });
              else list[0] = { ...list[0]!, url: currentUrl };
              tabsBySpace.set(space, list);
              return Response.json({ ok: true, url: currentUrl, title: `Title for ${currentUrl}`, tabId, spaceMember: space });
            }
            if (action === 'snapshot') {
              if (space === 'workspace:work') return Response.json({ ok: true, url: currentUrl, snapshot: 'heading "Signed in as work@example.test"' });
              if (space === 'workspace:personal') return Response.json({ ok: true, url: currentUrl, snapshot: omit === 'job5.' ? '' : 'heading "Signed in as personal@example.test"' });
              if (body.selector === '#footer-metric') return Response.json({ ok: true, url: currentUrl, snapshot: omit === 'job9.' ? '' : 'text "Quota limit: 64"' });
              return Response.json({ ok: true, url: currentUrl, snapshot: omit === 'job1.' ? '' : 'heading "Signed in as alice@example.test"' });
            }
            if (action === 'click') return Response.json({ ok: true, clicked: body.selector ?? body.ref, url: currentUrl });
            if (action === 'downloads') return Response.json({ ok: true, downloads: omit === 'job2.' ? [] : [{ file: 'report.csv', status: 'completed', path: '/tmp/report.csv' }] });
            if (action === 'formfill') return Response.json({ ok: true, status: 'preview', count: omit === 'job3.' ? 0 : 2, fields: omit === 'job3.' ? [] : ['name', 'reason'] });
            if (action === 'upload') return Response.json({ ok: true, uploaded: omit === 'job4.' ? '' : 'spec.pdf', bytes: omit === 'job4.' ? 0 : 128, url: currentUrl });
            if (action === 'tabs') return Response.json({ ok: true, tabs: omit === 'job6.' ? [] : (tabsBySpace.get(space) ?? []) });
            if (action === 'otp') return Response.json({ ok: true, filled: omit !== 'job7.', submitted: omit !== 'job7.' && Boolean(body.submit), source: 'TOTP', site: 'console.example.test', secretRef: 'otp-1' });
            if (action === 'selectoption') return Response.json({ ok: true, selected: body.value, url: currentUrl });
            if (action === 'type') return Response.json({ ok: true, typed: String(body.text ?? '').length, into: body.selector, url: currentUrl });
            if (action === 'wait') {
              if (body.phase === 'finish') return Response.json({ ok: true });
              if (omit === 'job8.') return Response.json({ ok: false, code: 'wait-timeout' });
              return Response.json({ ok: true, waitId: 'wait-1', waiting: false, result: { ok: true, matched: body.text ?? 'ready', url: currentUrl } });
            }
            if (action === 'scroll') return Response.json({ ok: true, scrolled: body.selector ?? body.ref, url: currentUrl });
            if (action === 'recipe') return Response.json({ ok: true, outcome: omit === 'job10.' ? 'failed' : 'done', revision: 1, modelCalls: 0, runId: body.runId });
            return Response.json({ ok: false, code: 'unexpected-action', action });
          },
        });

        const runDoor = async (...args: string[]): Promise<JobResult> => {
          const lines: string[] = [];
          const program = new Command();
          const browser = program.command('browser');
          registerDesktopVerbs(browser, line => lines.push(line), () => {}, {});
          await program.parseAsync(['node', 'eln', 'browser', ...args, '--json', '--local'], { from: 'node' });
          return JSON.parse(lines.pop()!) as JobResult;
        };

        // 1. Read and summarize a signed-in screen
        const j1Open = await runDoor('open', 'https://console.example.test/dashboard');
        const j1Snap = await runDoor('snapshot');
        check('job1.open', j1Open.ok, true);
        check('job1.summary', String(j1Snap.output ?? '').includes('Signed in as alice@example.test'), true);

        // 2. Download a table as a file
        const j2Click = await runDoor('click', '--args', JSON.stringify({ selector: '#export-csv' }));
        const j2Downloads = await runDoor('downloads');
        check('job2.click', j2Click.ok, true);
        check('job2.downloads', j2Downloads.downloads, [{ file: 'report.csv', status: 'completed', path: '/tmp/report.csv' }]);

        // 3. Fill and submit a form
        const j3Fill = await browserChatApproval.run(
          { request: async () => 'allow-once', interactive: true, signal: new AbortController().signal, stopped: () => false },
          () => runDoor('fill_form', '--args', JSON.stringify({ profile: 'work' })),
        );
        const j3Submit = await runDoor('click', '--args', JSON.stringify({ selector: '#submit-form' }));
        check('job3.fill', [j3Fill.ok, j3Fill.status, j3Fill.count], [true, 'preview', 2]);
        check('job3.submit', [j3Submit.ok, j3Submit.clicked], [true, '#submit-form']);

        // 4. Upload a file
        const j4Upload = await runDoor('upload', '--args', JSON.stringify({ selector: '#attachment', path: '/tmp/spec.pdf' }));
        check('job4.upload', [j4Upload.ok, j4Upload.uploaded, j4Upload.bytes], [true, 'spec.pdf', 128]);

        // 5. Switch between two accounts
        await runDoor('--space', 'work', 'open', 'https://console.example.test/account');
        const j5Work = await runDoor('--space', 'work', 'snapshot');
        await runDoor('--space', 'personal', 'open', 'https://console.example.test/account');
        const j5Personal = await runDoor('--space', 'personal', 'snapshot');
        check('job5.workAccount', String(j5Work.output ?? '').includes('work@example.test'), true);
        check('job5.personalAccount', String(j5Personal.output ?? '').includes('personal@example.test'), true);

        // 6. Compare multiple tabs
        await runDoor('open', '--args', JSON.stringify({ url: 'https://console.example.test/tab-a', newTab: true }));
        await runDoor('open', '--args', JSON.stringify({ url: 'https://console.example.test/tab-b', newTab: true }));
        const j6Tabs = await runDoor('tabs', '--args', JSON.stringify({ operation: 'list' }));
        const tabUrls = Array.isArray(j6Tabs.tabs) ? (j6Tabs.tabs as Array<{ url: string }>).map(t => t.url) : [];
        check('job6.tabs', [j6Tabs.ok, tabUrls.includes('https://console.example.test/tab-a'), tabUrls.includes('https://console.example.test/tab-b')], [true, true, true]);

        // 7. Sign-in with verification code (OTP)
        const j7Otp = await runDoor('fill_otp', '--args', JSON.stringify({ submit: true }));
        check('job7.otp', [j7Otp.ok, j7Otp.filled, j7Otp.submitted], [true, true, true]);

        // 8. Apply for a setting in console (GCP quota)
        const j8Steps = await runDoor('steps', '--args', JSON.stringify({
          steps: [
            { verb: 'open', args: { url: 'https://console.example.test/quotas' } },
            { verb: 'select_option', args: { selector: '#region', value: 'asia-northeast3' } },
            { verb: 'type', args: { selector: '#limit', text: '64' } },
            { verb: 'click', args: { selector: '#submit-quota' } },
            { verb: 'wait', args: { text: 'Quota request submitted' } },
          ],
        }));
        check('job8.steps', [j8Steps.ok, Array.isArray(j8Steps.results) ? j8Steps.results.length : 0], [true, 5]);

        // 9. Find on a long screen
        const j9Scroll = await runDoor('scroll', '--args', JSON.stringify({ selector: '#footer-metric' }));
        const j9Snap = await runDoor('snapshot', '--args', JSON.stringify({ selector: '#footer-metric' }));
        check('job9.scrollAndFind', [j9Scroll.ok, j9Snap.ok, String(j9Snap.output ?? '').includes('Quota limit: 64')], [true, true, true]);

        // 10. Save/replay a repeatable task as a recipe
        const j10Recipe = await runDoor('recipe', '--run-id', 'ten-jobs-recipe-run-1', '--args', JSON.stringify({
          recipe: JSON.stringify({ schema: 'recipe@1', target_app: 'https://console.example.test', steps: [] }),
        }));
        check('job10.recipe', [j10Recipe.ok, j10Recipe.outcome, j10Recipe.revision], [true, 'done', 1]);

        return failures;
      };

      try {
        const normalFailures = await runTenJobs();
        if (normalFailures.length > 0) return simWorldFailure(normalFailures.join('\n'), normalFailures[0]!);

        for (const jobKey of JOB_KEYS) {
          const omitFailures = await runTenJobs(jobKey);
          assert.ok(omitFailures.some(f => f.startsWith(jobKey)), `Expected ${jobKey} check to fail when its result is removed`);
          ctx.recorder.event('browser-ten-jobs.omit-check', { job: jobKey, failedAsExpected: true });
        }

        ctx.recorder.event('browser-ten-jobs.complete', { jobs: 10, omitChecks: JOB_KEYS.length });
        return { ok: true };
      } catch (error) {
        if (error instanceof assert.AssertionError) return simWorldFailure(error.message, error.message);
        throw error;
      } finally {
        setDesktopBrowserDeps(null);
      }
    },
  },
];
