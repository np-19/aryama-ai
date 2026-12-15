export const RECENT_SPACE_LIMIT = 5;

export const orderSpacesByActivity = (spaces, pendingDeletes) =>
  spaces.map((space) => pendingDeletes.has(space.latest_chat?.id)
    ? { ...space, latest_chat: null, activity_at: space.updated_at }
    : space
  ).sort((left, right) => Date.parse(right.activity_at) - Date.parse(left.activity_at));
