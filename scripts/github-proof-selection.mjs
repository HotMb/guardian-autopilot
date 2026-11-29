import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {promisify} from 'node:util';
import {analyzeClosedWorld, hasMatchingClosedWorldProof, validateClosedWorldProof} from '@cleancode/core';
import {WorktreeExecutor} from '@cleancode/core/executor';

const exec = promisify(execFile);

// This only selects a candidate; it does not authorize deletion or publication.
export async function selectProvenCandidate(root, expectedHead) {
  if (typeof expectedHead !== 'string' || !/^[a-f\d]{40}$/i.test(expectedHead)) throw new Error('Invalid requested commit');
  const readHead = async () => (await exec('git', ['-C', root, 'rev-parse', 'HEAD'], {timeout: 30_000, windowsHide: true})).stdout.trim().toLowerCase();
  const requireClean = async () => {
    const status = (await exec('git', ['-C', root, 'status', '--porcelain=v1', '--untracked-files=all'], {timeout: 30_000, windowsHide: true, maxBuffer: 20 * 1024 * 1024})).stdout;
    if (status.trim()) throw new Error('Checkout must be clean');
  };
  if (await readHead() !== expectedHead.toLowerCase()) throw new Error('Checkout does not match requested commit');
  await requireClean();
  const analysis = await analyzeClosedWorld(root);
  if (!analysis.complete) {
    const codes = [...new Set(analysis.blockers.map((blocker) => blocker.code))].sort();
    const detail = codes.length ? `: ${codes.slice(0, 10).join(', ')}${codes.length > 10 ? ', …' : ''}` : '';
    throw new Error(`No candidate: closed-world proof is incomplete${detail}`);
  }
  for (const path of [...analysis.proofs.keys()].sort()) {
    try {
      const preview = await new WorktreeExecutor({rootDir: root}).previewDeletionExperiment([path]);
      if (preview.paths.length !== 1 || preview.paths[0] !== path) continue;
      const proof = analysis.proofs.get(path);
      const bytes = await readFile(resolve(root, path));
      const text = bytes.toString('utf8');
      const normalized = Buffer.from(text, 'utf8').equals(bytes) ? Buffer.from(text.replaceAll('\r\n', '\n'), 'utf8') : bytes;
      const digest = createHash('sha256').update(normalized).digest('hex');
      if (!hasMatchingClosedWorldProof({kind: 'closed-world-unreachable', path, evidence: [proof]}, expectedHead.toLowerCase(), digest)) continue;
      await validateClosedWorldProof(root, path, proof);
      if (await readHead() !== expectedHead.toLowerCase()) throw new Error('Checkout commit changed');
      await requireClean();
      return path;
    } catch {
      // A protected or stale candidate is never selected.
    }
  }
  throw new Error('No eligible candidate with a fresh proof');
}
