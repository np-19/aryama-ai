import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, Eye, Wrench } from 'lucide-react';
import { useComposerModel } from '../../hooks/useComposerModel';
import { useChatStore } from '../../store/useChatStore';
import { cn } from '../../lib/cn';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { Button } from '../ui/Button';
import { SearchField } from '../ui/Field';
import { FloatingPanel } from '../ui/Floating';
import { MenuItem, MenuLabel } from '../ui/Menu';
import { SegmentedControl } from '../ui/SegmentedControl';
import { formatTokens } from '../../lib/format';
import { OPEN_MODEL_SELECTOR_EVENT, shortcut } from '../../lib/keys';
import type { ModelSpec } from '../../types/api';

const OPTION_ID = (modelId: string) => `model-option-${modelId}`;
const LIST_ID = 'model-listbox';

const THINKING_OPTIONS = [
  { value: 'fast', label: 'Fast', ariaLabel: 'Fast: answer with little or no thinking' },
  { value: 'balanced', label: 'Balanced', ariaLabel: "Balanced: the model's usual thinking" },
  { value: 'deep', label: 'Deep', ariaLabel: 'Deep: think as long as it needs (slower)' }
];

export interface ModelSelectorProps {
  spaceId?: string | null;
  spaceModelId?: string | null;
}

