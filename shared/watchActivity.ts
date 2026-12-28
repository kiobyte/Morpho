import type { WatchActivityEvent } from './types.js';

/** Puts what just happened on top of the list. It takes the place of the line that says this file is being converted. */
export function withActivity(list: WatchActivityEvent[], event: WatchActivityEvent, limit: number): WatchActivityEvent[] {
  const isOutdated = (e: WatchActivityEvent) => e.id === event.id || (e.status === 'converting' && e.ruleId === event.ruleId && e.sourcePath === event.sourcePath);
  return [event, ...list.filter((e) => !isOutdated(e))].slice(0, limit);
}

export function needsReview(event: WatchActivityEvent): boolean {
  return event.status === 'done' && Boolean(event.warnings?.length);
}
