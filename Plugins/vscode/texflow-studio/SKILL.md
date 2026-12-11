---
name: texflow-studio
description: Agent-first LaTeX paper revision workflow using TeXFlow Studio (isolated .texenv virtual environment, fast incremental compilation, visual red/blue latexdiff PDF, 3-tier Git checkpoints & rollback, and live VS Code preview sync). Use whenever revising, polishing, compiling, or diffing a LaTeX paper.
---

# TeXFlow Studio — Agent Skill & Self-Install Guide

## 1. Self-Installation (Run Once on a New Machine)

If TeXFlow Studio is not yet installed in this workspace/machine:

```bash
# Run the one-command setup script (builds core CLI + installs VS Code .vsix automatically)
node <path-to-texflow-studio>/setup.js
```

After setup finishes, tell the user to run **`Developer: Reload Window`** in VS Code (if VS Code is already open) so the extension activates.

> **Optional MCP**: `setup.js` also builds `mcp/dist/index.js` if an MCP client wants it, but **CLI calls are the primary, zero-config way for any agent to operate TeXFlow Studio**.

---

## 2. Standard Paper Revision Workflow (CLI)

Set `CLI="<path-to-texflow-studio>/core/dist/cli.js"` and `PAPER="<absolute-path-to-paper-dir>"`.

### Step A — Initialize `.texenv` (once per paper)
```bash
node "$CLI" init --dir "$PAPER" --main main.tex --engine pdflatex
# For Chinese / XeLaTeX papers, use: --engine xelatex
```
This creates an isolated `.texenv/` (with `.texenv/texmf/` for project-specific `.cls`/`.sty`, `.texenv/build/` for temp artifacts, and a Git baseline commit).

### Step B — Edit `.tex` files carefully
- Preserve all `\label{}`, `\cite{}`, and experimental numbers unless explicitly instructed.
- If a project has `AGENTS.md`, follow every rule in it.
- To install a journal template (`.cls` / `.sty` / `.bst`) only for this paper:
  ```bash
  node "$CLI" env-add ./journal.cls --dir "$PAPER"
  ```

### Step C — Compile & verify (triggers VS Code live PDF refresh automatically)
```bash
node "$CLI" compile --dir "$PAPER"
```
Inspect the returned JSON (`ok`, `errors`, `warnings`, `durationMs`). If `ok` is `false`, fix the reported line errors and re-run `compile`.

### Step D — Generate Visual Red/Blue `latexdiff` PDF (auto-switches VS Code to Diff view)
```bash
node "$CLI" diff --dir "$PAPER"
# Or compare against a specific checkpoint hash:
node "$CLI" diff --dir "$PAPER" --base <commitHash>
```
VS Code watches `.texenv/state.json` and immediately refreshes the side-by-side preview without losing the user's scroll position.

### Step E — Save an AI Checkpoint (tagged as 🟣 `[AI]` in VS Code)
```bash
node "$CLI" checkpoint "short description of revision" --dir "$PAPER"
```

### Other Useful Commands
- List visible checkpoints (Baseline / Human / AI): `node "$CLI" history --dir "$PAPER"`
- Rename any checkpoint label: `node "$CLI" rename <ref> "New Label" --dir "$PAPER"`
- Non-destructive rollback: `node "$CLI" rollback <ref> --dir "$PAPER"`
- Export shareable Diff PDF: `node "$CLI" export-diff --dir "$PAPER" --out ./revision_diff.pdf`
- Check status: `node "$CLI" status --dir "$PAPER"`
