import { MemoryManager } from '../memory/MemoryManager';

export const SpaceMemoryPanel = ({ space }) => (
  <section className="settings-group settings-memory">
    <p className="mb-4 text-small text-muted">
      To use a fact in every chat, move it to global memory with the arrow button.
    </p>
    <MemoryManager spaceId={space.id} spaceName={space.name} />
  </section>
);
