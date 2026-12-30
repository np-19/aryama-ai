import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { highlight, highlightLines, languageOf, type TokenKind } from './highlight';
import { CodeBlock } from '../components/chat/renderer/CodeBlock';
import { ChatRenderer as Markdown } from '../components/chat/renderer/ChatRenderer';
import { CopyTextBlock } from '../components/inspector/TurnTimeline';

const kindOf = (code: string, lang: string, text: string): TokenKind | null | undefined =>
  highlight(code, lang).find((p) => p.text.trim() === text)?.kind;

describe('highlight', () => {
  it('tells the kinds of token apart', () => {
    const py = '# note\ndef add(a):\n    return "x" + str(12)';
    expect(['# note', 'def', 'add', '"x"', '12'].map((t) => kindOf(py, 'python', t))).toEqual([
      'comment',
      'keyword',
      'function',
      'string',
      'number'
    ]);
    expect(kindOf('{"name": "a"}', 'json', '"name"')).toBe('function');
    expect(kindOf('<b class="x">hi</b>', 'html', 'hi')).toBe(null);
  });

  it('knows the names models write', () => {
    for (const name of [
      'sh',
      'SHELL',
      'console',
      'yml',
      'c++',
      'c#',
      'html',
      'Dockerfile',
      'golang',
      'rs',
      'ts',
      'py',
      'postgresql',
      'vue',
      'jsonc',
      'toml'
    ]) {
      expect(languageOf(name), name).toBeTruthy();
    }
    for (const name of ['', undefined, 'extend', 'constructor', 'nonsense']) {
      expect(languageOf(name)).toBe(null);
    }
  });

  it('never changes the code', () => {
    const code = 'const a = `x ${b + `${c}`} y`;\n\n/* two\nlines */\n<div>{a}</div>\n';
    for (const lang of ['jsx', 'tsx', 'markdown', 'php', 'bash', 'yaml', 'nonsense']) {
      expect(highlight(code, lang).map((p) => p.text).join(''), lang).toBe(code);
      expect(
        highlightLines(code.split('\n'), lang)
          .map((l) => l.map((p) => p.text).join(''))
          .join('\n'),
        lang
      ).toBe(code);
    }
  });
});

describe('where code shows', () => {
  const colours = async (ui: ReactElement): Promise<HTMLElement> => {
    const { container } = render(ui);
    await waitFor(() => expect(container.querySelector('.syn-keyword, .syn-string')).not.toBeNull());
    return container;
  };

  it('colours code blocks, markdown fences and the inspector', async () => {
    const block = await colours(<CodeBlock language="python">{'def f():\n    return 1'}</CodeBlock>);
    expect(block.querySelector('pre')?.textContent).toBe('def f():\n    return 1');
    await colours(<Markdown>{'```c++\nclass A {};\n```'}</Markdown>);
    await colours(<CopyTextBlock label="Input" value={{ q: 'cats' }} isJson />);
  });

  it('leaves unknown languages and plain text as they are', () => {
    const { container } = render(<CodeBlock>{'just <b>text</b>'}</CodeBlock>);
    expect(container.querySelector('pre')?.textContent).toBe('just <b>text</b>');
    expect(container.querySelector('pre b')).toBeNull();
  });
});
