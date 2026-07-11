/**
 * Deterministic progressive display. 877 cards are never rendered at once; we
 * show a fixed-size page and grow it on demand. No virtualization dependency.
 */
export const PAGE_SIZE = 60;

export function visibleSlice<T>(items: readonly T[], visibleCount: number): T[] {
  return items.slice(0, Math.max(0, visibleCount));
}

export function remainingCount(total: number, visibleCount: number): number {
  return Math.max(0, total - Math.max(0, visibleCount));
}
