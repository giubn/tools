import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import {
  BuildResult,
  CheckpointInfo,
  CheckpointKind,
  DiagnosticItem,
  DiffResult,
  LatexEngine,
  TexEnvConfig,
  TexFlowState,
} from "./types";

export const TEXENV_DIR = ".texenv";
export const CONFIG_FILE = "texenv.json";
export const STATE_FILE = "state.json";
export const LABELS_FILE = "labels.json";

interface LabelEntry {
  name?: string;
  kind?: CheckpointKind;
}
type LabelsMap = Record<string, LabelEntry>;

function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, {
    cwd,
    env: env ?? process.env,
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout || "",
    stderr: (res.stderr || "") + (res.error ? `\n${res.error.message}` : ""),
  };
}

export function getTexEnvPaths(projectDir: string) {
  const root = path.resolve(projectDir);
  const envDir = path.join(root, TEXENV_DIR);
  const texmfDir = path.join(envDir, "texmf");
  const buildDir = path.join(envDir, "build");
  const diffDir = path.join(envDir, "diff");
  const configPath = path.join(envDir, CONFIG_FILE);
  const statePath = path.join(envDir, STATE_FILE);
  const labelsPath = path.join(envDir, LABELS_FILE);
  return { root, envDir, texmfDir, buildDir, diffDir, configPath, statePath, labelsPath };
}

export function readLabels(projectDir: string): LabelsMap {
  const { labelsPath } = getTexEnvPaths(projectDir);
  if (!fs.existsSync(labelsPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(labelsPath, "utf8")) as LabelsMap;
  } catch {
    return {};
  }
}

export function writeLabels(projectDir: string, labels: LabelsMap): void {
  const { envDir, labelsPath } = getTexEnvPaths(projectDir);
  ensureDir(envDir);
  fs.writeFileSync(labelsPath, JSON.stringify(labels, null, 2) + "\n", "utf8");
}

function classifyCommit(hash: string, message: string, labels: LabelsMap): { kind: CheckpointKind; displayName: string } {
  const entry = labels[hash];
  let kind: CheckpointKind = entry?.kind || "human";
  let cleanName = message;

  if (!entry?.kind) {
    if (message.startsWith("chore(texflow): initial baseline")) {
      kind = "baseline";
      cleanName = "初始基线";
    } else if (
      message.startsWith("chore(texflow): auto-backup") ||
      message.startsWith("rollback(texflow):")
    ) {
      kind = "system";
    } else if (message.startsWith("[ai]") || message.startsWith("ai:") || message.startsWith("demo:")) {
      kind = "ai";
      cleanName = message.replace(/^(\[ai\]|ai:|demo:)\s*/i, "");
    } else {
      kind = "human";
      cleanName = message.replace(/^(\[human\]|human:|checkpoint:)\s*/i, "");
    }
  } else {
    cleanName = message.replace(/^(\[ai\]|\[human\]|ai:|human:|checkpoint:|demo:)\s*/i, "");
  }

  return {
    kind,
    displayName: entry?.name?.trim() || cleanName || "未命名快照",
  };
}

function formatLocalTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function detectMainTexFile(projectDir: string): string {
  const root = path.resolve(projectDir);
  if (fs.existsSync(path.join(root, "main.tex"))) {
    return "main.tex";
  }
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const texFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith(".tex") && !e.name.startsWith("diff"))
    .map((e) => e.name);

  for (const file of texFiles) {
    try {
      const content = fs.readFileSync(path.join(root, file), "utf8");
      if (content.includes("\\documentclass")) {
        return file;
      }
    } catch {
      // ignore read errors
    }
  }
  return texFiles[0] || "main.tex";
}

export function readConfig(projectDir: string): TexEnvConfig | null {
  const { configPath } = getTexEnvPaths(projectDir);
  if (!fs.existsSync(configPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(configPath, "utf8")) as TexEnvConfig;
  } catch {
    return null;
  }
}

export function writeConfig(projectDir: string, config: TexEnvConfig): void {
  const { envDir, configPath } = getTexEnvPaths(projectDir);
  ensureDir(envDir);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
}

export function readState(projectDir: string): TexFlowState | null {
  const { statePath } = getTexEnvPaths(projectDir);
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8")) as TexFlowState;
  } catch {
    return null;
  }
}

