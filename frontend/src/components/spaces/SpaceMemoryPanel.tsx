import { useQueryClient } from '@tanstack/react-query';
import { MemoryManager } from '../memory/MemoryManager';
import { useSpaceMemory } from '../../hooks/useMemories';
import { SettingsRow } from '../settings/SettingsRow';
import { Select } from '../ui/Field';
import { Button } from '../ui/Button';
import type { Space } from '../../types/api';

interface LearningProgressItem {
  topic: string;
  section?: string;
  level: string;
  next?: string;
  next_step?: string;
}

interface SpaceMemoryData {
  mode?: 'default' | 'space' | 'off';
  progress?: LearningProgressItem[];
}

export interface SpaceMemoryPanelProps {
  space: Space;
}

export const SpaceMemoryPanel = ({ space }: SpaceMemoryPanelProps) => {
  const queryClient = useQueryClient();
  const { query, update } = useSpaceMemory(space.id);
  const data = query.data as SpaceMemoryData | undefined;
  return (
    <>
      <section className="settings-group" aria-labelledby="space-memory-heading">
        <h4 id="space-memory-heading">Space memory</h4>
        {query.isError ? (
          <div className="settings-rows settings-status" role="alert">
            <p>Could not load Space memory.</p>
            <Button variant="outline" onClick={() => query.refetch()}>Retry</Button>
          </div>
        ) : (
          <div className="settings-rows">
            <SettingsRow
              className="settings-default-model"
              title="Memory in this Space"
              titleId="space-memory-mode-label"
              description="Account settings also apply. Space only keeps automatic learning and recall within this Space."
            >
              <Select
                id="space-memory-mode"
                aria-labelledby="space-memory-mode-label"
                size="lg"
                disabled={query.isLoading || update.isPending}
                value={data?.mode ?? 'default'}
                onChange={(mode) => update.mutate(String(mode) as 'default' | 'space' | 'off', {
                  onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['space-progress', space.id] }),
                })}
                options={[
                  { value: 'default', label: 'Global and Space memory' },
                  { value: 'space', label: 'Space only' },
                  { value: 'off', label: 'Off' }
                ]}
              />
            </SettingsRow>
            {(data?.progress?.length ?? 0) > 0 && (
              <div className="border-t border-line px-4 py-3">
                <details>
                  <summary className="cursor-pointer text-small font-medium text-ink">Learning progress</summary>
                  {data?.progress?.map(({ topic, section, level, next, next_step }) => {
                    const nextText = next_step || next;
                    return (
                      <div key={topic} className="mt-2 text-small text-muted">
                        <span className="font-medium text-ink">{topic}</span>
                        {section ? ` (${section})` : ''} · {level}
                        {nextText && <p>Next · {nextText}</p>}
                      </div>
                    );
                  })}
                </details>
              </div>
            )}
          </div>
        )}
      </section>
      <section className="settings-group settings-memory" aria-labelledby="space-saved-memory-heading">
        <h4 id="space-saved-memory-heading">Saved facts</h4>
        <MemoryManager spaceId={space.id} spaceName={space.name} />
      </section>
    </>
  );
};
