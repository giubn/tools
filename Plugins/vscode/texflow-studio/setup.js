#!/usr/bin/env node
/**
 * TeXFlow Studio — One-command cross-platform installer for humans & AI agents.
 * Usage: node setup.js [--skip-vsix] [--skip-mcp]
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = __dirname;
const args = new Set(process.argv.slice(2));
const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

function run(cmd, cmdArgs, cwd) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    shell: isWin,
    windowsHide: true,
  });
  return res.status ?? 1;
}

function checkCmd(cmd) {
  const res = spawnSync(isWin ? "where" : "which", [cmd], {
    encoding: "utf8",
    windowsHide: true,
  });
  return res.status === 0 ? res.stdout.trim().split(/\r?\n/)[0] : null;
}

console.log("=== TeXFlow Studio Setup ===");

// 1. Check required local tools
const checks = {
  git: checkCmd("git"),
  pdflatex: checkCmd("pdflatex"),
  xelatex: checkCmd("xelatex"),
  latexdiff: checkCmd("latexdiff"),
  code: checkCmd("code"),
};
console.log("Environment check:", JSON.stringify(checks, null, 2));

// 2. Install & build core CLI
console.log("\n[1/3] Building texflow-core CLI...");
const coreDir = path.join(root, "core");
if (run(npmCmd, ["install"], coreDir) !== 0 || run(npmCmd, ["run", "build"], coreDir) !== 0) {
  console.error("Failed to build texflow-core.");
  process.exit(1);
}

// 3. Optionally build MCP server
if (!args.has("--skip-mcp")) {
  console.log("\n[2/3] Building optional texflow-mcp server...");
  const mcpDir = path.join(root, "mcp");
  run(npmCmd, ["install"], mcpDir);
  run(npmCmd, ["run", "build"], mcpDir);
} else {
  console.log("\n[2/3] Skipping optional MCP build (--skip-mcp).");
}

// 4. Install latest .vsix into VS Code
if (!args.has("--skip-vsix")) {
  console.log("\n[3/3] Installing VS Code extension (.vsix)...");
  const extDir = path.join(root, "vscode-extension");
  const vsixFiles = fs
    .readdirSync(extDir)
    .filter((f) => f.endsWith(".vsix"))
    .sort()
    .reverse();

  if (vsixFiles.length === 0) {
    console.warn("No prebuilt .vsix found in vscode-extension/.");
  } else if (!checks.code) {
    console.warn("VS Code CLI ('code') not found on PATH. Install manually:", path.join(extDir, vsixFiles[0]));
  } else {
    const latestVsix = path.join(extDir, vsixFiles[0]);
    const st = run("code", ["--install-extension", latestVsix, "--force"], extDir);
    if (st !== 0) {
      console.warn("Failed to install VSIX via 'code'. You can install it manually from:", latestVsix);
    } else {
      console.log("Installed VS Code extension:", vsixFiles[0]);
    }
  }
}

const cliPath = path.join(coreDir, "dist", "cli.js");
console.log("\n=== Setup Complete ===");
console.log("CLI Path:", cliPath);
console.log("Quick test: node \"" + cliPath + "\" --help");
console.log("Reload VS Code (Developer: Reload Window) to activate TeXFlow Studio.");
