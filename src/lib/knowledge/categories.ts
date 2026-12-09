// Kept apart from knowledge.ts (server only) so pure code and tests can use it.
export const MEMORY_CATEGORIES = ["company", "brand", "products", "audience", "policy", "style", "fact", "other"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
