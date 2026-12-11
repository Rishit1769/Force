/** `.ts` when run from a checkout, `.js` in the compiled package. */
export const SOURCE_EXT = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
