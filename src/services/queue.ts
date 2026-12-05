import type { Entry, GlossaryTerm, ServiceConfig } from '../core/types';
import { BatchFormatError, partitionTranslationEntries, translateBatch, translateOne, type TranslationCorrection } from './translation';

export type QueueState = 'idle' | 'running' | 'cooldown' | 'paused' | 'cancelled' | 'complete';
export interface QueueCallbacks {
  canWrite(item: Entry): boolean;
  onStart(item: Entry): void;
  onSuccess(item: Entry, translation: string): void;
  onError(item: Entry, message: string): void;
  onReset(item: Entry): void;
  onState(state: QueueState, retryAt?: number): void;
  onBatchFallback?(): void;
}

interface Work {
  items: Entry[];
  correction?: TranslationCorrection;
}

export class TranslationQueue {
  private pending: Work[] = [];
  private active = new Map<AbortController, Work>();
  private state: QueueState = 'idle';
  private retryAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private singleOnly = false;

  constructor(
    private config: ServiceConfig,
    private terms: GlossaryTerm[],
    private locale: string,
    private callbacks: QueueCallbacks,
    private translate = translateOne,
    private batch = translateBatch,
    private targetLocale = 'zh_cn',
  ) {}

  start(entries: Entry[]) {
    if (this.active.size || ['running', 'paused', 'cooldown'].includes(this.state)) return;
    this.clearTimer();
    this.retryAt = 0;
    this.singleOnly = false;
    this.pending = partitionTranslationEntries(entries.map(entry => ({ ...entry })), this.config).map(items => ({ items }));
    this.setState('running');
    this.pump();
  }

  pause() {
    if (this.state !== 'running' && this.state !== 'cooldown') return;
    this.clearTimer();
    this.setState('paused');
    this.abortActive();
  }

  resume() {
    if (this.state !== 'paused') return;
    if (this.retryAt > Date.now()) this.cooldown();
    else { this.setState('running'); this.pump(); }
  }

  cancel() {
    this.clearTimer();
    this.retryAt = 0;
    this.pending = [];
    this.setState('cancelled');
    this.abortActive();
  }

  private setState(state: QueueState) {
    this.state = state;
    if (state === 'cooldown') this.callbacks.onState(state, this.retryAt);
    else this.callbacks.onState(state);
  }

  private clearTimer() { clearTimeout(this.timer); this.timer = undefined; }
  private abortActive() { for (const controller of this.active.keys()) controller.abort(); }

  private cooldown() {
    this.clearTimer();
    this.setState('cooldown');
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.state !== 'cooldown') return;
      this.retryAt = 0;
      this.setState('running');
      this.pump();
    }, Math.max(0, this.retryAt - Date.now()));
  }

  private pump() {
    if (this.state !== 'running') return;
    const concurrency = Number.isInteger(this.config.concurrency) ? Math.max(1, Math.min(8, this.config.concurrency)) : 3;
    while (this.state === 'running' && this.active.size < concurrency && this.pending.length) {
      const work = this.pending.shift()!;
      work.items = work.items.filter(item => this.callbacks.canWrite(item));
      if (!work.items.length) continue;
      if (this.singleOnly && work.items.length > 1) {
        this.pending.unshift(...work.items.map(item => ({ items: [item] })));
        continue;
      }
      void this.run(work);
    }
    if (this.state === 'running' && !this.pending.length && !this.active.size) this.setState('complete');
  }

  private retry(work: Work) {
    for (const item of work.items) this.callbacks.onReset(item);
    if (this.state !== 'cancelled' && work.items.length) this.pending.unshift({ ...work, items: [...work.items] });
  }

  private async run(work: Work) {
    const controller = new AbortController();
    this.active.set(controller, work);
    try {
      for (const item of work.items) {
        controller.signal.throwIfAborted();
        this.callbacks.onStart(item);
      }
      controller.signal.throwIfAborted();
      const results = work.items.length === 1
        ? [{ id: work.items[0].id, translation: await this.translate(work.items[0], this.config, this.terms, this.locale, controller.signal, work.correction, this.targetLocale) }]
        : await this.batch(work.items, this.config, this.terms, this.locale, controller.signal, this.targetLocale);
      controller.signal.throwIfAborted();
      const byId = new Map(results.map(result => [result.id, result]));
      for (const item of [...work.items]) {
        controller.signal.throwIfAborted();
        work.items = work.items.filter(pending => pending.id !== item.id);
        if (!this.callbacks.canWrite(item)) continue;
        const result = byId.get(item.id)!;
        if (result.correction) {
          this.pending.push({ items: [item], correction: result.correction });
          this.callbacks.onReset(item);
        } else if (result.error !== undefined) this.callbacks.onError(item, result.error);
        else this.callbacks.onSuccess(item, result.translation!);
      }
    } catch (error) {
      if (controller.signal.aborted) this.retry(work);
      else if (error instanceof BatchFormatError && work.items.length > 1) {
        this.singleOnly = true;
        this.retry(work);
        this.callbacks.onBatchFallback?.();
      } else {
        const message = (error as Error).message;
        if (/429/.test(message)) {
          this.retryAt = Date.now() + 15000;
          this.cooldown();
          this.retry(work);
          this.abortActive();
        } else {
          for (const item of work.items) if (this.callbacks.canWrite(item)) this.callbacks.onError(item, message);
          work.items = [];
          if (/认证|访问被拒绝|网页无法访问|接口或模型不存在/.test(message)) this.pause();
        }
      }
    } finally {
      this.active.delete(controller);
      this.pump();
    }
  }
}