export function writeState(projectDir: string, partial: Partial<TexFlowState>): TexFlowState {
  const { root, envDir, statePath } = getTexEnvPaths(projectDir);
  ensureDir(envDir);
  const existing = readState(root);
  const config = readConfig(root);
  const head = getHeadCommit(root) ?? undefined;
  const next: TexFlowState = {
    updatedAt: new Date().toISOString(),
    projectDir: root,
    mainFile: config?.mainFile ?? existing?.mainFile ?? "main.tex",
    engine: config?.engine ?? existing?.engine ?? "pdflatex",
    activeView: existing?.activeView ?? "latest",
    status: "idle",
    ...existing,
    ...partial,
    head,
  };
  const tmpPath = statePath + ".tmp";
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, statePath);
  return next;
}

export function buildIsolatedEnvVars(projectDir: string, extraInputDirs: string[] = []): NodeJS.ProcessEnv {
  const { root, texmfDir } = getTexEnvPaths(projectDir);
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = [
    `${toPosixPath(texmfDir)}//`,
    toPosixPath(root),
    ...extraInputDirs.map(toPosixPath),
  ];
  const baseTex = dirs.join(sep) + sep;
  return {
    ...process.env,
    TEXINPUTS: baseTex + (process.env.TEXINPUTS || ""),
    BIBINPUTS: baseTex + (process.env.BIBINPUTS || ""),
    BSTINPUTS: baseTex + (process.env.BSTINPUTS || ""),
  };
}

function ensureGitIgnore(projectDir: string): void {
  const gitignorePath = path.join(projectDir, ".gitignore");
  const requiredLines = [
    "# TeXFlow Studio isolated build & diff caches",
    ".texenv/build/",
    ".texenv/diff/",
    ".texenv/state.json",
    ".texenv/state.json.tmp",
    "*.aux",
    "*.log",
    "*.fls",
    "*.fdb_latexmk",
    "*.synctex.gz",
    "*.bbl",
    "*.blg",
    "*.out",
  ];
  let content = "";
  if (fs.existsSync(gitignorePath)) {
    content = fs.readFileSync(gitignorePath, "utf8");
  }
  const missing = requiredLines.filter((line) => !content.includes(line));
  if (missing.length > 0) {
    const prefix = content.length > 0 && !content.endsWith("\n") ? "\n\n" : content.length > 0 ? "\n" : "";
    fs.writeFileSync(gitignorePath, content + prefix + missing.join("\n") + "\n", "utf8");
  }
}

function ensureGitRepo(projectDir: string): void {
  const gitDir = path.join(projectDir, ".git");
  if (!fs.existsSync(gitDir)) {
    runCmd("git", ["init"], projectDir);
  }
  const nameCheck = runCmd("git", ["config", "user.name"], projectDir);
  if (!nameCheck.stdout.trim()) {
    runCmd("git", ["config", "user.name", "TeXFlow Studio"], projectDir);
  }
  const emailCheck = runCmd("git", ["config", "user.email"], projectDir);
  if (!emailCheck.stdout.trim()) {
    runCmd("git", ["config", "user.email", "texflow@local"], projectDir);
  }
}

export function getHeadCommit(projectDir: string): CheckpointInfo | null {
  const res = runCmd("git", ["log", "-1", "--format=%H|%h|%cI|%s"], projectDir);
  if (res.status !== 0 || !res.stdout.trim()) return null;
  const [hash, shortHash, date, ...msgParts] = res.stdout.trim().split("|");
  const message = msgParts.join("|");
  const { kind, displayName } = classifyCommit(hash, message, readLabels(projectDir));
  return { hash, shortHash, date, message, displayName, kind };
}

export function listCheckpoints(
  projectDir: string,
  limit = 30,
  includeSystem = false
): CheckpointInfo[] {
  const root = path.resolve(projectDir);
  const res = runCmd("git", ["log", `-n`, String(Math.max(limit * 3, 60)), "--format=%H|%h|%cI|%s"], root);
  if (res.status !== 0 || !res.stdout.trim()) return [];
  const labels = readLabels(root);
  const all = res.stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, shortHash, date, ...msgParts] = line.split("|");
      const message = msgParts.join("|");
      const { kind, displayName } = classifyCommit(hash, message, labels);
      return { hash, shortHash, date, message, displayName, kind };
    });
  const filtered = includeSystem ? all : all.filter((c) => c.kind !== "system");
  return filtered.slice(0, limit);
}

