/** Shape of the ids that become repo path segments (post and image uuids). */
const UUID_SHAPE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `value` has the 8-4-4-4-12 hex shape of a uuid. Post and image ids
 * become repository path segments, so anything a client sends must pass this
 * before it is used in a path.
 */
export function isUuid(value: unknown): value is string {
    return typeof value === "string" && UUID_SHAPE.test(value);
}
