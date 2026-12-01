export const APP_NAME = 'Aryama';
export const APP_TAGLINE = 'Agent workspace';

export const TOOL_META = {
  calculator: { label: 'Calculator', short: 'CALC' },
  clock: { label: 'Clock & Time', short: 'TIME' },
  search_web: { label: 'Web search', short: 'WEB' },
  fetch_web_page: { label: 'Article reader', short: 'READ' },
  execute_python_code: { label: 'Python sandbox', short: 'CODE' },
  search_knowledge_base: { label: 'Knowledge base', short: 'RAG' },
  remember_fact: { label: 'Remember fact', short: 'MEM' },
  forget_fact: { label: 'Forget fact', short: 'MEM' },
  search_past_conversations: { label: 'Past conversations', short: 'HIST' },
  compact_context: { label: 'Compacted conversation', running: 'Compacting conversation', short: 'CTX' }
};

// `running` gives the label while the call is in progress, when it reads differently.
export const toolLabel = (name, status) =>
  (status === 'running' && TOOL_META[name]?.running) || TOOL_META[name]?.label || name || 'Tool';
/** Status line while a tool runs, e.g. "Web search running" or "Compacting conversation". */
export const toolRunningText = (name) =>
  TOOL_META[name]?.running || `${toolLabel(name)} running`;
export const toolShort = (name) => TOOL_META[name]?.short || 'TOOL';

export const UTILITY_TOOLS = new Set(['clock', 'calculator']);
export const isUtilityTool = (name) => UTILITY_TOOLS.has(name);

export const PROMPT_STARTERS = [
  {
    title: 'Convert 120 km/h to mph',
    detail: 'Exact math and unit conversion',
    prompt: 'Convert 120 km/h to mph and show the exact steps.'
  },
  {
    title: 'Run a Python analysis',
    detail: 'Sandboxed code with a plot',
    prompt: 'Write and run Python that plots a sine wave, then explain the result.'
  },
  {
    title: 'Search the web',
    detail: 'Current results, with sources',
    prompt: 'What are the most important tech news stories this week? Cite your sources.'
  },
  {
    title: 'Remember a preference',
    detail: 'Saved to memory for future chats',
    prompt: 'Remember that I prefer concise answers with code examples.'
  }
];

export const MEMORY_CATEGORIES = ['preference', 'background', 'constraint', 'general'];

export const DOC_ACCEPT = '.pdf,.docx,.csv,.txt,.md,.json,.py,.ts,.js,.html,.css,.zip';
export const IMAGE_ACCEPT = 'image/*';
export const ALL_UPLOAD_ACCEPT = `${IMAGE_ACCEPT},${DOC_ACCEPT}`;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 10;

export const CAPABILITIES = ['CALC', 'CODE', 'WEB', 'DOCS', 'MEMORY', 'VISION'];