export function initEnv(
  projectDir: string,
  options: { mainFile?: string; engine?: LatexEngine } = {}
): { config: TexEnvConfig; state: TexFlowState; initialCommit?: CheckpointInfo } {
  const { root, envDir, texmfDir, buildDir, diffDir } = getTexEnvPaths(projectDir);
  ensureDir(envDir);
  ensureDir(path.join(texmfDir, "tex", "latex"));
  ensureDir(path.join(texmfDir, "bibtex", "bib"));
  ensureDir(path.join(texmfDir, "bibtex", "bst"));
  ensureDir(buildDir);
  ensureDir(diffDir);

  const existing = readConfig(root);
  const config: TexEnvConfig = {
    version: 1,
    mainFile: options.mainFile || existing?.mainFile || detectMainTexFile(root),
    engine: options.engine || existing?.engine || "pdflatex",
    extraArgs: existing?.extraArgs || [],
    packages: existing?.packages || [],
    baselineRef: existing?.baselineRef || "HEAD",
    autoCompileOnSave: existing?.autoCompileOnSave ?? true,
  };
  writeConfig(root, config);
  ensureGitIgnore(root);
  ensureGitRepo(root);

  let initialCommit = getHeadCommit(root) ?? undefined;
  if (!initialCommit) {
    runCmd("git", ["add", "-A"], root);
    runCmd("git", ["commit", "-m", "chore(texflow): initial baseline"], root);
    initialCommit = getHeadCommit(root) ?? undefined;
  }

  const state = writeState(root, {
    mainFile: config.mainFile,
    engine: config.engine,
    status: "idle",
    statusMessage: "Environment initialized",
  });
  return { config, state, initialCommit };
}

export function parseLatexLog(logText: string): { errors: DiagnosticItem[]; warnings: DiagnosticItem[] } {
  const errors: DiagnosticItem[] = [];
  const warnings: DiagnosticItem[] = [];
  const lines = logText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("! ")) {
      let lineNum: number | undefined;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const m = lines[j].match(/^l\.(\d+)\s/);
        if (m) {
          lineNum = parseInt(m[1], 10);
          break;
        }
      }
      errors.push({ level: "error", message: line.slice(2).trim(), line: lineNum });
    } else if (
      line.startsWith("LaTeX Warning:") ||
      line.startsWith("Package ") && line.includes("Warning:") ||
      line.startsWith("Overfull \\hbox")
    ) {
      const m = line.match(/input line (\d+)/);
      warnings.push({
        level: "warning",
        message: line.trim(),
        line: m ? parseInt(m[1], 10) : undefined,
      });
    }
  }
  return { errors, warnings };
}

function getEngineBin(engine: LatexEngine): string {
  switch (engine) {
    case "xelatex":
      return "xelatex";
    case "lualatex":
      return "lualatex";
    default:
      return "pdflatex";
  }
}

function getLatestMtimeMs(dir: string, exts: RegExp): number {
  let latest = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === TEXENV_DIR || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        latest = Math.max(latest, getLatestMtimeMs(full, exts));
      } else if (entry.isFile() && exts.test(entry.name)) {
        const m = fs.statSync(full).mtimeMs;
        if (m > latest) latest = m;
      }
    }
  } catch {
    // ignore
  }
  return latest;
}

