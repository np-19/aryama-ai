import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Expand } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import {
  dispatchSendPrompt,
  getThemeVizTokens,
  readWidgetState,
  type ThemeVizTokens,
  writeWidgetState
} from './bridge';

export interface GenUIArtifact {
  id: string;
  title?: string;
  tier?: 'html' | 'svg' | 'markdown' | string;
  version?: number;
  display?: 'inline' | 'drawer' | string;
  content: string;
}

export interface ArtifactSandboxProps {
  artifact: GenUIArtifact;
  inline?: boolean;
  onExpand?: () => void;
}

interface BuildSrcDocOptions {
  content: string;
  artifactId?: string;
  tokens: ThemeVizTokens;
  initialState: unknown;
  inline?: boolean;
}

interface ArtifactHostMessage {
  source?: string;
  id?: string;
  type?: 'sendPrompt' | 'setState' | 'error' | 'resize' | string;
  text?: string;
  state?: unknown;
  message?: string;
  height?: number;
}

function buildSrcDoc({ content, artifactId, tokens, initialState, inline = false }: BuildSrcDocOptions): string {
  const cssVars = Object.entries(tokens.vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');

  const safeInitialState = JSON.stringify(initialState ?? null).replace(/</g, '\\u003c');
  const safeId = JSON.stringify(artifactId || 'artifact');

  const hostHead = `
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';" />
<style id="aryama-theme-vars">
:root {
${cssVars}
  color-scheme: ${tokens.isDark ? 'dark' : 'light'};
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: ${inline ? 'transparent' : 'var(--bg)'};
  color: var(--ink);
  font-family: "Overpass", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  line-height: 1.5;
}
body { padding: ${inline ? '14px' : '16px'}; }
.card { background: var(--panel); border: 1px solid var(--viz-card-border, var(--line)); border-radius: 14px; padding: 16px; }
.grid { display: grid; gap: 12px; }
.row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.muted { color: var(--muted); }
.pill { display: inline-flex; align-items: center; padding: 2px 10px; border-radius: 999px; font-size: 12px; border: 1px solid var(--line); background: var(--panel); }
.btn { appearance: none; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 8px; padding: 7px 12px; font-size: 13px; font-weight: 500; cursor: pointer; font-family: inherit; }
.btn:hover { filter: brightness(1.06); }
.btn-primary { background: var(--accent-fill, var(--accent)); border-color: var(--accent-fill, var(--accent)); color: var(--accent-fill-ink, #fff); }
</style>
<script>
(function () {
  var ARTIFACT_ID = ${safeId};
  var _state = ${safeInitialState};
  window.aryama = {
    sendPrompt: function (text) {
      window.parent.postMessage({ source: 'aryama-artifact', id: ARTIFACT_ID, type: 'sendPrompt', text: String(text || '') }, '*');
    },
    getState: function () { return _state; },
    setState: function (next) {
      _state = next;
      window.parent.postMessage({ source: 'aryama-artifact', id: ARTIFACT_ID, type: 'setState', state: next }, '*');
    }
  };
  window.addEventListener('message', function (ev) {
    if (!ev.data || ev.data.source !== 'aryama-host') return;
    if (ev.data.type === 'theme' && ev.data.vars) {
      var root = document.documentElement;
      Object.keys(ev.data.vars).forEach(function (k) { root.style.setProperty(k, ev.data.vars[k]); });
      root.style.colorScheme = ev.data.isDark ? 'dark' : 'light';
    }
  });
  window.addEventListener('error', function (ev) {
    window.parent.postMessage({ source: 'aryama-artifact', id: ARTIFACT_ID, type: 'error', message: ev.message || 'Runtime error' }, '*');
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var msg = ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason || 'Unhandled promise rejection');
    window.parent.postMessage({ source: 'aryama-artifact', id: ARTIFACT_ID, type: 'error', message: msg }, '*');
  });
  ${
    inline
      ? `var reportHeight = function () {
    var h = Math.ceil(Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0));
    if (h > 0) window.parent.postMessage({ source: 'aryama-artifact', id: ARTIFACT_ID, type: 'resize', height: h }, '*');
  };
  window.addEventListener('load', reportHeight);
  if (typeof ResizeObserver !== 'undefined') {
    window.addEventListener('DOMContentLoaded', function () {
      if (document.body) new ResizeObserver(reportHeight).observe(document.body);
      reportHeight();
    });
  }`
      : ''
  }
})();
</script>`;

  const raw = String(content || '');
  if (/<head[\s>]/i.test(raw)) {
    return raw.replace(/<head([^>]*)>/i, `<head$1>${hostHead}`);
  }
  if (/<html[\s>]/i.test(raw)) {
    return raw.replace(/<html([^>]*)>/i, `<html$1><head>${hostHead}</head>`);
  }
  return `<!doctype html><html><head>${hostHead}</head><body>${raw}</body></html>`;
}

