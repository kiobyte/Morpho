import type { EventEmitter } from 'node:events';
import type { RequestHandler, Response } from 'express';
import type { LiveEvent } from '../shared/types.js';

/** A job that takes longer than this gives its connection back. */
const ANSWER_AT_ONCE_MS = 250;
/** Answers are asked for as soon as they are there, so older ones than these belong to windows that are gone. */
const KEPT_ANSWERS = 100;
const HEARTBEAT_MS = 20_000;
/** Only a listener that hangs leaves this much unread. */
const MAX_UNREAD_BYTES = 512 * 1024;

/** One that stopped reading is cut off, or its events would pile up in memory. It can connect again. */
export function openEventStream(res: Response): (event: unknown) => void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const write = (text: string) => {
    if (res.writableLength > MAX_UNREAD_BYTES) res.destroy();
    else res.write(text);
  };
  const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
  heartbeat.unref();
  res.on('close', () => clearInterval(heartbeat));
  return (event) => write(`data: ${JSON.stringify(event)}\n\n`);
}

/**
 * A browser opens at most six connections to one server, for all windows together, and a conversion can take an hour.
 * So each window gets everything that goes on over a single stream, and long jobs do not keep their request open:
 * with "Prefer: respond-async" it is answered with 202, and the real answer waits to be fetched.
 */
export class LiveEvents {
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  /** By job; `null` while it is running. */
  private readonly answers = new Map<string, { status: number; body: unknown } | null>();

  send(event: LiveEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  readonly stream: RequestHandler = (_req, res) => {
    const listener = openEventStream(res);
    this.listeners.add(listener);
    res.on('close', () => this.listeners.delete(listener));
  };

  readonly answer: RequestHandler<{ jobId: string }> = (req, res) => {
    const { jobId } = req.params;
    const answer = this.answers.get(jobId);
    if (answer) res.status(answer.status).json(answer.body);
    else if (answer === null) res.status(202).json({ jobId });
    else res.status(404).json({ error: '内容不存在' });
  };

  /** Goes in front of the handler of a job, which answers with `res.json` as always. */
  job<Params>(progress?: EventEmitter): RequestHandler<Params> {
    return (req, res, next) => {
      const id: unknown = req.body.jobId ?? req.body.runId;
      if (req.get('Prefer') !== 'respond-async' || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(id)) return next();

      // The result comes with the answer, and can be long
      const forward = (event: object) => this.send({ type: 'progress', id, data: { ...event, result: undefined } });
      progress?.on(id, forward);
      const json = res.json.bind(res);
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        this.answers.set(id, null);
        res.status(202);
        json({ jobId: id });
        res.status(200); // has been sent; from here on it is the status of the answer to keep
      }, ANSWER_AT_ONCE_MS);
      res.json = (body) => {
        clearTimeout(timer);
        progress?.off(id, forward);
        if (!late) return json(body);
        this.keep(id, { status: res.statusCode, body });
        return res;
      };
      next();
    };
  }

  private keep(id: string, answer: { status: number; body: unknown }): void {
    this.answers.delete(id); // so that the newest is always the last
    this.answers.set(id, answer);
    for (const [old, kept] of this.answers) {
      if (this.answers.size <= KEPT_ANSWERS) break;
      if (kept) this.answers.delete(old);
    }
    this.send({ type: 'answer', id });
  }
}
