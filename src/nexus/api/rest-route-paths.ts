/** ⛔⭐⭐⭐ NEXUS 데몬과 PWA 가 «공유하는» REST 경로 계약. **이 잎은 import-free 로 남는다.**
 *
 *  ## 왜 이 파일이 있나
 *
 *  📏 2026-08-22 실측(16차 `[F]`): 15차가 세운 자(`scripts/f12-sweep.ts --bucket-b`)의
 *  **희소성 상위 다섯이 전부 라우트 경로**였다 — 데몬이 상수로 «선언»한 경로를
 *  다른 파일이 ***문자열로 베껴*** 쓰고 있었다.
 *
 *  ```
 *  apps/pwa/src/lib/devices-api.ts          '/v1/devices'                ↔ DEVICES_PATH
 *  apps/pwa/src/lib/idle-nudge-api.ts       '/v1/idle-nudge/preview'     ↔ IDLE_NUDGE_PATH
 *  apps/pwa/src/lib/morning-showroom-api.ts '/v1/morning-digest/showroom'↔ MORNING_SHOWROOM_PATH
 *  apps/pwa/src/lib/fluent-chain-api.ts     '/v1/next-fluent/dispatch'   ↔ NEXT_FLUENT_DISPATCH_PATH
 *  src/nexus/api/http-server.ts             '/v1/dist/manifest.plist'    ↔ MANIFEST_PATH   ← 데몬 «안»에서
 *  ```
 *
 *  ⛔ **갈리면 조용하다.** 한쪽만 바꾸면 타입도 시험도 안 깨지고 «404 로만» 드러난다.
 *  📏 16차에 그 부류(같은 계약이 여러 자리에 베껴져 하나만 자란 것)가 ***두 번 실제 결함이었다***:
 *    `#11050` — 배달 상태 union 이 네 자리에 각자 있었고 하나가 안 따라와 **PWA 빌드가 멈췄다**.
 *    `#11061` — 위젯 블록을 만드는 자리가 셋인데 결과를 싣는 곳이 둘이라 **위젯이 비어 있었다**.
 *  ⇒ 그래서 이번엔 «터지기 전에» 접는다.
 *
 *  ## ⛔ 왜 `devices.ts` 같은 구현 모듈에서 직접 import 하지 않나
 *
 *  브라우저가 그것을 import 하면 ***데몬 그래프를 통째로 번들에 끌어온다***.
 *  15차가 같은 이유로 `src/tool-runtime/mcp-route-path.ts` 를 «잎»으로 세웠고,
 *  이 파일은 그 선례를 그대로 따른다 — ⛔ **여기에 어떤 import 도 추가하지 마라.**
 *
 *  🔎 이 계약이 다시 갈렸는지 재는 명령:
 *  ```bash
 *  bun run scripts/f12-sweep.ts --bucket-b | grep -E "scarcest|/v1/"
 *  bun test test/rest-route-paths-single-home.test.ts
 *  ``` */

/** `GET /v1/quick/files` — owner-only name search in selected project folders. */
export const QUICK_FILES_PATH = '/v1/quick/files';

/** `GET /v1/glance` — owner-only lock-screen summary. */
export const GLANCE_PATH = '/v1/glance';

/** `POST /v1/design-direction` — owner-authenticated repository design direction selection. */
export const DESIGN_DIRECTION_PATH = '/v1/design-direction';

/** `POST /v1/design-system` — owner-authenticated custom system from a URL or a palette. */
export const DESIGN_SYSTEM_PATH = '/v1/design-system';

/** `GET /v1/design-previews` — HTML previews under the resolved repository. */
export const DESIGN_PREVIEWS_PATH = '/v1/design-previews';

/** `GET /v1/design-previews/<system>` — one preview document. */
export const DESIGN_PREVIEW_PATH_PREFIX = '/v1/design-previews/';

/** `GET|POST /v1/design/boards` — design boards of the resolved project (DESIGN-RAIL-HOME). */
export const DESIGN_BOARDS_PATH = '/v1/design/boards';
export const DESIGN_LINKS_PATH = '/v1/design/links';
/** `GET|PUT /v1/design/docs`: the documents of the resolved project (design-docs.ts). */
export const DESIGN_DOCS_PATH = '/v1/design/docs';
/** `POST /v1/draw/ask`: a sentence draws into the drawing open in the chat (src/design/docs/draw-ask.ts). */
export const DRAW_ASK_PATH = '/v1/draw/ask';

/** `GET|PUT /v1/design/boards/<id>` — one design board. */
export const DESIGN_BOARD_PATH_PREFIX = '/v1/design/boards/';

/** `GET /v1/devices` — 디바이스 함대 스냅샷. */
export const DEVICES_PATH = '/v1/devices';

/** `GET /v1/ux-sim/devices` — read-only mock/test device catalog. */
export const UX_SIM_DEVICES_PATH = '/v1/ux-sim/devices';

/** Owner-only idea PR review and merge. */
export const APPROVALS_MERGES_PATH = '/v1/approvals/merges';

/** `POST /v1/templates/capability-preview` — 템플릿 능력 미리보기.
 *  📏 이 여섯째는 앞 다섯을 접자 «자가 곧바로 다음 후보로 올려 준 것»이다 — 같은 부류라 같이 접었다. */
