import { type ReactNode, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { GenUIBadge } from './primitives';

interface NormalizedTreeNode {
  id: string;
  label: string;
  valueText?: string;
  valueKind?: 'string' | 'number' | 'keyword' | 'muted';
  badge?: string;
  children?: NormalizedTreeNode[];
}

interface TreeBudget {
  remaining: number;
}

function isTreeNodeShape(val: unknown): val is {
  label: string;
  value?: unknown;
  badge?: string;
  children?: unknown[];
} {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && 'label' in val);
}

function normalizeTreeData(
  input: unknown,
  label = 'root',
  path = '0',
  depth = 0,
  budget: TreeBudget = { remaining: 300 }
): NormalizedTreeNode[] {
  if (depth > 10 || budget.remaining <= 0) return [];
  budget.remaining -= 1;

  let value = input;
  if (depth === 0 && typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        value = JSON.parse(trimmed);
      } catch {
        // Keep as plain string
      }
    }
  }

  if (Array.isArray(value)) {
    if (value.every(isTreeNodeShape)) {
      return value.map((item, i) => {
        const nodeId = `${path}.${i}`;
        const children = Array.isArray(item.children)
          ? normalizeTreeData(item.children, '', nodeId, depth + 1, budget)
          : undefined;
        const rawVal = item.value;
        let valueText: string | undefined;
        let valueKind: NormalizedTreeNode['valueKind'];
        if (rawVal !== undefined) {
          if (typeof rawVal === 'string') {
            valueText = `"${rawVal}"`;
            valueKind = 'string';
          } else if (typeof rawVal === 'number') {
            valueText = String(rawVal);
            valueKind = 'number';
          } else if (typeof rawVal === 'boolean' || rawVal === null) {
            valueText = String(rawVal);
            valueKind = 'keyword';
          } else {
            valueText = String(rawVal);
            valueKind = 'muted';
          }
        }
        return {
          id: nodeId,
          label: String(item.label),
          badge: typeof item.badge === 'string' ? item.badge : undefined,
          valueText,
          valueKind,
          children: children && children.length > 0 ? children : undefined
        };
      });
    }
    return value.flatMap((item, i) => normalizeTreeData(item, `[${i}]`, `${path}.${i}`, depth + 1, budget));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (depth === 0) {
      return entries.flatMap(([k, v], i) => normalizeTreeData(v, k, `${path}.${i}`, depth + 1, budget));
    }
    return [
      {
        id: path,
        label,
        children: entries.flatMap(([k, v], i) => normalizeTreeData(v, k, `${path}.${i}`, depth + 1, budget))
      }
    ];
  }

  let valueText: string;
  let valueKind: NormalizedTreeNode['valueKind'];
  if (typeof value === 'string') {
    valueText = `"${value}"`;
    valueKind = 'string';
  } else if (typeof value === 'number') {
    valueText = String(value);
    valueKind = 'number';
  } else if (typeof value === 'boolean' || value === null) {
    valueText = String(value);
    valueKind = 'keyword';
  } else {
    valueText = String(value ?? '');
    valueKind = 'muted';
  }

  return [{ id: path, label, valueText, valueKind }];
}

function collectBranchIds(nodes: NormalizedTreeNode[], maxDepth = Infinity, depth = 0): string[] {
  const ids: string[] = [];
  if (depth >= maxDepth) return ids;
  for (const node of nodes) {
    if (node.children && node.children.length > 0) {
      ids.push(node.id);
      ids.push(...collectBranchIds(node.children, maxDepth, depth + 1));
    }
  }
  return ids;
}

export interface GenUITreeViewProps {
  data: unknown;
  title?: string;
  defaultExpandDepth?: number;
}

export function GenUITreeView({ data, title, defaultExpandDepth = 2 }: GenUITreeViewProps) {
  const nodes = useMemo(() => normalizeTreeData(data), [data]);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(collectBranchIds(nodes, defaultExpandDepth))
  );

  const toggleNode = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNodes = (list: NormalizedTreeNode[], depth = 0): ReactNode =>
    list.map((node) => {
      const hasChildren = Boolean(node.children && node.children.length > 0);
      const isOpen = expanded.has(node.id);
      const valueColor =
        node.valueKind === 'string'
          ? 'text-[var(--syn-string)]'
          : node.valueKind === 'number'
            ? 'text-[var(--syn-number)]'
            : node.valueKind === 'keyword'
              ? 'text-[var(--syn-keyword)]'
              : 'text-muted';

      return (
        <div key={node.id}>
          <div
            style={{ paddingLeft: `${depth * 16 + 10}px` }}
            className="flex items-center gap-1.5 rounded-[6px] py-1 pr-2 font-mono text-[calc(12.5px*var(--fs))] hover:bg-hover/60"
          >
            {hasChildren ? (
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleNode(node.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    'size-3.5 shrink-0 text-muted transition-transform',
                    isOpen && 'rotate-90'
                  )}
                />
                <span className="truncate font-medium text-ink">{node.label}</span>
                {node.badge ? <GenUIBadge label={node.badge} tone="neutral" /> : null}
                <span className="text-caption text-muted">({node.children!.length})</span>
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-baseline gap-1.5 pl-5">
                <span className="shrink-0 font-medium text-ink">{node.label}:</span>
                {node.valueText !== undefined ? (
                  <span className={cn('min-w-0 break-all', valueColor)}>{node.valueText}</span>
                ) : null}
                {node.badge ? <GenUIBadge label={node.badge} tone="neutral" /> : null}
              </div>
            )}
          </div>
          {hasChildren && isOpen ? renderNodes(node.children!, depth + 1) : null}
        </div>
      );
    });

  return (
    <div className="genui-stage overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-secondary/50 px-3 py-1.5">
        <span className="truncate font-mono text-caption font-medium text-muted">
          {title || 'Tree'}
        </span>
        <div className="flex items-center gap-1">
          <Button
            size="mini"
            variant="ghost"
            onClick={() => setExpanded(new Set(collectBranchIds(nodes)))}
          >
            Expand all
          </Button>
          <Button size="mini" variant="ghost" onClick={() => setExpanded(new Set())}>
            Collapse all
          </Button>
        </div>
      </div>
      <div className="max-h-80 overflow-auto py-1.5">{renderNodes(nodes)}</div>
    </div>
  );
}
