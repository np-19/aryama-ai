import { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Play, RotateCw } from 'lucide-react';
import { BlockFrame, SourcePanel } from '../BlockFrame';
import { useBlockExpanded } from '../blockContext';
import { buildAppDocument, currentTheme, newToken } from '../appSandbox';
import { useThemeKey } from '../theme';

// ```app — a small page the model wrote (calculator, simulation, game,
// interactive explainer), run in a sandboxed iframe (render/appSandbox.js) as
// soon as the fence is closed. It gets the app's colours and fonts, follows
// theme changes without reloading, grows to fit its content (up to a cap) and
// may send one reply through `aryama.reply(text)`: only in the latest reply,
// like buttons in a ui block. RELOAD runs it again; CODE shows what it runs.

const MIN_H = 80;
const MAX_H = 640;

function AppFrame({ code, title, interaction, onError }) {
  const ref = useRef(null);
  const expanded = useBlockExpanded();
  const [token] = useState(newToken);
  // Theme at first run; later changes are sent as messages (no reload).
  const [initial] = useState(currentTheme);
  const themeKey = useThemeKey();
  const [height, setHeight] = useState(160);
  const doc = useMemo(
    () => buildAppDocument(code, { token, vars: initial.vars, dark: initial.dark }),
    [code, token, initial]
  );
  const replyRef = useRef(interaction);
  useEffect(() => {
    replyRef.current = interaction;
  });

  const post = (msg) => ref.current?.contentWindow?.postMessage({ ...msg, __aryama: token }, '*');
  // On 'ready' and again on load: 'ready' can arrive before this component listens.
  const syncReady = () => {
    const cur = replyRef.current || {};
    post({ type: 'interaction', canReply: Boolean(cur.enabled), mode: cur.mode || 'locked' });
  };

  useEffect(() => {
    const onMessage = (e) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data;
      if (!d || d.__aryama !== token) return;
      if (d.type === 'height' && Number.isFinite(d.h)) setHeight(d.h);
      else if (d.type === 'error') onError?.(String(d.message || 'Script error').slice(0, 200));
      else if (d.type === 'reply') {
        const { enabled, onReply } = replyRef.current || {};
        const text = String(d.text || '').trim();
        if (enabled && text) onReply?.(text);
      } else if (d.type === 'ready') {
        syncReady();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // syncReady only reads refs and token
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, onError]);

  useEffect(() => {
    const { vars, dark } = currentTheme();
    ref.current?.contentWindow?.postMessage({ type: 'theme', vars, dark, __aryama: token }, '*');
  }, [themeKey, token]);

  useEffect(() => {
    ref.current?.contentWindow?.postMessage(
      {
        type: 'interaction',
        canReply: Boolean(interaction?.enabled),
        mode: interaction?.mode || 'locked',
        __aryama: token
      },
      '*'
    );
  }, [interaction?.enabled, interaction?.mode, token]);

  const maxH = expanded
    ? Math.max(MAX_H, Math.min(1100, Math.round((typeof window !== 'undefined' ? window.innerHeight : 900) * 0.78)))
    : MAX_H;

  return (
    <iframe
      ref={ref}
      title={title || 'App'}
      data-testid="app-frame"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      onLoad={syncReady}
      className="block w-full border-0 bg-(--surface)"
      style={{ height: Math.max(MIN_H, Math.min(height, maxH)) }}
    />
  );
}

export const AppBlock = ({ model, source, streaming, interaction }) => {
  const code = model.code || '';
  const { mode = 'locked', reply = null, onReply } = interaction || {};
  const answered = reply !== null;
  const enabled = !answered && mode === 'open' && !streaming;
  const [run, setRun] = useState(0);
  const [showCode, setShowCode] = useState(false);
  const [error, setError] = useState(null);

  const canSendReply = /\baryama\.reply\b/.test(code);
  const status = answered
    ? 'answered'
    : mode === 'expired' && canSendReply
      ? 'expired'
      : 'sandboxed';
  const frameInteraction = { enabled, mode: answered ? 'answered' : mode, onReply };

  return (
    <BlockFrame
      kind="app"
      title={model.title}
      status={status}
      source={source}
      origin="model"
      streaming={streaming}
      empty={streaming}
      emptyText="Runs when the code is complete…"
      expandable={!streaming && !showCode}
      preserveOnExpand
      actions={[
        {
          id: 'reload',
          label: 'Reload',
          icon: <RotateCw />,
          onClick: () => {
            setError(null);
            setShowCode(false);
            setRun((n) => n + 1);
          },
        },
        {
          id: 'code',
          label: showCode ? 'App' : 'Code',
          icon: showCode ? <Play /> : <Code2 />,
          onClick: () => setShowCode((v) => !v),
          pressed: showCode,
        },
      ]}
    >
      {streaming ? null : showCode ? (
        <SourcePanel source={code} origin="model" note="Runs in a sandbox: no access to the app or your data" />
      ) : (
        <>
          <AppFrame
            key={run}
            code={code}
            title={model.title}
            interaction={frameInteraction}
            onError={setError}
          />
          {error ? (
            <p role="status" className="m-0 mt-1.5 text-xs break-words text-warning">
              Script error: {error}
            </p>
          ) : null}
        </>
      )}
    </BlockFrame>
  );
};
