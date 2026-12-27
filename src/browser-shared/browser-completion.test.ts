import { describe, expect, test } from 'bun:test';
import { decideBrowserCompletion, emptyBrowserCompletionState, reduceBrowserCompletion, settleBrowserCompletionText } from './browser-completion.js';

const submit = (method: string, approved = true) => ({ name: 'desktop_browser_click', result: { submitted: true, approved, formMethod: method } });
const read = (text: string) => ({ name: 'desktop_browser_snapshot', result: { snapshot: text } });
const browserRead = (text: string) => ({ name: 'desktop_browser_read', result: { text } });

describe('browser completion evidence', () => {
  test('a GET search form leaves the model answer alone', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Search results'));
    state = reduceBrowserCompletion(state, submit('GET'));
    state = reduceBrowserCompletion(state, read('Search results\nDone'));
    expect(decideBrowserCompletion(state)).toEqual({ kind: 'ignore' });
  });

  test('an approved changing form adds the new result line', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Settings form'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, browserRead('Settings form\nSettings saved'));
    expect(decideBrowserCompletion(state)).toEqual({ kind: 'confirmed', line: 'The page confirms: “Settings saved”' });
  });

  test('an approved changing form with no result is reported as unseen', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Settings form'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('Settings form'));
    expect(decideBrowserCompletion(state)).toEqual({ kind: 'unconfirmed', line: 'The form was sent, but the result was not seen.' });
  });

  test('a browser steps bundle can contain the submit and the readback', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), { name: 'desktop_browser_snapshot', result: { snapshot: 'Form' } });
    state = reduceBrowserCompletion(state, { name: 'desktop_browser_steps', result: [
      { action: 'click', result: { submitted: true, approved: true, formMethod: 'POST' } },
      { action: 'read', result: { text: 'Form\nSaved' } },
    ] });
    expect(decideBrowserCompletion(state)).toEqual({ kind: 'confirmed', line: 'The page confirms: “Saved”' });
  });

  test('Korean output uses the browser word table and ignores a pre-existing done line', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('완료\n설정 양식'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('완료\n설정 양식'));
    expect(decideBrowserCompletion(state, 'ko')).toEqual({ kind: 'unconfirmed', line: '양식은 전송했지만 결과를 확인하지 못했습니다.' });
  });

  test('a page that already said done is not new confirmation evidence', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Done\nSettings form'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('Done\nSettings form'));
    expect(decideBrowserCompletion(state)).toEqual({ kind: 'unconfirmed', line: 'The form was sent, but the result was not seen.' });
  });

  test('negative English result text is not confirmation', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Settings form'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('Settings form\nCould not save settings'));
    expect(decideBrowserCompletion(state)).toEqual({ kind: 'unconfirmed', line: 'The form was sent, but the result was not seen.' });
  });

  test('negative Korean result text is not confirmation', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('설정 양식'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('설정 양식\n저장하지 못했습니다'));
    expect(decideBrowserCompletion(state, 'ko')).toEqual({ kind: 'unconfirmed', line: '양식은 전송했지만 결과를 확인하지 못했습니다.' });
  });

  test('a failure, a question or a button never counts as the result', () => {
    for (const line of ['Unable to save; no changes saved', 'Your changes were not successfully saved', 'Save failed: nothing updated', "Settings couldn't be updated", 'Unsaved', 'Incomplete form',
      'Are you done?', 'button "Done" [ref=e4]', 'link "Completed orders"', 'button "저장"', '저장 안 됨', '저장 실패', '변경할 수 없습니다', '저장하시겠습니까?', '저장']) {
      let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Settings form'));
      state = reduceBrowserCompletion(state, submit('POST'));
      state = reduceBrowserCompletion(state, read(`Settings form\n${line}`));
      expect([line, decideBrowserCompletion(state).kind]).toEqual([line, 'unconfirmed']);
    }
    for (const line of ['Settings updated successfully', 'text "Order confirmed"', 'All done!', '저장 완료', '신청이 접수됐습니다']) {
      let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Settings form'));
      state = reduceBrowserCompletion(state, submit('POST'));
      state = reduceBrowserCompletion(state, read(`Settings form\n${line}`));
      expect([line, decideBrowserCompletion(state).kind]).toEqual([line, 'confirmed']);
    }
  });

  test('Korean result text is quoted from the new page line', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('설정 양식'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('설정 양식\n설정이 저장되었습니다'));
    expect(decideBrowserCompletion(state, 'ko')).toEqual({ kind: 'confirmed', line: '페이지 확인: “설정이 저장되었습니다”' });
  });

  test('a bare done claim without a page result is replaced by the unconfirmed notice', () => {
    let state = reduceBrowserCompletion(emptyBrowserCompletionState(), read('Settings form'));
    state = reduceBrowserCompletion(state, submit('POST'));
    state = reduceBrowserCompletion(state, read('Settings form'));
    expect(settleBrowserCompletionText(state, 'Done')).toBe('The form was sent, but the result was not seen.');
    expect(settleBrowserCompletionText(state, '완료', 'ko')).toBe('양식은 전송했지만 결과를 확인하지 못했습니다.');
    expect(settleBrowserCompletionText(state, 'I sent the request.')).toBe('I sent the request.\nThe form was sent, but the result was not seen.');
  });
});
