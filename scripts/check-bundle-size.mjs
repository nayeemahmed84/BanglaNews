import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BUDGETS_KB = {
  totalJsGzip: 650,
  totalCssGzip: 60,
  singleJsGzip: 260,
};

function collectFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function gzipSizeKb(filePath) {
  const buf = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(buf);
  return gz.length / 1024;
}

const distDir = path.resolve(__dirname, '../dist/assets');
const files = collectFiles(distDir, ['.js', '.css']);

if (files.length === 0) {
  console.error('No built assets found in dist/assets. Run `npm run build` first.');
  process.exit(1);
}

let totalJs = 0;
let totalCss = 0;
let hasErrors = false;

for (const file of files) {
  const rel = path.relative(distDir, file);
  const kb = gzipSizeKb(file);
  if (file.endsWith('.js')) {
    totalJs += kb;
    if (kb > BUDGETS_KB.singleJsGzip) {
      console.error(`OVER BUDGET: ${rel} = ${kb.toFixed(2)} KB gzip (limit: ${BUDGETS_KB.singleJsGzip} KB)`);
      hasErrors = true;
    }
  } else if (file.endsWith('.css')) {
    totalCss += kb;
  }
}

console.log(`Total JS (gzip):  ${totalJs.toFixed(2)} KB (budget: ${BUDGETS_KB.totalJsGzip} KB)`);
console.log(`Total CSS (gzip): ${totalCss.toFixed(2)} KB (budget: ${BUDGETS_KB.totalCssGzip} KB)`);

if (totalJs > BUDGETS_KB.totalJsGzip || totalCss > BUDGETS_KB.totalCssGzip) {
  hasErrors = true;
}

if (hasErrors) {
  console.error('Bundle size exceeds budget!');
  process.exit(1);
}

console.log('All bundles within budget.');
