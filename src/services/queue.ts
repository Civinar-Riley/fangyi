import type { Entry, GlossaryTerm, ServiceConfig } from '../core/types';
import { translateOne } from './translation';

export type QueueState = 'idle' | 'running' | 'paused' | 'cancelled' | 'complete';
export interface QueueCallbacks {
  canWrite(item: Entry): boolean;
  onStart(item: Entry): void;
  onSuccess(item: Entry, translation: string): void;
  onError(item: Entry, message: string): void;
  onReset(item: Entry): void;
  onState(state: QueueState): void;
}

export class TranslationQueue {
  private pending: Entry[] = [];
  private controller?: AbortController;
  private working = false;
  private state: QueueState = 'idle';

  constructor(
    private config: ServiceConfig,
    private terms: GlossaryTerm[],
    private locale: string,
    private callbacks: QueueCallbacks,
    private translate = translateOne,
  ) {}

  start(entries: Entry[]) {
    if (this.working) return;
    this.pending = entries.map(entry => ({ ...entry }));
    this.setState('running');
    void this.drain();
  }

  pause() {
    if (this.state !== 'running') return;
    this.setState('paused');
    this.controller?.abort();
  }

  resume() {
    if (this.state !== 'paused') return;
    this.setState('running');
    if (!this.working) void this.drain();
  }

  cancel() {
    this.setState('cancelled');
    this.pending = [];
    this.controller?.abort();
  }

  private setState(state: QueueState) { this.state = state; this.callbacks.onState(state); }

  private async drain() {
    this.working = true;
    try {
      while (this.pending.length && this.state === 'running') {
        const item = this.pending.shift()!;
        if (!this.callbacks.canWrite(item)) continue;
        this.controller = new AbortController();
        this.callbacks.onStart(item);
        try {
          const translation = await this.translate(item, this.config, this.terms, this.locale, this.controller.signal);
          if (this.controller.signal.aborted) {
            this.callbacks.onReset(item);
            if ((this.state as QueueState) !== 'cancelled') this.pending.unshift(item);
          } else if (this.callbacks.canWrite(item)) this.callbacks.onSuccess(item, translation);
        } catch (error) {
          if (this.controller.signal.aborted) {
            this.callbacks.onReset(item);
            if ((this.state as QueueState) !== 'cancelled') this.pending.unshift(item);
          } else {
            const message = (error as Error).message;
            if (this.callbacks.canWrite(item)) this.callbacks.onError(item, message);
            if (/429|认证|访问被拒绝|网页无法访问|接口或模型不存在/.test(message)) this.setState('paused');
          }
        }
        this.controller = undefined;
      }
      if (this.state === 'running' && !this.pending.length) this.setState('complete');
    } finally {
      this.working = false;
      // A quick pause / resume may finish before fetch rejects the aborted request.
      if (this.state === 'running' && this.pending.length) void this.drain();
    }
  }
}
