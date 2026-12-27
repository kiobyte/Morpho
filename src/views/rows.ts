/** Every row in the list of files is this high. */
export const ROW = 60;
/** Rows that are ready above and below the visible ones, so that nothing is empty while scrolling. */
const SPARE = 6;
/** Scrolling changes the rows only every few of them. */
const STEP = 4;

/** The row that the visible part begins with, give or take a few. */
export const firstRow = (scrolled: number): number => Math.floor(Math.max(0, scrolled) / ROW / STEP) * STEP;

/** The rows worth having in the page: those near the visible part, and `inUse` wherever they are. */
export function rowsNear(count: number, first: number, height: number, inUse: number[]): number[] {
  const last = Math.min(count, first + STEP + Math.ceil(height / ROW) + SPARE);
  const from = Math.max(0, Math.min(first, count) - SPARE);
  const near = Array.from({ length: last - from }, (_, i) => from + i);
  const far = [...new Set(inUse)].filter((at) => at >= 0 && at < count && (at < from || at >= last));
  return [...near, ...far].sort((a, b) => a - b);
}

/** The files as they are shown: `front`, which are those that failed, come first, where they cannot be missed. */
export const withFirst = <T extends { id: string }>(items: T[], front: ReadonlySet<string>): T[] =>
  items.some((item) => front.has(item.id)) ? [...items.filter((item) => front.has(item.id)), ...items.filter((item) => !front.has(item.id))] : items;

/** The order of all files after `id` was moved among those shown. It goes next to the file that it lies next to now. */
export function moveInOrder(order: string[], shown: string[], id: string, front: ReadonlySet<string>): string[] {
  const at = shown.indexOf(id);
  const beside = [shown[at - 1], shown[at + 1]].findIndex((other) => other !== undefined && front.has(other) === front.has(id));
  if (at < 0 || beside < 0) return order;
  const rest = order.filter((other) => other !== id);
  return moveTo(order, id, beside === 0 ? rest.indexOf(shown[at - 1]) + 1 : rest.indexOf(shown[at + 1]));
}

/** The order after `id` was dragged to the place `to`. The rows in between move up, also those that are not in the page. */
export function moveTo(ids: string[], id: string, to: number): string[] {
  if (to < 0) return ids;
  const rest = ids.filter((other) => other !== id);
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}