function fastLatexBuild(
  engine: LatexEngine,
  texFileRel: string,
  outDirRel: string,
  extraArgs: string[],
  root: string,
  env: NodeJS.ProcessEnv,
  useSynctex: boolean
): { status: number; stdout: string; stderr: string; logText: string } {
  const bin = getEngineBin(engine);
  const baseName = path.basename(texFileRel, ".tex");
  const outDirAbs = path.join(root, outDirRel);
  const logAbs = path.join(outDirAbs, `${baseName}.log`);
  const auxAbs = path.join(outDirAbs, `${baseName}.aux`);
  const bblAbs = path.join(outDirAbs, `${baseName}.bbl`);

  const args = [
    "-interaction=nonstopmode",
    "-file-line-error",
    ...(useSynctex ? ["-synctex=1"] : []),
    `-output-directory=${outDirRel}`,
    ...extraArgs,
    texFileRel,
  ];

  // Fast 1-pass direct engine invocation (skips Perl latexmk startup overhead!)
  let res = runCmd(bin, args, root, env);
  let logText = fs.existsSync(logAbs) ? fs.readFileSync(logAbs, "utf8") : res.stdout + "\n" + res.stderr;

  // Check if bibtex is needed (first build, missing .bbl, .bib newer than .bbl, or undefined citation)
  const auxText = fs.existsSync(auxAbs) ? fs.readFileSync(auxAbs, "utf8") : "";
  const usesBib = auxText.includes("\\bibdata{") || auxText.includes("\\citation{");
  const bibMtime = usesBib ? getLatestMtimeMs(root, /\.bib$/i) : 0;
  const bblMtime = fs.existsSync(bblAbs) ? fs.statSync(bblAbs).mtimeMs : 0;
  const needsBibtex =
    usesBib &&
    (!fs.existsSync(bblAbs) ||
      bibMtime > bblMtime ||
      /LaTeX Warning: Citation .+ undefined/.test(logText));

  if (res.status === 0 && needsBibtex) {
    runCmd("bibtex", [`${outDirRel}/${baseName}`], root, env);
    res = runCmd(bin, args, root, env);
    logText = fs.existsSync(logAbs) ? fs.readFileSync(logAbs, "utf8") : res.stdout + "\n" + res.stderr;
  }

  // Only run a second pass if cross-references or labels actually changed
  const needsRerun =
    /Rerun to get cross-references right|Label\(s\) may have changed|Citation .+ undefined/i.test(logText);
  if (res.status === 0 && needsRerun) {
    res = runCmd(bin, args, root, env);
    logText = fs.existsSync(logAbs) ? fs.readFileSync(logAbs, "utf8") : res.stdout + "\n" + res.stderr;
  }

  return { status: res.status, stdout: res.stdout, stderr: res.stderr, logText };
}

export function compileProject(
  projectDir: string,
  options: { mainFile?: string; engine?: LatexEngine } = {}
): BuildResult {
  const root = path.resolve(projectDir);
  let config = readConfig(root);
  if (!config) {
    config = initEnv(root, options).config;
  }
  const mainFile = options.mainFile || config.mainFile;
  const engine = options.engine || config.engine;
  const { buildDir } = getTexEnvPaths(root);
  ensureDir(buildDir);

  writeState(root, { status: "compiling", statusMessage: `Compiling ${mainFile} (${engine})...` });

  const start = Date.now();
  const baseName = path.basename(mainFile, ".tex");
  const outDirRel = `${TEXENV_DIR}/build`;
  const env = buildIsolatedEnvVars(root);
  const res = fastLatexBuild(engine, mainFile, outDirRel, config.extraArgs, root, env, true);
  const durationMs = Date.now() - start;

  const pdfRel = `${outDirRel}/${baseName}.pdf`;
  const logRel = `${outDirRel}/${baseName}.log`;
  const pdfAbs = path.join(root, pdfRel);

  const { errors, warnings } = parseLatexLog(res.logText);
  const ok = res.status === 0 && fs.existsSync(pdfAbs);

  const result: BuildResult = {
    ok,
    pdfPath: pdfRel,
    logPath: logRel,
    errors,
    warnings,
    durationMs,
    compiledAt: new Date().toISOString(),
    exitCode: res.status,
  };

  writeState(root, {
    mainFile,
    engine,
    activeView: "latest",
    lastBuild: result,
    status: ok ? "idle" : "error",
    statusMessage: ok
      ? `Compiled in ${(durationMs / 1000).toFixed(1)}s`
      : `Compilation failed (${errors.length} error(s))`,
  });

  return result;
}

function resolveBaselineRef(projectDir: string, requestedRef?: string): CheckpointInfo {
  const root = path.resolve(projectDir);
  let ref = requestedRef || "HEAD";

  // If user asks for HEAD but working tree is clean and HEAD~1 exists, diff against HEAD~1 automatically!
  if (!requestedRef || requestedRef === "HEAD") {
    const statusRes = runCmd("git", ["status", "--porcelain"], root);
    if (!statusRes.stdout.trim()) {
      const prevCheck = runCmd("git", ["rev-parse", "--verify", "HEAD~1"], root);
      if (prevCheck.status === 0) {
        ref = "HEAD~1";
      }
    }
  }

  const infoRes = runCmd("git", ["log", "-1", "--format=%H|%h|%cI|%s", ref], root);
  if (infoRes.status !== 0 || !infoRes.stdout.trim()) {
    throw new Error(`Unable to resolve Git baseline ref "${ref}". Make sure the project has at least one checkpoint.`);
  }
  const [hash, shortHash, date, ...msgParts] = infoRes.stdout.trim().split("|");
  const message = msgParts.join("|");
  const { kind, displayName } = classifyCommit(hash, message, readLabels(root));
  return { hash, shortHash, date, message, displayName, kind };
}

