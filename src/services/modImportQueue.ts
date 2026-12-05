import { readMod, sourceLocales } from '../core/archives';
import { createProject } from '../core/project';
import { validLocale } from '../core/locales';
import type { Project } from '../core/types';
import type { ModQueueItem, QueueInput } from '../core/modQueue';

type ImportState = 'idle' | 'running' | 'paused' | 'cancelled' | 'complete';
interface Options {
  sourceLocale: string;
  targetLocale: string;
  onItem(item: ModQueueItem): void;
  onState(state: ImportState): void;
  reuse?(project: Project): Project;
}

export class ModImportQueue {
  readonly items: ModQueueItem[];
  private inputs = new Map<string, QueueInput>();
  private state: ImportState = 'idle';
  private generation = 0;
  private draining?: Promise<void>;

  constructor(inputs: QueueInput[], private options: Options) {
    if (!validLocale(options.sourceLocale) || !validLocale(options.targetLocale) || options.sourceLocale === options.targetLocale) throw new Error('请确认有效且不同的源语言和目标语言。');
    this.items = inputs.map(input => {
      const id = crypto.randomUUID();
      this.inputs.set(id, input);
      return { id, name: input.name, path: input.path, status: 'pending', selected: true };
    });
  }

  start(): Promise<void> {
    if (this.state === 'paused') return this.draining || Promise.resolve();
    if (this.draining) return this.draining;
    this.setState('running');
    const generation = this.generation;
    this.draining = this.drain(generation).finally(() => {
      this.draining = undefined;
      if (this.state === 'running' && this.items.some(item => item.status === 'pending')) void this.start();
    });
    return this.draining;
  }

  pause() { if (this.state === 'running') this.setState('paused'); }
  resume() {
    if (this.state !== 'paused') return;
    this.setState('running');
    if (!this.draining) void this.start();
  }
  cancel() {
    this.generation++;
    this.setState('cancelled');
    for (const item of this.items.filter(item => item.status === 'pending' || item.status === 'reading')) this.update(item.id, { status: 'cancelled' });
  }
  async retry(id: string): Promise<void> {
    if (this.state === 'running' || this.state === 'paused') return;
    if (this.draining) { await this.draining; return this.retry(id); }
    const item = this.items.find(item => item.id === id);
    if (!item || !['error', 'cancelled'].includes(item.status)) return;
    if (!this.inputs.has(id)) throw new Error('原文件已释放，请重新选择这个模组。');
    this.update(id, { status: 'pending', error: undefined });
    await this.start();
  }

  private setState(state: ImportState) { this.state = state; this.options.onState(state); }
  private update(id: string, changes: Partial<ModQueueItem>) {
    const index = this.items.findIndex(item => item.id === id);
    this.items[index] = { ...this.items[index], ...changes };
    this.options.onItem(this.items[index]);
  }
  private async drain(generation: number) {
    while (this.state === 'running' && this.generation === generation) {
      const item = this.items.find(item => item.status === 'pending');
      if (!item) { this.setState('complete'); return; }
      this.update(item.id, { status: 'reading', error: undefined });
      try {
        const archive = await readMod(await this.inputs.get(item.id)!.read());
        if (this.generation !== generation) return;
        if (!sourceLocales(archive).includes(this.options.sourceLocale)) {
          const details = archive.issues.map(issue => `${issue.path}：${issue.message}`).join('\n');
          throw new Error(`没有找到源语言 ${this.options.sourceLocale}。${details ? '\n' + details : '请确认所选源语言；整合包清单中的依赖不会自动下载。'}`);
        }
        let project = createProject(archive, this.options.sourceLocale, undefined, this.options.targetLocale);
        if (!project.entries.some(entry => !entry.orphan)) throw new Error('没有可编辑的语言或任务书条目，请检查本批源语言。');
        if (this.options.reuse) project = this.options.reuse(project);
        this.inputs.delete(item.id);
        this.update(item.id, { status: 'ready', project, error: undefined });
      } catch (error) {
        if (this.generation !== generation) return;
        this.update(item.id, { status: 'error', error: item.path + '：' + (error as Error).message });
      }
    }
  }
}
