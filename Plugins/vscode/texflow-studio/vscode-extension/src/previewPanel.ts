import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  CheckpointInfo,
  readConfig,
  readState,
  TexFlowState,
} from "texflow-core";

export interface SyncTexJumpPayload {
  page: number;
  xPt: number;
  yPt: number;
  mode: "latest" | "diff";
  clickedText: string;
  clickedWord: string;
}

export interface PreviewCallbacks {
  onCompile: () => Promise<void>;
  onDiff: (baselineRef?: string) => Promise<void>;
  onCheckpoint: () => Promise<void>;
  onRenameCheckpoint: (targetRef?: string) => Promise<void>;
  onRollback: (targetRef?: string) => Promise<void>;
  onExportDiff: () => Promise<void>;
  onInitEnv: () => Promise<void>;
  onSyncTexJump: (payload: SyncTexJumpPayload) => Promise<void>;
  getCheckpoints: () => CheckpointInfo[];
}

export class TexFlowPreviewPanel {
  public static currentPanel: TexFlowPreviewPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private projectDir: string;
  private activeMode: "latest" | "diff" = "latest";
  private selectedBaselineRef: string | undefined;
  private readonly callbacks: PreviewCallbacks;
  private readonly disposables: vscode.Disposable[] = [];

  public static createOrShow(
    extensionUri: vscode.Uri,
    projectDir: string,
    callbacks: PreviewCallbacks,
    initialMode?: "latest" | "diff"
  ): TexFlowPreviewPanel {
    if (TexFlowPreviewPanel.currentPanel) {
      TexFlowPreviewPanel.currentPanel.projectDir = projectDir;
      if (initialMode) {
        TexFlowPreviewPanel.currentPanel.activeMode = initialMode;
      }
      TexFlowPreviewPanel.currentPanel.panel.reveal(vscode.ViewColumn.Beside, true);
      TexFlowPreviewPanel.currentPanel.refresh();
      return TexFlowPreviewPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      "texflowPreview",
      "TeXFlow Preview",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media")],
      }
    );

    const instance = new TexFlowPreviewPanel(panel, extensionUri, projectDir, callbacks, initialMode);
    TexFlowPreviewPanel.currentPanel = instance;
    return instance;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    projectDir: string,
    callbacks: PreviewCallbacks,
    initialMode?: "latest" | "diff"
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.projectDir = projectDir;
    this.callbacks = callbacks;
    if (initialMode) {
      this.activeMode = initialMode;
    }

    this.panel.webview.html = this.getHtml();

    this.panel.webview.onDidReceiveMessage(
      async (msg) => {
        switch (msg.type) {
          case "ready":
            this.refresh();
            break;
          case "switchMode": {
            const nextMode = msg.mode === "diff" ? "diff" : "latest";
            this.activeMode = nextMode;
            if (msg.baselineRef) {
              this.selectedBaselineRef = msg.baselineRef;
            }
            if (nextMode === "diff" && this.isDiffStale(this.selectedBaselineRef)) {
              await this.callbacks.onDiff(this.selectedBaselineRef);
            } else {
              this.refresh();
            }
            break;
          }
          case "compile":
            await this.callbacks.onCompile();
            break;
          case "diff":
            this.activeMode = "diff";
            if (msg.baselineRef) {
              this.selectedBaselineRef = msg.baselineRef;
            }
            await this.callbacks.onDiff(this.selectedBaselineRef);
            break;
          case "checkpoint":
            await this.callbacks.onCheckpoint();
            break;
          case "renameCheckpoint":
            await this.callbacks.onRenameCheckpoint(msg.targetRef || undefined);
            break;
          case "rollback":
            await this.callbacks.onRollback(msg.targetRef || undefined);
            break;
          case "exportDiff":
            await this.callbacks.onExportDiff();
            break;
          case "initEnv":
            await this.callbacks.onInitEnv();
            break;
          case "syncTexJump":
            await this.callbacks.onSyncTexJump({
              page: Number(msg.page) || 1,
              xPt: Number(msg.xPt) || 0,
              yPt: Number(msg.yPt) || 0,
              mode: msg.mode === "diff" ? "diff" : "latest",
              clickedText: String(msg.clickedText || ""),
              clickedWord: String(msg.clickedWord || ""),
            });
            break;
        }
      },
      null,
      this.disposables
    );

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  public setMode(mode: "latest" | "diff"): void {
    this.activeMode = mode;
  }

