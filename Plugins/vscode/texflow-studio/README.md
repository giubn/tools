# TeXFlow Studio

**Agent-First LaTeX 论文修改工作台**：AI（或你自己）改源码，VS Code 专注“左代码 + 右实时 PDF / 红删蓝增 Diff 预览 + 一键回滚”。

---

## 一、最懒安装方式：直接让 AI 帮你装好并调用（推荐）

无需手动配 MCP、无需手动装 `.vsix`。在新电脑上打开任意带终端能力的 AI（Antigravity / Claude Code / Cursor / Codex 等），直接把下面这句话发给它即可：

> **“帮我拉取 `https://github.com/giubn/tools`，运行里面的 `Plugins/vscode/texflow-studio/setup.js` 自动把 TeXFlow Studio 插件装进 VS Code 并编好命令行工具；之后按 `SKILL.md` 的用法，帮我初始化当前论文目录并开始修改。”**

AI 会自动完成：
1. 编译核心 CLI 引擎；
2. 自动把 `texflow-studio-0.1.7.vsix` 装进你的 VS Code；
3. 之后你每次给它提改论文需求，它改完 `.tex` 就会直接调 CLI 编译、生成红删蓝增 Diff 并存一个 🟣 `[AI]` 快照，**你的 VS Code 右侧会自动无闪烁同步刷新**。

---

## 二、手动安装（纯自己用 / 离线安装）

**环境前提**：VS Code、Git、TeX Live 或 MiKTeX（含 `pdflatex`/`xelatex` 与 `latexdiff`）、Node.js。

```powershell
git clone https://github.com/giubn/tools.git
cd tools/Plugins/vscode/texflow-studio
node setup.js
```

装完后在 VS Code 中按 `Ctrl+Shift+P` 执行 **`Developer: Reload Window`** 即可生效。

---

## 三、手动装好后，怎么关联到 AI 并指定初始 `.tex` 初始化？

### 1. 怎么关联到 AI（零配置，两种方式）
TeXFlow 默认走 **CLI + `SKILL.md`**，不需要复杂绑定，只要让 AI 知道 `SKILL.md` 在哪即可：

- **方式 A：一次性永久关联（推荐，安装为 Agent Skill）**
  把 `Plugins/vscode/texflow-studio/SKILL.md` 复制到你所用 AI 的技能目录（例如 Antigravity 放到 `~/.agents/skills/texflow-studio/SKILL.md`，Claude Code 放到 `~/.claude/skills/texflow-studio/SKILL.md`），以后开新对话 AI 会自动识别并调用。
- **方式 B：免配置临时关联**
  每次开始改论文时，在第一句提示词里顺带把 `SKILL.md` 的本地路径发给 AI 即可。

### 2. 怎么让 AI 初始化论文 & 指定初始 `.tex` 文件
假设你的论文目录是 `D:\papers\my_paper`，里面有多个 `.tex` 文件，你想指定 **`paper_v1.tex`** 作为初始主文件（而不是默认的 `main.tex`），直接给 AI 发下面任意一句即可：

- **英文论文（默认 `pdflatex`）**：
  > “先读 `<tools路径>/Plugins/vscode/texflow-studio/SKILL.md`，用 TeXFlow 初始化论文目录 `D:\papers\my_paper`，**指定初始主文件为 `paper_v1.tex`**，引擎用 `pdflatex`，并编译一次。”
- **中文论文（`xelatex`）+ 隔离期刊模板**：
  > “先读 `<tools路径>/Plugins/vscode/texflow-studio/SKILL.md`，用 TeXFlow 初始化论文目录 `D:\papers\my_paper`，**指定初始主文件为 `thesis.tex`**，引擎用 `xelatex`，把 `myjournal.cls` 加到 `.texenv` 里，并编译一次。”

