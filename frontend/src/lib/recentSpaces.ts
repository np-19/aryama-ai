export const RECENT_SPACE_LIMIT = 5;

export interface SpaceWithActivity {
  latest_chat?: { id: string } | null;
  updated_at?: string;
  activity_at: string;
}

export const orderSpacesByActivity = <T extends SpaceWithActivity>(
  spaces: T[],
  pendingDeletes: Set<string>
): T[] =>
  spaces
    .map((space) =>
      space.latest_chat?.id && pendingDeletes.has(space.latest_chat.id)
        ? { ...space, latest_chat: null, activity_at: space.updated_at ?? space.activity_at }
        : space
    )
    .sort((left, right) => Date.parse(right.activity_at) - Date.parse(left.activity_at));
