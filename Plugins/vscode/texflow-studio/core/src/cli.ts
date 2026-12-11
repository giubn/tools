#!/usr/bin/env node
import * as path from "path";
import {
  addEnvPackage,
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
} from "./engine";
import { LatexEngine } from "./types";

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  const projectDir = path.resolve(typeof flags.dir === "string" ? flags.dir : process.cwd());

  try {
    switch (cmd) {
      case "init": {
        const res = initEnv(projectDir, {
          mainFile: typeof flags.main === "string" ? flags.main : undefined,
          engine: typeof flags.engine === "string" ? (flags.engine as LatexEngine) : undefined,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "compile": {
        const res = compileProject(projectDir, {
          mainFile: typeof flags.main === "string" ? flags.main : undefined,
          engine: typeof flags.engine === "string" ? (flags.engine as LatexEngine) : undefined,
        });
        console.log(JSON.stringify(res, null, 2));
        process.exit(res.ok ? 0 : 1);
      }
      case "diff": {
        const res = generateDiff(projectDir, {
          baselineRef: typeof flags.base === "string" ? flags.base : positional[1],
          mainFile: typeof flags.main === "string" ? flags.main : undefined,
        });
        console.log(JSON.stringify(res, null, 2));
        process.exit(res.ok ? 0 : 1);
      }
      case "checkpoint": {
        const message = typeof flags.message === "string" ? flags.message : positional.slice(1).join(" ");
        const kind = flags.kind === "human" ? "human" : "ai";
        const res = saveCheckpoint(projectDir, message || undefined, kind);
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "rename": {
        const ref = typeof flags.ref === "string" ? flags.ref : positional[1];
        const newName = typeof flags.name === "string" ? flags.name : positional.slice(2).join(" ");
        if (!ref || !newName) throw new Error("Usage: texflow rename <ref> <newName>");
        const res = renameCheckpoint(projectDir, ref, newName);
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "history": {
        const limit = typeof flags.limit === "string" ? parseInt(flags.limit, 10) : 20;
        const res = listCheckpoints(projectDir, limit);
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "rollback": {
        const ref = typeof flags.ref === "string" ? flags.ref : positional[1];
        if (!ref) throw new Error("Usage: texflow rollback <commit-hash-or-ref>");
        const res = rollbackToCheckpoint(projectDir, ref, { recompile: flags["no-compile"] !== true });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "env-add": {
        const src = positional[1];
        if (!src) throw new Error("Usage: texflow env-add <path-to-sty-cls-bst-bib-or-dir>");
        const res = addEnvPackage(projectDir, src);
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "export-diff": {
        const out = typeof flags.out === "string" ? flags.out : positional[1];
        const res = exportDiffPdf(projectDir, out);
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case "status": {
        console.log(
          JSON.stringify(
            {
              config: readConfig(projectDir),
              state: readState(projectDir),
              checkpoints: listCheckpoints(projectDir, 5),
            },
            null,
            2
          )
        );
        break;
      }
      default: {
        console.log(`TeXFlow Studio CLI

Usage: texflow <command> [options]

Commands:
  init [--main main.tex] [--engine pdflatex|xelatex|lualatex]
  compile [--main main.tex] [--engine ...]
  diff [baselineRef] [--base <ref>]
  checkpoint [message] [--message "..."]
  history [--limit 20]
  rollback <ref> [--no-compile]
  env-add <file-or-dir>
  export-diff [outputPath]
  status

Global Options:
  --dir <projectDir>   Target LaTeX project directory (default: cwd)`);
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exit(1);
  }
}

main();
