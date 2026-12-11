export type LatexEngine = "pdflatex" | "xelatex" | "lualatex";

export interface TexEnvConfig {
  version: number;
  mainFile: string;
  engine: LatexEngine;
  extraArgs: string[];
  packages: string[];
  baselineRef: string;
  autoCompileOnSave: boolean;
}

export interface DiagnosticItem {
  level: "error" | "warning";
  message: string;
  line?: number;
}

export interface BuildResult {
  ok: boolean;
  pdfPath: string;
  logPath: string;
  errors: DiagnosticItem[];
  warnings: DiagnosticItem[];
  durationMs: number;
  compiledAt: string;
  exitCode: number;
}

export interface DiffResult {
  ok: boolean;
  baselineRef: string;
  baselineShortHash: string;
  baselineMessage: string;
  pdfPath: string;
  texPath: string;
  errors: DiagnosticItem[];
  warnings: DiagnosticItem[];
  durationMs: number;
  generatedAt: string;
  exitCode: number;
}

export type CheckpointKind = "baseline" | "human" | "ai" | "system";

export interface CheckpointInfo {
  hash: string;
  shortHash: string;
  date: string;
  message: string;
  displayName: string;
  kind: CheckpointKind;
}

export interface TexFlowState {
  updatedAt: string;
  projectDir: string;
  mainFile: string;
  engine: LatexEngine;
  activeView: "latest" | "diff";
  head?: CheckpointInfo;
  lastBuild?: BuildResult;
  lastDiff?: DiffResult;
  status: "idle" | "compiling" | "diffing" | "error";
  statusMessage?: string;
}