export const ModelSelector = ({ spaceId, spaceModelId }: ModelSelectorProps = {}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const { query, activeModel, unavailable, selectedModelId, thinkingMode } = useComposerModel(spaceId, spaceModelId);
  const { data: rawModels, isLoading, isError, refetch } = query;
  // Grouped by provider (in the order providers first appear); keyboard order follows the groups.
  const groups = useMemo<[string, ModelSpec[]][]>(() => {
    const byProvider = new Map<string, ModelSpec[]>();
    ((rawModels || []) as ModelSpec[]).forEach((model) => {
      const key = model.provider || 'Other';
      const bucket = byProvider.get(key);
      if (bucket) bucket.push(model);
      else byProvider.set(key, [model]);
    });
    return [...byProvider.entries()];
  }, [rawModels]);

  const visibleGroups = useMemo<[string, ModelSpec[]][]>(() => {
    const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return groups;

    return groups.flatMap<[string, ModelSpec[]]>(([provider, items]) => {
      const matches = items.filter(({ name, id }) => {
        const searchable = `${provider} ${name} ${id}`.toLowerCase();
        return terms.every((term) => searchable.includes(term));
      });
      return matches.length ? [[provider, matches]] : [];
    });
  }, [groups, search]);

  const visibleModels = useMemo(() => visibleGroups.flatMap(([, items]) => items), [visibleGroups]);
  const setSelectedModel = useChatStore((state) => state.setSelectedModel);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const setThinkingMode = useChatStore((state) => state.setThinkingMode);

  const displayName = activeModel
    ? activeModel.name.replace(/ \(NVIDIA\)|\(Google\)/g, '')
    : isLoading
      ? 'Loading…'
      : isError
        ? 'Offline'
        : 'No models';

  const modelCount = visibleModels.length;
  const activeOption = visibleModels[activeIndex];
  const activeOptionId = isOpen && activeOption ? OPTION_ID(activeOption.id) : undefined;
  const canThink = Boolean(activeModel?.supports_thinking);
  // Shown on the trigger only when it differs from the default.
  const thinkingLabel = canThink && thinkingMode !== 'balanced'
    ? THINKING_OPTIONS.find((option) => option.value === thinkingMode)?.label
    : null;

  const close = useCallback(() => {
    if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    setIsOpen(false);
    setActiveIndex(-1);
    setSearch('');
  }, []);
  useFloatingDismiss([triggerRef, panelRef], isOpen, close);

  const open = () => {
    if (isStreaming) return;
    const selectedIndex = visibleModels.findIndex((m) => m.id === activeModel?.id);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setIsOpen(true);
  };

  // Ctrl/⌘+Shift+M (or the palette's "Switch model") focuses the trigger and opens the list.
  useEffect(() => {
    const onOpen = () => {
      triggerRef.current?.focus();
      open();
    };
    window.addEventListener(OPEN_MODEL_SELECTOR_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MODEL_SELECTOR_EVENT, onOpen);
  });

  const select = (model: ModelSpec | undefined) => {
    if (!model) return;
    setSelectedModel(model.id, spaceId ?? null);
    close();
  };

  // Keep the active option visible while arrowing through the list.
  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const frame = requestAnimationFrame(() => {
      const node = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
      node?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, activeIndex, visibleModels]);

  const handleListKeyDown = (event: KeyboardEvent<HTMLElement>, fromSearch = false) => {
    const key = event.key;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      if (modelCount === 0) return;
      const delta = key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((prev) => (prev + delta + modelCount) % modelCount);
      return;
    }
    if (!fromSearch && key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (!fromSearch && key === 'End') {
      event.preventDefault();
      setActiveIndex(modelCount - 1);
      return;
    }
    if (key === 'Enter' || (!fromSearch && key === ' ')) {
      event.preventDefault();
      select(activeOption);
    }
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!isOpen) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        open();
      }
      return;
    }

    if (event.key === 'Tab') {
      if (!event.shiftKey && searchRef.current) {
        event.preventDefault();
        searchRef.current.focus();
      } else {
        close();
      }
      return;
    }
    handleListKeyDown(event);
  };

  return (
    <div className="relative flex items-center text-left">
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        disabled={isStreaming}
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={handleTriggerKeyDown}
        className="model-trigger max-sm:px-1.5"
        title={isStreaming ? "Can't switch models while a reply is generating" : `Choose model (${shortcut('mod', 'shift', 'M')})`}
        aria-label={`Choose model: ${displayName}${thinkingLabel ? `, ${thinkingLabel}` : ''}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen && !isError ? LIST_ID : undefined}
        aria-activedescendant={activeOptionId}
      >
        <span className={cn('model-trigger-name ui-control-label truncate font-semibold', isError && 'text-danger')}>
          {displayName}
        </span>
        {thinkingLabel && <span className="model-trigger-thinking ui-control-label text-note">{thinkingLabel}</span>}
        <ChevronDown aria-hidden="true" className={cn('transition-transform', isOpen && 'rotate-180')} />
      </Button>

      <FloatingPanel
        open={isOpen}
        anchorRef={triggerRef}
        panelRef={panelRef}
        width={352}
        height={canThink ? 432 : 378}
        className="w-[352px] p-1"
      >
        {isError ? (
          <div className="space-y-2 p-3 text-center">
            <p className="text-small text-muted">Unable to reach model service.</p>
            <Button variant="outline" size="xs" mono onClick={() => refetch()}>
              Retry connection
            </Button>
          </div>
        ) : (
          <>
            {unavailable && (
              <p role="status" className="px-3 pt-2 text-small text-muted">
                Your preferred model is unavailable.{activeModel && ` Using ${activeModel.name}.`}
              </p>
            )}
            <div className="shrink-0 p-1">
              <SearchField
                ref={searchRef}
                role="combobox"
                aria-label="Search models or providers"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-controls={LIST_ID}
                aria-activedescendant={activeOptionId}
                placeholder="Search models or providers"
                autoComplete="off"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={(event) => {
                  if (!event.nativeEvent.isComposing) handleListKeyDown(event, true);
                }}
              />
            </div>
            <div
              ref={listRef}
              id={LIST_ID}
              role="listbox"
              aria-label="Available models"
              className="min-h-0 max-h-80 overflow-y-auto"
            >
              {visibleGroups.map(([provider, items]) => (
                <div key={provider} role="group" aria-label={provider}>
                  <MenuLabel>{provider}</MenuLabel>
                  {items.map((model) => {
                    const index = visibleModels.indexOf(model);
                    const isSelected = model.id === (activeModel?.id || selectedModelId);
                    const isActive = index === activeIndex;
                    return (
                      <MenuItem
                        as="div"
                        key={model.id}
                        id={OPTION_ID(model.id)}
                        data-index={index}
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={-1}
                        title={model.description || undefined}
                        onMouseMove={() => setActiveIndex(index)}
                        onClick={() => select(model)}
                        selected={isSelected}
                        active={isActive}
                        label={model.connection_id ? `${model.name} · Your key` : model.name}
                        aside={
                          // Fixed slots keep the icons in columns when a model lacks one.
                          <span className="flex shrink-0 items-center gap-1.5 font-mono text-caption text-note">
                            <span className="flex size-3.5 items-center justify-center">
                              {model.supports_vision && (
                                <Eye className="size-3.5" aria-label="Vision" role="img">
                                  <title>Can read images</title>
                                </Eye>
                              )}
                            </span>
                            <span className="flex size-3.5 items-center justify-center">
                              {model.supports_tools && (
                                <Wrench className="size-3" aria-label="Tools" role="img">
                                  <title>Can use tools</title>
                                </Wrench>
                              )}
                            </span>
                            <span
                              className="min-w-[3.25rem] text-right"
                              title={model.context_window ? `${model.context_window.toLocaleString()}-token context window` : undefined}
                            >
                              {formatTokens(model.context_window ?? 0)}
                            </span>
                          </span>
                        }
                      />
                    );
                  })}
                </div>
              ))}
            </div>
            {modelCount === 0 && (
              <p role="status" className="px-3 py-2 text-small text-muted">
                {isLoading ? 'Loading models…' : search.trim() ? 'No matching models or providers.' : 'No models available.'}
              </p>
            )}
          </>
        )}
        {canThink && !isError && (
          <div className="mt-1 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-2 pb-1 pt-2">
            <span
              id="thinking-mode-label"
              className="font-mono text-caption uppercase tracking-widest text-note"
            >
              Thinking
            </span>
            <SegmentedControl
              options={THINKING_OPTIONS}
              value={thinkingMode}
              onChange={setThinkingMode}
              ariaLabelledBy="thinking-mode-label"
            />
          </div>
        )}
      </FloatingPanel>
    </div>
  );
};
