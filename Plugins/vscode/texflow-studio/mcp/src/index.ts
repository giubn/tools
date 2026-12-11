#!/usr/bin/env node
import * as readline from "readline";
import {
  addEnvPackage,
  compileProject,
  exportDiffPdf,
  generateDiff,
  initEnv,
  LatexEngine,
  listCheckpoints,
  readConfig,
  readState,
  renameCheckpoint,
  rollbackToCheckpoint,
  saveCheckpoint,
} from "texflow-core";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: "texflow_init",
    description:
      "Initialize an isolated .texenv virtual environment and Git repository for a LaTeX paper project.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        mainFile: { type: "string", description: "Main .tex file (e.g. main.tex). Auto-detected if omitted." },
        engine: {
          type: "string",
          enum: ["pdflatex", "xelatex", "lualatex"],
          description: "LaTeX engine (default: pdflatex).",
        },
      },
      required: ["projectDir"],
    },
  },
  {
    name: "texflow_compile",
    description:
      "Compile the LaTeX paper inside its isolated .texenv environment, return structured errors/warnings, and trigger live VS Code PDF refresh.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        mainFile: { type: "string", description: "Optional override for main .tex file." },
        engine: { type: "string", enum: ["pdflatex", "xelatex", "lualatex"] },
      },
      required: ["projectDir"],
    },
  },
  {
    name: "texflow_diff",
    description:
      "Generate a visual latexdiff PDF (red strikethrough deletions + blue underlined additions) against a Git checkpoint and trigger VS Code to display it.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        baselineRef: {
          type: "string",
          description: "Git commit hash or ref to compare against (defaults to HEAD, or HEAD~1 if working tree is clean).",
        },
        mainFile: { type: "string" },
      },
      required: ["projectDir"],
    },
  },
  {
    name: "texflow_checkpoint",
    description: "Save a Git checkpoint snapshot of the paper (tagged as AI by default) so you can diff against it or rollback later.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        message: { type: "string", description: "Short description of this checkpoint (defaults to local timestamp)." },
        kind: { type: "string", enum: ["ai", "human"], description: "Who created this checkpoint (default: ai)." },
      },
      required: ["projectDir"],
    },
  },
  {
    name: "texflow_rename_checkpoint",
    description: "Rename an existing checkpoint's display label without rewriting Git history.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        targetRef: { type: "string", description: "Git commit hash or ref of the checkpoint." },
        newName: { type: "string", description: "New display name for the checkpoint." },
      },
      required: ["projectDir", "targetRef", "newName"],
    },
  },
  {
    name: "texflow_rollback",
    description:
      "Safely rollback the paper to a previous Git checkpoint (non-destructive: auto-backs up dirty state and records a restore commit) and recompile.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        targetRef: { type: "string", description: "Git commit hash or ref to restore." },
        recompile: { type: "boolean", description: "Whether to recompile immediately (default: true)." },
      },
      required: ["projectDir", "targetRef"],
    },
  },
  {
    name: "texflow_history",
    description: "List recent Git checkpoints for the LaTeX project.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        limit: { type: "number", description: "Max checkpoints to return (default: 20)." },
      },
      required: ["projectDir"],
    },
  },
  {
    name: "texflow_status",
    description: "Get .texenv configuration, last build/diff status, and recent checkpoints.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
      },
      required: ["projectDir"],
    },
  },
  {
    name: "texflow_env_add",
    description: "Add a .sty, .cls, .bst, .bib file or folder into the project's isolated .texenv/texmf tree.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        sourcePath: { type: "string", description: "Path to the file or folder to install into .texenv." },
      },
      required: ["projectDir", "sourcePath"],
    },
  },
  {
    name: "texflow_export_diff",
    description: "Export the compiled visual latexdiff PDF to a shareable path for advisors or reviewers.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Absolute path to the LaTeX project directory." },
        outputPath: { type: "string", description: "Optional output PDF path." },
      },
      required: ["projectDir"],
    },
  },
];

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function handleToolCall(name: string, args: Record<string, unknown>) {
  const projectDir = String(args.projectDir || "");
  if (!projectDir) {
    throw new Error("projectDir is required");
  }
  switch (name) {
    case "texflow_init":
      return initEnv(projectDir, {
        mainFile: args.mainFile ? String(args.mainFile) : undefined,
        engine: args.engine ? (String(args.engine) as LatexEngine) : undefined,
      });
    case "texflow_compile":
      return compileProject(projectDir, {
        mainFile: args.mainFile ? String(args.mainFile) : undefined,
        engine: args.engine ? (String(args.engine) as LatexEngine) : undefined,
      });
    case "texflow_diff":
      return generateDiff(projectDir, {
        baselineRef: args.baselineRef ? String(args.baselineRef) : undefined,
        mainFile: args.mainFile ? String(args.mainFile) : undefined,
      });
    case "texflow_checkpoint":
      return saveCheckpoint(
        projectDir,
        args.message ? String(args.message) : undefined,
        args.kind === "human" ? "human" : "ai"
      );
    case "texflow_rename_checkpoint":
      return renameCheckpoint(projectDir, String(args.targetRef || ""), String(args.newName || ""));
    case "texflow_rollback":
      return rollbackToCheckpoint(projectDir, String(args.targetRef || ""), {
        recompile: args.recompile !== false,
      });
    case "texflow_history":
      return listCheckpoints(projectDir, typeof args.limit === "number" ? args.limit : 20);
    case "texflow_status":
      return {
        config: readConfig(projectDir),
        state: readState(projectDir),
        checkpoints: listCheckpoints(projectDir, 10),
      };
    case "texflow_env_add":
      return addEnvPackage(projectDir, String(args.sourcePath || ""));
    case "texflow_export_diff":
      return exportDiffPdf(projectDir, args.outputPath ? String(args.outputPath) : undefined);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return;
  }

  // Notifications have no id
  if (req.id === undefined || req.id === null) {
    return;
  }

  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "texflow-mcp", version: "0.1.0" },
        },
      });
    } else if (req.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: { tools: TOOLS },
      });
    } else if (req.method === "tools/call") {
      const params = req.params || {};
      const toolName = String(params.name || "");
      const toolArgs = (params.arguments as Record<string, unknown>) || {};
      try {
        const output = handleToolCall(toolName, toolArgs);
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          },
        });
      } catch (err) {
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          },
        });
      }
    } else if (req.method === "ping") {
      send({ jsonrpc: "2.0", id: req.id, result: {} });
    } else {
      send({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      });
    }
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
});