function copyTexSourcesExcludingBbl(srcDir: string, destDir: string): void {
  ensureDir(destDir);
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === TEXENV_DIR || entry.name === "node_modules") continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTexSourcesExcludingBbl(srcPath, destPath);
    } else if (entry.isFile() && /\.(tex|bib|cls|sty|bst)$/i.test(entry.name)) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function generateDiff(
  projectDir: string,
  options: { baselineRef?: string; mainFile?: string } = {}
): DiffResult {
  const root = path.resolve(projectDir);
  let config = readConfig(root);
  if (!config) {
    config = initEnv(root, { mainFile: options.mainFile }).config;
  }
  const mainFile = options.mainFile || config.mainFile;
  const engine = config.engine;
  const { diffDir } = getTexEnvPaths(root);
  const baseDir = path.join(diffDir, "base");
  const currDir = path.join(diffDir, "curr");
  const baseRefMarker = path.join(baseDir, ".texflow_ref");

  const baseline = resolveBaselineRef(root, options.baselineRef);
  writeState(root, {
    status: "diffing",
    statusMessage: `Generating latexdiff against ${baseline.displayName}...`,
  });

  const start = Date.now();
  // Reuse cached baseline extraction when comparing against the same commit hash
  const cachedHash = fs.existsSync(baseRefMarker) ? fs.readFileSync(baseRefMarker, "utf8").trim() : "";
  if (cachedHash !== baseline.hash) {
    fs.rmSync(baseDir, { recursive: true, force: true });
    ensureDir(baseDir);
    const lsRes = runCmd("git", ["ls-tree", "-r", "--name-only", baseline.hash], root);
    if (lsRes.status === 0 && lsRes.stdout.trim()) {
      const files = lsRes.stdout.trim().split(/\r?\n/).filter(Boolean);
      for (const rel of files) {
        if (!/\.(tex|bib|cls|sty|bst)$/i.test(rel)) continue;
        const showRes = runCmd("git", ["show", `${baseline.hash}:${rel}`], root);
        if (showRes.status === 0) {
          const dest = path.join(baseDir, rel);
          ensureDir(path.dirname(dest));
          fs.writeFileSync(dest, showRes.stdout, "utf8");
        }
      }
    }
    fs.writeFileSync(baseRefMarker, baseline.hash, "utf8");
  }

  fs.rmSync(currDir, { recursive: true, force: true });
  ensureDir(currDir);

  const baseMainAbs = path.join(baseDir, mainFile);
  if (!fs.existsSync(baseMainAbs)) {
    const directRes = runCmd("git", ["show", `${baseline.hash}:${toPosixPath(mainFile)}`], root);
    if (directRes.status === 0 && directRes.stdout) {
      ensureDir(path.dirname(baseMainAbs));
      fs.writeFileSync(baseMainAbs, directRes.stdout, "utf8");
    }
  }
  if (!fs.existsSync(baseMainAbs)) {
    throw new Error(`Baseline commit ${baseline.shortHash} does not contain ${mainFile}.`);
  }

  // Stage current .tex sources into currDir WITHOUT .bbl so latexdiff never falsely marks unchanged References as added!
  copyTexSourcesExcludingBbl(root, currDir);
  const currMainAbs = path.join(currDir, mainFile);
  if (!fs.existsSync(currMainAbs)) {
    throw new Error(`Current project does not contain ${mainFile}.`);
  }

  const diffTexRel = `${TEXENV_DIR}/diff/diff.tex`;
  const diffTexAbs = path.join(root, diffTexRel);

  // Run latexdiff --flatten on isolated base/ vs curr/ (both free of stray .bbl files)
  let ldRes = runCmd(
    "latexdiff",
    ["--encoding=utf8", "--flatten", baseMainAbs, currMainAbs],
    root
  );
  if (ldRes.status !== 0 || !ldRes.stdout.includes("\\begin{document}")) {
    ldRes = runCmd("latexdiff", ["--encoding=utf8", baseMainAbs, currMainAbs], root);
  }
  if (ldRes.status !== 0 || !ldRes.stdout.trim()) {
    throw new Error(`latexdiff failed: ${ldRes.stderr}`);
  }
  fs.writeFileSync(diffTexAbs, ldRes.stdout, "utf8");

  // Fast direct engine compilation of diff.tex into .texenv/diff/diff.pdf
  const outDirRel = `${TEXENV_DIR}/diff`;
  const env = buildIsolatedEnvVars(root, [diffDir]);
  const compRes = fastLatexBuild(engine, diffTexRel, outDirRel, config.extraArgs, root, env, false);
  const durationMs = Date.now() - start;

  const pdfRel = `${outDirRel}/diff.pdf`;
  const pdfAbs = path.join(root, pdfRel);

  const { errors, warnings } = parseLatexLog(compRes.logText);
  const ok = compRes.status === 0 && fs.existsSync(pdfAbs);

  const result: DiffResult = {
    ok,
    baselineRef: baseline.hash,
    baselineShortHash: baseline.shortHash,
    baselineMessage: baseline.message,
    pdfPath: pdfRel,
    texPath: diffTexRel,
    errors,
    warnings,
    durationMs,
    generatedAt: new Date().toISOString(),
    exitCode: compRes.status,
  };

  writeState(root, {
    activeView: "diff",
    lastDiff: result,
    status: ok ? "idle" : "error",
    statusMessage: ok
      ? `Diff PDF ready vs ${baseline.shortHash} (${(durationMs / 1000).toFixed(1)}s)`
      : `Diff PDF failed (${errors.length} error(s))`,
  });

  return result;
}