export default function ArtifactSandbox({ artifact, inline = false, onExpand }: ArtifactSandboxProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [inlineHeight, setInlineHeight] = useState<number>(380);
  const initialTokens = useMemo(() => getThemeVizTokens(), []);
  const initialState = useMemo(() => readWidgetState(artifact?.id, null), [artifact?.id]);

  const srcDoc = useMemo(
    () =>
      buildSrcDoc({
        content: artifact?.content || '',
        artifactId: artifact?.id,
        tokens: initialTokens,
        initialState,
        inline
      }),
    [artifact?.content, artifact?.id, initialTokens, initialState, inline]
  );

  useEffect(() => {
    setRuntimeError(null);
  }, [artifact?.id, artifact?.version, artifact?.content]);

  useEffect(() => {
    const syncTheme = () => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      const next = getThemeVizTokens();
      win.postMessage({ source: 'aryama-host', type: 'theme', vars: next.vars, isDark: next.isDark }, '*');
    };
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent<ArtifactHostMessage>) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data;
      if (!data || data.source !== 'aryama-artifact' || data.id !== artifact?.id) return;
      if (data.type === 'sendPrompt' && data.text) {
        if (!dispatchSendPrompt(data.text)) {
          toast.info('Wait for the current reply to finish or open a chat to send this action.');
        }
      } else if (data.type === 'setState') {
        writeWidgetState(artifact.id, data.state);
      } else if (data.type === 'error' && data.message) {
        setRuntimeError(String(data.message));
      } else if (inline && data.type === 'resize' && typeof data.height === 'number' && Number.isFinite(data.height)) {
        setInlineHeight(Math.max(220, Math.min(620, Math.ceil(data.height))));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [artifact?.id, inline]);

  if (inline) {
    return (
      <div className="group relative my-4 min-w-0 overflow-hidden rounded-[14px] border border-line/90 bg-panel">
        {onExpand && (
          <div className="genui-actions absolute right-3 top-3 z-10 opacity-75 transition-opacity hover:opacity-100 focus-within:opacity-100">
            <IconButton size="sm" label="Open in side panel" onClick={onExpand}>
              <Expand className="size-3.5" />
            </IconButton>
          </div>
        )}
        {runtimeError && (
          <div className="flex items-center justify-between gap-2 border-b border-warning/35 bg-warning/10 px-3 py-2 text-small text-ink">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="truncate font-mono text-caption">{runtimeError}</span>
            </div>
            <Button
              size="xs"
              variant="primary"
              onClick={() => {
                const ok = dispatchSendPrompt(
                  `Fix this runtime error in artifact "${artifact.title}" (artifact_id: ${artifact.id}): ${runtimeError}`
                );
                if (!ok) toast.info('Wait for the current reply to finish or open a chat to fix this artifact.');
              }}
            >
              Fix with Aryama
            </Button>
          </div>
        )}
        <iframe
          ref={iframeRef}
          title={artifact?.title || 'Interactive Simulation'}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{ height: inlineHeight }}
          className="block w-full border-0 bg-transparent"
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {runtimeError && (
        <div className="flex items-center justify-between gap-2 border-b border-warning/35 bg-warning/10 px-3 py-2 text-small text-ink">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="truncate font-mono text-caption">{runtimeError}</span>
          </div>
          <Button
            size="xs"
            variant="primary"
            onClick={() => {
              const ok = dispatchSendPrompt(
                `Fix this runtime error in artifact "${artifact.title}" (artifact_id: ${artifact.id}): ${runtimeError}`
              );
              if (!ok) toast.info('Wait for the current reply to finish or open a chat to fix this artifact.');
            }}
          >
            Fix with Aryama
          </Button>
        </div>
      )}
      <iframe
        ref={iframeRef}
        title={artifact?.title || 'Interactive Artifact'}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        className="min-h-0 w-full flex-1 border-0 bg-canvas"
      />
    </div>
  );
}
