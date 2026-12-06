import type { Archive, Entry, ExportMode, Project } from './types';
import { ORIGIN_LABELS, resolveValue } from './project';
import { carriedEntries, EXPORT_MODE_NAMES, exportAction, exportEntries, type ExportAction } from './export';
import { entryWarnings, validateEntry } from './validation';
import { languageName, targetLocaleOf } from './locales';

export type ReportOutcome = 'written' | 'carried' | 'missing' | 'problem' | 'unselected' | 'skipped';
export interface ReportRow {
  entry: Entry;
  outcome: ReportOutcome;
  action: ExportAction | '';
  /** 必须处理的问题；选中写入的条目不会有，否则导出已被阻止。 */
  blocking: string[];
  /** 建议复核，不阻止导出。 */
  advice: string[];
}
export interface ReportInput {
  project: Project;
  mode: ExportMode;
  fileName: string;
  /** 合并或改包所用的原包。 */
  base?: Archive;
  /** 目标版本、CFPA 项目名称等本次导出的设置。 */
  settings: string[];
  /** 本次导出时用户已确认或须知的事项。 */
  confirmations: string[];
}

const OUTCOME_LABELS: Record<Exclude<ReportOutcome, 'written' | 'carried'>, string> = { missing: '已选，没有译文', problem: '有问题，未选中', unselected: '未选中', skipped: '旧版本条目，未写入' };
const originName = (entry: Entry) => {
  const { origin } = resolveValue(entry);
  return (origin === 'personal-dict' ? entry.personalDictName : origin === 'community-dict' ? entry.communityDictName : undefined) || ORIGIN_LABELS[origin];
};

/** 与导出使用同一组条目规则：选中写入、沿用写回、缺项、有问题、未选中、不写入。 */
export function reportRows({ project, mode, base }: ReportInput): ReportRow[] {
  const scoped = mode === 'cfpa' ? { ...project, entries: project.entries.filter(entry => !entry.orphan) } : project;
  const locale = targetLocaleOf(project);
  const written = new Set(exportEntries(scoped, mode === 'cfpa' ? 'new' : mode).map(entry => entry.id));
  const carried = new Set(mode === 'new' ? carriedEntries(scoped).map(entry => entry.id) : []);
  const outcome = (entry: Entry): ReportOutcome => {
    if (written.has(entry.id)) return 'written';
    if (carried.has(entry.id)) return 'carried';
    if (entry.selected && resolveValue(entry).origin === 'missing') return 'missing';
    if (entry.orphan) return 'skipped';
    return validateEntry(entry, undefined, locale).length ? 'problem' : 'unselected';
  };
  return scoped.entries.filter(entry => mode === 'quests' ? !!entry.ftbQuest : !entry.ftbQuest).map(entry => {
    const result = outcome(entry);
    const delivered = result === 'written' || result === 'carried';
    return {
      entry, outcome: result,
      action: result === 'written' ? exportAction(entry, base, locale) : '',
      // 沿用的旧条目不经过导出前检查，这里如实列出问题。
      blocking: result === 'carried' || result === 'problem' ? validateEntry(entry, undefined, locale) : [],
      advice: result === 'missing' ? entry.status === 'error' && entry.error ? [entry.error] : [] : delivered || result === 'unselected' ? entryWarnings(entry, undefined, locale) : [],
    };
  });
}