export function saveCheckpoint(
  projectDir: string,
  message?: string,
  kind: "human" | "ai" = "human"
): { created: boolean; checkpoint: CheckpointInfo | null; note: string } {
  const root = path.resolve(projectDir);
  if (!readConfig(root)) {
    initEnv(root);
  }
  ensureGitIgnore(root);
  const status = runCmd("git", ["status", "--porcelain"], root);
  if (!status.stdout.trim()) {
    const head = getHeadCommit(root);
    return { created: false, checkpoint: head, note: "当前无新修改，无需重复保存快照。" };
  }
  const displayName = message?.trim() || formatLocalTimestamp();
  const commitMsg = `[${kind}] ${displayName}`;
  runCmd("git", ["add", "-A"], root);
  const commitRes = runCmd("git", ["commit", "-m", commitMsg], root);
  if (commitRes.status !== 0) {
    throw new Error(`Failed to create checkpoint: ${commitRes.stderr || commitRes.stdout}`);
  }
  const head = getHeadCommit(root);
  if (head) {
    const labels = readLabels(root);
    labels[head.hash] = { name: displayName, kind };
    writeLabels(root, labels);
  }
  const updatedHead = getHeadCommit(root);
  writeState(root, { status: "idle", statusMessage: `Saved checkpoint: ${displayName}` });
  return { created: true, checkpoint: updatedHead, note: `已保存快照「${displayName}」` };
}

export function renameCheckpoint(
  projectDir: string,
  targetRef: string,
  newName: string
): { checkpoint: CheckpointInfo } {
  const root = path.resolve(projectDir);
  const cleanName = newName.trim();
  if (!cleanName) {
    throw new Error("New checkpoint name cannot be empty.");
  }
  const targetRes = runCmd("git", ["log", "-1", "--format=%H|%h|%cI|%s", targetRef], root);
  if (targetRes.status !== 0 || !targetRes.stdout.trim()) {
    throw new Error(`Checkpoint "${targetRef}" not found.`);
  }
  const [hash, shortHash, date, ...msgParts] = targetRes.stdout.trim().split("|");
  const message = msgParts.join("|");
  const labels = readLabels(root);
  const existing = classifyCommit(hash, message, labels);
  labels[hash] = {
    name: cleanName,
    kind: existing.kind,
  };
  writeLabels(root, labels);
  writeState(root, { statusMessage: `Renamed checkpoint to "${cleanName}"` });
  return {
    checkpoint: {
      hash,
      shortHash,
      date,
      message,
      displayName: cleanName,
      kind: existing.kind,
    },
  };
}

