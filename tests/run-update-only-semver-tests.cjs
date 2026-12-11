#!/usr/bin/env node
/*
 * Update-Only version guard: SemVer precedence implemented in NSIS (build/update-only/semver.nsh).
 * Static checks run everywhere. The behavioural table compiles the real semver.nsh into a small
 * harness and runs it, which needs Windows and makensis (FLO_MAKENSIS, the electron-builder cache,
 * or PATH); without them the limitation is reported and only the static checks run.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const semverNsh = path.join(root, 'build', 'update-only', 'semver.nsh');
const guardNsh = path.join(root, 'build', 'update-only', 'installer-update.nsh');

// [installed, update, expected compare result]; 2 = update is newer, 1 = installed is newer, E = invalid.
const CASES = [
  ['3.14.15', '3.14.17-rc.3', '2'],
  ['3.14.15', '3.14.17', '2'],
  ['3.14.17-rc.1', '3.14.17-rc.2', '2'],
  ['3.14.17-rc.2', '3.14.17-rc.3', '2'],
  ['3.14.17-rc.2', '3.14.17', '2'],
  ['3.14.17-rc.3', '3.14.17', '2'],
  ['3.14.17-rc.2', '3.14.17-rc.10', '2'],
  ['3.14.17-rc.9', '3.14.17-rc.10', '2'],
  ['3.14.16-recovery.1', '3.14.17-rc.3', '2'],
  ['3.13.24', '3.14.17-rc.3', '2'],
  ['3.9.99', '3.10.0', '2'],
  ['3.14.17-beta.2', '3.14.17-rc.1', '2'],
  ['3.14.17-alpha', '3.14.17-alpha.1', '2'],
  ['3.14.17-rc.1', '3.14.17-rc.a', '2'],
  ['3.14.17-RC.1', '3.14.17-rc.1', '2'],
  ['3.14.17', '3.14.17-rc.3', '1'],
  ['3.14.17', '3.14.16', '1'],
  ['3.14.17', '3.14.15', '1'],
  ['3.14.17-rc.10', '3.14.17-rc.2', '1'],
  ['3.14.17-rc.3', '3.14.16-recovery.1', '1'],
  ['3.14.17-rc.3', '3.14.17-rc.3', '0'],
  ['3.14.17', '3.14.17+build.5', '0'],
  ['', '3.14.17', 'E'],
  ['3.14', '3.14.17', 'E'],
  ['v3.14.15', '3.14.17', 'E'],
  ['3.14.15.1', '3.14.17', 'E'],
  ['03.14.15', '3.14.17', 'E'],
  ['3.14.15-', '3.14.17', 'E'],
  ['3.14.15-rc..1', '3.14.17', 'E'],
  ['3.14.15-rc.01', '3.14.17', 'E'],
  ['3.14.15-rc_1', '3.14.17', 'E'],
  ['3.14.15+', '3.14.17', 'E'],
  ['3.14.15 ', '3.14.17', 'E'],
  ['3.14.1234567890', '3.14.17', 'E'],
  ['3.14.15', 'garbage', 'E'],
];

// Required installer decisions from the release-fix approval.
const REQUIRED = [
  ['3.14.15', '3.14.17-rc.3', 'ALLOW'],
  ['3.14.15', '3.14.17', 'ALLOW'],
  ['3.14.17-rc.1', '3.14.17-rc.2', 'ALLOW'],
  ['3.14.17-rc.2', '3.14.17-rc.3', 'ALLOW'],
  ['3.14.17-rc.2', '3.14.17', 'ALLOW'],
  ['3.14.17-rc.3', '3.14.17', 'ALLOW'],
  ['3.14.17-rc.2', '3.14.17-rc.10', 'ALLOW'],
  ['3.14.17', '3.14.17-rc.3', 'BLOCK'],
  ['3.14.17', '3.14.16', 'BLOCK'],
  ['3.14.15', 'garbage', 'FAIL_CLOSED'],
];

const decision = (result) => (result === 'E' ? 'FAIL_CLOSED' : result === '1' ? 'BLOCK' : 'ALLOW');

let failures = 0;
function check(ok, message) {
  if (ok) {
    console.log(`ok   ${message}`);
  } else {
    failures += 1;
    console.error(`FAIL ${message}`);
  }
}

const guard = fs.readFileSync(guardNsh, 'utf8');
check(
  !guard.includes('${VersionCompare}'),
  'installer-update.nsh no longer uses NSIS VersionCompare',
);
check(guard.includes('update-only\\semver.nsh'), 'installer-update.nsh includes semver.nsh');
const invalidBranches =
  guard.match(/\$\{floSemverCompare\}[^\n]*\n\s*\$\{If\} \$R0 == "E"[\s\S]*?Quit/g) || [];
check(invalidBranches.length === 2, 'both version comparisons quit when a version is invalid');
check(
  /\$\{If\} \$R0 == 1[\s\S]*?SetErrorLevel 11[\s\S]*?Quit/.test(guard),
  'an installed newer version is still refused',
);

for (const [installed, update, expected] of REQUIRED) {
  const row = CASES.find(([a, b]) => a === installed && b === update);
  check(
    row && decision(row[2]) === expected,
    `table covers ${installed || '(empty)'} -> ${update}: ${expected}`,
  );
}

function findMakensis() {
  if (process.env.FLO_MAKENSIS) return process.env.FLO_MAKENSIS;
  const cache = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache');
  if (process.env.LOCALAPPDATA && fs.existsSync(cache)) {
    for (const outer of fs.readdirSync(cache).filter((d) => d.startsWith('nsis'))) {
      const outerDir = path.join(cache, outer);
      for (const inner of fs.readdirSync(outerDir)) {
        const candidate = path.join(outerDir, inner, 'makensis.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  const probe = spawnSync('makensis', ['/VERSION'], { encoding: 'utf8' });
  return probe.status === 0 ? 'makensis' : null;
}

const makensis = process.platform === 'win32' ? findMakensis() : null;
if (!makensis) {
  console.log(
    process.platform === 'win32'
      ? 'LIMITATION: makensis not found (set FLO_MAKENSIS); behavioural table not executed'
      : 'LIMITATION: the NSIS harness runs on Windows only; behavioural table not executed',
  );
} else {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-semver-'));
  try {
    const results = path.join(work, 'results.txt');
    const lines = [
      'Unicode true',
      'SilentInstall silent',
      'RequestExecutionLevel user',
      `OutFile "${path.join(work, 'harness.exe')}"`,
      `!include "${semverNsh}"`,
      'Section',
      `  FileOpen $9 "${results}" w`,
      ...CASES.flatMap(([a, b], i) => [
        `  \${floSemverCompare} "${a}" "${b}" $8`,
        `  FileWrite $9 "${i}|$8$\\r$\\n"`,
      ]),
      '  FileClose $9',
      'SectionEnd',
      '',
    ];
    fs.writeFileSync(path.join(work, 'harness.nsi'), lines.join('\r\n'));
    const build = spawnSync(makensis, ['/V2', '/WX', path.join(work, 'harness.nsi')], {
      encoding: 'utf8',
    });
    check(build.status === 0, `harness compiles with /WX (${makensis})`);
    if (build.status !== 0) console.error(build.stdout, build.stderr);
    else {
      const run = spawnSync(path.join(work, 'harness.exe'), [], { encoding: 'utf8' });
      check(run.status === 0 && fs.existsSync(results), 'harness runs');
      const actual = new Map(
        (fs.existsSync(results) ? fs.readFileSync(results, 'utf8') : '')
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => line.split('|')),
      );
      CASES.forEach(([a, b, expected], i) => {
        const got = actual.get(String(i));
        check(
          got === expected,
          `compare(${JSON.stringify(a)}, ${JSON.stringify(b)}) = ${expected} (got ${got}) -> ${decision(got)}`,
        );
      });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.error(`\n${failures} update-only semver check(s) failed`);
  process.exit(1);
}
console.log('\nupdate-only semver checks passed');
