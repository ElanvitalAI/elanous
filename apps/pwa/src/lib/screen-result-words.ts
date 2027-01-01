// Display-only translations for the English output-card protocol. Keep names and unknown diagnostics intact.
import { DRAW_IN_APP_KO } from './words/draw-in-app';

const WORDS: Readonly<Record<string, string>> = {
  'View process': '과정 보기', 'Save as recipe': '레시피로 저장', 'Open in Weave': 'Weave에서 열기', 'Make video': '동영상 만들기',
  'Undo': '실행 취소', 'Correction': '수정', 'Correct': '수정', 'Layers: unavailable': '계층: 확인 불가',
  'dry-run': '미리 보기', 'supervised-hand': '감독하에 조작', 'new-file': '새 파일', 'voice-gate': '음성 명령',
  'Stopped — you pressed Esc twice.': '중단됨 — Esc를 두 번 눌렀습니다.',
  'You stopped this run before it finished.': '작업이 끝나기 전에 중단했습니다.',
  'Ask again when you want it to continue.': '계속하려면 다시 요청하세요.',
  'The screen stopped changing while the same action repeated.': '같은 동작이 반복되는 동안 화면이 변하지 않았습니다.',
  'Choose a different approach for this task.': '이 작업에 다른 방법을 선택하세요.',
  'The screen task exceeded its time limit.': '화면 작업이 제한 시간을 초과했습니다.',
  'Ask for a smaller part of this task.': '작업을 더 작은 부분으로 나누어 요청하세요.',
  'The next action would leave the requested app.': '다음 동작이 요청한 앱을 벗어납니다.',
  'Name the app this task should use.': '이 작업에 사용할 앱을 알려주세요.',
  'An irreversible action needs your confirmation.': '되돌릴 수 없는 동작은 확인이 필요합니다.',
  'Review the pending action in View process.': '과정 보기에서 대기 중인 동작을 확인하세요.',
  'The next screen action could not be verified.': '다음 화면 동작을 확인할 수 없었습니다.',
  'Describe the intended next step in plain language.': '원하는 다음 단계를 쉽게 설명해 주세요.',
  'This task previously stopped on the same app.': '이 작업이 같은 앱에서 이전에 중단되었습니다.',
  'The screen gateway credential is missing.': '화면 게이트웨이 자격 증명이 없습니다.',
  'Register the gateway credential with eln secret.': 'eln secret으로 게이트웨이 자격 증명을 등록하세요.',
  'The local screen gateway is unavailable.': '이 기기의 화면 게이트웨이를 사용할 수 없습니다.',
  'Start the screen gateway on this device.': '이 기기에서 화면 게이트웨이를 시작하세요.',
  'Screen execution is not available yet.': '화면 실행을 아직 사용할 수 없습니다.',
  'Review the preview before requesting screen execution.': '화면 실행을 요청하기 전에 미리 보기를 확인하세요.',
  'The task or target app was not understood.': '작업 또는 대상 앱을 이해하지 못했습니다.',
  'Name the task and target app in one instruction.': '작업과 대상 앱을 한 번에 알려주세요.',
  'The screen runner is unavailable.': '화면 실행기를 사용할 수 없습니다.',
  'Start the screen runner and try again.': '화면 실행기를 시작하고 다시 시도하세요.',
  'The run stopped before finishing.': '작업이 끝나기 전에 중단되었습니다.',
  'Open View process to review the stopped step before retrying.': '다시 시도하기 전에 과정 보기에서 중단된 단계를 확인하세요.',
  'The screen task could not finish.': '화면 작업을 마치지 못했습니다.',
  'Open View process to review the blocked step before retrying.': '다시 시도하기 전에 과정 보기에서 막힌 단계를 확인하세요.',
  'The background run changed your focused window.': '백그라운드 작업이 현재 선택한 창을 변경했습니다.',
  'Return to your original window and report this run.': '원래 창으로 돌아가 이 작업을 보고해 주세요.',
  'Try the instruction again.': '명령을 다시 시도하세요.',
  'Check the window before asking again.': '다시 요청하기 전에 창을 확인하세요.',
  'Check the target window and try again.': '대상 창을 확인하고 다시 시도하세요.',
  'Check the last cells in the sheet before you ask again.': '다시 요청하기 전에 시트의 마지막 셀을 확인하세요.',
  'Check the last cells in the sheet before you try again.': '다시 시도하기 전에 시트의 마지막 셀을 확인하세요.',
  'Open the app without administrator privileges, then ask again.': '관리자 권한 없이 앱을 열고 다시 요청하세요.',
  'Finish the Windows security prompt yourself, then ask again.': 'Windows 보안 확인을 직접 마친 뒤 다시 요청하세요.',
  'Leave the password field and choose a non-password field, then ask again.': '암호 입력란을 벗어나 다른 입력란을 선택하고 다시 요청하세요.',
  'The window changed. Check it before asking again.': '창이 변경되었습니다. 다시 요청하기 전에 확인하세요.',
  'Check what was typed in the window before asking again.': '다시 요청하기 전에 창에 입력된 내용을 확인하세요.',
  'Nothing was typed. Ask again to approve this window.': '입력된 내용이 없습니다. 이 창을 승인하려면 다시 요청하세요.',
  'Do not use that file. Delete it, then ask again.': '그 파일을 사용하지 마세요. 삭제한 뒤 다시 요청하세요.',
  'Open the file and check it before you use it.': '파일을 열어 확인한 뒤 사용하세요.',
  'Nothing was changed. Ask again with another file name.': '변경된 내용이 없습니다. 다른 파일 이름으로 다시 요청하세요.',
  'failed': '실패', 'done': '완료', 'none': '없음', 'stopped': '중단됨',
  'Voice instruction': '음성 명령',
  'admin-window-needs-broker': '관리자 권한 창은 직접 조작할 수 없습니다',
  'needs-human:secure-desktop': 'Windows 보안 화면에 직접 확인이 필요합니다',
  'secure_field': '보안 입력란', 'password_field': '암호 입력란',
  'window_changed': '창이 변경됨', 'target_not_in_front': '대상 창이 앞에 없음',
  'needs-human:text-unverified': '입력 내용을 확인하지 못함',
  'The target app or task is unclear.': '대상 앱이나 작업이 불분명합니다.',
  'Say “Elanous, App: task” with the app you want to use.': '사용할 앱을 넣어 “Elanous, 앱: 작업”이라고 말해 주세요.',
  'Stopped before the Mac hand started': 'Mac 작업이 시작되기 전에 중단되었습니다.',
  'Mac hand stopped without reaching the Mac': 'Mac에 닿기 전에 중단되었습니다.',
  'Mac step skipped because the Windows VM step did not finish': 'Windows 작업이 끝나지 않아 Mac 단계는 건너뛰었습니다.',
  'Stopped before the Windows VM hand started': 'Windows 작업이 시작되기 전에 중단되었습니다.',
  'The Windows hand did not provide a valid artifact reference': 'Windows 작업에서 결과 파일을 남기지 않았습니다.',
  'The Mac hand did not finish': 'Mac 작업이 끝나지 않았습니다.',
  'Stopped between Windows rollback and the Mac hand': 'Windows 정리 후 Mac 작업 전에 중단되었습니다.',
};

