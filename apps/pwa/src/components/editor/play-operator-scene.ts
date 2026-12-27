import { fakePlayDoor, FAKE_GRAPH_ID } from './weave-play-fake';
import { FAKE_GRAPH_DETAIL, FAKE_GRAPH_YAML, mountEditor } from './weave-play-editor-harness';
import { text } from './weave-play-test-harness';
import { act } from 'react-test-renderer';

export async function exercisePlayOperator() {
  const door = fakePlayDoor(1);
  let answer = false;
  let resolveRead!: (v: boolean) => void;
  const pending = new Promise<boolean>(resolve => { resolveRead = resolve; });
  let first = true;
  const saves: unknown[] = [];
  const editor = await mountEditor(door, { graphId: FAKE_GRAPH_ID, yaml: FAKE_GRAPH_YAML, detail: FAKE_GRAPH_DETAIL, onSave: body => saves.push(body) }, async () => {
    if (first) { first = false; return pending; }
    return answer;
  });
  try {
    const unknown = editor.all('weave.play.run').length;
    resolveRead(false);
    await editor.settle(20);
    const customer = { play: editor.all('weave.play.run').length, panel: editor.all('weave.play.panel').length, ab: editor.all('weave.play.ab.run').length,
      graph: editor.root.findAllByProps({ 'aria-label': '그래프 id' })[0]?.props.value };
    await editor.pressPlayKeys();
    const customerKeyRequests = door.requests.length;
    const node = editor.root.findAll(n => typeof n.type === 'string' && n.props['data-testid'] === 'canvas-node-draft')[0]!;
    await act(async () => { node.props.onKeyDown({ key: 'Enter', preventDefault() {}, shiftKey: false, metaKey: false, ctrlKey: false }); });
    await editor.settle();
    const rename = editor.root.findAllByProps({ 'aria-label': '노드 id' })[0]!;
    await editor.change(rename, 'draft-edited');
    await act(async () => { rename.props.onBlur(); });
    await editor.settle();
    const canvas = editor.root.findAllByProps({ 'aria-label': '그래프 만들기' })[0]!;
    const saveButton = canvas.findAll(n => n.type === 'button' && text(n) === '저장')[0]!;
    await editor.click(saveButton);
    await editor.settle(20);
    answer = true;
    await editor.refreshOperator();
    const operator = { play: editor.all('weave.play.run').length, ab: editor.all('weave.play.ab.run').length };
    await editor.pressPlayKeys();
    const operatorKeyRequests = door.requests.length;
    await editor.click(editor.el('weave.play.run'));
    const operatorPanel = editor.all('weave.play.panel').length;
    await editor.click(editor.el('weave.play.ab.run'));
    const abRequests = door.requests.length;
    answer = false;
    await editor.refreshOperator();
    const afterDemotion = { play: editor.all('weave.play.run').length, panel: editor.all('weave.play.panel').length, ab: editor.all('weave.play.ab.run').length };
    return { unknown, customer, customerKeyRequests, saves: saves.length, savedYaml: JSON.stringify(saves).includes('draft-edited'), operator,
      operatorKeyRequests, operatorPanel, abRequests, afterDemotion };
  } finally { await editor.unmount(); }
}
