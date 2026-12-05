<div align="center">

<h1>方译 Fangyi · 网站发布</h1>

**Minecraft Java 模组汉化工作台 · GitHub Pages 静态网站发布分支**

![Hosting](https://img.shields.io/badge/Hosting-GitHub%20Pages-222222?style=flat-square)
![Platform](https://img.shields.io/badge/Platform-Browser-2563eb?style=flat-square)
![Type](https://img.shields.io/badge/Type-Static%20Site-0f766e?style=flat-square)

[打开方译](https://civinar-riley.github.io/fangyi/) · [源码与完整指南](https://github.com/Civinar-Riley/fangyi/tree/main#readme)

[项目简介](#-项目简介) · [功能特性](#-功能特性) · [快速上手](#-快速上手) · [安装](#-安装) · [使用指南](#-使用指南) · [仓库结构](#-仓库结构) · [常见问题](#-常见问题) · [版本历史](#-版本历史) · [声明与授权](#-声明与授权) · [致谢](#-致谢)

</div>

---

## 📖 项目简介

方译在浏览器中读取 Minecraft Java 模组语言，结合已有中文补缺、人工校对，并导出独立资源包、合并资源包或汉化 JAR。

本分支 `gh-pages` 保存网站构建产物，由 GitHub Pages 从分支根目录发布；`main` 保存源码、测试和完整使用指南。使用在线工作台无需克隆本分支或安装 Node.js。

## ✨ 功能特性

### 🌐 在线工作台

| 能力 | 说明 |
| :--- | :--- |
| 📂 导入与校对 | 读取单个 Java 模组的标准 JSON 或旧式 .lang 语言文件，结合已有中文、词典与翻译记忆补缺 |
| 🌐 自选翻译服务 | 提供 7 种服务选择，支持接口测试、用量粗估和先试译最多 5 条 |
| ⚡ 并发与批量 | 同时请求数可设 1–8，默认 3；可选批量翻译，限流时全队等待 15 秒后自动重试 |
| 📦 保存与导出 | 在当前浏览器保存任务，可下载任务备份、资源包 ZIP 或汉化 JAR |

### 🚀 网站发布

| 内容 | 作用 |
| :--- | :--- |
| 📄 静态入口与资源 | `index.html` 与 `assets/` 共同组成网站，资源使用相对路径 |
| 🔧 Pages 标记 | 根目录 `.nojekyll` 用于跳过 Jekyll 处理 |

## 🚀 快速上手

1. 打开 [方译在线工作台](https://civinar-riley.github.io/fangyi/)，看到模组导入入口。
2. 选择一个模组 JAR；没有英文源语言时，按页面提示选择实际存在的源语言。
3. 填写一条简体中文译文，确认通过检查并选中，再选择新建资源包。
4. 确认目标游戏版本；仍有缺项时明确接受部分导出，下载 ZIP。

ZIP 内包含 `pack.mcmeta` 和对应的 `zh_cn.json` 即完成最短流程。游戏中使用方法与完整操作见 [源码分支指南](https://github.com/Civinar-Riley/fangyi/blob/main/README.md#-使用指南)。

## 📦 安装

### 💻 本机开发

请使用 [main 分支的安装步骤](https://github.com/Civinar-Riley/fangyi/blob/main/README.md#-安装)。本分支不包含 `package.json` 和源码，不能直接运行 `npm ci` 或 `npm run build`。

### 🚀 更新网站

1. 在 `main` 源码工作区安装依赖并运行 `npm run build`，得到 `dist/`。
2. 将 `dist/` 全部内容替换到 `gh-pages` 分支根目录，清理旧构建资源，并保留 `.nojekyll` 和本 `README.md`。
3. 提交并推送 `gh-pages`；仓库 Pages 设置使用该分支的根目录发布。
4. 等待 Pages 发布完成，打开站点，确认首页及 `assets/` 中的样式、脚本正常加载。

`index.html` 必须与同次构建的 `assets/` 一起更新。仅推送 `main` 不会自动构建网站。静态文件中不要放入私有密钥、本机任务记录或第三方测试包。

## 🧭 使用指南

| 场景 | 操作 |
| :--- | :--- |
| 使用在线汉化 | [打开方译](https://civinar-riley.github.io/fangyi/)，导入 JAR 后编辑或配置翻译服务 |
| 查看输入、导出与版本范围 | 阅读 [完整使用指南](https://github.com/Civinar-Riley/fangyi/blob/main/README.md#-使用指南) |
| 换设备或换站点继续任务 | 在原站点下载任务 JSON，再在新工作台恢复；浏览器存储按站点隔离 |
| 修改功能、样式或运行测试 | 在 [main 源码分支](https://github.com/Civinar-Riley/fangyi/tree/main) 修改并构建，再更新发布文件 |
| 反馈问题 | 到 [仓库 Issues](https://github.com/Civinar-Riley/fangyi/issues) 描述操作、预期和实际表现；不要附带私有密钥 |

## 📁 仓库结构

```text
.
├── .nojekyll      # 跳过 Jekyll 处理
├── index.html     # 网页入口，引用本次构建的样式与脚本
├── assets/        # Vite 生成的 CSS 和 JavaScript，文件名随构建变化
└── README.md      # 本分支用途与发布说明
```

这里不维护手写业务代码；功能修改从 `main` 构建后发布，避免后续构建覆盖直接修改的产物。

## ❓ 常见问题

**Q：为什么这里没有源码和安装命令？**

A：这是网站发布分支。源码、依赖与测试都在 [main](https://github.com/Civinar-Riley/fangyi/tree/main)。

**Q：网页会把整个模组上传吗？**

A：归档在浏览器本机处理。只有确认机器翻译后，才向所选接口发送确认范围内的原文、源语言与适用术语；自定义接口还会接收相关翻译键和命名空间。完整 JAR、ZIP 和任务备份不发送给翻译服务。

**Q：Pages 是否提供翻译服务或中转？**

A：Pages 只托管静态网页。浏览器直接访问用户确认的服务地址；接口需要允许跨域访问，并满足 HTTPS 和网络要求。本站不提供公共中转或共用密钥。

**Q：任务会随网站文件一起保存吗？**

A：任务文字与译文保存在当前浏览器，任务 JSON 不含完整 JAR / ZIP 或密钥。刷新后要合并资源包或导出 JAR，需要重新选择原包。清理站点数据前请先备份。

**Q：哪些使用限制需要注意？**

A：一次处理一个 Java 模组，支持标准 JSON 和旧式 .lang 语言资源。签名等结构可能限制 JAR 导出，可改用独立资源包。真实翻译接口与游戏加载验收尚未完成，网页预览不代替游戏实测；详见 [源码分支常见问题](https://github.com/Civinar-Riley/fangyi/blob/main/README.md#-常见问题)。

## 🕘 版本历史

<details>
<summary>展开查看发布记录</summary>
<br>

| 日期 | 记录 |
| :--- | :--- |
| 2026-12-05 | 发布词典与翻译记忆、旧式 .lang、服务商预设及并发批量翻译 |
| 2026-12-04 | 发布方译 GitHub Pages 静态网站 |

来源：[gh-pages 提交记录](https://github.com/Civinar-Riley/fangyi/commits/gh-pages/)。此表记录部署日期，不据此推定源码版本。

</details>

## 📜 声明与授权

仓库未提供 `LICENSE` 文件或其他开源授权声明，保留所有权利。第三方模组、资源包、依赖库和翻译服务的权利与使用条件归各自权利方；分发汉化产物前请核对原作者许可。

## 🙏 致谢

- [GitHub Pages](https://docs.github.com/en/pages)：静态网站托管。
- [React](https://react.dev/)、[Vite](https://vite.dev/)、[JSZip](https://github.com/Stuk/jszip) 和 [Lucide](https://lucide.dev/)：界面、构建、归档处理与图标。
- [Index-Translate](https://github.com/bilibili/Index-Translate)：内置翻译预设的服务与模型来源。
