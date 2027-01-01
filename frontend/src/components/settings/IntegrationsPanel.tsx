import { type ChangeEvent } from 'react';
import { ChevronDown, ChevronRight, KeyRound, Plug, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { pluralize } from '../../lib/format';
import { Button } from '../ui/Button';
import { Checkbox, Input, SearchField, Select } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Skeleton } from '../ui/Skeleton';
import { Tag } from '../ui/Tag';
import { SettingsRow } from './SettingsRow';
import { ExternalConnectionsSection } from './ExternalConnectionsSection';
import { providers, SOURCE_MODES, providerShort, useIntegrations } from './useIntegrations';
import { MAX_MODELS } from './providerCatalog';
import { ModelCatalog } from './ModelCatalog';

export function IntegrationsPanel() {
  const {
    connections, isLoading, isError, refetch, models, chooseDefault,
    editor, editorHeading, form, reset, field, chooseProvider, changeEndpoint,
    busy, error, notice, save, disconnect, destination, discovery, selection
  } = useIntegrations();
  const { count: catalogCount, discover, discovering, canDiscover } = discovery;
  const {
    sourceMode, changeMode, catalogSearch, setCatalogSearch, addFilterAsManualId, enableAllCatalog,
    manual, setManual, manualCaps, setManualCaps, addManualModel, catalogProps
  } = selection;
  const mergedCatalog = catalogProps.items;

  const feedback = (
    <>
      {error && <p role="alert" className="text-small text-danger">{error}</p>}
      {notice && <p role="status" className="text-small text-muted">{notice}</p>}
    </>
  );

  /* Concept 1: Connect a provider card */
  const connectCard = editor?.mode === 'connect' && (
    <div className="integration-editor-wrap">
      <form className="integration-editor integration-connect-card" onSubmit={save}>
        <div className="integration-editor-header">
          <div>
            <h5 tabIndex={-1} ref={editorHeading} className="focus:outline-none">Connect a provider</h5>
            <p className="text-caption text-muted">Verify your key to load available models, or enter model IDs manually.</p>
          </div>
          <IconButton label="Close connect form" size="sm" disabled={busy} onClick={() => reset(null)}>
            <X aria-hidden="true" />
          </IconButton>
        </div>

        <div className="integration-form-grid">
          <label className="integration-field">
            Provider
            <Select
              aria-label="Provider"
              value={form.provider}
              disabled={busy}
              options={providers.map(([value, label]) => ({ value, label }))}
              onChange={(value) => chooseProvider(String(value))}
            />
          </label>
          <label className="integration-field">
            Display name
            <Input
              required
              maxLength={80}
              placeholder="e.g. OpenAI Work"
              value={form.name}
              disabled={busy}
              onChange={(event) => field('name', event.target.value)}
            />
          </label>
          {form.provider === 'custom' && (
            <label className="integration-field integration-field-full">
              Base URL
              <Input
                type="url"
                required
                value={form.base_url}
                placeholder="https://provider.example/v1"
                className="font-mono"
                disabled={busy}
                onChange={(event) => changeEndpoint(event.target.value)}
              />
            </label>
          )}
          <div className="integration-field integration-field-full">
            <label htmlFor="integration-connect-key">API key</label>
            <div className="integration-key-row">
              <Input
                id="integration-connect-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                placeholder="sk-..."
                className="font-mono"
                value={form.api_key}
                disabled={busy}
                onChange={(event) => field('api_key', event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                onClick={discover}
                disabled={!canDiscover}
              >
                <RefreshCw aria-hidden="true" className={cn(discovering && 'animate-spin')} />
                {discovering ? 'Loading…' : catalogCount !== null ? 'Reload models' : 'Load provider models'}
              </Button>
            </div>
            {destination && (
              <p className="break-all text-caption text-muted">
                Your key and chat requests go directly to <span className="font-mono">{destination}</span>.
              </p>
            )}
          </div>
        </div>

        <div className="integration-connect-models">
          <div className="integration-picker-toolbar">
            <span className="text-small font-semibold text-ink">
              Models to enable ({form.models.length} selected)
            </span>
            {catalogCount !== null && catalogCount > 0 && (
              <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={enableAllCatalog}>
                Enable all
              </Button>
            )}
          </div>

          {catalogCount !== null && mergedCatalog.length > 0 ? (
            <>
              {(catalogCount > 6 || catalogSearch) && (
                <SearchField
                  aria-label="Filter models"
                  placeholder="Filter loaded models…"
                  value={catalogSearch}
                  disabled={busy}
                  onChange={(event) => setCatalogSearch(event.target.value)}
                  trailing={catalogSearch ? (
                    <IconButton label="Clear filter" size="sm" onClick={() => setCatalogSearch('')}>
                      <X aria-hidden="true" />
                    </IconButton>
                  ) : null}
                />
              )}
              <ModelCatalog {...catalogProps} />
            </>
          ) : form.models.length > 0 ? (
            <ModelCatalog {...catalogProps} />
          ) : (
            <div className="integration-connect-hint">
              Click <strong>Load provider models</strong> above to fetch the live model list, or add a model ID manually below.
            </div>
          )}

          <div className="integration-manual-inline">
            <Input
              aria-label="Manual model ID"
              maxLength={200}
              placeholder="Or enter a manual model ID (e.g. ft:gpt-4o:custom)"
              value={manual}
              disabled={busy}
              className="font-mono"
              onChange={(event) => setManual(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addManualModel();
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !manual.trim() || form.models.length >= MAX_MODELS}
              onClick={addManualModel}
            >
              <Plus aria-hidden="true" /> Add manual ID
            </Button>
          </div>
        </div>

        <div className="integration-actions integration-actions-end">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !form.models.length || !destination}
          >
            Connect provider
          </Button>
        </div>
      </form>
      {feedback}
    </div>
  );

  /* Concept 1: Inline Catalog Picker for an existing connected provider */
  const inlineModelsPanel = editor?.mode === 'models' && (
    <div className="integration-inline-drawer">
      <form className="integration-picker" onSubmit={save}>
        <div className="integration-picker-toolbar">
          <SegmentedControl
            ariaLabel="Model source"
            className="integration-source-seg"
            options={SOURCE_MODES}
            value={sourceMode}
            onChange={(mode) => changeMode(mode === 'manual' ? 'manual' : 'catalog')}
          />
          <div className="integration-picker-meta">
            <Tag tone="default">{form.models.length}/{MAX_MODELS} enabled</Tag>
            {sourceMode === 'catalog' && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={discover}
                  disabled={!canDiscover}
                >
                  <RefreshCw aria-hidden="true" className={cn(discovering && 'animate-spin')} />
                  {discovering ? 'Loading…' : catalogCount !== null ? 'Refresh catalog' : 'Load from provider'}
                </Button>
                {catalogCount !== null && catalogCount > 0 && (
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={enableAllCatalog}>
                    Enable all
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {sourceMode === 'catalog' ? (
          <>
            {(mergedCatalog.length > 0 || catalogSearch) && (
              <SearchField
                aria-label="Filter models"
                placeholder="Filter models…"
                value={catalogSearch}
                disabled={busy}
                onChange={(event) => setCatalogSearch(event.target.value)}
                trailing={catalogSearch ? (
                  <IconButton label="Clear filter" size="sm" onClick={() => setCatalogSearch('')}>
                    <X aria-hidden="true" />
                  </IconButton>
                ) : null}
              />
            )}

            {catalogCount === null && (
              <div className="integration-catalog-callout">
                <p className="text-small text-muted">
                  Showing your {pluralize(form.models.length, 'enabled model')}. Load the full list from <strong>{editor.connection.name}</strong> to pick without typing IDs.
                </p>
                <Button type="button" variant="primary" size="sm" onClick={discover} disabled={!canDiscover}>
                  <RefreshCw aria-hidden="true" className={cn(discovering && 'animate-spin')} />
                  Load models
                </Button>
              </div>
            )}

            {mergedCatalog.length > 0 ? (
              <ModelCatalog {...catalogProps} />
            ) : catalogSearch ? (
              <div className="integration-catalog-empty">
                <p className="text-small text-muted">No models match “{catalogSearch}”.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addFilterAsManualId}
                >
                  <Plus aria-hidden="true" /> Add “{catalogSearch.trim()}” manually
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="integration-manual-panel">
            <p className="text-small text-muted">
              Add a fine-tuned, preview, or custom model ID not returned by the provider’s catalog.
            </p>
            <div className="integration-manual-row">
              <label className="integration-field min-w-0 flex-1">
                Model ID
                <Input
                  maxLength={200}
                  placeholder="e.g. gpt-4.1 or ft:gpt-4o:team-v1"
                  value={manual}
                  disabled={busy}
                  className="font-mono"
                  onChange={(event) => setManual(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addManualModel();
                    }
                  }}
                />
              </label>
              <Button
                type="button"
                variant="primary"
                disabled={busy || !manual.trim() || form.models.length >= MAX_MODELS}
                onClick={addManualModel}
              >
                <Plus aria-hidden="true" /> Add model
              </Button>
            </div>
            <div className="integration-manual-caps">
              <span className="text-caption text-muted">Capabilities:</span>
              <Checkbox
                checked={manualCaps.vision}
                disabled={busy}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setManualCaps((c) => ({ ...c, vision: event.target.checked }))}
                className="text-small text-ink"
              >
                Images
              </Checkbox>
              <Checkbox
                checked={manualCaps.tools}
                disabled={busy}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setManualCaps((c) => ({ ...c, tools: event.target.checked }))}
                className="text-small text-ink"
              >
                Tools
              </Checkbox>
              <Checkbox
                checked={Boolean(manualCaps.thinking)}
                disabled={busy}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setManualCaps((c) => ({ ...c, thinking: event.target.checked }))}
                className="text-small text-ink"
              >
                Thinking
              </Checkbox>
            </div>
            {form.models.length > 0 && <ModelCatalog {...catalogProps} label="Enabled models" />}
          </div>
        )}

        <div className="integration-actions integration-actions-end">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" disabled={busy}>Save changes</Button>
        </div>
      </form>
      {feedback}
    </div>
  );

  const inlineKeyOrDisconnect = editor && (editor.mode === 'key' || editor.mode === 'disconnect') && (
    <div className="integration-inline-drawer">
      {editor.mode === 'disconnect' ? (
        <div className="integration-picker">
          <h5 tabIndex={-1} ref={editorHeading} className="text-body font-semibold text-ink focus:outline-none">
            Disconnect {editor.connection.name}?
          </h5>
          <p className="text-small text-muted">Existing replies will remain readable.</p>
          <div className="integration-actions">
            <Button variant="danger" size="sm" disabled={busy} onClick={disconnect}>Confirm disconnect</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <form className="integration-picker" onSubmit={save}>
          <h5 tabIndex={-1} ref={editorHeading} className="text-body font-semibold text-ink focus:outline-none">
            Replace key for {editor.connection.name}
          </h5>
          <label className="integration-field">
            New API key
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              className="font-mono"
              value={form.api_key}
              disabled={busy}
              onChange={(event) => field('api_key', event.target.value)}
            />
          </label>
          <div className="integration-actions">
            <Button type="submit" variant="primary" size="sm" disabled={busy}>Save key</Button>
            {editor.connection.provider === 'custom' && editor.connection.models[0] && (
              <Button type="submit" variant="outline" size="sm" value={editor.connection.models[0].id} disabled={busy}>
                Test and replace key (may incur a charge)
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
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
        <div className="settings-rows integration-surface">
          <SettingsRow
            className="settings-default-model"
            titleId="settings-default-model-label"
            title="Default for new chats"
            description="You can still switch models in a conversation."
          >
            <Select
              aria-labelledby="settings-default-model-label"
              value={models.find((model) => model.is_default)?.id || ''}
              size="lg"
              disabled={busy || !models.length}
              options={models.map((model) => ({
                value: model.id,
                label: model.name + ' · ' + (model.connection_id ? model.provider : 'Included with Aryama'),
              }))}
              onChange={(id) => void chooseDefault(String(id))}
            />
          </SettingsRow>
        </div>
        {!editor && feedback}
      </section>

      <section className="settings-group" aria-labelledby="settings-provider-connections">
        <div className="integration-section-heading">
          <div>
            <h4 id="settings-provider-connections">Provider connections</h4>
            <p>Use your own API keys for models billed directly to your provider account.</p>
          </div>
          {editor?.mode !== 'connect' && (
            <Button
              variant="primary"
              onClick={() => reset('connect')}
              aria-expanded={false}
              disabled={busy}
            >
              <Plus aria-hidden="true" /> Connect provider
            </Button>
          )}
        </div>

        {connectCard}

        {isLoading ? (
          <div aria-label="Loading connections" role="status">
            <Skeleton className="block h-24 w-full rounded-surface" />
          </div>
        ) : isError && !connections.length ? (
          <div className="settings-status px-0" role="alert">
            <p>Could not load connections.</p>
            <Button variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : !connections.length && editor?.mode !== 'connect' ? (
          <div className="integration-empty integration-surface">
            <Plug aria-hidden="true" />
            <p>No connected providers yet.</p>
          </div>
        ) : connections.length > 0 && (
          <ul className="settings-rows integration-surface">
            {connections.map((connection) => {
              const isOpen = editor?.connection?.id === connection.id;
              const isModelsOpen = isOpen && editor.mode === 'models';
              return (
                <li key={connection.id} className={cn('integration-connection', isOpen && 'is-open')}>
                  <div
                    className="integration-connection-row"
                    onClick={() => !busy && (isModelsOpen ? reset(null) : reset('models', connection))}
                  >
                    <div className="integration-provider">
                      <span className="settings-avatar font-mono text-caption" aria-hidden="true">
                        {providerShort(connection.provider)}
                      </span>
                      <div>
                        <div className="integration-provider-title">
                          <h5>{connection.name}</h5>
                          <span className="integration-status-dot" aria-hidden="true" />
                        </div>
                        <p className="integration-provider-meta">
                          <span className="font-mono">{connection.base_url}</span>
                          <span aria-hidden="true">·</span>
                          <span>{pluralize(connection.models.length, 'enabled model')}</span>
                          {connection.key_suffix && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">•••{connection.key_suffix}</span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="integration-row-actions" onClick={(event) => event.stopPropagation()}>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        aria-expanded={isModelsOpen}
                        onClick={() => (isModelsOpen ? reset(null) : reset('models', connection))}
                      >
                        {isModelsOpen ? 'Done' : 'Models'}
                        {isModelsOpen
                          ? <ChevronDown aria-hidden="true" />
                          : <ChevronRight aria-hidden="true" />}
                      </Button>
                      <IconButton
                        label={`Replace key for ${connection.name}`}
                        size="md"
                        disabled={busy}
                        pressed={isOpen && editor.mode === 'key'}
                        onClick={() => (isOpen && editor.mode === 'key' ? reset(null) : reset('key', connection))}
                      >
                        <KeyRound aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label={`Disconnect ${connection.name}`}
                        size="md"
                        disabled={busy}
                        pressed={isOpen && editor.mode === 'disconnect'}
                        onClick={() => (isOpen && editor.mode === 'disconnect' ? reset(null) : reset('disconnect', connection))}
                      >
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  {isOpen && (editor.mode === 'models' ? inlineModelsPanel : inlineKeyOrDisconnect)}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ExternalConnectionsSection />
    </>
  );
}