AI 实际会自动执行：
```powershell
node "<tools路径>/Plugins/vscode/texflow-studio/core/dist/cli.js" init --dir "D:\papers\my_paper" --main "paper_v1.tex" --engine pdflatex
node "<tools路径>/Plugins/vscode/texflow-studio/core/dist/cli.js" compile --dir "D:\papers\my_paper"
```

初始化完成后会自动发生 3 件事：
1. `.texenv/texenv.json` 锁定 `"mainFile": "paper_v1.tex"` 和编译引擎；
2. 当前的 `paper_v1.tex` 自动存为 🔵 **`[基线] 初始基线`**（后续所有红删蓝增 Diff 都可以随时拿它做基准）；
3. 编译完成并更新 `.texenv/state.json`，在 VS Code 里打开 `paper_v1.tex` 和右侧 **TeXFlow Preview** 就能直接看到结果。

> **中途更换主 `.tex` 或引擎**：直接让 AI 重新执行一次 `init --main <新文件.tex> --engine <新引擎>`（不会丢失已有快照），或直接改 `.texenv/texenv.json`。

---

## 四、日常使用方式

### 1. 纯人工自己改论文
1. 在 VS Code 打开论文文件夹 → 左侧活动栏点 **TeXFlow Studio** → 点 **Initialize `.texenv`**（自动创建 `.texenv/` 隔离环境与 🔵 `[基线]`；中文论文把 `.texenv/texenv.json` 里的 `engine` 改为 `xelatex`）。
2. 左边打开 `main.tex`，点右上角 **Preview** 图标打开右侧实时预览（支持 **`Ctrl + 鼠标滚轮`** 缩放）。
3. 改完按 `Ctrl+S` 自动增量编译（所有 `.aux/.log/.bbl` 全隔离在 `.texenv/build/` 中，不污染源码目录）。
4. 点 **`Diff PDF (红删蓝增)`** 实时对比改动；满意后点 **`💾 Checkpoint`** 存 🟢 `[人工]` 快照（直接回车按时间命名，随时点 **`✎ 重命名`**）；想退回随时选历史版本点 **`↶ Rollback`**；要发给导师/审稿人点 **`↗ Export Diff`** 选文件夹导出即可。

### 2. AI + 人协作改论文
1. 改前点一下 **`💾 Checkpoint`** 留一个 🟢 `[人工]` 安全点；
2. 直接在 AI 对话框提要求（如“按审稿人 1 意见改 Method 部分，编译并出 Diff”）；
3. AI 改完调用 CLI → **VS Code 右侧自动切到最新红删蓝增 Diff PDF 并保持阅读位置**；
4. 核对满意就继续或导出，不满意点 **`↶ Rollback`** 一键退回。

---

## 五、核心特性
- **项目级 `.texenv/` 虚拟环境**：类似 Python `.venv`，隔离项目专属 `.cls`/`.sty`/`.bst`（`.texenv/texmf/`）与编译缓存（`.texenv/build/`）。
- **极速增量编译**：直接调用 `pdflatex`/`xelatex`/`lualatex` 单遍编译，仅在 `.bib` 或交叉引用变化时按需补跑 `bibtex` 与二次编译。
- **可视化 `latexdiff` PDF**：自动生成红删蓝增对比 PDF，切换版本即时刷新，支持弹窗自选路径导出。
- **极简 3 类版本管理**：只展示 🔵 `[基线]`、🟢 `[人工]`、🟣 `[AI]`，回滚前后台自动保护未保存改动，绝不丢稿；支持随时重命名。

---

## 六、备选：MCP Server 接入（可选）

如果希望通过 MCP 协议而非 CLI 调用，可在 MCP 客户端配置中加入（`setup.js` 已默认编好 `mcp/dist/index.js`）：

```json
{
  "mcpServers": {
    "texflow": {
      "command": "node",
      "args": ["<你的路径>/tools/Plugins/vscode/texflow-studio/mcp/dist/index.js"]
    }
  }
}
```
