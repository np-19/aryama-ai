import type { QuizQuestion } from '../Quiz';
import type { KnownWidgetNode, WidgetNodeData } from './WidgetRuntime';

const quizTitle = /\b(quiz|assessment|diagnostic)\b/i;

export function readLegacyQuiz(tree: WidgetNodeData | null, title: string) {
  const card = tree as KnownWidgetNode | null;
  if (card?.type !== 'card' || !quizTitle.test(`${title} ${card.title || ''}`)) return null;

  const nodes = (card.children ?? []) as KnownWidgetNode[];
  const first = nodes.findIndex((node) => node.type === 'segmented');
  const last = nodes.map((node) => node.type).lastIndexOf('segmented');
  if (first === -1) return null;

  const prefix = nodes.slice(0, first);
  const suffix = nodes.slice(last + 1);
  const isProse = (node: KnownWidgetNode) =>
    node.type === 'text' || node.type === 'caption' || node.type === 'title' ||
    node.type === 'callout' || node.type === 'divider' || node.type === 'spacer';
  if (![...prefix, ...suffix].every(isProse)) return null;

  const questions: QuizQuestion[] = [];
  const keys = new Set<string>();
  for (let index = first; index <= last; index += 1) {
    const node = nodes[index];
    if (node.type !== 'segmented') return null;
    const choices = node.options?.map((option) => option.label.trim()) ?? [];
    const earlier = nodes[index - 1];
    const precedingQuestion = earlier?.type === 'text' || earlier?.type === 'caption'
      ? earlier.text?.trim().replace(/^\d+[.)]\s+/, '')
      : undefined;
    const question = precedingQuestion?.endsWith('?') ? precedingQuestion : node.label?.trim();
    if (!question || choices.length < 2 || choices.some((choice) => !choice) || keys.has(node.key)) return null;
    if (index === first && question === precedingQuestion) prefix.pop();
    keys.add(node.key);
    questions.push({ question, choices });

    const next = nodes[index + 1];
    if (index < last && (next.type === 'text' || next.type === 'caption') && nodes[index + 2]?.type === 'segmented') {
      if (!next.text?.trim().endsWith('?')) return null;
      index += 1;
    }
  }
  return { questions, prefix, suffix, subtitle: card.subtitle };
}
