import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  compileProject,
  exportDiffPdf,
  generateDiff,
  initEnv,
  listCheckpoints,
  readConfig,
  readState,
  renameCheckpoint,
  rollbackToCheckpoint,
  saveCheckpoint,
} from "texflow-core";
import { SyncTexJumpPayload, TexFlowPreviewPanel } from "./previewPanel";
import {
  CheckpointItem,
  CheckpointTreeProvider,
  StatusTreeProvider,
} from "./sidebarProvider";

let lastResolvedProjectDir: string | undefined;

function hasTexEnv(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".texenv", "texenv.json"));
}

function hasTopLevelTex(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((f) => f.endsWith(".tex"));
  } catch {
    return false;
  }
}

function findNearestTexEnv(startDir: string, stopDir?: string): string | undefined {
  let cur = path.resolve(startDir);
  const limit = stopDir ? path.resolve(stopDir) : undefined;
  while (true) {
    if (hasTexEnv(cur)) return cur;
    if (limit && cur.toLowerCase() === limit.toLowerCase()) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return undefined;
}

function resolveDirFromUri(uri?: vscode.Uri): string | undefined {
  if (!uri || uri.scheme !== "file") return undefined;
  const filePath = uri.fsPath;
  const fileDir = path.dirname(filePath);
  const wsRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
  const nearest = findNearestTexEnv(fileDir, wsRoot);
  if (nearest) {
    lastResolvedProjectDir = nearest;
    return nearest;
  }
  if (filePath.toLowerCase().endsWith(".tex")) {
    lastResolvedProjectDir = fileDir;
    return fileDir;
  }
  return undefined;
}

function getActiveProjectDir(explicitUri?: vscode.Uri): string | undefined {
  const fromExplicit = resolveDirFromUri(explicitUri);
  if (fromExplicit) return fromExplicit;

  const editor = vscode.window.activeTextEditor;
  if (editor && editor.document.uri.scheme === "file") {
    const fromEditor = resolveDirFromUri(editor.document.uri);
    if (fromEditor) return fromEditor;
  }

  // 3. Keep the last resolved paper directory when focus is in the Webview preview panel
  if (lastResolvedProjectDir && fs.existsSync(lastResolvedProjectDir)) {
    return lastResolvedProjectDir;
  }

  // 4. Fallback: check workspace root or immediate subfolder with .texenv
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length > 0) {
    const root = folders[0].uri.fsPath;
    if (hasTexEnv(root) || hasTopLevelTex(root)) {
      lastResolvedProjectDir = root;
      return root;
    }
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith(".")) {
          const sub = path.join(root, entry.name);
          if (hasTexEnv(sub)) {
            lastResolvedProjectDir = sub;
            return sub;
          }
        }
      }
    } catch {
      // ignore
    }
    return root;
  }
  return undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  const statusProvider = new StatusTreeProvider(getActiveProjectDir);
  const checkpointProvider = new CheckpointTreeProvider(getActiveProjectDir);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("texflowStatus", statusProvider),
    vscode.window.registerTreeDataProvider("texflowCheckpoints", checkpointProvider)
  );

  const refreshAll = (forceMode?: "latest" | "diff") => {
    statusProvider.refresh();
    checkpointProvider.refresh();
    TexFlowPreviewPanel.currentPanel?.refresh(forceMode);
  };

  let busy = false;

  const runCompile = async () => {
    const dir = getActiveProjectDir();
    if (!dir) {
      vscode.window.showWarningMessage("TeXFlow: Open a LaTeX workspace folder first.");
      return;
    }
    if (busy) return;
    busy = true;
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "TeXFlow: Compiling in .texenv..." },
        async () => {
          const res = compileProject(dir);
          if (!res.ok) {
            vscode.window.showErrorMessage(
              `TeXFlow compile failed (${res.errors.length} error(s)). See Preview panel for details.`
            );
          }
        }
      );
      refreshAll("latest");
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow compile error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busy = false;
    }
  };

  const runDiff = async (baselineRef?: string) => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    if (busy) return;
    busy = true;
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "TeXFlow: Generating latexdiff PDF..." },
        async () => {
          const res = generateDiff(dir, { baselineRef });
          if (!res.ok) {
            vscode.window.showErrorMessage(
              `TeXFlow latexdiff failed (${res.errors.length} error(s)).`
            );
          }
        }
      );
      TexFlowPreviewPanel.createOrShow(context.extensionUri, dir, callbacks, "diff");
      refreshAll("diff");
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow diff error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busy = false;
    }
  };

  const runCheckpoint = async () => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    const message = await vscode.window.showInputBox({
      prompt: "输入本次快照备注（可直接按 Enter 使用当前时间自动命名，按 Esc 取消）",
      placeHolder: "例如：改完摘要 / 回应审稿人1前",
    });
    if (message === undefined) return;
    try {
      const res = saveCheckpoint(dir, message, "human");
      vscode.window.showInformationMessage(`TeXFlow: ${res.note}`);
      refreshAll();
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow checkpoint error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runRenameCheckpoint = async (targetRef?: string) => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    const cps = listCheckpoints(dir, 30);
    if (cps.length === 0) {
      vscode.window.showWarningMessage("TeXFlow: 暂无可重命名的版本快照。");
      return;
    }

    let target = targetRef ? cps.find((c) => c.hash === targetRef || c.shortHash === targetRef) : undefined;
    if (!target) {
      const picked = await vscode.window.showQuickPick(
        cps.map((cp) => ({
          label: `[${cp.kind === "baseline" ? "基线" : cp.kind === "ai" ? "AI" : "人工"}] ${cp.displayName}`,
          description: cp.date.slice(5, 16).replace("T", " "),
          cp,
        })),
        { placeHolder: "选择要重命名的版本快照" }
      );
      if (!picked) return;
      target = picked.cp;
    }

    const newName = await vscode.window.showInputBox({
      prompt: "输入新的版本名称",
      value: target.displayName,
      placeHolder: "例如：投稿前终版 / 回应审稿人1",
    });
    if (!newName || !newName.trim()) return;

    try {
      renameCheckpoint(dir, target.hash, newName.trim());
      vscode.window.showInformationMessage(`TeXFlow: 已重命名为「${newName.trim()}」`);
      refreshAll();
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow rename error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runRollback = async (targetRef?: string) => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    let ref = targetRef;
    if (!ref) {
      const cps = listCheckpoints(dir, 20);
      if (cps.length === 0) {
        vscode.window.showWarningMessage("TeXFlow: No checkpoints found.");
        return;
      }
      const picked = await vscode.window.showQuickPick(
        cps.map((cp) => ({
          label: `${cp.shortHash} — ${cp.message}`,
          description: cp.date.slice(0, 19).replace("T", " "),
          hash: cp.hash,
        })),
        { placeHolder: "Select a checkpoint to rollback to (non-destructive)" }
      );
      if (!picked) return;
      ref = picked.hash;
    }

    const confirm = await vscode.window.showWarningMessage(
      `Rollback paper to checkpoint ${ref.slice(0, 7)}? (Current uncommitted edits will be auto-backed up first.)`,
      { modal: true },
      "Rollback"
    );
    if (confirm !== "Rollback") return;

    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "TeXFlow: Rolling back and recompiling..." },
        async () => {
          rollbackToCheckpoint(dir, ref!, { recompile: true });
        }
      );
      vscode.window.showInformationMessage(`TeXFlow: Rolled back to ${ref.slice(0, 7)}.`);
      refreshAll("latest");
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow rollback error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runExportDiff = async () => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    const config = readConfig(dir);
    const baseName = path.basename(config?.mainFile || "main.tex", ".tex");
    const stamp = new Date().toISOString().slice(0, 10);
    const defaultUri = vscode.Uri.file(path.join(dir, `${baseName}_diff_${stamp}.pdf`));

    const targetUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { "PDF 文件": ["pdf"] },
      saveLabel: "导出 Diff PDF",
      title: "选择 Diff PDF 保存位置",
    });
    if (!targetUri) return;

    try {
      const res = exportDiffPdf(dir, targetUri.fsPath);
      vscode.window.showInformationMessage(`TeXFlow: 已导出 Diff PDF 到 ${res.exportedPath}`);
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow export error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runInitEnv = async () => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    try {
      const res = initEnv(dir);
      vscode.window.showInformationMessage(
        `TeXFlow: Initialized .texenv (main=${res.config.mainFile}, engine=${res.config.engine})`
      );
      refreshAll();
    } catch (err) {
      vscode.window.showErrorMessage(`TeXFlow init error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const flashHighlight = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
    isWholeLine: true,
  });
  context.subscriptions.push(flashHighlight);

  const collectTexFiles = (dir: string, out: string[] = []): string[] => {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === ".texenv" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectTexFiles(full, out);
        else if (entry.isFile() && entry.name.endsWith(".tex") && !entry.name.startsWith("diff")) {
          out.push(full);
        }
      }
    } catch {
      // ignore
    }
    return out;
  };

  const normalizeWords = (s: string): string[] =>
    s
      .replace(/(^|[^\\])%.*$/gm, "")
      .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, " ")
      .replace(/[{}~$^_\\]/g, " ")
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((w) => w.length >= 2);

  const findTextInTexFiles = (dir: string, snippet: string): { file: string; line: number } | null => {
    const queryWords = normalizeWords(snippet);
    if (queryWords.length === 0) return null;
    const files = collectTexFiles(dir);
    let best: { file: string; line: number; score: number } | null = null;

    for (const file of files) {
      let lines: string[];
      try {
        lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      } catch {
        continue;
      }
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed || trimmed.startsWith("%")) continue;
        // Match against a 2-line window so wrapped sentences still score high
        const windowText = lines[i] + " " + (lines[i + 1] || "");
        const lineWords = normalizeWords(windowText);
        if (lineWords.length === 0) continue;
        const lineSet = new Set(lineWords);
        let hits = 0;
        for (const qw of queryWords) {
          if (lineSet.has(qw)) hits++;
        }
        if (hits === 0) continue;
        // Bonus for consecutive bigram matches
        const lineJoined = " " + lineWords.join(" ") + " ";
        let seqBonus = 0;
        for (let k = 0; k < queryWords.length - 1; k++) {
          if (lineJoined.includes(` ${queryWords[k]} ${queryWords[k + 1]} `)) {
            seqBonus += 2;
          }
        }
        const score = hits + seqBonus;
        if (!best || score > best.score) {
          best = { file, line: i + 1, score };
        }
      }
    }
    return best && best.score >= 2 ? { file: best.file, line: best.line } : null;
  };

  const runSyncTexJump = async (payload: SyncTexJumpPayload) => {
    const dir = getActiveProjectDir();
    if (!dir) return;
    const config = readConfig(dir);
    const state = readState(dir);
    let target: { file: string; line: number } | null = null;

    // 1. Exact SyncTeX inverse search in Latest PDF mode
    if (payload.mode === "latest") {
      const pdfRel =
        state?.lastBuild?.pdfPath ||
        `.texenv/build/${path.basename(config?.mainFile || "main.tex", ".tex")}.pdf`;
      const pdfAbs = path.join(dir, pdfRel);
      if (fs.existsSync(pdfAbs)) {
        const res = spawnSync(
          "synctex",
          ["edit", "-o", `${payload.page}:${payload.xPt.toFixed(2)}:${payload.yPt.toFixed(2)}:${pdfAbs}`],
          { cwd: dir, encoding: "utf8", windowsHide: true }
        );
        if (res.status === 0 && res.stdout) {
          const inputMatch = res.stdout.match(/^Input:(.+)$/m);
          const lineMatch = res.stdout.match(/^Line:(\d+)$/m);
          if (inputMatch && lineMatch) {
            const candidate = path.resolve(dir, inputMatch[1].trim());
            const lineNum = Math.max(1, parseInt(lineMatch[1], 10));
            if (fs.existsSync(candidate) && !candidate.includes(`${path.sep}.texenv${path.sep}`)) {
              target = { file: candidate, line: lineNum };
            }
          }
        }
      }
    }

    // 2. Smart text-based fallback (works in Diff PDF mode and when SyncTeX misses)
    if (!target && payload.clickedText) {
      target = findTextInTexFiles(dir, payload.clickedText);
    }

    if (!target) {
      vscode.window.setStatusBarMessage("TeXFlow: 未找到对应的 .tex 行位置", 2500);
      return;
    }

    const doc = await vscode.workspace.openTextDocument(target.file);
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: vscode.ViewColumn.One,
      preserveFocus: false,
    });
    const lineIdx = Math.min(Math.max(0, target.line - 1), Math.max(0, doc.lineCount - 1));
    const lineText = doc.lineAt(lineIdx).text;

    // Locate the exact column of the double-clicked word on this line
    let startCol = 0;
    let endCol = 0;
    const rawWord = (payload.clickedWord || "").trim().replace(/^[^a-zA-Z0-9\u4e00-\u9fff]+|[^a-zA-Z0-9\u4e00-\u9fff]+$/g, "");
    if (rawWord.length >= 2) {
      const lowerLine = lineText.toLowerCase();
      const lowerWord = rawWord.toLowerCase();
      const contextWords = new Set(normalizeWords(payload.clickedText));
      let bestCol = -1;
      let bestCtxScore = -1;
      let searchFrom = 0;

      while (searchFrom < lowerLine.length) {
        const idx = lowerLine.indexOf(lowerWord, searchFrom);
        if (idx === -1) break;
        const neighborhood = lineText.slice(Math.max(0, idx - 60), Math.min(lineText.length, idx + rawWord.length + 60));
        const neighWords = normalizeWords(neighborhood);
        let ctxScore = 0;
        for (const w of neighWords) {
          if (contextWords.has(w)) ctxScore++;
        }
        if (ctxScore > bestCtxScore) {
          bestCtxScore = ctxScore;
          bestCol = idx;
        }
        searchFrom = idx + 1;
      }

      if (bestCol >= 0) {
        startCol = bestCol;
        endCol = bestCol + rawWord.length;
      }
    }

    const startPos = new vscode.Position(lineIdx, startCol);
    const endPos = new vscode.Position(lineIdx, endCol);
    const wordRange = new vscode.Range(startPos, endPos);
    editor.selection = new vscode.Selection(startPos, endPos);
    editor.revealRange(wordRange, vscode.TextEditorRevealType.InCenter);
    editor.setDecorations(flashHighlight, [wordRange]);
    setTimeout(() => editor.setDecorations(flashHighlight, []), 1200);
  };

  const callbacks = {
    onCompile: runCompile,
    onDiff: runDiff,
    onCheckpoint: runCheckpoint,
    onRenameCheckpoint: runRenameCheckpoint,
    onRollback: runRollback,
    onExportDiff: runExportDiff,
    onInitEnv: runInitEnv,
    onSyncTexJump: runSyncTexJump,
    getCheckpoints: () => {
      const dir = getActiveProjectDir();
      return dir ? listCheckpoints(dir, 30) : [];
    },
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("texflow.openPreview", (uri?: vscode.Uri) => {
      const dir = getActiveProjectDir(uri instanceof vscode.Uri ? uri : undefined);
      if (!dir) {
        vscode.window.showWarningMessage("TeXFlow: Open a .tex file first.");
        return;
      }
      TexFlowPreviewPanel.createOrShow(context.extensionUri, dir, callbacks);
    }),
    vscode.commands.registerCommand("texflow.initEnv", runInitEnv),
    vscode.commands.registerCommand("texflow.compile", (uri?: vscode.Uri) => {
      if (uri instanceof vscode.Uri) getActiveProjectDir(uri);
      return runCompile();
    }),
    vscode.commands.registerCommand("texflow.generateDiff", (arg?: CheckpointItem | vscode.Uri) => {
      if (arg instanceof vscode.Uri) {
        getActiveProjectDir(arg);
        return runDiff(undefined);
      }
      return runDiff(arg?.checkpoint?.hash);
    }),
    vscode.commands.registerCommand("texflow.checkpoint", runCheckpoint),
    vscode.commands.registerCommand("texflow.renameCheckpoint", (item?: CheckpointItem) =>
      runRenameCheckpoint(item?.checkpoint?.hash)
    ),
    vscode.commands.registerCommand("texflow.rollback", (item?: CheckpointItem) =>
      runRollback(item?.checkpoint?.hash)
    ),
    vscode.commands.registerCommand("texflow.exportDiff", runExportDiff),
    vscode.commands.registerCommand("texflow.refreshCheckpoints", () => refreshAll())
  );

  // Live sync watcher: whenever ANY external AI agent updates .texenv/state.json, auto-refresh VS Code!
  const stateWatcher = vscode.workspace.createFileSystemWatcher("**/.texenv/state.json");
  let stateTimer: NodeJS.Timeout | undefined;
  const onStateChange = (uri: vscode.Uri) => {
    if (stateTimer) clearTimeout(stateTimer);
    stateTimer = setTimeout(() => {
      const dir = path.dirname(path.dirname(uri.fsPath));
      const st = readState(dir);
      const autoSwitch = vscode.workspace
        .getConfiguration("texflow")
        .get<boolean>("autoSwitchToDiff", true);
      const targetMode = autoSwitch && st?.activeView === "diff" ? "diff" : st?.activeView;
      refreshAll(targetMode);
    }, 250);
  };
  stateWatcher.onDidChange(onStateChange);
  stateWatcher.onDidCreate(onStateChange);
  context.subscriptions.push(stateWatcher);

  // Refresh sidebar & remembered project dir when switching editors
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && editor.document.uri.scheme === "file") {
        getActiveProjectDir();
        statusProvider.refresh();
        checkpointProvider.refresh();
      }
    })
  );

  // Auto-compile (or auto-diff if currently viewing Diff PDF) on .tex save when enabled
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!doc.fileName.endsWith(".tex")) return;
      const autoCompile = vscode.workspace
        .getConfiguration("texflow")
        .get<boolean>("autoCompileOnSave", true);
      if (!autoCompile) return;
      const dir = getActiveProjectDir(doc.uri);
      if (!dir || !readConfig(dir)) return;
      if (TexFlowPreviewPanel.currentPanel?.getMode() === "diff") {
        void runDiff(TexFlowPreviewPanel.currentPanel.getSelectedBaselineRef());
      } else {
        void runCompile();
      }
    })
  );
}

export function deactivate(): void {}
