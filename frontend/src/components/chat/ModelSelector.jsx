import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import { ChevronDown, Check, Eye, Wrench } from 'lucide-react';
import { useModels } from '../../hooks/useModels';
import { useChatStore } from '../../store/useChatStore';
import { cn } from '../../lib/cn';
import { MOTION_TRANSITION, fadeScale, useMotionSafe } from '../../lib/motion';

const OPTION_ID = (modelId) => `model-option-${modelId}`;

export const ModelSelector = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef(null);
  const listRef = useRef(null);
  const reducedMotion = useMotionSafe();

  const { data: models, isLoading, isError, refetch } = useModels();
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
        : 'GEMINI FLASH';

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
          'inline-flex h-8 items-center gap-1.5 border border-line bg-panel px-2 text-caption font-mono tracking-wider transition-colors sm:gap-2 sm:px-2.5 sm:text-small',
          isOpen
            ? 'border-ink bg-hover text-ink'
            : 'text-muted hover:border-line-strong hover:text-ink',
          isStreaming && 'cursor-not-allowed opacity-60'
        )}
        title="Select AI Model"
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
            'size-1.5 rounded-full',
            isStreaming ? 'animate-pulse bg-ink' : isError ? 'bg-danger' : 'bg-ink'
          )}
        />
        <span className="max-w-[70px] truncate font-semibold uppercase min-[360px]:max-w-[85px] min-[400px]:max-w-[120px] sm:max-w-[180px] md:max-w-[200px]">
          {displayName}
        </span>
        <ChevronDown
          className={cn(
            'size-3 text-note transition-transform duration-150',
            isOpen && 'rotate-180 text-ink'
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
            className="fixed inset-x-2.5 top-12 z-50 max-w-md border border-line bg-canvas p-1 sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-1.5 sm:w-80"
          >
            <div className="flex items-center justify-between border-b border-line px-2.5 py-1.5">
              <p className="font-mono text-caption uppercase tracking-widest text-note">
                Available Models ({modelCount})
              </p>
              {isError && (
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="font-mono text-caption uppercase text-danger hover:underline"
                >
                  Retry
                </button>
              )}
            </div>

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
                className="max-h-80 divide-y divide-line/40 overflow-y-auto p-1"
              >
                {models?.map((model, index) => {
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
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => select(model)}
                      className={cn(
                        'group flex w-full cursor-pointer flex-col gap-1 p-2 text-left transition-colors',
                        isActive || isSelected
                          ? 'bg-panel text-ink'
                          : 'text-muted hover:bg-hover hover:text-ink',
                        isActive && 'outline outline-1 outline-offset-[-1px] outline-ink/30'
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-small font-medium tracking-tight text-ink">
                            {model.name}
                          </span>
                          <span className="shrink-0 rounded-bench border border-line px-1 py-0.2 font-mono text-caption uppercase text-note">
                            {model.provider}
                          </span>
                        </div>
                        {isSelected && <Check className="size-3.5 shrink-0 text-ink" />}
                      </div>

                      <p className="line-clamp-1 text-small leading-tight text-muted">
                        {model.description}
                      </p>

                      <div className="mt-1 flex items-center gap-2 font-mono text-caption text-note">
                        {model.supports_vision && (
                          <span
                            className="inline-flex items-center gap-0.5 text-ink/70"
                            title="Supports image attachments"
                          >
                            <Eye className="size-2.5" /> Vision
                          </span>
                        )}
                        {model.supports_tools && (
                          <span
                            className="inline-flex items-center gap-0.5"
                            title="Supports ReAct tool calling"
                          >
                            <Wrench className="size-2.5" /> Tools
                          </span>
                        )}
                        <span className="ml-auto text-caption">
                          {Math.round(model.context_window / 1024)}k ctx
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
