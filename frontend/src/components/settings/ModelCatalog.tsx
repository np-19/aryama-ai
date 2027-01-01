import { useState, type ChangeEvent } from 'react';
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

export function ModelCatalog({ label = 'Models', items, atLimit, busy, toggleModel, setCapability, setMeta }: CatalogProps) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="integration-catalog-list" role="list" aria-label={label}>
      {items.map((item) => {
        const atCap = !item.enabled && atLimit;
        const isEditing = editing === item.id && item.enabled && Boolean(setMeta);
        return (
          <div key={item.id} role="listitem" className={cn('integration-catalog-item', item.enabled && 'is-enabled')}>
            <Checkbox
              checked={item.enabled}
              disabled={busy || atCap}
              onChange={() => toggleModel(item.id)}
              className="integration-catalog-check min-w-0 flex-1"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {item.name && item.name !== item.id ? (
                  <>
                    <span className="text-small font-medium text-ink">{item.name}</span>
                    <span className="font-mono text-caption text-muted break-all">{item.id}</span>
                  </>
                ) : (
                  <span className="font-mono text-small text-ink break-all">{item.id}</span>
                )}
                {typeof item.context_window === 'number' && Number.isFinite(item.context_window) && (
                  <Tag tone="subtle" title={`${item.context_window.toLocaleString()}-token context window`}>
                    {formatTokens(item.context_window)}
                  </Tag>
                )}
              </span>
            </Checkbox>
            <div className="integration-catalog-caps">
              {item.enabled ? (
                <>
                  <Checkbox
                    checked={item.vision}
                    disabled={busy}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setCapability(item.id, 'vision', event.target.checked)}
                    className="text-caption text-muted"
                  >
                    Images
                  </Checkbox>
                  <Checkbox
                    checked={item.tools}
                    disabled={busy}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setCapability(item.id, 'tools', event.target.checked)}
                    className="text-caption text-muted"
                  >
                    Tools
                  </Checkbox>
                  <Checkbox
                    checked={Boolean(item.thinking)}
                    disabled={busy}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setCapability(item.id, 'thinking', event.target.checked)}
                    className="text-caption text-muted"
                  >
                    Thinking
                  </Checkbox>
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
              <div className="integration-manual-row w-full">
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
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
