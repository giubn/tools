import * as vscode from "vscode";
import {
  CheckpointInfo,
  listCheckpoints,
  readConfig,
  readState,
} from "texflow-core";

export class StatusItem extends vscode.TreeItem {
  constructor(
    label: string,
    description: string,
    commandId?: string,
    icon?: string
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    if (commandId) {
      this.command = { command: commandId, title: label };
    }
  }
}

export class StatusTreeProvider implements vscode.TreeDataProvider<StatusItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly getProjectDir: () => string | undefined) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: StatusItem): vscode.TreeItem {
    return element;
  }

  getChildren(): StatusItem[] {
    const dir = this.getProjectDir();
    if (!dir) {
      return [new StatusItem("Open a folder with .tex files", "", undefined, "info")];
    }
    const config = readConfig(dir);
    const state = readState(dir);

    if (!config) {
      return [
        new StatusItem("Initialize .texenv", "Click to setup isolated env + Git", "texflow.initEnv", "package"),
        new StatusItem("Open Preview", "Side-by-side PDF viewer", "texflow.openPreview", "open-preview"),
      ];
    }

    const buildDesc = state?.lastBuild
      ? state.lastBuild.ok
        ? `OK (${(state.lastBuild.durationMs / 1000).toFixed(1)}s)`
        : `${state.lastBuild.errors.length} error(s)`
      : "Not compiled yet";

    const diffDesc = state?.lastDiff
      ? state.lastDiff.ok
        ? `vs ${state.lastDiff.baselineShortHash}`
        : "Failed"
      : "Not generated yet";

    return [
      new StatusItem("Main File", config.mainFile, "texflow.openPreview", "file-code"),
      new StatusItem("Engine (.texenv)", config.engine, undefined, "gear"),
      new StatusItem("Isolated Packages", `${config.packages.length} in .texenv/texmf`, undefined, "package"),
      new StatusItem("Last Build", buildDesc, "texflow.compile", state?.lastBuild?.ok ? "pass" : "play"),
      new StatusItem("Last Diff PDF", diffDesc, "texflow.generateDiff", "diff"),
      new StatusItem("Open Side-by-Side Preview", "", "texflow.openPreview", "open-preview"),
      new StatusItem("Export Diff PDF", "Save shareable revision PDF", "texflow.exportDiff", "export"),
    ];
  }
}

export class CheckpointItem extends vscode.TreeItem {
  constructor(public readonly checkpoint: CheckpointInfo) {
    let prefix = "人工";
    let iconId = "account";
    let colorId = "charts.green";

    if (checkpoint.kind === "baseline") {
      prefix = "基线";
      iconId = "flag";
      colorId = "charts.blue";
    } else if (checkpoint.kind === "ai") {
      prefix = "AI";
      iconId = "sparkle";
      colorId = "charts.purple";
    }

    super(`[${prefix}] ${checkpoint.displayName}`, vscode.TreeItemCollapsibleState.None);
    this.description = checkpoint.date.slice(5, 16).replace("T", " ");
    this.tooltip = `${checkpoint.displayName}\n${checkpoint.date}\nCommit: ${checkpoint.shortHash}`;
    this.contextValue = "checkpoint";
    this.iconPath = new vscode.ThemeIcon(iconId, new vscode.ThemeColor(colorId));
    this.command = {
      command: "texflow.generateDiff",
      title: "Diff against this checkpoint",
      arguments: [this],
    };
  }
}

export class CheckpointTreeProvider implements vscode.TreeDataProvider<CheckpointItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly getProjectDir: () => string | undefined) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: CheckpointItem): vscode.TreeItem {
    return element;
  }

  getChildren(): CheckpointItem[] {
    const dir = this.getProjectDir();
    if (!dir) return [];
    const cps = listCheckpoints(dir, 30);
    return cps.map((cp) => new CheckpointItem(cp));
  }
}
