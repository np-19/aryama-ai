import { useState } from 'react';
import { cn } from '../../lib/cn';
import { formatTokens } from '../../lib/format';
import { Button } from '../ui/Button';
import { Checkbox, Input } from '../ui/Field';
import { Tag } from '../ui/Tag';
import type { CatalogDisplayItem } from './providerCatalog';

interface CatalogProps {
  label?: string;
  items: CatalogDisplayItem[];
  atLimit: boolean;
  busy: boolean;
  toggleModel: (id: string) => void;
  setCapability: (id: string, capability: 'vision' | 'tools' | 'thinking', value: boolean) => void;
  setMeta?: (id: string, meta: { name?: string; context_window?: number }) => void;
}

const CAPABILITIES = [
  ['vision', 'Images'],
  ['tools', 'Tools'],
  ['thinking', 'Thinking'],
] as const;

export function ModelCatalog({ label = 'Models', items, atLimit, busy, toggleModel, setCapability, setMeta }: CatalogProps) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <ul className="model-register" role="list" aria-label={label}>
      {items.map((item) => {
        const atCap = !item.enabled && atLimit;
        const isEditing = editing === item.id && item.enabled && Boolean(setMeta);
        return (
          <li key={item.id} role="listitem" className={cn('model-register-entry', item.enabled && 'is-enabled')}>
            <header className="model-register-heading">
              <Checkbox
                checked={item.enabled}
                disabled={busy || atCap}
                onChange={() => toggleModel(item.id)}
                className="model-register-enable"
              >
                {item.name && item.name !== item.id ? (
                  <span className="model-register-identity">
                    <strong>{item.name}</strong>
                    <span className="font-mono text-caption text-muted">{item.id}</span>
                  </span>
                ) : (
                  <span className="model-register-identity font-mono">{item.id}</span>
                )}
              </Checkbox>
              {typeof item.context_window === 'number' && Number.isFinite(item.context_window) && (
                <Tag tone="subtle" title={`${item.context_window.toLocaleString()}-token context window`}>
                  {formatTokens(item.context_window)}
                </Tag>
              )}
            </header>
            <div className="model-register-tools">
              {item.enabled ? (
                <>
                  <fieldset>
                    <legend className="sr-only">Capabilities for {item.name || item.id}</legend>
                    {CAPABILITIES.map(([capability, text]) => (
                      <Checkbox key={capability} checked={Boolean(item[capability])} disabled={busy}
                        onChange={(event) => setCapability(item.id, capability, event.target.checked)}>
                        {text}
                      </Checkbox>
                    ))}
                  </fieldset>
                  {setMeta && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      aria-expanded={isEditing}
                      onClick={() => setEditing(isEditing ? null : item.id)}
                    >
                      {isEditing ? 'Done' : 'Edit details'}
                    </Button>
                  )}
                </>
              ) : item.vision || item.tools || item.thinking ? (
                <>
                  {item.vision && <Tag tone="subtle">Images</Tag>}
                  {item.tools && <Tag tone="subtle">Tools</Tag>}
                  {item.thinking && <Tag tone="subtle">Thinking</Tag>}
                </>
              ) : (
                <Tag tone="subtle">Available</Tag>
              )}
            </div>
            {isEditing && setMeta && (
              <fieldset className="model-register-details">
                <legend className="sr-only">Details for {item.name || item.id}</legend>
                <label className="integration-field min-w-0 flex-1">
                  Display name
                  <Input
                    maxLength={120}
                    placeholder={item.id}
                    value={item.name && item.name !== item.id ? item.name : ''}
                    disabled={busy}
                    onChange={(event) => setMeta(item.id, { name: event.target.value })}
                  />
                </label>
                <label className="integration-field">
                  Context window (tokens)
                  <Input
                    type="number"
                    min={1024}
                    max={10000000}
                    step={1}
                    placeholder="e.g. 128000"
                    value={item.context_window ?? ''}
                    disabled={busy}
                    onChange={(event) => setMeta(item.id, {
                      context_window: event.target.value === '' ? undefined : Number(event.target.value),
                    })}
                  />
                </label>
              </fieldset>
            )}
          </li>
        );
      })}
    </ul>
  );
}
