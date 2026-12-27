import type { Box } from './wheelPlacement';

/** Where the main window was when it was last closed, and how far the page was zoomed in. */
export type WindowState = Partial<Box> & { maximized?: boolean; zoom?: number };

const USUAL = { width: 1340, height: 840 };
const LEAST = { width: 980, height: 640 };

export function readWindowState(text: string | null): WindowState {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text ?? '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object') return {};
  const state: WindowState = {};
  for (const key of ['x', 'y', 'width', 'height', 'zoom'] as const) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) state[key] = raw[key];
  }
  if (raw.maximized === true) state.maximized = true;
  return state;
}

/** The least size of the window. A small laptop at 150% has fewer pixels than the page is made for, and all of it has to fit. */
export function leastSize(areas: Box[]): [width: number, height: number] {
  return [Math.min(LEAST.width, ...areas.map((area) => area.width)), Math.min(LEAST.height, ...areas.map((area) => area.height))];
}

const overlapOf = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** The place the window had last, or the middle of the main screen when that place is on a screen that is gone. */
export function placeWindow(state: WindowState, primary: Box, areas: Box[]): { bounds: Partial<Box>; maximized: boolean } {
  const maximized = state.maximized === true;
  const { x, y, width = USUAL.width, height = USUAL.height } = state;
  const last = x === undefined || y === undefined ? null : { x, y, width, height };
  const area = last && areas.filter((a) => overlapOf(a, last) > 0).sort((a, b) => overlapOf(b, last) - overlapOf(a, last))[0];
  const room = area || primary;
  const size = { width: Math.min(width, room.width), height: Math.min(height, room.height) };
  if (!area || !last) return { bounds: size, maximized };
  const within = (at: number, length: number, from: number, all: number) => Math.round(Math.max(from, Math.min(at, from + all - length)));
  return { bounds: { ...size, x: within(last.x, size.width, area.x, area.width), y: within(last.y, size.height, area.y, area.height) }, maximized };
}
