// NEXUS · world subcommands — `eln world desired|observed|converge|receipt|diff|events|actor|key`
// (0.4.3 · ACTOR-DESIRED-STATE-CONTROL)
//
// 조율자·루프·손 일괄 제어 = 넥서스 «원하는 상태» 원장 + 각 행위자 수렴(메시지 아닌 상태).
// 이 모듈은 resource-ledger 의 `eln world`(행위자 대여 원장) 명령에 desired 원장
// 하위명령을 붙인다(world-cli.ts 등록 시점 참조). 원장 본체는 ./store.ts.
//   eln world actor upsert HAND-05 --kind els-tab --role hand
//   eln world key issue --subject GUARDIAN
//   eln world desired set model=or-glm --selector role=hand --by GUARDIAN --reason "공급 국면"
//   eln world converge --selector role=hand
//   eln world receipt --selector role=hand --within 5m
// desired 쓰기는 원장 guard 가 강제한다(서명 주체: GUARDIAN|OP|KING — guard.ts).

import type { Command } from 'commander';

export interface WorldCliDeps {
  readonly out?: (line: string) => void;
  readonly setExitCode?: (code: number) => void;
  /** 시험 주입 — 생략 시 elanousStateRoot()(--test 격리 존중). */
  readonly stateRoot?: string;
}

/** `model=or-glm paused=true turn-budget=40` → DesiredFields. 모르는 필드는 throw. */
export async function parseDesiredFieldArgs(raw: readonly string[]): Promise<import('./types.js').DesiredFields> {
  const { DESIRED_FIELDS } = await import('./types.js');
  const FIELD_ALIASES: Readonly<Record<string, string>> = {
    model: 'model',
    provider: 'provider',
    run: 'run',
    paused: 'paused',
    space: 'space',
    'turn-budget': 'turnBudget',
    turnBudget: 'turnBudget',
    'policy-phase': 'policyPhase',
    policyPhase: 'policyPhase',
  };
  const fields: Record<string, string | boolean> = {};
  for (const token of raw) {
    const eq = token.indexOf('=');
    if (eq <= 0) throw new Error(`world desired: not field=value: "${token}" (fields: ${DESIRED_FIELDS.join('|')})`);
    const alias = FIELD_ALIASES[token.slice(0, eq).trim()];
    const value = token.slice(eq + 1).trim();
    if (!alias) {
      throw new Error(`world desired: unknown field "${token.slice(0, eq).trim()}" (fields: ${DESIRED_FIELDS.join('|')})`);
    }
    if (value === '') throw new Error(`world desired: empty value for ${alias}`);
    if (alias === 'paused') {
      if (value !== 'true' && value !== 'false') throw new Error(`world desired: paused must be true|false, got "${value}"`);
      fields.paused = value === 'true';
      continue;
    }
    if (alias === 'run' && value !== 'run' && value !== 'stop') {
      throw new Error(`world desired: run must be run|stop, got "${value}"`);
    }
    fields[alias] = value;
  }
  return fields as import('./types.js').DesiredFields;
}

/** `5m`/`300s`/`300000ms` → ms. 못 알아보면 undefined. */
export function parseWithinMs(raw: string): number | undefined {
  const match = /^(\d+)(ms|s|m)$/.exec(raw.trim());
  if (!match) return undefined;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return match[2] === 'ms' ? n : match[2] === 's' ? n * 1_000 : n * 60_000;
}

interface FieldOpts {
  [key: string]: string | boolean | undefined;
}

