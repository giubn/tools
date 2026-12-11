const fs = require("fs");
const path = require("path");

const srcDir = path.join(__dirname, "..", "node_modules", "pdfjs-dist", "build");
const destDir = path.join(__dirname, "..", "media", "pdfjs");

fs.mkdirSync(destDir, { recursive: true });
for (const file of ["pdf.min.js", "pdf.worker.min.js"]) {
  const src = path.join(srcDir, file);
  const dest = path.join(destDir, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing pdfjs asset: ${src}`);
  }
  fs.copyFileSync(src, dest);
}
console.log("Copied pdfjs-dist assets to media/pdfjs");
