import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Eye, Wrench } from 'lucide-react';
import { useModels } from '../../hooks/useModels';
import { useChatStore } from '../../store/useChatStore';
import { cn } from '../../lib/cn';
import { useDismiss } from '../../hooks/useDismiss';
import { Button } from '../ui/Button';
import { MenuItem, MenuLabel, MenuPopover } from '../ui/Menu';
import { SegmentedControl } from '../ui/SegmentedControl';
import { formatTokens } from '../../lib/format';

const OPTION_ID = (modelId) => `model-option-${modelId}`;

const THINKING_OPTIONS = [
  { value: 'fast', label: 'Fast', ariaLabel: 'Fast: answer with little or no thinking' },
  { value: 'balanced', label: 'Balanced', ariaLabel: "Balanced: the model's usual thinking" },
  { value: 'deep', label: 'Deep', ariaLabel: 'Deep: think as long as it needs (slower)' }
];

// Lives in the composer, so the list opens upward from the trigger.
export const ModelSelector = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef(null);
  const listRef = useRef(null);

  const { data: rawModels, isLoading, isError, refetch } = useModels();
  // Grouped by provider (in the order providers first appear); keyboard order follows the groups.
  const groups = useMemo(() => {
    const byProvider = new Map();
    (rawModels || []).forEach((model) => {
      const key = model.provider || 'Other';
      if (!byProvider.has(key)) byProvider.set(key, []);
      byProvider.get(key).push(model);
    });
    return [...byProvider.entries()];
  }, [rawModels]);
  const models = useMemo(
    () => (rawModels ? groups.flatMap(([, items]) => items) : rawModels),
    [groups, rawModels]
  );
  const selectedModelId = useChatStore((state) => state.selectedModel);
  const setSelectedModel = useChatStore((state) => state.setSelectedModel);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const thinkingMode = useChatStore((state) => state.thinkingMode);
  const setThinkingMode = useChatStore((state) => state.setThinkingMode);

  const activeModel = useMemo(
    () =>
      models?.find((m) => m.id === selectedModelId) ||
      models?.find((m) => m.is_default) ||
      models?.[0],
    [models, selectedModelId]
  );

  const unavailable = selectedModelId?.startsWith('connected:') && models && !models.some((m) => m.id === selectedModelId);
  const displayName = unavailable ? 'CHOOSE MODEL' : activeModel
    ? activeModel.name.replace(/ \(NVIDIA\)|\(Google\)/g, '')
    : isLoading
      ? 'LOADING…'
      : isError
        ? 'OFFLINE'
        : 'NO MODELS';

  const modelCount = models?.length || 0;
  const canThink = Boolean(activeModel?.supports_thinking);
  // Shown on the trigger only when it differs from the default.
  const thinkingBadge = canThink && thinkingMode !== 'balanced' ? thinkingMode : null;

  const close = useCallback(() => {
    setIsOpen(false);
    setActiveIndex(-1);
  }, []);
  useDismiss(containerRef, isOpen, close);

  const open = () => {
    if (isStreaming) return;
    const selectedIndex = models?.findIndex((m) => m.id === activeModel?.id) ?? -1;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setIsOpen(true);
  };

  const select = (model) => {
    if (!model) return;
    setSelectedModel(model.id);
    close();
  };

  // Keep the active option visible while arrowing through the list.
  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const node = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, activeIndex]);

  const handleTriggerKeyDown = (event) => {
    const key = event.key;

    if (!isOpen) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault();
        open();
      }
      return;
    }

    if (key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (key === 'Tab') {
      close();
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      if (modelCount === 0) return;
      const delta = key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((prev) => (prev + delta + modelCount) % modelCount);
      return;
    }
    if (key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (key === 'End') {
      event.preventDefault();
      setActiveIndex(modelCount - 1);
      return;
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      select(models?.[activeIndex]);
    }
  };

  return (
    <div className="relative inline-block text-left" ref={containerRef}>
      <Button
        variant="ghost"
        size="sm"
        mono
        disabled={isStreaming}
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={handleTriggerKeyDown}
        className="max-sm:px-1.5"
        title={isStreaming ? "Can't switch models while a reply is generating" : 'Choose model'}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? 'model-listbox' : undefined}
        aria-activedescendant={
          isOpen && activeIndex >= 0 && models?.[activeIndex]
            ? OPTION_ID(models[activeIndex].id)
            : undefined
        }
      >
        <span
          className={cn(
            'size-1.5',
            isStreaming ? 'animate-pulse bg-ink' : isError ? 'bg-danger' : 'bg-ink'
          )}
        />
        <span className="max-w-[200px] truncate font-semibold uppercase sm:max-w-[180px]">
          {displayName}
        </span>
        {thinkingBadge && <span className="uppercase text-note">· {thinkingBadge}</span>}
        <ChevronDown className={cn('transition-transform duration-150', !isOpen && 'rotate-180')} />
      </Button>

      <MenuPopover open={isOpen} placement="up" className="w-[22rem]">
            {isError ? (
              <div className="space-y-2 p-3 text-center">
                <p className="text-small text-muted">Unable to reach model service.</p>
                <Button variant="outline" size="xs" mono onClick={() => refetch()}>
                  Retry connection
                </Button>
              </div>
            ) : (
              <div
                ref={listRef}
                id="model-listbox"
                role="listbox"
                aria-label="Available models"
                className="max-h-80 overflow-y-auto"
              >
                {groups.map(([provider, items]) => (
                  <div key={provider} role="group" aria-label={provider}>
                    <MenuLabel>{provider}</MenuLabel>
                    {items.map((model) => {
                      const index = models.indexOf(model);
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
                                title={`${model.context_window.toLocaleString()}-token context window`}
                              >
                                {formatTokens(model.context_window)}
                              </span>
                            </span>
                          }
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
            {canThink && !isError && (
              <div className="mt-1 flex items-center justify-between gap-3 border-t border-line px-2 pb-1 pt-2">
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
      </MenuPopover>
    </div>
  );
};