  public getMode(): "latest" | "diff" {
    return this.activeMode;
  }

  public getSelectedBaselineRef(): string | undefined {
    return this.selectedBaselineRef;
  }

  private isDiffStale(targetBaselineRef?: string): boolean {
    const config = readConfig(this.projectDir);
    const state = readState(this.projectDir);
    const diffPdfRel = state?.lastDiff?.pdfPath || ".texenv/diff/diff.pdf";
    const diffPdfAbs = path.join(this.projectDir, diffPdfRel);
    if (!fs.existsSync(diffPdfAbs) || !state?.lastDiff?.generatedAt) {
      return true;
    }
    if (targetBaselineRef && state.lastDiff.baselineRef && targetBaselineRef !== state.lastDiff.baselineRef) {
      return true;
    }
    const diffMtime = fs.statSync(diffPdfAbs).mtimeMs;
    const mainTexAbs = path.join(this.projectDir, config?.mainFile || "main.tex");
    if (fs.existsSync(mainTexAbs) && fs.statSync(mainTexAbs).mtimeMs > diffMtime) {
      return true;
    }
    if (state.lastBuild?.compiledAt && Date.parse(state.lastBuild.compiledAt) > Date.parse(state.lastDiff.generatedAt)) {
      return true;
    }
    return false;
  }

  public refresh(forceMode?: "latest" | "diff"): void {
    if (forceMode) {
      this.activeMode = forceMode;
    }
    const config = readConfig(this.projectDir);
    const state: TexFlowState | null = readState(this.projectDir);
    const checkpoints = this.callbacks.getCheckpoints();

    let pdfRel =
      this.activeMode === "diff"
        ? state?.lastDiff?.pdfPath || ".texenv/diff/diff.pdf"
        : state?.lastBuild?.pdfPath || `.texenv/build/${path.basename(config?.mainFile || "main.tex", ".tex")}.pdf`;

    const pdfAbs = path.join(this.projectDir, pdfRel);
    let pdfBase64: string | null = null;
    if (fs.existsSync(pdfAbs)) {
      try {
        pdfBase64 = fs.readFileSync(pdfAbs).toString("base64");
      } catch {
        pdfBase64 = null;
      }
    }

    this.panel.title =
      this.activeMode === "diff" ? "TeXFlow: Diff PDF (红删蓝增)" : "TeXFlow: Latest PDF";

    this.panel.webview.postMessage({
      type: "update",
      mode: this.activeMode,
      initialized: Boolean(config),
      state,
      checkpoints,
      pdfBase64,
    });
  }

