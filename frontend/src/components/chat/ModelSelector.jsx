import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import { ChevronDown, Check, Eye, Wrench } from 'lucide-react';
import { useModels } from '../../hooks/useModels';
import { useChatStore } from '../../store/useChatStore';
import { cn } from '../../lib/cn';
import { MOTION_TRANSITION, fadeScale, useMotionSafe } from '../../lib/motion';
import { formatTokens } from '../../lib/format';

const OPTION_ID = (modelId) => `model-option-${modelId}`;

// Lives in the composer, so the list opens upward from the trigger.
export const ModelSelector = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef(null);
  const listRef = useRef(null);
  const reducedMotion = useMotionSafe();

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

  const activeModel = useMemo(
    () =>
      models?.find((m) => m.id === selectedModelId) ||
      models?.find((m) => m.is_default) ||
      models?.[0],
    [models, selectedModelId]
  );

  const displayName = activeModel
    ? activeModel.name.replace(/ \(NVIDIA\)|\(Google\)/g, '')
    : isLoading
      ? 'LOADING…'
      : isError
        ? 'OFFLINE'
        : 'NO MODELS';

  const modelCount = models?.length || 0;

  const close = () => {
    setIsOpen(false);
    setActiveIndex(-1);
  };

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

  // Outside click.
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleOutsideClick = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isOpen]);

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

  const dropdownMotion = fadeScale(reducedMotion, { y: 4, scale: 0.99 });

  return (
    <div className="relative inline-block text-left" ref={containerRef}>
      <button
        type="button"
        disabled={isStreaming}
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          'inline-flex h-8 items-center gap-1.5 px-1.5 font-mono text-caption tracking-wider transition-colors sm:px-2',
          isOpen ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink',
          isStreaming && 'cursor-not-allowed opacity-60'
        )}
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
        <ChevronDown
          className={cn(
            'size-3 text-note transition-transform duration-150',
            !isOpen && 'rotate-180',
            isOpen && 'text-ink'
          )}
        />
      </button>

      <AnimatePresence>
        {isOpen && (
          <Motion.div
            key="model-dropdown"
            variants={dropdownMotion}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={MOTION_TRANSITION}
            className="absolute bottom-full right-0 z-50 mb-1.5 w-[22rem] max-w-[calc(100vw-1.25rem)] border border-line bg-canvas p-1"
          >
            {isError ? (
              <div className="space-y-2 p-3 text-center">
                <p className="text-small text-muted">Unable to reach model service.</p>
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="border border-line px-2 py-1 font-mono text-caption uppercase text-ink hover:bg-hover"
                >
                  Retry connection
                </button>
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
                    <p
                      aria-hidden="true"
                      className="px-2 pb-0.5 pt-2 font-mono text-caption uppercase tracking-widest text-note first:pt-1"
                    >
                      {provider}
                    </p>
                    {items.map((model) => {
                      const index = models.indexOf(model);
                      const isSelected = model.id === (activeModel?.id || selectedModelId);
                      const isActive = index === activeIndex;
                      return (
                        <div
                          key={model.id}
                          id={OPTION_ID(model.id)}
                          data-index={index}
                          role="option"
                          aria-selected={isSelected}
                          tabIndex={-1}
                          title={model.description || undefined}
                          onMouseMove={() => setActiveIndex(index)}
                          onClick={() => select(model)}
                          className={cn(
                            'flex min-h-8 cursor-pointer items-center gap-2 border-l-2 py-1 pl-2 pr-1.5 transition-colors',
                            isSelected
                              ? 'border-accent bg-accent-tint text-ink'
                              : 'border-transparent text-muted hover:text-ink',
                            isActive && !isSelected && 'bg-hover',
                            isActive && 'outline outline-1 outline-offset-[-1px] outline-line-strong'
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate text-small font-medium text-ink">
                            {model.name}
                          </span>
                          {/* Fixed slots keep the icons in columns when a model lacks one. */}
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
                          {isSelected ? (
                            <Check className="size-3.5 shrink-0 text-accent" />
                          ) : (
                            <span className="size-3.5 shrink-0" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </Motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
