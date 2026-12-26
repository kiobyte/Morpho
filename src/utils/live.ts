import type { LiveEvent } from '../../shared/types';

/** `null` means that the stream has just been opened, perhaps again: anything may have happened before. */
type Listener = (event: LiveEvent | null) => void;

const REOPEN_MS = 2000;
/** In case the stream says nothing. */
const ASK_AGAIN_MS = 20_000;
const MAX_MISSES = 5;

const listeners = new Set<Listener>();
let stream: EventSource | null = null;
let reopening: ReturnType<typeof setTimeout> | undefined;

function open(): void {
  const source = new EventSource('/api/events');
  stream = source;
  source.onopen = () => listeners.forEach((listener) => listener(null));
  source.onmessage = (e) => {
    const event = JSON.parse(e.data) as LiveEvent;
    listeners.forEach((listener) => listener(event));
  };
  source.onerror = () => {
    // After a cut it connects again by itself, but not after an answer that is no stream
    if (source.readyState === EventSource.CLOSED) reopening = setTimeout(open, REOPEN_MS);
  };
}

/**
 * Everything that goes on, over one connection for the whole window: a browser opens at most six to one server,
 * and what else the window asks for would have to wait. It is only open while somebody listens.
 */
export function listen(listener: Listener): () => void {
  listeners.add(listener);
  if (!stream) open();
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    clearTimeout(reopening);
    stream?.close();
    stream = null;
  };
}

/** Sends a job, which has its id in the body, and waits for the answer without keeping a connection open for it. */
export async function runJob<Progress>(url: string, id: string, body: object, onProgress?: (progress: Progress) => void, signal?: AbortSignal): Promise<Response> {
  let news = false;
  let wake = () => {};
  const ask = () => {
    news = true;
    wake();
  };
  const stop = listen((event) => {
    if (!event || (event.type === 'answer' && event.id === id)) ask();
    else if (event.type === 'progress' && event.id === id) onProgress?.(event.data as Progress);
  });
  signal?.addEventListener('abort', ask);
  try {
    let res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'respond-async' },
      signal,
      body: JSON.stringify(body),
    });
    let misses = 0;
    while (res.status === 202) {
      if (!news) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, misses > 0 ? 1000 : ASK_AGAIN_MS);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      news = false;
      try {
        res = await fetch(`/api/answers/${id}`, { signal });
        misses = 0;
      } catch (err) {
        // The job goes on while a laptop that has just woken up refuses connections
        if (signal?.aborted || ++misses === MAX_MISSES) throw err;
      }
    }
    return res;
  } finally {
    stop();
  }
}
