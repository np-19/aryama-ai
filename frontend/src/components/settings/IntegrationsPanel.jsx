import { usePreferencesStore } from '../../store/usePreferencesStore';
import { useEffect, useRef, useState } from 'react';
import { KeyRound, Plug, Plus } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { useModels } from '../../hooks/useModels';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import { Button } from '../ui/Button';
import { Checkbox, Input, Select } from '../ui/Field';
import { Skeleton } from '../ui/Skeleton';
import { SettingsRow } from './SettingsRow';
import { pluralize } from '../../lib/format';

const root = '/api/integrations';
const providers = [
  ['aicredits', 'AICredits', 'api.aicredits.in'],
  ['gemini', 'Google Gemini', 'generativelanguage.googleapis.com'],
  ['openai', 'OpenAI', 'api.openai.com'],
  ['anthropic', 'Anthropic', 'api.anthropic.com'],
  ['custom', 'OpenAI-compatible (custom URL)', ''],
];
const empty = { name: '', provider: 'aicredits', base_url: '', api_key: '', models: [] };

export function IntegrationsPanel() {
  const userId = useAuthStore((state) => state.user?.id);
  const queryClient = useQueryClient();
  const { data: connections = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['integrations', userId],
    queryFn: () => apiRequest(root),
  });
  const { data: models = [] } = useModels();
  const [editor, setEditor] = useState(null);
  const [form, setForm] = useState(empty);
  const [catalog, setCatalog] = useState([]);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editorHeading = useRef(null);
  useEffect(() => {
    if (editor) editorHeading.current?.focus();
  }, [editor]);

  const reset = (mode, connection = null) => {
    setEditor(mode ? { mode, connection } : null);
    setForm(connection ? { ...connection, api_key: '' } : empty);
    setCatalog([]);
    setManual('');
    setError('');
    setNotice('');
  };
  const field = (name, value) => setForm((current) => ({ ...current, [name]: value }));
  const act = async (action) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      setError(failure.message || 'Could not update the provider connection.');
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['integrations', userId] }),
    queryClient.invalidateQueries({ queryKey: ['models'] }),
  ]);
  const toggle = (id) => setForm((current) => ({
    ...current,
    models: current.models.some((model) => model.id === id)
      ? current.models.filter((model) => model.id !== id)
      : [...current.models, {
        id, vision: current.provider === 'anthropic', tools: current.provider === 'anthropic',
      }],
  }));
  const setCapability = (id, capability, value) => setForm((current) => ({
    ...current, models: current.models.map((model) => model.id === id ? { ...model, [capability]: value } : model),
  }));
  const discover = () => act(async () => {
    const result = editor.mode === 'connect'
      ? await apiRequest(root + '/discover', { method: 'POST', body: {
        provider: form.provider, base_url: form.base_url, api_key: form.api_key,
      } })
      : await apiRequest(root + '/' + editor.connection.id + '/models');
    setCatalog(result.models ?? []);
    if (!result.models?.length) setNotice('No model list is available. Enter model IDs manually.');
  });
  const save = (event) => {
    event.preventDefault();
    void act(async () => {
      if (editor.mode === 'connect') {
        await apiRequest(root, { method: 'POST', body: form });
      } else {
        const key = editor.mode === 'key';
        const testModel = event.nativeEvent.submitter?.value;
        await apiRequest(root + '/' + editor.connection.id + (key ? '/key' : '/models'), {
          method: 'PUT', body: key ? { api_key: form.api_key, ...(testModel ? { test_model: testModel } : {}) } : { models: form.models },
        });
      }
      reset(null);
      await refresh();
    });
  };
  const disconnect = () => act(async () => {
    await apiRequest(root + '/' + editor.connection.id, { method: 'DELETE' });
    const chat = useChatStore.getState();
    if (chat.selectedModel?.startsWith('connected:' + editor.connection.id + ':')) chat.setSelectedModel(null);
    reset(null);
    await refresh();
  });

  let destination = providers.find(([id]) => id === form.provider)?.[2];
  if (form.provider === 'custom') {
    try { destination = new URL(form.base_url).hostname; } catch { destination = ''; }
  }
  const editorTitle = editor?.mode === 'connect' ? 'Connect a provider'
    : editor?.mode === 'models' ? `Manage models for ${editor.connection.name}`
    : editor?.mode === 'key' ? `Replace key for ${editor.connection.name}` : '';
  const feedback = (
    <>
      {error && <p role="alert" className="text-small text-danger">{error}</p>}
      {notice && <p role="status" className="text-small text-muted">{notice}</p>}
    </>
  );
  const editorPanel = editor && (
    <div className="integration-editor-wrap">
      {editor?.mode === 'disconnect' && (
        <div className="integration-editor">
          <h5 tabIndex={-1} ref={editorHeading}>Disconnect {editor.connection.name}?</h5>
          <p className="text-small text-muted">Existing replies will remain readable.</p>
          <div className="integration-actions">
            <Button variant="danger" disabled={busy} onClick={disconnect}>Confirm disconnect</Button>
            <Button variant="ghost" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {editor && editor.mode !== 'disconnect' && (
        <form className="integration-editor" onSubmit={save}>
          <h5 tabIndex={-1} ref={editorHeading}>{editorTitle}</h5>
          {editor.mode === 'connect' && <>
            <label className="integration-field">Provider
              <Select aria-label="Provider" value={form.provider} disabled={busy}
                options={providers.map(([value, label]) => ({ value, label }))}
                onChange={(provider) => {
                  setForm({ ...empty, provider });
                  setCatalog([]); setManual(''); setNotice(''); setError('');
                }} />
            </label>
            <label className="integration-field">Display name
              <Input required maxLength={80} value={form.name} disabled={busy} onChange={(event) => field('name', event.target.value)} />
            </label>
            {form.provider === 'custom' && <label className="integration-field">Base URL
              <Input type="url" required value={form.base_url} placeholder="https://provider.example/v1"
                disabled={busy} onChange={(event) => {
                  setForm((current) => ({ ...current, base_url: event.target.value, api_key: '', models: [] }));
                  setCatalog([]); setNotice('');
                }} />
            </label>}
          </>}
          {['connect', 'key'].includes(editor.mode) && (
            <label className="integration-field">API key
              <Input type="password" autoComplete="off" spellCheck={false} required
                value={form.api_key} disabled={busy} onChange={(event) => {
                  field('api_key', event.target.value);
                  setCatalog([]);
                }} />
            </label>
          )}
          {editor.mode === 'connect' && destination && <p className="break-all text-caption text-muted">Your key and chat requests go to {destination}.</p>}
          {editor.mode !== 'key' && <>
            <Button type="button" variant="outline" onClick={discover}
              disabled={busy || (editor.mode === 'connect' && (!form.api_key || !destination))}>
              {editor.mode === 'connect' ? 'Verify and find models' : 'Refresh models'}
            </Button>
            {catalog.length > 0 && <label className="integration-field">Discovered models
              <Select aria-label="Discovered models" placeholder="Select a model" value="" disabled={busy}
                options={catalog.filter((id) => !form.models.some((model) => model.id === id))}
                onChange={toggle} />
            </label>}
            <div className="flex items-end gap-2">
              <label className="integration-field min-w-0 flex-1">Model ID
                <Input maxLength={200} value={manual} disabled={busy} onChange={(event) => setManual(event.target.value)} />
              </label>
              <Button type="button" disabled={busy || !manual.trim() || form.models.some((model) => model.id === manual.trim())}
                onClick={() => { toggle(manual.trim()); setManual(''); }}>Add model</Button>
            </div>
            {form.models.map((model) => <div key={model.id} className="integration-model">
              <span className="min-w-0 break-all">{model.id}</span>
              <Checkbox checked={model.vision} disabled={busy} onChange={(event) => setCapability(model.id, 'vision', event.target.checked)}>Images</Checkbox>
              <Checkbox checked={model.tools} disabled={busy} onChange={(event) => setCapability(model.id, 'tools', event.target.checked)}>Tools</Checkbox>
              <Button type="button" variant="ghost" aria-label={'Remove ' + model.id} disabled={busy} onClick={() => toggle(model.id)}>Remove</Button>
            </div>)}
          </>}
          <div className="integration-actions">
            <Button type="submit" variant="primary" disabled={busy || (editor.mode === 'connect' && (!form.models.length || !destination))}>
              {editor.mode === 'connect' ? 'Connect' : 'Save changes'}
            </Button>
            {editor.mode === 'key' && editor.connection.provider === 'custom' && editor.connection.models[0] && (
              <Button type="submit" variant="outline" value={editor.connection.models[0].id} disabled={busy}>
                Test and replace key (may incur a charge)
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {feedback}
    </div>
  );

  return (
    <>
      <section className="settings-group" aria-labelledby="settings-default-model">
        <h4 id="settings-default-model">Default model</h4>
        <div className="settings-rows">
          <SettingsRow
            className="settings-default-model"
            titleId="settings-default-model-label"
            title="Default for new chats"
            description="You can still switch models in a conversation."
          >
            <Select aria-labelledby="settings-default-model-label" value={models.find((model) => model.is_default)?.id || ''}
              size="lg"
              disabled={busy || !models.length}
              options={models.map((model) => ({
                value: model.id, label: model.name + ' · ' + (model.connection_id ? model.provider : 'Included with Aryama'),
              }))}
              onChange={(id) => void act(async () => {
                await apiRequest(root + '/default', { method: 'PUT', body: { model_id: id } });
                useChatStore.getState().setSelectedModel(null);
                usePreferencesStore.getState().applyChatPreferences(userId, { last_model_id: null });
                await refresh();
              })} />
          </SettingsRow>
        </div>
        {!editor && feedback}
      </section>
      <section className="settings-group" aria-labelledby="settings-provider-connections">
        <div className="integration-section-heading">
          <div>
            <h4 id="settings-provider-connections">Provider connections</h4>
            <p>Use your own API keys for models billed to your provider account.</p>
          </div>
          <Button variant="primary" onClick={() => reset('connect')} aria-expanded={editor?.mode === 'connect'} disabled={busy}>
            <Plus aria-hidden="true" /> Connect provider
          </Button>
        </div>
        {editor?.mode === 'connect' && editorPanel}
        {isLoading ? (
          <Skeleton className="block h-24 w-full rounded-surface" aria-label="Loading connections" role="status" />
        ) : isError && !connections.length ? (
          <div className="settings-status px-0" role="alert">
            <p>Could not load connections.</p><Button variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : !connections.length && editor?.mode !== 'connect' ? (
          <div className="integration-empty"><Plug aria-hidden="true" /><p>No connected providers yet.</p></div>
        ) : connections.length > 0 && (
          <ul className="settings-rows">
            {connections.map((connection) => (
              <li key={connection.id} className="integration-connection">
                <div className="integration-provider">
                  <span className="settings-avatar" aria-hidden="true"><Plug className="size-4" /></span>
                  <div>
                    <h5>{connection.name}</h5>
                    <p>{connection.base_url}</p>
                    <p>{pluralize(connection.models.length, 'enabled model')}{connection.key_suffix && <span> · Key ending in {connection.key_suffix}</span>}</p>
                  </div>
                </div>
                <div className="integration-actions">
                  <Button variant="outline" disabled={busy} onClick={() => reset('models', connection)}>Manage models</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => reset('key', connection)}><KeyRound aria-hidden="true" /> Replace key</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => reset('disconnect', connection)}>Disconnect</Button>
                </div>
                {editor?.connection?.id === connection.id && editorPanel}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
