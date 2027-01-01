import { ChatRenderer as Markdown } from './renderer/ChatRenderer';
import { ReplyToolsContext } from '../../lib/outsideImages';
import type { ToolBlockItem } from '../../lib/toolBlocks';

const EMPTY_LIST: never[] = [];

// A ```math fence holds one display equation; KaTeX reads $$…$$.
const mathFences = (text: string): string =>
  typeof text === 'string'
    ? text.replace(
        /^ {0,3}```math[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*$/gm,
        (_, tex: string) => `\n$$\n${tex.trim()}\n$$\n`
      )
    : text;

export interface MessageContentProps {
  content?: string;
  tools?: ToolBlockItem[];
  shownImages?: string[];
  isStreaming?: boolean;
  showCaret?: boolean;
}

// A reply's reading area: Markdown, code blocks, math and images as one flow.
export const MessageContent = ({
  content = '',
  tools = EMPTY_LIST,
  shownImages = EMPTY_LIST,
  isStreaming = false,
  showCaret = false
}: MessageContentProps) => (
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
