'use strict';
// Builds the Windows "Update Only" NSIS package from already-built dist/ and
// frontend/out. Same appId/upgrade identity as the full setup.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const updateDir = path.join(root, 'build', 'update-only');
const helperDir = path.join(updateDir, 'helper');
const sqliteSrc = path.join(root, 'node_modules', 'better-sqlite3');
const MIN_TESTED_VERSION = process.env.FLO_UPDATE_MIN_TESTED_VERSION || '3.13.24';

function latestSchemaVersion() {
  const source = fs.readFileSync(path.join(root, 'main', 'db.ts'), 'utf8');
  const start = source.indexOf('const MIGRATIONS');
  const end = source.indexOf('const LEGACY_LOCAL_MIGRATIONS');
  if (start < 0 || end < 0) throw new Error('MIGRATIONS block not found in main/db.ts');
  const versions = [...source.slice(start, end).matchAll(/^\s+version: (\d+),$/gm)].map((m) =>
    Number(m[1]),
  );
  if (versions.length === 0) throw new Error('no migrations found');
  return Math.max(...versions);
}

for (const required of ['dist/main/index.js', 'frontend/out/index.html']) {
  if (!fs.existsSync(path.join(root, required))) {
    throw new Error(`${required} missing: run npm run build:frontend && npm run build first`);
  }
}

fs.rmSync(helperDir, { recursive: true, force: true });
fs.mkdirSync(path.join(helperDir, 'better-sqlite3', 'prebuilds'), { recursive: true });
fs.copyFileSync(path.join(updateDir, 'flo-update.js'), path.join(helperDir, 'flo-update.js'));
fs.copyFileSync(
  path.join(sqliteSrc, 'package.json'),
  path.join(helperDir, 'better-sqlite3', 'package.json'),
);
fs.cpSync(path.join(sqliteSrc, 'lib'), path.join(helperDir, 'better-sqlite3', 'lib'), {
  recursive: true,
});
fs.copyFileSync(
  path.join(sqliteSrc, 'prebuilds', 'win32-x64.node'),
  path.join(helperDir, 'better-sqlite3', 'prebuilds', 'win32-x64.node'),
);

const schema = latestSchemaVersion();
fs.writeFileSync(
  path.join(updateDir, 'update-defines.nsh'),
  [
    `!define FLO_TARGET_SCHEMA ${schema}`,
    `!define FLO_MIN_TESTED_VERSION "${MIN_TESTED_VERSION}"`,
    `!define FLO_USERDATA_DIR_NAME "${pkg.name}"`,
    '',
  ].join('\r\n'),
);
console.log(
  `update-only: version ${pkg.version}, target schema v${schema}, min tested ${MIN_TESTED_VERSION}`,
);

const builder = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder',
);
const args = [
  '--win',
  'nsis',
  '--x64',
  '--publish',
  'never',
  '-c.npmRebuild=false',
  '-c.nsis.include=build/update-only/installer-update.nsh',
  '-c.nsis.artifactName=FloCafe-v${version}-Update-Only.${ext}',
  `-c.directories.output=${process.env.FLO_UPDATE_OUTPUT || 'release-update'}`,
];
const result = spawnSync(builder, args, {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
