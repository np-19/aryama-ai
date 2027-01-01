import type { ComponentType, KeyboardEvent, ReactNode, RefObject, UIEvent } from 'react';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { SearchField } from '../ui/Field';
import { Kbd } from '../ui/Kbd';
import { ListRow } from '../ui/ListRow';
import { Modal } from '../ui/Modal';

export interface SearchScope {
  Icon: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
  name: string;
}

export interface SearchModalShellProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onInputKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
  inputAriaLabel?: string;
  listId: string;
  activeIndex?: number;
  itemCount?: number;
  statusText?: string;
  scope?: SearchScope | null;
  children: ReactNode;
  listRef?: RefObject<HTMLDivElement | null>;
  listRole?: string;
  listAriaLabel?: string;
  onListScroll?: (event: UIEvent<HTMLDivElement>) => void;
}

/**
 * Shared modal search shell styled consistently with Global Search (Ctrl+K).
 */
export const SearchModalShell = ({
  open,
  onClose,
  ariaLabel,
  inputRef,
  query,
  onQueryChange,
  onInputKeyDown,
  placeholder,
  inputAriaLabel,
  listId,
  activeIndex = 0,
  itemCount = 0,
  statusText = '',
  scope,
  children,
  listRef,
  listRole = 'listbox',
  listAriaLabel = 'Search results',
  onListScroll
}: SearchModalShellProps) => (
  <Modal
    open={open}
    onClose={onClose}
    ariaLabel={ariaLabel}
    align="top"
    initialFocusRef={inputRef}
    className="workspace-search"
  >
    <header className="workspace-dialog-header workspace-search-heading">
      <div className="workspace-search-title">
        <h2>{ariaLabel}</h2>
        <IconButton size="lg" label="Close search" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      <SearchField
        className="workspace-search-field"
        inputClassName="text-body"
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onInputKeyDown}
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={itemCount > 0 && activeIndex >= 0 ? `${listId}-item-${activeIndex}` : undefined}
        aria-label={inputAriaLabel || placeholder}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
      />
      {scope && (
        <p className="workspace-search-scope">
          <scope.Icon aria-hidden={true} className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate" title={scope.name}>{scope.name}</span>
        </p>
      )}
    </header>

    {statusText && (
      <p className="workspace-search-status" role="status">
        {statusText}
      </p>
    )}

    <div
      ref={listRef}
      id={listId}
      role={listRole}
      aria-label={listAriaLabel}
      onScroll={onListScroll}
      className="workspace-search-results"
    >
      {children}
    </div>

    <footer className="workspace-dialog-footer workspace-search-footer">
      <span className="flex items-center gap-3">
        <span className="flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          Navigate
        </span>
        <span className="flex items-center gap-1">
          <Kbd>↵</Kbd>
          Open
        </span>
      </span>
      <span className="flex items-center gap-1">
        <Kbd>Esc</Kbd>
        Close
      </span>
    </footer>
  </Modal>
);

export const SearchModalEmpty = ({
  title = 'No matches',
  detail = 'Try a different search term.'
}: {
  title?: string;
  detail?: string;
}) => (
  <div className="workspace-search-empty">
    <span className="workspace-glyph">
      <Search aria-hidden="true" />
    </span>
    <p className="text-body font-semibold">{title}</p>
    <p className="text-small text-muted">{detail}</p>
  </div>
);

export interface SearchResultItemProps {
  id: string;
  index: number;
  selected?: boolean;
  icon: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
  label: ReactNode;
  time?: string;
  context?: string;
  contextIcon?: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
  detail?: string;
  hint?: string;
  aside?: ReactNode;
  onMouseMove?: () => void;
  onClick?: () => void;
}

export const SearchResultItem = ({
  id,
  index,
  selected = false,
  icon,
  label,
  time = '',
  context = '',
  contextIcon: ContextIcon,
  detail = '',
  hint = '',
  aside = null,
  onMouseMove,
  onClick
}: SearchResultItemProps) => {
  const ItemIcon = icon;
  return (
    <ListRow
      as={aside ? 'div' : 'button'}
      density="compact"
      id={id}
      data-index={index}
      role="option"
      aria-selected={selected}
      selected={selected}
      onMouseMove={onMouseMove}
      onClick={onClick}
      className="workspace-search-result cursor-pointer py-1 px-2.5"
    >
      <span className="workspace-search-result-icon">
        <ItemIcon aria-hidden={true} className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-small font-medium text-ink">{label}</span>
          {time && (
            <span className="workspace-search-time shrink-0 font-mono text-caption tabular-nums text-muted">
              {time}
            </span>
          )}
        </span>
        {context && (
          <span className="workspace-search-context">
            {ContextIcon && <ContextIcon aria-hidden={true} className="size-3 shrink-0" />}
            <span className="truncate">{context}</span>
          </span>
        )}
        {detail && <span className="mt-0.5 block truncate text-small text-muted">{detail}</span>}
      </span>
      {aside}
      {hint ? (
        <Kbd className="shrink-0">
          {hint}
        </Kbd>
      ) : !aside && (
        <CornerDownLeft aria-hidden="true" className="workspace-search-open-icon" />
      )}
    </ListRow>
  );
};