export function reportTotals(rows: ReportRow[]) {
  const count = (outcome: ReportOutcome) => rows.filter(row => row.outcome === outcome).length;
  const action = (value: ExportAction) => rows.filter(row => row.outcome === 'written' && row.action === value).length;
  const origins = new Map<string, number>();
  for (const row of rows) {
    if (row.outcome === 'written') origins.set(originName(row.entry), (origins.get(originName(row.entry)) || 0) + 1);
  }
  return {
    total: rows.length, written: count('written'), carried: count('carried'), added: action('新增'), overwritten: action('覆盖'), kept: action('保留'),
    missing: count('missing'), problem: count('problem'), unselected: count('unselected'), skipped: count('skipped'),
    advice: rows.filter(row => row.advice.length).length, origins: [...origins],
  };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const empty = '<span class="empty">—</span>';
const cell = (value: string) => `<td class="text">${value ? escapeHtml(value) : empty}</td>`;
const entryCells = (entry: Entry) => `<td>${escapeHtml(entry.namespace)}</td><td class="key"><code>${escapeHtml(entry.key)}</code></td>`;
const issues = (row: ReportRow) => row.blocking.length || row.advice.length
  ? `<ul class="issues">${row.blocking.map(item => `<li class="bad">${escapeHtml(item)}</li>`).join('')}${row.advice.map(item => `<li class="warn">${escapeHtml(item)}</li>`).join('')}</ul>` : empty;

/** 可单独发给他人复核的网页：概览、确认结果、写入的译文和未写入的条目都取自本次导出的同一组条目。 */
export function buildReport(input: ReportInput): string {
  const { project, mode, fileName, settings, confirmations } = input;
  const rows = reportRows(input);
  const totals = reportTotals(rows);
  const targetLocale = targetLocaleOf(project);
  const delivered = rows.filter(row => row.outcome === 'written' || row.outcome === 'carried');
  const pending = rows.filter(row => row.outcome !== 'written' && row.outcome !== 'carried');
  // Selected entries passed the export checks; carried and pending entries are reported as they are.
  const blocking = rows.filter(row => row.outcome !== 'written' && row.blocking.length).length;
  const stat = (label: string, value: number, tone = '') => `<div class="${tone}"><span>${label}</span><b>${value.toLocaleString('zh-CN')}</b></div>`;
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light">
<title>${escapeHtml(project.name)} 汉化审核报告</title>
<style>
:root { color-scheme: light; --ink: #1c2430; --muted: #5b6675; --line: #d8dee8; --soft: #f2f5fa; --ok: #2f6b3a; --warn: #8a5a00; --bad: #a3272b; }
* { box-sizing: border-box; }
body { margin: 0; padding: 28px 24px 48px; color: var(--ink); background: #fff; font: 15px/1.65 system-ui, 'Microsoft YaHei', 'PingFang SC', sans-serif; }
main { max-width: 1280px; margin: 0 auto; }
h1 { font-size: 24px; margin: 0; }
h2 { font-size: 17px; margin: 30px 0 10px; }
p { margin: 6px 0; }
.meta, .empty { color: var(--muted); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 14px 0; }
.stats div { border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; }
.stats span { display: block; color: var(--muted); font-size: 13px; }
.stats b { font-size: 22px; }
.stats .ok b { color: var(--ok); }
.stats .bad b { color: var(--bad); }
.stats .warn b { color: var(--warn); }
ul { margin: 6px 0; padding-left: 22px; }
table { border-collapse: collapse; width: 100%; border: 1px solid var(--line); }
th, td { border: 1px solid var(--line); padding: 6px 9px; text-align: left; vertical-align: top; }
th { background: var(--soft); white-space: nowrap; }
td.text { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 180px; }
td.key { overflow-wrap: anywhere; min-width: 160px; }
code { font: 13px/1.6 ui-monospace, Consolas, monospace; }
.tag { display: inline-block; border: 1px solid var(--line); border-radius: 4px; padding: 0 6px; font-size: 13px; white-space: nowrap; }
.tag.ok { color: var(--ok); border-color: var(--ok); }
.tag.bad { color: var(--bad); border-color: var(--bad); }
ul.issues { margin: 0; padding-left: 16px; }
ul.issues .bad { color: var(--bad); }
ul.issues .warn { color: var(--warn); }
header, .stats { overflow-wrap: anywhere; }
.table-wrap { overflow-x: auto; }
@media print { body { padding: 0; } h2 { break-after: avoid; } tr { break-inside: avoid; } .table-wrap { overflow: visible; } }
</style></head>
<body><main>
<header>
<h1>汉化审核报告</h1>
<p class="meta"><b>${escapeHtml(project.name)}</b> ${escapeHtml(project.modInfo.version)} · ${escapeHtml(project.modFile.name)} · ${escapeHtml(project.sourceLocale)} → ${escapeHtml(languageName(targetLocale))}（${escapeHtml(targetLocale)}）</p>
<p class="meta">${escapeHtml(EXPORT_MODE_NAMES[mode])} · ${escapeHtml(fileName)} · 生成于 ${escapeHtml(new Date().toLocaleString('zh-CN', { hour12: false }))} · 方译</p>
</header>
<h2>概览</h2>
<p>本次范围 ${totals.total} 条：${mode === 'quests' ? '任务书条目' : '语言与手册条目'}。</p>
<div class="stats">${stat('写入的译文', delivered.length, 'ok')}${stat('其中沿用旧版本条目', totals.carried)}${stat('缺项', totals.missing, totals.missing ? 'bad' : '')}${stat('有问题，未写入', totals.problem, totals.problem ? 'bad' : '')}${stat('未选中', totals.unselected)}${stat('建议复核', totals.advice, totals.advice ? 'warn' : '')}</div>
<p>写入动作：新增 ${totals.added} · 覆盖 ${totals.overwritten} · 保留 ${totals.kept}。</p>
<p>写入译文的来源：${totals.origins.length ? totals.origins.map(([name, count]) => `${escapeHtml(name)} ${count}`).join(' · ') : '无'}。</p>
${settings.map(item => `<p>${escapeHtml(item)}</p>`).join('')}
<h2>确认结果</h2>
${confirmations.length ? `<ul>${confirmations.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p class="empty">没有需要额外确认的事项。</p>'}
<p>选中写入的译文均通过必须处理的检查；${blocking ? `其余条目中有 ${blocking} 条存在必须处理的问题，见表格。` : '其余条目也没有必须处理的问题。'}</p>
<h2>写入的译文（${delivered.length}）</h2>
${delivered.length ? `<div class="table-wrap"><table><thead><tr><th>操作</th><th>命名空间</th><th>翻译键</th><th>原文</th><th>译文</th><th>来源</th><th>问题</th></tr></thead><tbody>${delivered.map(row => `<tr><td>${row.outcome === 'carried' ? '<span class="tag" title="当前源语言已没有这个键，新建资源包时沿用其已有译文">沿用旧条目</span>' : `<span class="tag ok">${row.action}</span>`}</td>${entryCells(row.entry)}${cell(row.entry.source)}${cell(resolveValue(row.entry).value)}<td>${escapeHtml(originName(row.entry))}</td><td>${issues(row)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">本次没有写入译文。</p>'}
<h2>未写入的条目（${pending.length}）</h2>
${pending.length ? `<div class="table-wrap"><table><thead><tr><th>原因</th><th>命名空间</th><th>翻译键</th><th>原文</th><th>当前译文</th><th>问题</th></tr></thead><tbody>${pending.map(row => {
  const current = resolveValue(row.entry);
  return `<tr><td><span class="tag ${row.outcome === 'missing' || row.outcome === 'problem' ? 'bad' : ''}">${OUTCOME_LABELS[row.outcome as keyof typeof OUTCOME_LABELS]}</span></td>${entryCells(row.entry)}${cell(row.entry.source)}${current.origin === 'missing' ? `<td class="text">${empty}</td>` : cell(current.value)}<td>${issues(row)}</td></tr>`;
}).join('')}</tbody></table></div>` : '<p class="empty">范围内的条目已全部写入。</p>'}
${project.issues.length ? `<h2>文件识别提示（${project.issues.length}）</h2><ul>${project.issues.map(issue => `<li><code>${escapeHtml(issue.path)}</code>：${escapeHtml(issue.message)}</li>`).join('')}</ul>` : ''}
</main></body>
</html>
`;
}
