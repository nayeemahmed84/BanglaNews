#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error('Usage: npm run release <semver-version>  (e.g., 1.0.0)');
  process.exit(1);
}

// Update package.json
const pkgPath = path.join(rootDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.version = version;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

// Update src-tauri/tauri.conf.json
const tauriPath = path.join(rootDir, 'src-tauri/tauri.conf.json');
if (fs.existsSync(tauriPath)) {
  const tauri = JSON.parse(fs.readFileSync(tauriPath, 'utf8'));
  tauri.version = version;
  fs.writeFileSync(tauriPath, `${JSON.stringify(tauri, null, 2)}\n`);
}

// Update src-tauri/Cargo.toml
const cargoPath = path.join(rootDir, 'src-tauri/Cargo.toml');
if (fs.existsSync(cargoPath)) {
  let cargo = fs.readFileSync(cargoPath, 'utf8');
  cargo = cargo.replace(/^version = ".*"/m, `version = "${version}"`);
  fs.writeFileSync(cargoPath, cargo);
}

console.log(`Version updated to ${version}`);

execSync('git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml', {
  cwd: rootDir,
  stdio: 'inherit',
});
execSync(`git commit -m "chore: release v${version}"`, { cwd: rootDir, stdio: 'inherit' });
execSync(`git tag v${version}`, { cwd: rootDir, stdio: 'inherit' });
execSync('git push && git push --tags', { cwd: rootDir, stdio: 'inherit' });

console.log(`Release v${version} pushed! GitHub Actions will build and publish artifacts.`);