/** Translate protocol phrases, not arbitrary user-provided text. */
export function screenResultWords(text: string, korean: boolean): string {
  if (!korean) return text;
  if (Object.hasOwn(WORDS, text)) return WORDS[text]!;
  if (Object.hasOwn(DRAW_IN_APP_KO, text)) return DRAW_IN_APP_KO[text]!;
  let m: RegExpExecArray | null;
  if ((m = /^(api|dom|a11y|screen) (\d+|\?) · (api|dom|a11y|screen) (\d+|\?) · (api|dom|a11y|screen) (\d+|\?) · (api|dom|a11y|screen) (\d+|\?)$/u.exec(text))) {
    const labels: Readonly<Record<string, string>> = { api: 'API', dom: 'DOM', a11y: '접근성', screen: '화면' };
    return [1, 3, 5, 7].map(index => `${labels[m![index]!] ?? m![index]} ${m![index + 1]}`).join(' · ');
  }
  if ((m = /^Took part: (.+)$/u.exec(text))) return `참여: ${m[1]}`;
  if ((m = /^Planned (\d+) steps in (.+) \(preview; no screen input\)\.$/u.exec(text))) return `${m[2]}에서 ${m[1]}단계를 계획했습니다 (미리 보기; 화면 입력 없음).`;
  if ((m = /^Completed (\d+) steps in (.+) \(([^()]*)\)\.$/u.exec(text))) return `${m[2]}에서 ${m[1]}단계를 완료했습니다 (${screenResultWords(m[3]!, true)}).`;
  if ((m = /^(Needs your help|Failed) — (.+)$/u.exec(text))) return `${m[1] === 'Failed' ? '실패' : '도움이 필요합니다'} — ${screenResultWords(m[2]!, true)}`;
  if ((m = /^Filled (\d+) cells in (.+?)( and saved|\. Not saved)$/u.exec(text))) return `${m[2]}에서 셀 ${m[1]}개를 채웠습니다. ${m[3] === ' and saved' ? '저장했습니다.' : '저장하지 않았습니다.'}`;
  if ((m = /^Done in (.+) \((.*)\)$/u.exec(text))) return `${m[1]}에서 완료했습니다 (${m[2]!.split(' + ').map(v => ({ type: '입력', 'hotkey ctrl+s': '저장', done: '완료' } as Record<string, string>)[v] ?? v).join(' + ')}).`;
  if ((m = /^Made (.+) with (\d+) cells\. Excel was not opened$/u.exec(text))) return `${m[1]} 파일을 셀 ${m[2]}개로 만들었습니다. Excel은 열지 않았습니다.`;
  if ((m = /^(Type and save in|Type in|Save in|Make) (.+)$/u.exec(text))) return `${m[2]}${({ 'Type and save in': '에 입력하고 저장', 'Type in': '에 입력', 'Save in': '에 저장', Make: ' 만들기' } as Record<string, string>)[m[1]!]}`;
  if ((m = /^Imported (.+)$/u.exec(text))) return `${m[1]} 파일을 가져왔습니다`;
  if ((m = /^Could not finish in (.+?)\. (.+)$/u.exec(text))) return `${m[1]}에서 작업을 마치지 못했습니다. ${screenResultWords(m[2]!, true)}`;
  if ((m = /^Could not finish in (.+?): (.+)$/u.exec(text))) return `${m[1]}에서 작업을 마치지 못했습니다: ${screenResultWords(m[2]!, true)}`;
  if ((m = /^Stopped — completed: (.*); interrupted: (.*?)(\. Check the window before asking again\.)?$/u.exec(text))) return `중단됨 — 완료: ${m[1] === 'none' ? '없음' : m[1]}; 중단: ${m[2] === 'none' ? '없음' : m[2]}${m[3] ? '. 다시 요청하기 전에 창을 확인하세요.' : ''}`;
  if ((m = /^(\d+) of (\d+) cells typed$/u.exec(text))) return `셀 ${m[2]}개 중 ${m[1]}개를 입력했습니다`;
  if ((m = /^Could not check how many of (\d+) cells are in$/u.exec(text))) return `셀 ${m[1]}개 중 몇 개가 입력되었는지 확인하지 못했습니다`;
  if ((m = /^At least (\d+) of (\d+) cells are in$/u.exec(text))) return `셀 ${m[2]}개 중 최소 ${m[1]}개가 입력되었습니다`;
  if ((m = /^Stopped — (.+)\. Check the last one before you go on\.(?:\. Check the window before asking again\.)?$/u.exec(text))) return `중단됨 — ${screenResultWords(m[1]!, true)}. 계속하기 전에 마지막 셀을 확인하세요. 다시 요청하기 전에 창을 확인하세요.`;
  if ((m = /^(.+) was made by something else in the meantime\.$/u.exec(text))) return `그사이에 다른 작업이 ${m[1]} 파일을 만들었습니다.`;
  if ((m = /^(.+) was made but could not be checked\.$/u.exec(text))) return `${m[1]} 파일은 만들었지만 확인할 수 없었습니다.`;
  if ((m = /^(.+) was started but not finished\. It may be there, empty or only partly written\.$/u.exec(text))) return `${m[1]} 파일을 만들기 시작했지만 완료하지 못했습니다. 파일이 없거나 비어 있거나 일부만 기록되었을 수 있습니다.`;
  if ((m = /^(.+) could not be made\.$/u.exec(text))) return `${m[1]} 파일을 만들지 못했습니다.`;
  if ((m = /^(.+) may still be held down\.$/u.exec(text))) return `${m[1]} 키가 계속 눌려 있을 수 있습니다.`;
  if ((m = /^Press (.+) once and let go before you type anything\.$/u.exec(text))) return `입력하기 전에 ${m[1]} 키를 한 번 누르고 놓으세요.`;
  if ((m = /^The (.+) window is not the one you approved\.$/u.exec(text))) return `${m[1]} 창이 승인한 창과 다릅니다.`;
  if ((m = /^More than one (.+) window is open\.$/u.exec(text))) return `${m[1]} 창이 여러 개 열려 있습니다.`;
  if ((m = /^No (.+) window is open\.$/u.exec(text))) return `${m[1]} 창이 열려 있지 않습니다.`;
  if ((m = /^The (.+) window could not be read\.$/u.exec(text))) return `${m[1]} 창을 읽을 수 없습니다.`;
  if ((m = /^Close the extra (.+) windows so only one is open, then try again\.$/u.exec(text))) return `${m[1]} 창을 하나만 남기고 닫은 뒤 다시 시도하세요.`;
  if ((m = /^Open one (.+) window, then try again\.$/u.exec(text))) return `${m[1]} 창을 하나 열고 다시 시도하세요.`;
  if ((m = /^Check that (.+) is open and try again\.$/u.exec(text))) return `${m[1]}이 열려 있는지 확인하고 다시 시도하세요.`;
  return text;
}
