import { BookOpen, FolderArchive, Languages, ShieldCheck } from 'lucide-react';
import { Modal } from './Modal';

const guides = [
  ['语言文件和翻译键', <>标准路径是 <code>assets/命名空间/lang/语言.json</code>。例如 <code>assets/example/lang/zh_cn.json</code>。左侧的 <code>item.example.steel</code> 是游戏查找文本的键；右侧的“钢”才是译文。通常只改译文，不改键、目录和命名空间。写死在代码里的文字不在本工具的汉化范围内。</>],
  ['占位符必须完整保留', <>原文 <code>Stored: %s / %s</code> 可以译成 <code>已储存：%s / %s</code>。<code>%1$s</code> 代表按位置取值，不要拆开或改成全角符号。自动翻译和手动编辑后都会核对占位符；损坏的条目需要修正或取消选择后才能导出。</>],
  ['颜色、样式和重置', <>颜色按钮写入 <code>§0</code> 到 <code>§f</code>。粗体为 <code>§l</code>、斜体 <code>§o</code>、下划线 <code>§n</code>、删除线 <code>§m</code>、重置 <code>§r</code>。选中文字后使用按钮会在选区前后插入代码；没有选区时插入到光标处。颜色码会重置已有样式。示例：<code>§a绿色文字§r 普通文字</code>。网页只提供示意预览，实际效果取决于游戏中的显示位置。</>],
  ['换行、引号和反斜杠', <>编辑框中可直接输入换行、双引号和反斜杠；导出时会自动做 JSON 转义。原始 JSON 中的 <code>\n</code> 代表换行、<code>\"</code> 代表引号、<code>\\</code> 代表一个反斜杠。如果在编辑框中直接输入反斜杠和 n，会导出为字面文字，不会替你当作换行。</>],
  ['术语表和人工校对', <>在“术语表”中每行填写“原词 = 译名”。用户同名词条覆盖内置词条。翻译服务收到约束后，工具仍会检查指定译名是否出现；不符合会标记问题。机器结果需要结合游戏语境校对。编辑器会标明中文来自模组、资源包、机器还是人工。</>],
  ['新建资源包', <>在“导出”中选择“新建资源包”，确认目标游戏版本、下载文件名、说明和图标。当前内置适配 1.20.3–1.20.4 与 1.21–1.21.1；其他版本的元数据规则不在已适配范围。高级配置可以直接编辑 <code>pack.mcmeta</code>，基础说明会同步显示。</>],
  ['合并现有汉化包', <>导入完整资源包 ZIP 后，它的中文会立即参与补缺。默认优先保留导入包译文；冲突详情可以逐条选来源，也可以批量采用选中范围的资源包或模组译文。合并只更新确认的条目，保留其他模组、其他语言、材质与未修改的配置。下载的是新文件。</>],
  ['在游戏里启用', <>将导出的 ZIP 放进对应游戏实例的 <code>resourcepacks</code> 文件夹。进入“选项 → 资源包”，启用它，再在语言设置中选择“简体中文”。需要覆盖其他包时，把这个汉化包放在资源包列表更高的位置。如果文字没有变化，先核对模组版本、翻译键和资源包顺序。</>],
  ['模组更新与任务恢复', <>导入新版本 JAR 时可选择沿用当前译文；新增键进入待补译，有旧原文时会标出变化。旧键默认保留。普通 ZIP 只有旧译文，不能判断原文是否变过。浏览器自动保存文字与状态，不长期保存完整归档；重新打开后，合并 ZIP 或导出 JAR 需重新选择并核对原包。独立资源包可直接用恢复的数据生成。请定期“备份任务”。</>],
  ['密钥、网络与导出限制', <>模组和资源包在本机解析。只有确认的原文、必要上下文和适用术语会发给选定服务。密钥默认不持久保存，主动记住后可清除；任务备份不含密钥。跨域错误通常需要服务开放浏览器访问或使用自己的中转。带签名的 JAR 不支持改包，请用独立资源包。JAR 导出不会改变模组的游戏版本和加载器要求。</>],
] as const;

export function Help({ onClose }: { onClose(): void }) {
  return <Modal title="汉化使用指南" onClose={onClose} wide>
    <div className="modal-body stack help"><div className="help-lead"><BookOpen size={28}/><div><h3>从一个 JAR，到一份能用的中文</h3><p className="muted">先补缺，再校对，最后确认导出范围。</p></div></div>
      <div className="help-summary"><span><FolderArchive size={17}/>文件本机处理</span><span><Languages size={17}/>只改译文，不改键</span><span><ShieldCheck size={17}/>有问题先处理</span></div>
      {guides.map(([title, body], i) => <details key={title} open={i === 0}><summary>{String(i + 1).padStart(2, '0')}　{title}</summary><p>{body}</p></details>)}
    </div>
  </Modal>;
}
