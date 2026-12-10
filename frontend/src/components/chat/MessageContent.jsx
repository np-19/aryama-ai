import { Markdown } from './Markdown';
import { ReplyToolsContext } from '../../lib/outsideImages';

const EMPTY_LIST = [];

// A ```math fence holds one display equation; KaTeX reads $$…$$.
const mathFences = (text) =>
  typeof text === 'string'
    ? text.replace(
        /^ {0,3}```math[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*$/gm,
        (_, tex) => `\n$$\n${tex.trim()}\n$$\n`
      )
    : text;

// A reply's text: Markdown, code blocks, math and images as one flow.
export const MessageContent = ({
  content = '',
  tools = EMPTY_LIST,
  shownImages = EMPTY_LIST,
  isStreaming = false,
  showCaret = false
}) => (
  <ReplyToolsContext.Provider value={tools}>
    <Markdown
      tools={tools}
      shownImages={shownImages}
      streaming={isStreaming}
      streamingTail={showCaret}
    >
      {mathFences(content)}
    </Markdown>
  </ReplyToolsContext.Provider>
);
