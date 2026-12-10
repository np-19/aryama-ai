import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { useModels } from '../../hooks/useModels';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Field';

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
  const { data: connections = [], isLoading, isError } = useQuery({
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
  return (
    <section className="space-y-4" aria-label="Provider integrations">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body font-semibold">Integrations</h3>
        <Button size="mini" onClick={() => reset('connect')} disabled={busy}>Connect provider</Button>
      </div>
      <label className="block space-y-1 text-small">
        <span>Default for new chats</span>
        <Select aria-label="Default for new chats" value={models.find((model) => model.is_default)?.id || ''}
          disabled={busy || !models.length}
          options={models.map((model) => ({
            value: model.id, label: model.name + ' · ' + (model.connection_id ? model.provider : 'Included with Aryama'),
          }))}
          onChange={(id) => void act(async () => {
            await apiRequest(root + '/default', { method: 'PUT', body: { model_id: id } });
            useChatStore.getState().setSelectedModel(null);
            await refresh();
          })} />
      </label>

      <div className="space-y-2">
        <h4 className="text-small font-semibold">Your connections</h4>
        {isLoading && <p className="text-small text-muted">Loading connections…</p>}
        {isError && <p role="alert" className="text-small text-muted">Could not load connections.</p>}
        {!isLoading && !isError && !connections.length && <p className="text-small text-muted">Connect a provider to use models billed to your account.</p>}
        {connections.map((connection) => (
          <div key={connection.id} className="space-y-2 border-t border-line py-3">
            <div className="text-small font-medium">{connection.name} {connection.key_suffix && <span className="text-muted">•••• {connection.key_suffix}</span>}</div>
            <p className="break-all text-caption text-muted">{connection.base_url} · {connection.models.length} enabled</p>
            <div className="flex flex-wrap gap-2">
              <Button size="mini" variant="ghost" disabled={busy} onClick={() => reset('models', connection)}>Manage models</Button>
              <Button size="mini" variant="ghost" disabled={busy} onClick={() => reset('key', connection)}>Replace key</Button>
              <Button size="mini" variant="ghost" disabled={busy} onClick={() => reset('disconnect', connection)}>Disconnect</Button>
            </div>
          </div>
        ))}
      </div>

      {editor?.mode === 'disconnect' && (
        <div className="space-y-2 border-t border-line pt-3">
          <p className="text-small">Disconnect {editor.connection.name}? Existing replies will remain readable.</p>
          <Button size="mini" disabled={busy} onClick={disconnect}>Confirm disconnect</Button>
          <Button size="mini" variant="ghost" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
        </div>
      )}
      {editor && editor.mode !== 'disconnect' && (
        <form className="space-y-3 border-t border-line pt-3" onSubmit={save}>
          <h4 className="text-small font-semibold">{editor.mode === 'connect' ? 'Connect provider' : editor.connection.name}</h4>
          {editor.mode === 'connect' && <>
            <label className="block text-small">Provider
              <Select aria-label="Provider" value={form.provider} disabled={busy}
                options={providers.map(([value, label]) => ({ value, label }))}
                onChange={(provider) => {
                  setForm({ ...empty, provider });
                  setCatalog([]); setManual(''); setNotice(''); setError('');
                }} />
            </label>
            <label className="block text-small">Display name
              <Input required maxLength={80} value={form.name} disabled={busy} onChange={(event) => field('name', event.target.value)} />
            </label>
            {form.provider === 'custom' && <label className="block text-small">Base URL
              <Input type="url" required value={form.base_url} placeholder="https://provider.example/v1"
                disabled={busy} onChange={(event) => {
                  setForm((current) => ({ ...current, base_url: event.target.value, api_key: '', models: [] }));
                  setCatalog([]); setNotice('');
                }} />
            </label>}
          </>}
          {['connect', 'key'].includes(editor.mode) && (
            <label className="block text-small">API key
              <Input type="password" autoComplete="off" spellCheck={false} required
                value={form.api_key} disabled={busy} onChange={(event) => {
                  field('api_key', event.target.value);
                  setCatalog([]);
                }} />
            </label>
          )}
          {editor.mode === 'connect' && destination && <p className="break-all text-caption text-muted">Your key and chat requests go to {destination}.</p>}
          {editor.mode !== 'key' && <>
            <Button type="button" size="mini" variant="ghost" onClick={discover}
              disabled={busy || (editor.mode === 'connect' && (!form.api_key || !destination))}>
              {editor.mode === 'connect' ? 'Verify and find models' : 'Refresh models'}
            </Button>
            {catalog.length > 0 && <label className="block text-small">Discovered models
              <Select aria-label="Discovered models" placeholder="Select a model" value="" disabled={busy}
                options={catalog.filter((id) => !form.models.some((model) => model.id === id))}
                onChange={toggle} />
            </label>}
            <div className="flex items-end gap-2">
              <label className="flex-1 text-small">Model ID
                <Input maxLength={200} value={manual} disabled={busy} onChange={(event) => setManual(event.target.value)} />
              </label>
              <Button type="button" size="mini" disabled={busy || !manual.trim() || form.models.some((model) => model.id === manual.trim())}
                onClick={() => { toggle(manual.trim()); setManual(''); }}>Add model</Button>
            </div>
            {form.models.map((model) => <div key={model.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small">
              <span className="min-w-0 break-all">{model.id}</span>
              <label><input type="checkbox" checked={model.vision} disabled={busy} onChange={(event) => setCapability(model.id, 'vision', event.target.checked)} /> Images</label>
              <label><input type="checkbox" checked={model.tools} disabled={busy} onChange={(event) => setCapability(model.id, 'tools', event.target.checked)} /> Tools</label>
              <Button type="button" size="mini" variant="ghost" aria-label={'Remove ' + model.id} disabled={busy} onClick={() => toggle(model.id)}>Remove</Button>
            </div>)}
          </>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="mini" disabled={busy || (editor.mode === 'connect' && (!form.models.length || !destination))}>
              {editor.mode === 'connect' ? 'Connect' : 'Save changes'}
            </Button>
            {editor.mode === 'key' && editor.connection.provider === 'custom' && editor.connection.models[0] && (
              <Button type="submit" size="mini" variant="outline" value={editor.connection.models[0].id} disabled={busy}>
                Test and replace key (may incur a charge)
              </Button>
            )}
            <Button type="button" variant="ghost" size="mini" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-small text-ink">{error}</p>}
      {notice && <p role="status" className="text-small text-muted">{notice}</p>}
    </section>
  );
}