  public dispose(): void {
    TexFlowPreviewPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      d?.dispose();
    }
  }

  private getHtml(): string {
    const webview = this.panel.webview;
    const pdfJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "media", "pdfjs", "pdf.min.js")
    );
    const pdfWorkerUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "media", "pdfjs", "pdf.worker.min.js")
    );
    const csp = [
      "default-src 'none'",
      `script-src ${webview.cspSource} 'unsafe-inline'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `connect-src ${webview.cspSource} data: blob:`,
      `worker-src ${webview.cspSource} blob:`,
      `img-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource} data: blob:`,
    ].join("; ");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>TeXFlow Preview</title>
<style>
  :root {
    --bg: var(--vscode-editor-background, #1e1e1e);
    --fg: var(--vscode-editor-foreground, #d4d4d4);
    --bar-bg: var(--vscode-editorGroupHeader-tabsBackground, #252526);
    --border: var(--vscode-panel-border, #3c3c3c);
    --btn-bg: var(--vscode-button-secondaryBackground, #3a3d41);
    --btn-fg: var(--vscode-button-secondaryForeground, #ffffff);
    --btn-hover: var(--vscode-button-secondaryHoverBackground, #45494e);
    --accent: var(--vscode-button-background, #0e639c);
    --accent-fg: var(--vscode-button-foreground, #ffffff);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 0;
    background: var(--bg); color: var(--fg);
    font-family: var(--vscode-font-family, sans-serif);
    font-size: 12px;
    display: flex; flex-direction: column; height: 100vh; overflow: hidden;
  }
  .toolbar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
    padding: 6px 10px;
    background: var(--bar-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .seg {
    display: inline-flex; border: 1px solid var(--border); border-radius: 4px; overflow: hidden;
  }
  .seg button {
    border: none; border-radius: 0; padding: 4px 10px;
    background: transparent; color: var(--fg); cursor: pointer;
  }
  .seg button.active {
    background: var(--accent); color: var(--accent-fg); font-weight: 600;
  }
  button {
    background: var(--btn-bg); color: var(--btn-fg);
    border: 1px solid transparent; border-radius: 4px;
    padding: 4px 8px; cursor: pointer; font-size: 12px;
  }
  button:hover { background: var(--btn-hover); }
  select {
    background: var(--vscode-dropdown-background, #3c3c3c);
    color: var(--vscode-dropdown-foreground, #f0f0f0);
    border: 1px solid var(--border); border-radius: 4px;
    padding: 3px 8px; font-size: 12px; max-width: 280px;
  }
  .spacer { flex: 1; }
  .status {
    padding: 2px 8px; border-radius: 10px; font-size: 11px;
    background: rgba(128,128,128,0.2);
    max-width: 190px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .status.ok { background: rgba(46, 160, 67, 0.25); color: #7ee787; }
  .status.err { background: rgba(248, 81, 73, 0.25); color: #ff7b72; }
  .status.busy { background: rgba(56, 139, 253, 0.25); color: #79c0ff; }
  .errors-panel {
    display: none; max-height: 140px; overflow-y: auto;
    background: rgba(248, 81, 73, 0.12); border-bottom: 1px solid #f85149;
    padding: 6px 12px; font-family: monospace; font-size: 11px;
  }
  .errors-panel.visible { display: block; }
  #viewer {
    flex: 1; overflow: auto; padding: 14px 16px;
    background: #2b2b2b;
  }
  .page-wrapper {
    position: relative;
    margin: 0 auto 14px auto;
    background: #ffffff;
    box-shadow: 0 2px 12px rgba(0,0,0,0.45);
    overflow: hidden;
  }
  canvas.pdf-page {
    display: block;
    max-width: none;
  }
  .textLayer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    line-height: 1;
    text-size-adjust: none;
    forced-color-adjust: none;
    transform-origin: 0 0;
    user-select: text;
    -webkit-user-select: text;
    cursor: text;
  }
  .textLayer span, .textLayer br {
    color: transparent;
    position: absolute;
    white-space: pre;
    cursor: text;
    transform-origin: 0% 0%;
  }
  .textLayer ::selection {
    background: rgba(0, 120, 215, 0.35);
    color: transparent;
  }
  .empty {
    margin: 80px auto 0 auto; text-align: center; max-width: 380px; line-height: 1.6;
  }
  .empty h3 { margin-bottom: 8px; }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="seg">
      <button id="btnLatest" class="active">Latest PDF</button>
      <button id="btnDiff">Diff PDF (红删蓝增)</button>
    </div>
    <select id="baselineSelect" title="选择对比或回滚的历史版本"></select>
    <button id="btnRename" title="重命名当前选中的版本">✎ 重命名</button>
    <button id="btnCompile" title="在 .texenv 隔离环境中编译">▶ Compile</button>
    <button id="btnRunDiff" title="与当前选中的版本生成红删蓝增 Diff">⇄ Diff</button>
    <button id="btnCheckpoint" title="保存人工快照">💾 Checkpoint</button>
    <button id="btnRollback" title="回滚到当前选中的版本">↶ Rollback</button>
    <button id="btnExport" title="导出红删蓝增 Diff PDF">↗ Export Diff</button>
    <div class="spacer"></div>
    <button id="btnZoomOut" title="Zoom out">−</button>
    <span id="zoomLabel">100%</span>
    <button id="btnZoomIn" title="Zoom in">+</button>
    <button id="btnZoomFit" title="Fit width">Fit</button>
    <span id="statusBadge" class="status">Idle</span>
  </div>
  <div id="errorsPanel" class="errors-panel"></div>
  <div id="viewer">
    <div class="empty">
      <h3>TeXFlow Studio</h3>
      <p>Click <b>Compile</b> or ask any AI agent (Antigravity / MCP / CLI) to compile or diff your paper — this view updates automatically.</p>
    </div>
  </div>

  <script src="${pdfJsUri}"></script>
  <script src="${pdfWorkerUri}"></script>
  <script>
    const vscode = acquireVsCodeApi();
    // Force PDF.js to use the already-loaded globalThis.pdfjsWorker (avoids VS Code Webview cross-origin Worker block)
    window.Worker = undefined;
    if (window.pdfjsLib) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = "${pdfWorkerUri}";
    }

    let currentMode = "latest";
    let scale = 1.25;
    let fitWidth = true;
    let lastPdfBase64 = null;
    let renderToken = 0;

    const viewer = document.getElementById("viewer");
    const btnLatest = document.getElementById("btnLatest");
    const btnDiff = document.getElementById("btnDiff");
    const baselineSelect = document.getElementById("baselineSelect");
    const statusBadge = document.getElementById("statusBadge");
    const errorsPanel = document.getElementById("errorsPanel");
    const zoomLabel = document.getElementById("zoomLabel");

    btnLatest.onclick = () => vscode.postMessage({ type: "switchMode", mode: "latest", baselineRef: baselineSelect.value || undefined });
    btnDiff.onclick = () => vscode.postMessage({ type: "switchMode", mode: "diff", baselineRef: baselineSelect.value || undefined });
    document.getElementById("btnCompile").onclick = () => vscode.postMessage({ type: "compile" });
    document.getElementById("btnRunDiff").onclick = () =>
      vscode.postMessage({ type: "diff", baselineRef: baselineSelect.value || undefined });
    document.getElementById("btnCheckpoint").onclick = () => vscode.postMessage({ type: "checkpoint" });
    document.getElementById("btnRename").onclick = () =>
      vscode.postMessage({ type: "renameCheckpoint", targetRef: baselineSelect.value || undefined });
    document.getElementById("btnRollback").onclick = () =>
      vscode.postMessage({ type: "rollback", targetRef: baselineSelect.value || undefined });
    document.getElementById("btnExport").onclick = () => vscode.postMessage({ type: "exportDiff" });

    document.getElementById("btnZoomIn").onclick = () => { fitWidth = false; scale = Math.min(3.5, scale + 0.15); rerender(); };
    document.getElementById("btnZoomOut").onclick = () => { fitWidth = false; scale = Math.max(0.4, scale - 0.15); rerender(); };
    document.getElementById("btnZoomFit").onclick = () => { fitWidth = true; rerender(); };

    // Ctrl + Mouse Wheel smooth zoom
    let wheelTimer = null;
    viewer.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      fitWidth = false;
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      scale = Math.max(0.4, Math.min(3.5, +(scale + delta).toFixed(2)));
      zoomLabel.textContent = Math.round(scale * 100) + "%";
      if (wheelTimer) clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => rerender(), 60);
    }, { passive: false });

    // Switching baseline in Diff mode automatically regenerates Diff PDF
    baselineSelect.onchange = () => {
      if (currentMode === "diff" && baselineSelect.value) {
        vscode.postMessage({ type: "diff", baselineRef: baselineSelect.value });
      }
    };

    function formatCheckpointOption(cp) {
      const timeStr = (cp.date || "").slice(5, 16).replace("T", " ");
      const name = (cp.displayName || cp.message || "未命名").slice(0, 26);
      if (cp.kind === "baseline") {
        return "🔵 [基线] " + name + " (" + timeStr + ")";
      }
      if (cp.kind === "ai") {
        return "🟣 [AI] " + name + " (" + timeStr + ")";
      }
      return "🟢 [人工] " + name + " (" + timeStr + ")";
    }

    function base64ToUint8Array(base64) {
      const raw = atob(base64);
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      return arr;
    }

    async function renderPdf(base64) {
      const myToken = ++renderToken;
      const prevScrollTop = viewer.scrollTop;
      const prevScrollLeft = viewer.scrollLeft;

      if (!base64) {
        viewer.innerHTML = '<div class="empty"><h3>No PDF yet</h3><p>' +
          (currentMode === "diff"
            ? 'Click <b>⇄ Diff</b> to generate a visual red/blue latexdiff PDF.'
            : 'Click <b>▶ Compile</b> to build your LaTeX paper inside <code>.texenv</code>.') +
          '</p></div>';
        return;
      }

      try {
        const bytes = base64ToUint8Array(base64);
        const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
        if (myToken !== renderToken) return;

        const frag = document.createDocumentFragment();
        const dpr = window.devicePixelRatio || 1;
        // Reserve scrollbar & padding width so Fit mode never triggers horizontal overflow
        const containerWidth = Math.max(260, viewer.clientWidth - 48);

        for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
          const page = await doc.getPage(pageNum);
          if (myToken !== renderToken) return;

          const baseViewport = page.getViewport({ scale: 1 });
          const effectiveScale = fitWidth ? containerWidth / baseViewport.width : scale;
          if (pageNum === 1) {
            scale = effectiveScale;
            zoomLabel.textContent = Math.round(effectiveScale * 100) + "%";
          }

          const viewport = page.getViewport({ scale: effectiveScale });
          const cssW = Math.floor(viewport.width);
          const cssH = Math.floor(viewport.height);

          const wrapper = document.createElement("div");
          wrapper.className = "page-wrapper";
          wrapper.style.width = cssW + "px";
          wrapper.style.height = cssH + "px";

          const canvas = document.createElement("canvas");
          canvas.className = "pdf-page";
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = cssW + "px";
          canvas.style.height = cssH + "px";

          const ctx = canvas.getContext("2d");
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          await page.render({ canvasContext: ctx, viewport }).promise;

          const textLayer = document.createElement("div");
          textLayer.className = "textLayer";
          textLayer.style.setProperty("--scale-factor", String(effectiveScale));
          textLayer.style.width = cssW + "px";
          textLayer.style.height = cssH + "px";

          wrapper.appendChild(canvas);
          wrapper.appendChild(textLayer);

          // Render selectable/copyable transparent text layer
          try {
            const textContent = await page.getTextContent();
            if (myToken !== renderToken) return;
            await pdfjsLib.renderTextLayer({
              textContentSource: textContent,
              container: textLayer,
              viewport,
              textDivs: [],
            }).promise;
          } catch {
            // Non-fatal: canvas still renders even if textLayer fails
          }

          // Double-click anywhere on page -> SyncTeX / smart jump to left .tex line
          wrapper.addEventListener("dblclick", (ev) => {
            const rect = wrapper.getBoundingClientRect();
            const relX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
            const relY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
            const xPt = (relX / rect.width) * baseViewport.width;
            const yPt = (relY / rect.height) * baseViewport.height;

            // Collect clicked span + neighboring spans for reliable Diff-mode matching
            let clickedText = "";
            const spans = Array.from(textLayer.querySelectorAll("span"));
            let idx = spans.indexOf(ev.target);
            if (idx === -1) {
              // Find closest span by bounding box
              let bestDist = Infinity;
              for (let i = 0; i < spans.length; i++) {
                const r = spans[i].getBoundingClientRect();
                const cx = (r.left + r.right) / 2;
                const cy = (r.top + r.bottom) / 2;
                const d = Math.hypot(cx - ev.clientX, cy - ev.clientY);
                if (d < bestDist) { bestDist = d; idx = i; }
              }
            }
            if (idx >= 0) {
              const startIdx = Math.max(0, idx - 2);
              const endIdx = Math.min(spans.length, idx + 4);
              clickedText = spans.slice(startIdx, endIdx).map((s) => s.textContent || "").join(" ").trim();
            }

            const clickedWord = (window.getSelection && window.getSelection().toString() || "").trim();
            vscode.postMessage({
              type: "syncTexJump",
              page: pageNum,
              xPt,
              yPt,
              mode: currentMode,
              clickedText,
              clickedWord,
            });
          });

          frag.appendChild(wrapper);
        }

        if (myToken !== renderToken) return;
        viewer.innerHTML = "";
        viewer.appendChild(frag);
        viewer.scrollTop = prevScrollTop;
        viewer.scrollLeft = prevScrollLeft;
      } catch (err) {
        viewer.innerHTML = '<div class="empty"><h3>Failed to render PDF</h3><pre>' + String(err) + '</pre></div>';
      }
    }

    function rerender() {
      if (lastPdfBase64) renderPdf(lastPdfBase64);
    }

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (msg.type !== "update") return;

      currentMode = msg.mode;
      btnLatest.classList.toggle("active", currentMode === "latest");
      btnDiff.classList.toggle("active", currentMode === "diff");

      // Populate baseline checkpoints
      const prevVal = baselineSelect.value;
      baselineSelect.innerHTML = "";
      const cps = msg.checkpoints || [];
      if (cps.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "(No checkpoints yet)";
        baselineSelect.appendChild(opt);
      } else {
        for (const cp of cps) {
          const opt = document.createElement("option");
          opt.value = cp.hash;
          opt.textContent = formatCheckpointOption(cp);
          opt.title = cp.shortHash + " | " + cp.date + " | " + cp.message;
          baselineSelect.appendChild(opt);
        }
        if (prevVal && cps.some((c) => c.hash === prevVal)) {
          baselineSelect.value = prevVal;
        }
      }

      // Update status badge & error drawer
      const st = msg.state;
      statusBadge.className = "status";
      if (!msg.initialized) {
        statusBadge.textContent = "Not initialized";
      } else if (st?.status === "compiling" || st?.status === "diffing") {
        statusBadge.classList.add("busy");
        statusBadge.textContent = st.statusMessage || "Working...";
      } else if (st?.status === "error") {
        statusBadge.classList.add("err");
        statusBadge.textContent = st.statusMessage || "Error";
      } else {
        statusBadge.classList.add("ok");
        statusBadge.textContent = st?.statusMessage || "Ready";
      }

      const activeDiag = currentMode === "diff" ? st?.lastDiff : st?.lastBuild;
      const errs = activeDiag?.errors || [];
      if (errs.length > 0) {
        errorsPanel.classList.add("visible");
        errorsPanel.innerHTML = errs
          .map((e) => "<div><b>Error" + (e.line ? " (L" + e.line + ")" : "") + ":</b> " + e.message + "</div>")
          .join("");
      } else {
        errorsPanel.classList.remove("visible");
        errorsPanel.innerHTML = "";
      }

      // Only re-render canvases when the PDF bytes actually changed (prevents flicker/jump on status-only updates)
      if (msg.pdfBase64 !== lastPdfBase64) {
        lastPdfBase64 = msg.pdfBase64;
        renderPdf(lastPdfBase64);
      }
    });

    vscode.postMessage({ type: "ready" });
  </script>
</body>
</html>`;
  }
}