export function registerWorldDesiredCommands(world: Command, deps: WorldCliDeps = {}): void {
  const out = deps.out ?? ((line: string) => console.log(line));
  const setExitCode = deps.setExitCode ?? ((code: number) => {
    process.exitCode = code;
  });

  const stateRoot = async (): Promise<string> => {
    if (deps.stateRoot) return deps.stateRoot;
    const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
    return elanousStateRoot();
  };

  // ── actor — desired 원장의 행위자 디렉터리(역할·공간·호스트·등급) ──────────

  const actor = world.command('actor').description('desired 원장 행위자 — 등록·조회(역할·공간·호스트·등급)');
  actor
    .command('upsert <id>')
    .requiredOption('--kind <kind>', '행위자 종류 (seat|loop-agent|els-tab|remote-host)')
    .requiredOption('--role <role>', '역할 (king|op|coord|hand)')
    .option('--space <space>', '공간')
    .option('--host <host>', '호스트')
    .option('--grade <grade>', '등급')
    .option('--model <model>', '현재 모델')
    .option('--provider <provider>', '현재 공급자')
    .option('--json', 'JSON 출력')
    .action(async (id: string, o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        const row = store.upsertActor({
          id,
          kind: String(o.kind) as 'seat',
          role: String(o.role) as 'hand',
          space: o.space === undefined ? undefined : String(o.space),
          host: o.host === undefined ? undefined : String(o.host),
          grade: o.grade === undefined ? undefined : String(o.grade),
          model: o.model === undefined ? undefined : String(o.model),
          provider: o.provider === undefined ? undefined : String(o.provider),
        });
        if (o.json) out(JSON.stringify(row, null, 2));
        else out(`actor ${row.id} kind=${row.kind} role=${row.role} space=${row.space ?? '-'} host=${row.host ?? '-'} grade=${row.grade ?? '-'}`);
      } catch (error) {
        out(`world actor upsert failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  actor
    .command('list')
    .option('--selector <selector>', 'role=hand,kind=els-tab 식')
    .option('--json', 'JSON 출력')
    .action(async (o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        const selector = o.selector === undefined ? undefined : (await import('./selector.js')).parseSelector(String(o.selector));
        const rows = store.listActors(selector);
        if (o.json) {
          out(JSON.stringify(rows, null, 2));
          return;
        }
        out(`world actors: ${rows.length}`);
        for (const row of rows) {
          out(`  ${row.id} kind=${row.kind} role=${row.role} space=${row.space ?? '-'} host=${row.host ?? '-'} grade=${row.grade ?? '-'}`);
        }
      } catch (error) {
        out(`world actor list failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  // ── key — desired 쓰기 주체 키 ────────────────────────────────────────────

  const key = world.command('key').description('desired 쓰기 주체 키 — 발급(GUARDIAN|OP|KING)');
  key
    .command('issue')
    .description('desired 쓰기 주체(GUARDIAN|OP|KING) 키 발급 — 경로만 출력(비밀 아님)')
    .requiredOption('--subject <subject>', 'GUARDIAN|OP|KING')
    .action(async (o: FieldOpts) => {
      const root = await stateRoot();
      const guard = await import('./guard.js');
      const subject = String(o.subject);
      if (!guard.isDesiredWriter(subject)) {
        out(`world key issue: subject "${subject}" 은(는) desired 쓰기 주체가 아니다 (${guard.DESIRED_WRITERS.join('|')})`);
        setExitCode(1);
        return;
      }
      const path = guard.issueWriterKey(root, subject);
      out(`world writer key: ${path}`);
    });

  // ── desired ───────────────────────────────────────────────────────────────

  const desired = world.command('desired').description('원하는 상태 — 서명 주체(GUARDIAN|OP|KING)만 쓴다');

  desired
    .command('set <fields...>')
    .description('model=or-glm paused=true ... — 셀렉터 행위자에 일괄')
    .requiredOption('--selector <selector>', 'role=hand,kind=els-tab 식 (역할·공간·호스트·등급·id)')
    .requiredOption('--by <subject>', '쓴 이: GUARDIAN|OP|KING')
    .option('--reason <reason>', '이유 — 정지(run)/일시정지(paused) 변경은 필수')
    .option('--sig <hex>', '서명(생략 시 주체 키로 자동 서명)')
    .option('--json', 'JSON 출력')
    .action(async (fields: string[], o: FieldOpts) => {
      const root = await stateRoot();
      const store = (await import('./store.js')).WorldStore.fromStateRoot(root);
      try {
        const { parseSelector } = await import('./selector.js');
        const { desiredWritePayload, WorldPolicyRejected } = await import('./store.js');
        const guard = await import('./guard.js');
        const { WorldWriteRejected } = guard;
        const selector = parseSelector(String(o.selector));
        const by = String(o.by);
        const reason = o.reason === undefined ? undefined : String(o.reason);
        const parsedFields = await parseDesiredFieldArgs(fields);
        const actors = store.listActors(selector);
        if (actors.length === 0) {
          out(`world desired set: no actors match selector "${String(o.selector)}"`);
          setExitCode(2);
          return;
        }
        const rows: unknown[] = [];
        let failures = 0;
        for (const actor of actors) {
          const payload = desiredWritePayload(actor.id, parsedFields, reason);
          try {
            const signature = o.sig === undefined ? guard.signDesiredWrite(root, by, payload) : String(o.sig);
            const row = store.setDesired(actor.id, parsedFields, { by, signature, reason });
            rows.push(row);
            out(
              `${actor.id} desired ${Object.entries(payload.fields as Record<string, unknown>)
                .map(([k, v]) => `${k}=${String(v)}`)
                .join(' ')} rev=${row.revision} by=${row.writtenBy}`,
            );
          } catch (error) {
            failures += 1;
            const code = error instanceof WorldWriteRejected || error instanceof WorldPolicyRejected ? ` (${error.code})` : '';
            out(`${actor.id} desired set rejected${code}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        out(`desired set: ${actors.length} actors selector="${String(o.selector)}" failures=${failures}`);
        if (o.json) out(JSON.stringify(rows, null, 2));
        setExitCode(failures > 0 ? 1 : 0);
      } catch (error) {
        out(`world desired set failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  desired
    .command('get')
    .description('desired 행 조회')
    .option('--actor <id>', '행위자 id')
    .option('--selector <selector>', 'role=hand 식')
    .option('--json', 'JSON 출력')
    .action(async (o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        if (!o.actor && !o.selector) {
          out('world desired get: --actor 또는 --selector 가 필요하다');
          setExitCode(1);
          return;
        }
        const selector = o.selector !== undefined
          ? (await import('./selector.js')).parseSelector(String(o.selector))
          : { id: String(o.actor) };
        const rows = store.listDesired(selector);
        if (o.json) {
          out(JSON.stringify(rows, null, 2));
          return;
        }
        out(`world desired: ${rows.length}`);
        for (const row of rows) {
          out(
            `  ${row.actorId} model=${row.model ?? '-'} provider=${row.provider ?? '-'} run=${row.run ?? '-'} paused=${
              row.paused === undefined ? '-' : String(row.paused)
            } rev=${row.revision} by=${row.writtenBy} reason=${row.reason ?? '-'} updated=${row.updatedAt}`,
          );
        }
      } catch (error) {
        out(`world desired get failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  // ── observed — 런타임 관측 보고 ────────────────────────────────────────────

  const observed = world.command('observed').description('런타임 관측 — 각 행위자가 보고하는 실제 상태');
  observed
    .command('set <fields...>')
    .description('런타임 관측 보고 — 보고자는 자기 행위자 또는 GUARDIAN|OP|KING')
    .requiredOption('--actor <id>', '행위자 id')
    .option('--by <reporter>', '보고자(생략 시 행위자 자신)')
    .option('--json', 'JSON 출력')
    .action(async (fields: string[], o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        const actorId = String(o.actor);
        const reporter = o.by === undefined ? actorId : String(o.by);
        const observed = await parseDesiredFieldArgs(fields);
        const { diff, observed: row } = store.setObserved(actorId, observed, reporter);
        if (o.json) {
          out(JSON.stringify({ observed: row, diff }, null, 2));
        } else {
          out(`${actorId} observed reported by=${reporter} mismatches=${diff.mismatches.length}`);
          for (const mismatch of diff.mismatches) {
            out(`  diff ${mismatch.field} desired=${mismatch.desired} observed=${mismatch.observed}`);
          }
        }
      } catch (error) {
        out(`world observed set failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  // ── converge · receipt · diff · events ─────────────────────────────────────

  world
    .command('converge')
    .description('각 행위자 상태 수렴 — desired 를 런타임 구성에 반영하고 observed 로 보고')
    .option('--actor <id>', '행위자 id')
    .option('--selector <selector>', 'role=hand 식')
    .option('--file', '파일 적용기만(런타임 표면을 건드리지 않음 — 시험·진단)')
    .option('--json', 'JSON 출력')
    .action(async (o: FieldOpts) => {
      const root = await stateRoot();
      const store = (await import('./store.js')).WorldStore.fromStateRoot(root);
      try {
        if (!o.actor && !o.selector) {
          out('world converge: --actor 또는 --selector 가 필요하다');
          setExitCode(1);
          return;
        }
        const converge = await import('./converge.js');
        const { RuntimeApplier } = await import('./runtime-apply.js');
        const applier = o.file === true ? new converge.FileApplier(root) : new RuntimeApplier(root);
        const results = o.actor !== undefined
          ? [await converge.convergeActor(store, String(o.actor), applier)]
          : await converge.convergeSelector(store, (await import('./selector.js')).parseSelector(String(o.selector)), applier);
        let unconverged = 0;
        for (const result of results) {
          if (result.skipped) {
            out(`${result.actorId} skip (no desired)`);
            continue;
          }
          if (result.converged) {
            out(`${result.actorId} converged`);
          } else {
            unconverged += 1;
            out(`${result.actorId} unconverged`);
            for (const mismatch of result.mismatches) {
              out(`  diff ${mismatch.field} desired=${mismatch.desired} observed=${mismatch.observed}`);
            }
          }
        }
        if (o.json) out(JSON.stringify(results, null, 2));
        setExitCode(unconverged > 0 ? 3 : 0);
      } catch (error) {
        out(`world converge failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  world
    .command('receipt')
    .description('수렴 영수 — 셀렉터 desired 전부가 창 안에 observed 일치인지')
    .requiredOption('--selector <selector>', 'role=hand 식')
    .option('--within <duration>', '수렴 창(기본 5m)')
    .option('--json', 'JSON 출력')
    .action(async (o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        const { convergenceReceipt } = await import('./converge.js');
        const { parseSelector } = await import('./selector.js');
        const selector = parseSelector(String(o.selector));
        const withinMs = o.within === undefined ? undefined : parseWithinMs(String(o.within));
        if (o.within !== undefined && withinMs === undefined) {
          out(`world receipt: bad --within "${String(o.within)}" (예: 5m, 300s, 300000ms)`);
          setExitCode(1);
          return;
        }
        // 기본 창은 정책 팩(graphs/policies/world.yaml)에서 — convergenceReceipt 가 이름으로 읽는다.
        const receipt = convergenceReceipt(store, selector, withinMs === undefined ? {} : { withinMs });
        if (o.json) {
          out(JSON.stringify(receipt, null, 2));
        } else {
          out(
            `receipt selector="${receipt.selector}" total=${receipt.total} converged=${receipt.converged} pending=${receipt.pending.length} late=${receipt.late.length} within=${receipt.withinMs}ms ok=${receipt.ok}`,
          );
          for (const id of receipt.pending) out(`  pending ${id}`);
          for (const id of receipt.late) out(`  late ${id}`);
        }
        setExitCode(receipt.ok ? 0 : 3);
      } catch (error) {
        out(`world receipt failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  world
    .command('diff')
    .description('desired ↔ observed 차이')
    .option('--selector <selector>', 'role=hand 식')
    .option('--actor <id>', '행위자 id')
    .option('--json', 'JSON 출력')
    .action(async (o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        const selector = o.selector !== undefined
          ? (await import('./selector.js')).parseSelector(String(o.selector))
          : o.actor !== undefined
            ? { id: String(o.actor) }
            : {};
        const rows = store.listDesired(selector);
        let withMismatches = 0;
        const diffs = rows.map((row) => ({ actorId: row.actorId, diff: store.diff(row.actorId) }));
        for (const entry of diffs) {
          if (entry.diff.mismatches.length === 0) continue;
          withMismatches += 1;
          for (const mismatch of entry.diff.mismatches) {
            out(`diff ${entry.actorId} ${mismatch.field} desired=${mismatch.desired} observed=${mismatch.observed}`);
          }
        }
        if (o.json) out(JSON.stringify(diffs, null, 2));
        out(`world diff: ${rows.length} desired rows, ${withMismatches} with mismatches`);
      } catch (error) {
        out(`world diff failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });

  world
    .command('events')
    .description('desired 원장 사건 — desired/observed/diff/converged/rejected/receipt')
    .option('--actor <id>', '행위자 id')
    .option('--limit <n>', '최대 개수', '200')
    .option('--json', 'JSON 출력')
    .action(async (o: FieldOpts) => {
      const store = (await import('./store.js')).WorldStore.fromStateRoot(await stateRoot());
      try {
        const rows = store.events({
          actorId: o.actor === undefined ? undefined : String(o.actor),
          limit: o.limit === undefined ? 200 : Number(o.limit),
        });
        if (o.json) {
          out(JSON.stringify(rows, null, 2));
          return;
        }
        out(`world events: ${rows.length}`);
        for (const row of [...rows].reverse()) {
          out(`  #${row.seq} ${row.at} ${row.actorId ?? '-'} ${row.type} ${row.payload}`);
        }
      } catch (error) {
        out(`world events failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally {
        store.close();
      }
    });
}