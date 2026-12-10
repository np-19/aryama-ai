// Temporary chat lives in the URL, as in ChatGPT: `?temporary-chat=true`.
// AppShell mirrors it into the chat store, so a link, a reload, Back/Forward and
// opening a normal chat from the sidebar all set the mode correctly.
export const TEMPORARY_PARAM = 'temporary-chat';

export const isTemporarySearch = (search) =>
  new URLSearchParams(search).get(TEMPORARY_PARAM) === 'true';

/** `path` with the temporary flag set or removed. */
export const withTemporary = (path, on) => (on ? `${path}?${TEMPORARY_PARAM}=true` : path);
