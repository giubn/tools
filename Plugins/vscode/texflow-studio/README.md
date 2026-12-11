# TeXFlow Studio

Agent-first LaTeX revision studio:
- **Isolated `.texenv/` virtual environment** per paper (isolated `TEXINPUTS`/`BIBINPUTS`/`BSTINPUTS` in `.texenv/texmf/`, build artifacts in `.texenv/build/`, manifest in `.texenv/texenv.json`).
- **Visual `latexdiff` PDF** (red strikethrough deletions + blue underlined additions) against any Git checkpoint, ready to export for advisors/reviewers.
- **Non-destructive Git checkpoints & 1-click rollback** (auto-backs up uncommitted edits before restoring).
- **Universal Agent Interface (CLI + MCP Server)**: Antigravity, Claude Code, Codex, Cursor, or any script can edit `.tex`, compile, generate diffs, checkpoint, and rollback — while **VS Code automatically live-refreshes** the side-by-side PDF/Diff viewer via `.texenv/state.json`.

---

## 1. CLI Usage (for any terminal-capable Agent)

```powershell
# Initialize .texenv + Git baseline
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js init --dir <paperDir> --main main.tex --engine pdflatex

# Compile inside isolated .texenv (triggers VS Code live refresh)
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js compile --dir <paperDir>

# Save a Git checkpoint
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js checkpoint "before Reviewer 1 edits" --dir <paperDir>

# Generate red/blue visual latexdiff PDF (switches VS Code preview to Diff PDF)
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js diff --dir <paperDir>

# List checkpoints & rollback safely
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js history --dir <paperDir>
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js rollback <shortHash> --dir <paperDir>

# Add a project-only .sty/.cls/.bst/.bib into .texenv/texmf
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js env-add ./myjournal.cls --dir <paperDir>

# Export shareable Diff PDF
node d:\NET_ML_WORK\Triage_review\texflow-studio\core\dist\cli.js export-diff --dir <paperDir>
```

---

## 2. MCP Server Configuration (for Antigravity / Claude Code / Cursor / Codex)

Add to your MCP client config:

```json
{
  "mcpServers": {
    "texflow": {
      "command": "node",
      "args": ["d:/NET_ML_WORK/Triage_review/texflow-studio/mcp/dist/index.js"]
    }
  }
}
```

Exposed MCP tools:
`texflow_init`, `texflow_compile`, `texflow_diff`, `texflow_checkpoint`, `texflow_rollback`, `texflow_history`, `texflow_status`, `texflow_env_add`, `texflow_export_diff`.

---

## 3. VS Code Extension

1. Open your LaTeX paper folder in VS Code.
2. Open `main.tex` on the left, then click the **TeXFlow Preview** button in the editor title bar (or Activity Bar → **TeXFlow Studio** → **Open Side-by-Side Preview**).
3. Ask any AI agent to edit your paper and call `compile` / `diff`: VS Code automatically refreshes the right-hand PDF/Diff view while preserving your scroll position.
