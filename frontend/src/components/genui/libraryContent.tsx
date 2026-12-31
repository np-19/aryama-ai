import { defineComponent } from '@openuidev/react-lang';
import { z } from 'zod';
import {
  GenUIAccordion,
  GenUIBarList,
  GenUICode,
  GenUIDiff,
  GenUIFormula,
  GenUIProgress,
  GenUITimeline,
  GenUITreeView
} from './richPrimitives';
import { GenUIFileWorkspace, GenUIFolderTree } from './filePrimitives';
import { shortStr, longStr } from './librarySchemas';

export const CodeComp = defineComponent({
  name: 'Code',
  description: 'Syntax-highlighted, copyable code block (supports reactive string expressions)',
  props: z.object({
    language: shortStr,
    content: z.string().min(1).max(20000),
    title: z.string().optional()
  }),
  component: ({ props }) => <GenUICode language={props.language} code={props.content} title={props.title} />
});

export const DiffComp = defineComponent({
  name: 'Diff',
  description: 'Unified or split line diff with copyable updated code',
  props: z.object({
    before: z.string().max(20000),
    after: z.string().max(20000),
    beforeLabel: z.string().optional(),
    afterLabel: z.string().optional()
  }),
  component: ({ props }) => (
    <GenUIDiff
      before={props.before}
      after={props.after}
      beforeLabel={props.beforeLabel}
      afterLabel={props.afterLabel}
    />
  )
});

export const FormulaComp = defineComponent({
  name: 'Formula',
  description: 'KaTeX mathematical equation block (supports reactive LaTeX expressions)',
  props: z.object({
    expression: z.string().trim().min(1).max(2000),
    label: z.string().optional()
  }),
  component: ({ props }) => <GenUIFormula expression={props.expression} label={props.label} />
});

export const TimelineComp = defineComponent({
  name: 'Timeline',
  description: 'Vertical milestone or event timeline ([title, detail?, time?, status?][])',
  props: z.object({
    items: z.array(z.array(z.string()).min(1).max(4)).min(1).max(25)
  }),
  component: ({ props }) => (
    <GenUITimeline
      items={props.items.map(([title, detail, time, status]) => ({
        title,
        detail: detail || undefined,
        time: time || undefined,
        status: status || 'done'
      }))}
    />
  )
});

export const ProgressComp = defineComponent({
  name: 'Progress',
  description: 'Horizontal progress or quota bar',
  props: z.object({
    label: shortStr,
    value: z.number(),
    max: z.number().optional(),
    detail: z.string().optional(),
    tone: z.enum(['accent', 'success', 'warning', 'danger']).optional()
  }),
  component: ({ props }) => (
    <GenUIProgress
      label={props.label}
      value={props.value}
      max={props.max}
      detail={props.detail}
      tone={props.tone}
    />
  )
});

export const BarListComp = defineComponent({
  name: 'BarList',
  description: 'Proportional horizontal breakdown bars ([label, value, detail?][])',
  props: z.object({
    items: z.array(z.union([z.tuple([shortStr, z.number()]), z.tuple([shortStr, z.number(), shortStr])])).min(1).max(20),
    unit: z.string().optional()
  }),
  component: ({ props }) => (
    <GenUIBarList
      unit={props.unit}
      items={props.items.map(([label, value, detail]) => ({ label, value, detail }))}
    />
  )
});

export const AccordionComp = defineComponent({
  name: 'Accordion',
  description: 'Expandable FAQ or reference sections ([title, body, badge?][])',
  props: z.object({
    items: z.array(z.array(longStr).min(2).max(3)).min(1).max(20),
    defaultOpenFirst: z.boolean().optional()
  }),
  component: ({ props }) => (
    <GenUIAccordion
      defaultOpenFirst={props.defaultOpenFirst}
      items={props.items.map(([title, body, badge]) => ({ title, body, badge }))}
    />
  )
});

export const TreeViewComp = defineComponent({
  name: 'TreeView',
  description: 'Expandable hierarchical JSON or folder tree inspector',
  props: z.object({
    data: z.union([z.string(), z.array(z.any()), z.record(z.string(), z.any())]),
    title: z.string().optional()
  }),
  component: ({ props }) => <GenUITreeView data={props.data} title={props.title} />
});

export const FileWorkspaceComp = defineComponent({
  name: 'FileWorkspace',
  description: 'Multi-file code & asset explorer with search, preview, and ZIP export (no editor tabs)',
  props: z.object({
    files: z
      .array(
        z.object({
          path: shortStr,
          content: z.string(),
          lang: shortStr.optional(),
          language: shortStr.optional(),
          size: shortStr.optional()
        })
      )
      .min(1)
      .max(40),
    title: shortStr.optional(),
    defaultFile: shortStr.optional()
  }),
  component: ({ props }) => (
    <GenUIFileWorkspace
      files={props.files}
      title={props.title}
      defaultFile={props.defaultFile}
    />
  )
});

export const FolderTreeComp = defineComponent({
  name: 'FolderTree',
  description: 'Interactive directory structure tree with Visual and ASCII views, filter, and copy',
  props: z.object({
    entries: z.union([
      z.array(
        z.union([
          shortStr,
          z.object({
            path: shortStr,
            note: shortStr.optional(),
            size: shortStr.optional(),
            kind: z.enum(['file', 'folder']).optional()
          })
        ])
      ),
      z.record(z.string(), z.any())
    ]),
    rootName: shortStr.optional(),
    title: shortStr.optional()
  }),
  component: ({ props }) => (
    <GenUIFolderTree
      entries={props.entries}
      rootName={props.rootName}
      title={props.title}
    />
  )
});

export const PatchComp = defineComponent({
  name: 'Patch',
  description: 'Multi-file diff / patch viewer with file rail, unified/split toggle, and .patch export',
  props: z.object({
    files: z
      .array(
        z.object({
          path: shortStr,
          before: z.string(),
          after: z.string(),
          status: z.enum(['M', 'A', 'D', 'modified', 'added', 'deleted']).optional()
        })
      )
      .min(1)
      .max(40),
    title: shortStr.optional()
  }),
  component: ({ props }) => <GenUIDiff files={props.files} title={props.title} />
});