export function rollbackToCheckpoint(
  projectDir: string,
  targetRef: string,
  options: { recompile?: boolean } = {}
): { restoredFrom: CheckpointInfo; newHead: CheckpointInfo | null; build?: BuildResult } {
  const root = path.resolve(projectDir);
  const targetRes = runCmd("git", ["log", "-1", "--format=%H|%h|%cI|%s", targetRef], root);
  if (targetRes.status !== 0 || !targetRes.stdout.trim()) {
    throw new Error(`Checkpoint "${targetRef}" not found.`);
  }
  const [hash, shortHash, date, ...msgParts] = targetRes.stdout.trim().split("|");
  const message = msgParts.join("|");
  const { kind, displayName } = classifyCommit(hash, message, readLabels(root));
  const restoredFrom: CheckpointInfo = { hash, shortHash, date, message, displayName, kind };

  // Safety auto-backup if uncommitted changes exist so nothing is ever permanently lost
  const dirty = runCmd("git", ["status", "--porcelain"], root);
  if (dirty.stdout.trim()) {
    runCmd("git", ["add", "-A"], root);
    runCmd("git", ["commit", "-m", `chore(texflow): auto-backup before rollback to ${shortHash}`], root);
  }

  // Non-destructive restore onto current branch
  const checkoutRes = runCmd("git", ["checkout", hash, "--", "."], root);
  if (checkoutRes.status !== 0) {
    throw new Error(`Failed to restore files from ${shortHash}: ${checkoutRes.stderr}`);
  }

  const afterStatus = runCmd("git", ["status", "--porcelain"], root);
  if (afterStatus.stdout.trim()) {
    runCmd("git", ["add", "-A"], root);
    runCmd("git", ["commit", "-m", `rollback(texflow): restore to ${shortHash} (${restoredFrom.message})`], root);
  }

  const newHead = getHeadCommit(root);
  let build: BuildResult | undefined;
  if (options.recompile !== false) {
    build = compileProject(root);
  } else {
    writeState(root, { status: "idle", statusMessage: `Rolled back to ${shortHash}` });
  }
  return { restoredFrom, newHead, build };
}

export function addEnvPackage(
  projectDir: string,
  sourcePath: string
): { installedPath: string; config: TexEnvConfig } {
  const root = path.resolve(projectDir);
  let config = readConfig(root);
  if (!config) {
    config = initEnv(root).config;
  }
  const srcAbs = path.resolve(sourcePath);
  if (!fs.existsSync(srcAbs)) {
    throw new Error(`Source file or directory not found: ${srcAbs}`);
  }
  const { texmfDir } = getTexEnvPaths(root);
  const ext = path.extname(srcAbs).toLowerCase();
  let subDir = path.join("tex", "latex");
  if (ext === ".bib") subDir = path.join("bibtex", "bib");
  else if (ext === ".bst") subDir = path.join("bibtex", "bst");

  const destDir = path.join(texmfDir, subDir);
  ensureDir(destDir);
  const base = path.basename(srcAbs);
  const destAbs = path.join(destDir, base);
  fs.cpSync(srcAbs, destAbs, { recursive: true, force: true });

  const relInstalled = toPosixPath(path.relative(root, destAbs));
  if (!config.packages.includes(relInstalled)) {
    config.packages.push(relInstalled);
    writeConfig(root, config);
  }
  writeState(root, { statusMessage: `Added isolated package ${base}` });
  return { installedPath: relInstalled, config };
}

export function exportDiffPdf(projectDir: string, outputPath?: string): { exportedPath: string } {
  const root = path.resolve(projectDir);
  const state = readState(root);
  let diffPdfAbs = state?.lastDiff?.pdfPath ? path.join(root, state.lastDiff.pdfPath) : "";
  if (!diffPdfAbs || !fs.existsSync(diffPdfAbs)) {
    const diffRes = generateDiff(root);
    diffPdfAbs = path.join(root, diffRes.pdfPath);
  }
  const config = readConfig(root);
  const baseName = path.basename(config?.mainFile || "main.tex", ".tex");
  const stamp = new Date().toISOString().slice(0, 10);
  const destAbs = outputPath
    ? path.resolve(root, outputPath)
    : path.join(root, `${baseName}_diff_${stamp}.pdf`);
  ensureDir(path.dirname(destAbs));
  fs.copyFileSync(diffPdfAbs, destAbs);
  return { exportedPath: destAbs };
}
