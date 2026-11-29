import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {selectProvenCandidate} from '../scripts/github-proof-selection.mjs';

const git = promisify(execFile);
test('automatic selection cannot be combined with a manually supplied candidate', async () => {
  const experiment = fileURLToPath(new URL('../scripts/github-cleanup-experiment.mjs', import.meta.url));
  await assert.rejects(git(process.execPath, [experiment, '--target', '.', '--candidate', 'src/a.js', '--select-proven', '--checks', 'checks.json', '--head', 'a'.repeat(40), '--output', '.']), /Specify one candidate/);
});

test('selects only a fresh engine-proven candidate on the requested commit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'guardian-proof-select-'));
  try {
    await mkdir(join(root, 'src'));
    await mkdir(join(root, '.guardian'));
    await writeFile(join(root, 'package.json'), JSON.stringify({name: 'fixture-app', private: true}));
    await writeFile(join(root, '.guardian/config.json'), JSON.stringify({version: 1, protectedPaths: [], ignoredPaths: [], closedWorld: {profile: 'node-application-v1', commitment: 'all-runtime-roots-declared', entryFiles: ['src/main.js']}}));
    await writeFile(join(root, 'src/main.js'), 'export const main = true;\n');
    await writeFile(join(root, 'src/orphan.js'), 'export const orphan = true;\n');
    for (const args of [['init', '-q'], ['config', 'user.name', 'Fixture'], ['config', 'user.email', 'fixture@example.invalid'], ['add', '.'], ['commit', '-qm', 'fixture']]) await git('git', ['-C', root, ...args]);
    const head = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    assert.equal(await selectProvenCandidate(root, head), 'src/orphan.js');
    await assert.rejects(selectProvenCandidate(root, 'a'.repeat(40)), /commit/i);
    await writeFile(join(root, 'src/orphan.js'), 'changed');
    await assert.rejects(selectProvenCandidate(root, head), /clean|proof|candidate/i);
    await git('git', ['-C', root, 'checkout', '--', 'src/orphan.js']);
    await writeFile(join(root, '.guardian/config.json'), JSON.stringify({version: 1, protectedPaths: ['src/orphan.js'], ignoredPaths: [], closedWorld: {profile: 'node-application-v1', commitment: 'all-runtime-roots-declared', entryFiles: ['src/main.js']}}));
    await git('git', ['-C', root, 'add', '.guardian/config.json']);
    await git('git', ['-C', root, 'commit', '-qm', 'protect candidate']);
    const protectedHead = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    await assert.rejects(selectProvenCandidate(root, protectedHead), /candidate|proof/i);
    await writeFile(join(root, '.guardian/config.json'), JSON.stringify({version: 1, protectedPaths: [], ignoredPaths: []}));
    await git('git', ['-C', root, 'add', '.guardian/config.json']);
    await git('git', ['-C', root, 'commit', '-qm', 'remove proof configuration']);
    const unconfiguredHead = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    await assert.rejects(selectProvenCandidate(root, unconfiguredHead), /closed-world-not-configured/i);
    await writeFile(join(root, '.guardian/config.json'), JSON.stringify({version: 1, protectedPaths: [], ignoredPaths: [], closedWorld: {profile: 'node-application-v1', commitment: 'all-runtime-roots-declared', entryFiles: ['src/main.js']}}));
    await writeFile(join(root, 'guardian-checks.json'), JSON.stringify({build: {command: 'node', args: ['src/orphan.js']}}));
    await git('git', ['-C', root, 'add', '.']);
    await git('git', ['-C', root, 'commit', '-qm', 'add verification configuration']);
    const checksHead = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    await assert.rejects(selectProvenCandidate(root, checksHead), /unsupported-runtime-configuration/i);
    const check = {command: 'node', args: ['src/main.js']};
    await writeFile(join(root, 'guardian-checks.json'), JSON.stringify({build: check, typecheck: check, test: check, requireAll: true}));
    await git('git', ['-C', root, 'add', 'guardian-checks.json']);
    await git('git', ['-C', root, 'commit', '-qm', 'declare verification roots']);
    const supportedHead = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    assert.equal(await selectProvenCandidate(root, supportedHead), 'src/orphan.js');
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('a proven candidate can run the real cleanup experiment with tracked verification roots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'guardian-proof-e2e-'));
  let output;
  try {
    output = await mkdtemp(join(tmpdir(), 'guardian-proof-output-'));
    await mkdir(join(root, 'src'));
    await mkdir(join(root, '.guardian'));
    await writeFile(join(root, 'package.json'), JSON.stringify({name: 'proof-e2e', private: true, type: 'module'}));
    await writeFile(join(root, '.guardian/config.json'), JSON.stringify({version: 1, protectedPaths: [], ignoredPaths: [], closedWorld: {profile: 'node-application-v1', commitment: 'all-runtime-roots-declared', entryFiles: ['src/main.js', 'src/check.js']}}));
    await writeFile(join(root, 'src/main.js'), 'export const sum = (a, b) => a + b;\n');
    const checkSource = "import assert from 'node:assert/strict'; import {sum} from './main.js'; assert.equal(sum(2, 3), 5);\n";
    await writeFile(join(root, 'src/check.js'), checkSource);
    await writeFile(join(root, 'src/orphan.js'), 'export const orphan = true;\n');
    const check = {command: 'node', args: ['src/check.js']};
    await writeFile(join(root, 'guardian-checks.json'), JSON.stringify({build: check, typecheck: check, test: check, requireAll: true}));
    for (const args of [['init', '-q'], ['config', 'user.name', 'Fixture'], ['config', 'user.email', 'fixture@example.invalid'], ['add', '.'], ['commit', '-qm', 'fixture']]) await git('git', ['-C', root, ...args]);
    const head = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    const candidate = await selectProvenCandidate(root, head);
    assert.equal(candidate, 'src/orphan.js');
    const experiment = fileURLToPath(new URL('../scripts/github-cleanup-experiment.mjs', import.meta.url));
    await git(process.execPath, [experiment, '--target', root, '--select-proven', '--checks', 'guardian-checks.json', '--head', head, '--output', output], {timeout: 120_000});
    const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    const patch = await readFile(join(output, 'cleanup.patch'), 'utf8');
    assert.equal(report.baseCommit, head);
    assert.equal(report.candidate, candidate);
    assert.equal(report.verified, true);
    assert.equal(report.selection, 'closed-world');
    assert.equal(report.patchSha256, createHash('sha256').update(patch, 'utf8').digest('hex'));
    assert.match(report.note, /revalidat/i);
    assert.match(patch, /deleted file mode/);
    assert.match(patch, /src\/orphan\.js/);
    assert.equal(await readFile(join(root, candidate), 'utf8'), 'export const orphan = true;\n');
    assert.equal((await git('git', ['-C', root, 'status', '--porcelain'])).stdout.trim(), '');

    await writeFile(join(root, 'src/check.js'), checkSource.replace('), 5)', '), 6)'));
    await git('git', ['-C', root, 'add', 'src/check.js']);
    await git('git', ['-C', root, 'commit', '-qm', 'make verification fail']);
    const failingHead = (await git('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    assert.equal(await selectProvenCandidate(root, failingHead), candidate);
    const failedOutput = join(output, 'failed');
    await mkdir(failedOutput);
    const branches = (await git('git', ['-C', root, 'branch', '--list', 'cleancode/auto-*'])).stdout;
    await assert.rejects(git(process.execPath, [experiment, '--target', root, '--select-proven', '--checks', 'guardian-checks.json', '--head', failingHead, '--output', failedOutput], {timeout: 120_000}));
    assert.deepEqual(await readdir(failedOutput), []);
    assert.equal((await git('git', ['-C', root, 'branch', '--list', 'cleancode/auto-*'])).stdout, branches);
    assert.equal(await readFile(join(root, candidate), 'utf8'), 'export const orphan = true;\n');
    assert.equal((await git('git', ['-C', root, 'status', '--porcelain'])).stdout.trim(), '');
  } finally {
    await rm(root, {recursive: true, force: true});
    if (output !== undefined) await rm(output, {recursive: true, force: true});
  }
});
