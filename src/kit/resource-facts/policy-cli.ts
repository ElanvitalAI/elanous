// `eln policy …` — the LLM account policy pack (LLM-ACCOUNT-POLICY-YAML · CEO 11-27 16:2x/16:3x).
//   eln policy show [llm-accounts] [--json]          effective values ⊕ layer of each · revision · phase · consumers
//   eln policy lint [llm-accounts] [--file <yaml>]    lint the pack ⊕ live overlay (or a candidate file) · exit 1 on error
//   eln policy explain [llm-accounts] [--account x]   the decision chain («credits OFF because override by 대표 until …»)
//   eln policy override set --scope s --action a --why w [--until <ISO|6h>] [--until-event reset:…] [--crown <decision id>]
//   eln policy override ls [--all] [--json] · eln policy override clear <id> --why w [--crown <decision id>]
//   eln policy reach ls [--json] · eln policy reach push [--send]   which host holds HQ's overrides, how old · what would be sent where (--send = send it · HQ only)
//   The actor is the caller's seat identity (OP · RES · GUARDIAN); CEO only via --crown (a decision in the ledger).
// Exit codes: 0 = ok · 1 = lint error / refused · 2 = usage.
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';

const PACKS = ['llm-accounts'];
const checkPack = (name: string | undefined): boolean => {
  if (!name || PACKS.includes(name)) return true;
  console.error(`policy: unknown pack ${name} (${PACKS.join(' · ')})`); process.exitCode = 2; return false;
};

/** The acting identity: the caller's seat (ELANOUS_TRACK · ELANOUS_SEAT · seats/<X> cwd) — never a free flag; CEO only
 *  when carrying out a decision (`--crown <id>`, checked against the decisions ledger). */
function actorOf(crown: string | undefined): string {
  if (crown?.trim()) return 'CEO';
  const { callerSeat } = require('../mail-route/sender.js') as typeof import('../mail-route/sender.js');
  return callerSeat() ?? '';
}