export const TEMPLATE_CAPABILITY_PREVIEW_PATH = '/v1/templates/capability-preview';

/** `GET /v1/dist/manifest.plist` — iOS OTA 설치 매니페스트(사람이 사파리로 연다). */
export const MANIFEST_PATH = '/v1/dist/manifest.plist';

/** `/v1/dist/` — OTA 배포 접두. 설치 페이지(`/v1/dist/` · `/v1/dist/install`)와
 *  IPA 스트림(`/v1/dist/<파일>.ipa`)이 «같은» 접두로 갈린다.
 *
 *  📏 2026-08-22 실측: 이 값이 `dist.ts` 에 선언돼 있는데 ***`http-server.ts` 의 디스패처가
 *  세 자리에서 문자열로 베끼고 있었다*** — `#11096` 이 접은 것과 «같은 파일·같은 형태»다.
 *  ⇒ 자(`f12-sweep --bucket-b`)가 접은 뒤 이 값을 **희소성 1위**로 올려 줬다. */
export const IPA_PATH_PREFIX = '/v1/dist/';

/** `POST /v1/idle-nudge/preview` — 유휴 넛지 미리보기. */
export const IDLE_NUDGE_PATH = '/v1/idle-nudge/preview';

/** `POST /v1/morning-digest/showroom` — 아침 쇼룸. */
export const MORNING_SHOWROOM_PATH = '/v1/morning-digest/showroom';

/** `POST /v1/next-fluent/dispatch` — 칩 1-클릭 액션 실행. */
export const NEXT_FLUENT_DISPATCH_PATH = '/v1/next-fluent/dispatch';

/** `GET /v1/els/agents` — DESKTOP-AGENTS-ROUTE: the desktop Agents list (agentsListView over the federated els ls). */
export const ELS_POPUP_TERMINAL_PATH = '/v1/els/popup-terminals';

export const DESKTOP_ELAN_CARDS_PATH = '/v1/desktop/elan-cards';
export const ELS_AGENTS_PATH = '/v1/els/agents';

/** `POST /v1/els/agents/stop` — {pane|seat, mode}: one stop through the ElsControl door (control-audit.jsonl). Operator only. */
export const ELS_AGENTS_STOP_PATH = '/v1/els/agents/stop';

/** `POST /v1/els/agents/answer` — {pane, approvalId, decision}: one answer to that pane's approval card (single answer door). Operator only. */
export const ELS_AGENTS_ANSWER_PATH = '/v1/els/agents/answer';

/** `GET/POST /v1/space/goals` — MARKET-CORE-GOAL-TAB: Member Space Goal tab runs, evidence cards, and approvals. */
export const SPACE_GOALS_PATH = '/v1/space/goals';

export const COMPANY_SPACE_JOIN_PATH = '/v1/space/company-code';
export const MEMBER_ORG_CODE_PATH = '/v1/members/org-code';

export const MISSION_WORKBENCH_PATH = '/v1/els/mission-workbench';

export const DESKTOP_CAPSULE_DETAIL_PATH = '/v1/desktop/capsule-detail';

/** `/v1/saved…` — SAVED-THINGS: what the person kept on this computer (갈무리). Owner only. */
export const SAVED_PATH = '/v1/saved';

/** `/v1/actions` and `/v1/actions/run` — PHONE-ACTIONS-ONE-LIST: what a button may do, and one press. Owner only. */
export const ACTIONS_PATH = '/v1/actions';

/** One owner-only persistent quick text store for all surfaces. */
export const QUICK_TEXTS_PATH = '/v1/quick/texts';
/** `/v1/quick/copied` — persistent clipboard history from this computer. */
export const COPIED_THINGS_PATH = '/v1/quick/copied';

/** Owner-only desktop quick links. */
export const QUICK_LINKS_PATH = '/v1/quick/links';
/** `/v1/quick/find` — owner-only search across local programs and files. */
export const QUICK_FIND_PATH = '/v1/quick/find';
/** `/v1/quick/open` — owner-only local open or phone offer for a program or file. */
export const QUICK_OPEN_PATH = '/v1/quick/open';

/** `POST /v1/places/lookup` — MAP-PLACE-BOOK-BY-DISTRICT: local Korean shop lookup by district. Owner only. */
export const PLACES_LOOKUP_PATH = '/v1/places/lookup';

/** `/v1/event-rules` — EVENT-RULES: the owner's automation rules and what came in for them. Owner only. */
export const EVENT_RULES_PATH = '/v1/event-rules';
/** `POST /v1/event-rules/in` — one event of one rule. The path may end in the value of an address, so nothing may write it into a log. */
export const EVENT_IN_PATH = `${EVENT_RULES_PATH}/in`;

/** `/v1/writing-style` — ELANOUS-WRITES-THE-WAY-I-WRITE: local work/private writing style profiles. Owner only. */
export const WRITING_STYLE_PATH = '/v1/writing-style';

/** `/v1/sessions/store/missing` — CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK: count or restore omitted chat files. Owner only. */
export const SESSIONS_MISSING_PATH = '/v1/sessions/store/missing';

/** `POST /v1/strip/register` — bind a Live Activity token to its authenticated phone. */
export const STRIP_REGISTER_PATH = '/v1/strip/register';
