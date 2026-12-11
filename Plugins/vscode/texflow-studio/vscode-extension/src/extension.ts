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
import { TexFlowPreviewPanel } from "./previewPanel";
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

  const callbacks = {
    onCompile: runCompile,
    onDiff: runDiff,
    onCheckpoint: runCheckpoint,
    onRenameCheckpoint: runRenameCheckpoint,
    onRollback: runRollback,
    onExportDiff: runExportDiff,
    onInitEnv: runInitEnv,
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