export function registerPolicyCommands(program: Command): void {
  const policy = program.command('policy').description('Policy packs (graphs/policies/*.yaml ⊕ live overlay) — llm-accounts: credits · caps · route order · levels · phases · overrides');
  policy.command('show [pack]').description('Effective values, the layer that set each, revision, phase, overrides and consumer revisions').option('--json')
    .action(async (pack: string | undefined, o: { json?: boolean }) => {
      if (!checkPack(pack)) return;
      const a = await import('./llm-accounts.js'); const d = await import('./llm-decide.js');
      const loaded = a.loadLlmAccountPack();
      const dec = d.llmAccountDecision();
      const consumers = d.judgeConsumers(d.readAppliedReports(), { revision: loaded.revision, changedAtMs: loaded.changedAtMs });
      if (o.json) { console.log(JSON.stringify({ loaded, decision: dec, consumers })); return; }
      console.log(`llm-accounts rev ${loaded.revision ?? '(none)'} · pack ${loaded.packPath}${loaded.overlayApplied ? ` ⊕ overlay ${loaded.overlayPath}` : ''}`);
      if (!loaded.pack) console.log('  ⚠ no usable pack — consumers read the legacy config keys (llm.codexQuotaPolicy · llm.codexCreditAccounts · …)');
      console.log(`  phase ${dec.phase.value}${dec.phase.since ? ` since ${dec.phase.since}` : ''} (${dec.phase.winner?.layer ?? 'default'})${dec.phase.pending ? ` · ⏳ ${dec.phase.pending} awaits the CEO` : ''} · implementation ${dec.implementation.value} · fallback ${dec.fallback.join(' → ') || '-'}`);
      for (const [p, pp] of Object.entries(loaded.pack?.providers ?? {})) {
        const src = (k: string) => loaded.leafSources[`providers.${p}.${k}`] ?? 'pack';
        if (pp.weeklyCapPercent !== null) console.log(`  ${p} weekly cap ${pp.weeklyCapPercent}% [${src('weekly_cap_percent')}]`);
        if (pp.fallbackModel) console.log(`  ${p} fallback model ${pp.fallbackModel} [${src('fallback_model')}]`);
        for (const acc of pp.order) {
          const ap = pp.accounts[acc]!; const ad = dec.accounts.find(x => x.id === `${p}:${acc}`);
          const denied = Object.entries(ap.uses).filter(([, v]) => !v).map(([u]) => u);
          console.log(`  ${p}:${acc} ${ap.capPercent === null ? 'no subscription window' : `cap ${ap.capPercent}%`} [${src(`accounts.${acc}.subscription_cap_percent`)}] · credits ${String(ap.credits)} [${src(`accounts.${acc}.credits`)}]${denied.length ? ` · never for ${denied.join(',')} [${src(`accounts.${acc}.uses`)}]` : ''} → now ${ad?.credits.value ? 'ON' : 'OFF'}${ap.dailyCreditBudget !== null ? ` · daily budget ${ap.dailyCreditBudget}` : ''}${ap.creditFloor !== null ? ` · floor ${ap.creditFloor}` : ''} · level ${ad?.level ?? 'L0'}/${ad?.creditLevel ?? 'L0'}`);
        }
      }
      for (const [p, r] of Object.entries(dec.route)) console.log(`  route ${p}: ${r.join(' → ') || '(none)'}`);
      // FALLBACK-SUBSCRIPTION-FIRST: the hand-model plan (tiers · fallback steps) as the pack states it
      const hm = loaded.pack?.handModels;
      if (hm) {
        console.log(`  hand models fallback ${hm.fallback.join(' → ')} [${loaded.leafSources['hand_models.fallback'] ?? 'pack'}]`);
        if (hm.protectSubscription) console.log(`  hand protect_subscription ${hm.protectSubscription.payers.join(',')} last in ${hm.protectSubscription.tiers.join(',')}`);
        for (const [t, ids] of Object.entries(hm.tiers)) console.log(`  hand ${t}: ${ids.map(id => `${hm.models[id]!.provider}/${hm.models[id]!.model}`).join(' → ')} [${loaded.leafSources[`hand_models.tiers.${t}`] ?? 'pack'}]`);
      }
      for (const [p, c] of Object.entries(dec.creditRoute)) console.log(`  credit route ${p} (${c.order} [${loaded.leafSources[`providers.${p}.credit_order`] ?? 'pack'}]): ${c.accounts.join(' → ') || '(none)'}`);
      console.log(`  overrides active ${dec.overrides.active.length} · expired ${dec.overrides.expired.length} · conflicts ${dec.conflicts.length}`);
      for (const c of consumers) console.log(`  consumer ${`${c.consumer}@${c.report.host}:${c.report.pid}`.padEnd(34)} ${c.status.padEnd(7)} ${c.why}`);
      for (const w of dec.warnings) console.log(`  ⚠ ${w}`);
    });
  policy.command('lint [pack]').description('Lint the pack ⊕ live overlay (or --file <candidate.yaml> merged over the repo pack)').option('--file <path>').option('--json')
    .action(async (pack: string | undefined, o: { file?: string; json?: boolean }) => {
      if (!checkPack(pack)) return;
      const a = await import('./llm-accounts.js');
      const { parseDocument } = await import('yaml');
      let result: { revision: string | null; errors: readonly string[]; warnings: readonly string[]; overlayApplied?: boolean };
      if (o.file) {
        let raw: unknown;
        try { const doc = parseDocument(readFileSync(o.file, 'utf8'), { uniqueKeys: true }); if (doc.errors.length) throw new Error(doc.errors.map(e => e.message).join('; ')); raw = doc.toJS() ?? {}; }
        catch (e) { console.error(`policy lint: ${o.file}: ${String(e).slice(0, 200)}`); process.exitCode = 1; return; }
        const base = (() => { try { return parseDocument(readFileSync(a.packPath(), 'utf8')).toJS(); } catch { return {}; } })();
        const merged = a.mergeRaw(base, raw);
        const l = a.lintPack(merged);
        result = { revision: l.pack ? a.packRevision(merged) : null, errors: l.errors, warnings: l.warnings };
      } else {
        a.resetLlmAccountPackCache();
        const l = a.loadLlmAccountPack();
        // An overlay that was dropped is an error for lint (it is only a warning for the running consumers).
        const dropped = l.warnings.filter(w => w.startsWith('overlay ignored'));
        result = { revision: l.revision, errors: [...l.errors, ...dropped, ...(l.pack ? [] : ['no usable pack'])], warnings: l.warnings.filter(w => !dropped.includes(w)), overlayApplied: l.overlayApplied };
      }
      if (o.json) console.log(JSON.stringify(result));
      else {
        for (const e of result.errors) console.log(`✗ ${e}`);
        for (const w of result.warnings) console.log(`⚠ ${w}`);
        console.log(result.errors.length ? `llm-accounts: ${result.errors.length} error(s)` : `llm-accounts: ok · rev ${result.revision}${result.overlayApplied ? ' (overlay applied)' : ''}`);
      }
      if (result.errors.length) process.exitCode = 1;
    });
  policy.command('explain [pack]').description('Why each knob is what it is — policy ⊕ level/phase ⊕ overrides, winner first').option('--account <name>').option('--json')
    .action(async (pack: string | undefined, o: { account?: string; json?: boolean }) => {
      if (!checkPack(pack)) return;
      const d = await import('./llm-decide.js');
      const dec = d.llmAccountDecision();
      if (o.json) { console.log(JSON.stringify(o.account ? { ...dec, accounts: dec.accounts.filter(a => a.account === o.account || a.id === o.account) } : dec)); return; }
      for (const line of d.explainLines(dec, o.account)) console.log(line);
    });
  // LLM-CONFIG-DRIFT (12-10): per-host config keys that duplicate the pack — listed (`drift=<key>`) and converged (config unset)
  policy.command('drift').description('Config keys that duplicate the llm-accounts pack (graphs/policies/llm-config-drift.yaml) — drift=<key> lines · --converge removes them (backup ⊕ audit ⊕ ledger)')
    .option('--converge', 'remove every drift key through `config unset`').option('--json')
    .action(async (o: { converge?: boolean; json?: boolean }) => {
      const k = await import('./llm-config-drift.js'); const a = await import('./llm-accounts.js');
      const { getUserConfig } = await import('../../user-config.js');
      const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
      let pol: import('./llm-config-drift.js').DriftPolicy;
      try { pol = k.loadDriftPolicy(); } catch (e) { console.error(`policy drift: ${String(e).slice(0, 200)}`); process.exitCode = 1; return; }
      const packUsable = !!a.loadLlmAccountPack().pack;
      const rows = k.configDrift((getUserConfig() as unknown as { raw?: unknown }).raw ?? getUserConfig(), packUsable, pol);
      if (o.json && !o.converge) { console.log(JSON.stringify({ packUsable, drift: rows, emergencyDoor: pol.emergencyDoor, ledger: k.driftLedgerPath(elanousStateRoot()) })); return; }
      if (!packUsable) { console.log('(no usable llm-accounts pack — the config keys are the policy · no drift judged)'); return; }
      for (const r of rows) console.log(`drift=${r.key} value=${JSON.stringify(r.value)}`);
      if (!rows.length) { console.log('no drift — the llm-accounts pack is the only account policy on this host'); return; }
      if (!o.converge) { console.log(`converge: eln policy drift --converge · emergency patch instead: ${pol.emergencyDoor}`); return; }
      // converge in-process (the config this process loaded — --config-dir included). Ledger: a `converge-begin` row first
      // (unwritable ledger = nothing changed · rc 1), then ONE result row per key AFTER save ⊕ re-read — only a key really
      // gone is `ok: true`; a failed backup/save writes ok:false rows and rc 1. Config audit row per removed key.
      const uc = await import('../../user-config.js');
      const { hostname } = await import('node:os');
      const host = hostname().split('.')[0]; const root = elanousStateRoot();
      const failAfter = k.testSeam('ELANOUS_TEST_DRIFT_LEDGER_FAIL_AFTER'); let writes = 0;
      const row = (x: Record<string, unknown>) => {
        if (failAfter !== undefined && ++writes > Number(failAfter)) throw new Error(`injected ledger failure after ${failAfter} write(s)`);
        k.appendDriftLedger(root, { at: new Date().toISOString(), host, by: 'eln policy drift --converge', ...x });
      };
      try { row({ action: 'converge-begin', keys: rows.map(r => r.key) }); }
      catch (e) { console.error(`policy drift: ledger ${k.driftLedgerPath(root)} not writable — nothing changed (${String(e).slice(0, 160)})`); process.exitCode = 1; return; }
      let error: string | null = null;
      try {
        uc.backupUserConfig(uc.userConfigPath());
        const cfg = uc.getUserConfig() as unknown as Record<string, unknown>;
        for (const r of rows) k.unsetPath(cfg, r.key);
        if (k.testSeam('ELANOUS_TEST_DRIFT_SAVE_FAIL')) throw new Error('injected save failure');
        uc.saveUserConfig(cfg as unknown as ReturnType<typeof uc.getUserConfig>);
      } catch (e) { error = String(e).slice(0, 200); }
      uc.reloadUserConfig();
      const left = k.configDrift((uc.getUserConfig() as unknown as { raw?: unknown }).raw ?? uc.getUserConfig(), true, pol);
      let ledgerOk = true;
      for (const r of rows) {
        const ok = !left.some(x => x.key === r.key);
        try { row({ key: r.key, prev: r.value, action: 'unset', ok, ...(ok ? {} : { error: error ?? 'still present after save' }) }); } catch { ledgerOk = false; }
        if (ok) { try { (await import('../../cli/config-audit.js')).recordConfigChange({ key: r.key, prev: r.value, why: 'eln policy drift --converge (LLM-CONFIG-DRIFT)' }); } catch { /* audit is fail-open like config unset */ } }
        console.log(`${ok ? 'converged' : 'FAILED'} ${r.key} (was ${JSON.stringify(r.value)})${ok ? '' : ` — ${error ?? 'still present after save'}`}`);
      }
      if (!ledgerOk) console.error(`policy drift: the config changed but a result row could not be written to ${k.driftLedgerPath(root)} — the config audit (eln config history) holds the change`);
      if (left.length || error || !ledgerOk) process.exitCode = 1;
    });
  const ov = policy.command('override').description('Interventions as ledger facts (CEO > safety > OP/RES > guardian auto) — each one expires');
  ov.command('set').description('Set an override (default until = pack overrides.default_hours)')
    .requiredOption('--scope <scope>', '<provider>:<account>[:credits] · <provider> · *')
    .requiredOption('--action <action>', 'demote|skip|tier_down|credits_deny|credits_allow|fallback:<n>|mode:<phase>|land-budget:<seconds>|land-mode:inline|land-mode:fanout (landing scope: land-decide)')
    .requiredOption('--why <text>').option('--until <time>', 'ISO time or <n>m|h|d').option('--until-event <event>', 'reset:<provider>:<account>[,…]')
    .option('--crown <decision-id>', 'carry out a CEO decision (decisions ledger id) answered with the option naming «<action> <scope>» (mode:/fallback: alone) — ranks CEO').option('--json')
    .option('--exception-use <use>', 'a Claude login ban only: the one use that may still go through (relay)')
    .option('--exception-model <id>', 'the model that use may run').option('--exception-until <time>', 'ISO time or <n>m|h|d, at most 7d ahead')
    .option('--exception-weekly <percent>', 'the exception ends at this share of the weekly window')
    .action(async (o: { scope: string; action: string; why: string; until?: string; untilEvent?: string; crown?: string; json?: boolean; exceptionUse?: string; exceptionModel?: string; exceptionUntil?: string; exceptionWeekly?: string }) => {
      const m = await import('./llm-override.js');
      const r = m.setOverride({ by: actorOf(o.crown), scope: o.scope, action: o.action, why: o.why,
        ...(o.until ? { until: o.until } : {}), ...(o.untilEvent ? { untilEvent: o.untilEvent } : {}), ...(o.crown ? { ref: o.crown } : {}),
        ...([o.exceptionUse, o.exceptionModel, o.exceptionUntil, o.exceptionWeekly].some(v => v !== undefined)
          ? { exception: { use: o.exceptionUse, model: o.exceptionModel, until: o.exceptionUntil, weeklyPercent: Number(o.exceptionWeekly) } } : {}) });
      if ('error' in r) { console.error(`policy override set: ${r.error}`); process.exitCode = 1; return; }
      console.log(o.json ? JSON.stringify(r.event) : `${r.event.id} · ${r.event.by} ${r.event.scope} ${r.event.action} until ${r.event.until}${r.event.untilEvent ? ` | ${r.event.untilEvent}` : ''}`);
      const reach = await import('./policy-reach.js');
      const unread = reach.overrideUnread(r.event.scope, r.event.action, (await import('./llm-accounts.js')).loadLlmAccountPack().pack?.providers ?? {});
      if (unread) console.error(`⚠ 이 값은 아무도 읽지 않는다: ${r.event.scope} ${r.event.action} — ${unread}`);
      if (reach.startPolicyReachPush() && !o.json) console.log('sending it to the other hosts — eln policy reach ls shows who has it');
    });
  ov.command('ls').description('Active overrides (--all = with the expired and why)').option('--all').option('--json')
    .action(async (o: { all?: boolean; json?: boolean }) => {
      const d = await import('./llm-decide.js');
      const dec = d.llmAccountDecision();
      if (o.json) { console.log(JSON.stringify(o.all ? dec.overrides : { active: dec.overrides.active })); return; }
      if (!dec.overrides.active.length) console.log('(no active override)');
      for (const x of dec.overrides.active) console.log(`${x.id} ${x.by.padEnd(8)} ${x.scope} ${x.action} until ${x.until}${x.untilEvent ? ` | ${x.untilEvent}` : ''}${x.exception ? ` | exception ${x.exception.use} ${x.exception.model} until ${x.exception.until} below ${x.exception.weeklyPercent}%` : ''} — ${x.why}`);
      if (o.all) for (const x of dec.overrides.expired) console.log(`✗ ${x.o.id} ${x.o.by.padEnd(8)} ${x.o.scope} ${x.o.action} — ${x.why}`);
    });
  ov.command('clear <id>').description('Clear an override (at or below your rank)').requiredOption('--why <text>').option('--crown <decision-id>', 'clear as the CEO (a decision answered with the option naming clear:<id>)')
    .action(async (id: string, o: { why: string; crown?: string }) => {
      const m = await import('./llm-override.js');
      const r = m.clearOverride({ by: actorOf(o.crown), id, why: o.why, ...(o.crown ? { ref: o.crown } : {}) });
      if ('error' in r) { console.error(`policy override clear: ${r.error}`); process.exitCode = 1; return; }
      console.log(`${id} cleared by ${r.event.by}`);
      (await import('./policy-reach.js')).startPolicyReachPush();
    });
  const reach = policy.command('reach').description('HQ overrides on the other hosts — who holds which revision (HQ-POLICY-REACH)');
  const table = (r: import('./policy-reach.js').ReachRecord | null): string[] => !r ? ['(nothing sent yet)'] : [`revision ${new Date(r.revision).toISOString()} · bans ${r.bans} since ${r.bansSince}`,
    ...Object.entries(r.hosts).map(([h, x]) => `${x.bans === r.bans ? '✓' : '✗'} ${h} · has ${x.revision ? `revision ${new Date(x.revision).toISOString()} (${Math.round((Date.now() - x.revision) / 60_000)} min old)` : 'nothing'}${x.error ? ` · ${x.errorAt} ${x.error}` : ''}`)];
  reach.command('ls').description('Per host: the revision it holds, its age, the last error').option('--json').action(async (o: { json?: boolean }) => {
    const m = await import('./policy-reach.js'); const r = m.readReachRecord();
    console.log(o.json ? JSON.stringify(r) : table(r).join('\n'));
  });
  reach.command('push').description('Show which overrides would go to which hosts · --send sends them (HQ only)').option('--send', 'really send').action(async (o: { send?: boolean }) => {
    const m = await import('./policy-reach.js'); const ports = m.liveReachPorts();
    if ('refused' in ports) { console.error(`policy reach push: ${ports.refused}`); process.exitCode = 1; return; }
    if (!o.send) {
      const b = m.policyBundle(ports.active(), Date.now(), ports.validMin);
      console.log([`nothing sent (add --send) · good for ${ports.validMin} min`, `hosts: ${ports.hosts().join(' ')}`, ...b.overrides.map(x => `  ${x.scope} ${x.action} until ${x.until} (${x.by} ${x.id})`)].join('\n'));
      return;
    }
    const r = await m.pushPolicyReach(ports);
    console.log(table(r).join('\n'));
    if (m.lateHosts(r, 0, Date.now()).length) process.exitCode = 1;
  });
}
