// The backend rendering guide (backend/app/presentation/guide.py) teaches the
// model the block format by example. Every example must parse cleanly with
// the real parser, so the guide and the parser can't drift apart.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cwd } from 'node:process'
import { describe, expect, it } from 'vitest'
import { splitFences } from './parseFences.js'
import { parseBlock } from './formats/index.js'

// vitest runs with the frontend folder as cwd.
const guidePath = resolve(cwd(), '../backend/app/presentation/guide.py')
const source = readFileSync(guidePath, 'utf8')
const guide = source.match(/RENDER_GUIDE = """([\s\S]*?)"""/)[1]

describe('backend rendering guide examples', () => {
  const blocks = splitFences(guide).filter((s) => s.t === 'block')

  it('has one closed example per model-written block', () => {
    expect(blocks.map((b) => b.lang).sort()).toEqual(
      ['app', 'chart', 'choices', 'compare', 'diagram', 'diff', 'files', 'form', 'mermaid', 'stats', 'svg', 'timeline', 'ui'],
    )
    expect(blocks.every((b) => b.closed)).toBe(true)
  })

  it.each(['chart', 'compare', 'stats', 'timeline', 'choices', 'form', 'ui', 'diagram', 'mermaid', 'svg', 'app', 'diff', 'files'])('%s example parses with no warnings', (kind) => {
    const model = parseBlock(blocks.find((b) => b.lang === kind))
    expect(model.warnings).toEqual([])
    expect(model.title || model.question).toBeTruthy()
  })

  it('reads the expected content', () => {
    const byKind = Object.fromEntries(blocks.map((b) => [b.lang, parseBlock(b)]))
    expect(byKind.chart.rows).toHaveLength(3)
    expect(byKind.chart.columns).toEqual(['users', 'keyword', 'vector'])
    expect(byKind.compare.rows).toHaveLength(2)
    expect(byKind.stats.items).toHaveLength(2)
    expect(byKind.timeline.groups).toHaveLength(3)
    expect(byKind.choices.options).toHaveLength(2)
    expect(byKind.form.fields.map((f) => f.type)).toEqual(['text', 'select', 'checkbox'])
    expect(byKind.ui.label).toBe('Itinerary')
    expect(byKind.ui.nodes.map((n) => n.type)).toEqual(['grid', 'tabs', 'callout', 'row'])
    expect(byKind.ui.interactive).toBe(true)
    expect(byKind.mermaid.diagram).toBe('sequence')
    expect(byKind.diagram.type).toBe('architecture')
    expect(byKind.diagram.edges).toHaveLength(2)
    expect(byKind.svg.title).toBe('Request path')
    expect(byKind.app.code).toContain('<script>')
    expect(byKind.form.submit).toBe('Prepare config')
    expect([byKind.diff.added, byKind.diff.removed]).toEqual([1, 1])
    expect(byKind.files.files.map((f) => f.path)).toEqual(['package.json', 'src/index.js'])
  })
})
