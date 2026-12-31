import { expect, it } from 'vitest';
import { runWidget } from './WidgetRuntime';

it('supports browser object and array constructors in the test runtime', async () => {
  const { tree } = await runWidget(`
    function render(state, ui) {
      return ui.row({gap: 7, children: [ui.grid([ui.title({text: 'Revenue'}), ui.text({content:'Q1'})])]});
    }
  `);
  expect(tree).toMatchObject({
    type: 'row', gap: 7,
    children: [{ type: 'grid', cols: 2, children: [{ text: 'Revenue' }, { text: 'Q1' }] }]
  });
});
