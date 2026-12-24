// CANVAS-WF-TO-V2 (Weave name · 대표 12-11 22:5x «Weave / 위브») — the one place the workflow product's user-facing name lives.
// Screens never spell «Workflow(s)» or «워크플로» as the product name: they ask for `workflow.brand` (or a phrase that
// interpolates `{brand}`). Internal identifiers (graph · workflow modules · /workflows route · API paths · file names) keep
// their names. «Automations / 자동 실행» (scheduled runs) is a different user term and is not touched here.
// Pure table, no import: the PWA (static export), the desktop shell and the tests share it.

export type WorkflowBrandLocale = 'en' | 'ko';
export type WorkflowBrandKey = keyof typeof STRINGS.en;

const STRINGS = {
  en: {
    'workflow.brand': 'Weave',
    'workflow.list': '{brand} list',
    'workflow.publish': 'Publish {brand}',
    'workflow.unconfigured': 'No daemon connection is set. Enter the Base URL in Settings to see your {brand} list.',
    'workflow.nameField': '{brand} name (kebab-case)',
    'workflow.chatCard.title': '{brand} draft',
    'workflow.chatCard.nodes': '{count} nodes',
    'workflow.chatCard.open': 'Open in {brand}',
    'workflow.chatCard.fix': 'Fix it',
    'workflow.chatCard.failed': 'This draft did not pass its checks',
    'workflow.chatCard.applyHint': 'Nothing runs until you apply it in the {brand} canvas.',
    'workflow.chatCard.live': 'Live run: {cost} USD · accounts: {accounts}',
    'workflow.scheduleCard.stopHint': 'After Set you can stop it any time: press Stop on this card.',
    'workflow.scheduleCard.awayHint': 'While you are away it only reads, searches and answers here. It does not change files, send or pay.',
    'workflow.chatCard.loaded': 'Draft from chat · not applied yet',
    'workflow.new': 'New {brand}',
    'workflow.v2Group': '{brand} · graph.yaml v2',
    'workflow.save.step': 'This step cannot be saved from this app: {step}',
    'workflow.save.look': 'Something in this step does not fit: {step}',
    'workflow.save.part': 'This part cannot be saved from this app: {part}',
    'workflow.save.failed': 'Not saved. {reason}',
    'workflow.save.noAnswer': 'Elanous did not accept it. Try again in a moment.',
    'workflow.save.changed': 'It was changed somewhere else since you opened it. Open it again from the list.',
    'workflow.undo.failed': 'Not undone. {reason}',
    'workflow.undo.gone': 'That version is no longer kept. Open the history again.',
    'workflow.undo.noAnswer': 'Elanous did not accept it. Try again in a moment.',
  },
  ko: {
    'workflow.brand': '위브',
    'workflow.list': '{brand} 목록',
    'workflow.publish': '{brand} 게시',
    'workflow.unconfigured': 'Daemon 연결이 설정되지 않았습니다. Settings 에서 Base URL 을 입력하면 {brand} 목록이 표시됩니다.',
    'workflow.nameField': '{brand} 이름 (kebab-case)',
    'workflow.chatCard.title': '{brand} 초안',
    'workflow.chatCard.nodes': '노드 {count}개',
    'workflow.chatCard.open': '{brand}에서 열기',
    'workflow.chatCard.fix': '고쳐 줘',
    'workflow.chatCard.failed': '이 초안은 검증을 통과하지 못했습니다',
    'workflow.chatCard.applyHint': '{brand} 캔버스에서 적용하기 전에는 아무것도 실행되지 않습니다.',
    'workflow.chatCard.live': '라이브 실행 예상 {cost}달러 · 계정: {accounts}',
    'workflow.scheduleCard.stopHint': '예약한 뒤에는 언제든 끌 수 있습니다. 이 카드에서 멈추기를 누르세요.',
    'workflow.scheduleCard.awayHint': '자리에 안 계실 때는 읽고 찾아서 이 대화에 답하는 일만 합니다. 파일을 바꾸거나 보내거나 결제하지 않습니다.',
    'workflow.chatCard.loaded': '채팅에서 온 초안 · 아직 적용 안 됨',
    'workflow.new': '새 {brand}',
    'workflow.v2Group': '{brand} · graph.yaml v2',
    'workflow.save.step': '이 단계는 이 앱에서 저장할 수 없습니다: {step}',
    'workflow.save.look': '이 단계에 맞지 않는 곳이 있습니다: {step}',
    'workflow.save.part': '이 부분은 이 앱에서 저장할 수 없습니다: {part}',
    'workflow.save.failed': '저장하지 못했습니다. {reason}',
    'workflow.save.noAnswer': '엘라누스가 받지 않았습니다. 잠시 뒤 다시 해 보세요.',
    'workflow.save.changed': '여는 동안 다른 곳에서 바뀌었습니다. 목록에서 다시 열어 주세요.',
    'workflow.undo.failed': '되돌리지 못했습니다. {reason}',
    'workflow.undo.gone': '그 판이 남아 있지 않습니다. 이력을 다시 열어 주세요.',
    'workflow.undo.noAnswer': '엘라누스가 받지 않았습니다. 잠시 뒤 다시 해 보세요.',
  },
} as const;

/** The PWA renders with `<html lang="ko">`; screens without a locale of their own use this. */
export const WORKFLOW_BRAND_DEFAULT_LOCALE: WorkflowBrandLocale = 'ko';

/** Any other locale tag (ja · fr · ko-KR …) — exact ko/en, a `ko-`/`en-` region tag, else the English value. */
export function workflowBrandLocale(tag: string | null | undefined): WorkflowBrandLocale {
  const base = (tag ?? '').trim().toLowerCase().split(/[-_]/u)[0];
  return base === 'ko' ? 'ko' : 'en';
}

/** One user-facing string. `{brand}` is filled with `workflow.brand` of the same locale; other `{name}`s from `vars`. */
export function workflowText(
  key: WorkflowBrandKey,
  locale: string = WORKFLOW_BRAND_DEFAULT_LOCALE,
  vars: Readonly<Record<string, string | number>> = {},
): string {
  const table = STRINGS[workflowBrandLocale(locale)];
  const brand = table['workflow.brand'];
  return table[key].replace(/\{([a-zA-Z_]\w*)\}/gu, (match, name: string) =>
    name === 'brand' ? brand : Object.hasOwn(vars, name) ? String(vars[name]) : match);
}

/** The product name alone («Weave» / «위브»). */
export function workflowBrand(locale: string = WORKFLOW_BRAND_DEFAULT_LOCALE): string {
  return workflowText('workflow.brand', locale);
}

/** Every key in every locale — for tests and the desktop shell's own tables. */
export const WORKFLOW_BRAND_STRINGS: Readonly<Record<WorkflowBrandLocale, Readonly<Record<WorkflowBrandKey, string>>>> = STRINGS;
