#!/usr/bin/env node
// What a tag needs before anything is built or published (.github/workflows/release.yml, the job "gate"): the signature of
// the executables is turned on (the repository variable SIGN_BINARIES is "true"), its commit is on main, and the check
// "check" of GitHub Actions (.github/workflows/ci.yml) succeeded on it. Anything else, a check still running or that cannot
// be read included, stops the release. The workflow is read from the tagged commit: this guards against a
// mistake; who may push a tag is the business of a ruleset of the repository.
// Usage, in a checkout with its whole history: SIGN_BINARIES=true GH_TOKEN=… GITHUB_REPOSITORY=<owner>/<name> node scripts/release-gate.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REQUIRED = 'check';

/** Why nothing may be published while the executables are not signed, undefined once [signBinaries] is exactly "true". */
export const signatureOff = (signBinaries) => (signBinaries === 'true' ? undefined
  : `the executables would not be signed: the repository variable SIGN_BINARIES is ${signBinaries ? `"${signBinaries}"` : 'not set'}, not "true". No release and no npm package until the certificates are there (README § Binaries)`);

/** Why [commit] may not be published, undefined when it may. [runs]: its check runs, as GitHub gives them. */
export function refusal(commit, onMain, runs) {
  if (!onMain) return `${commit} is not on main: merge it first, then tag the commit of main`;
  const checks = runs.filter((r) => r.name === REQUIRED && r.app?.slug === 'github-actions');
  if (!checks.length) return `${commit} has no check "${REQUIRED}": wait for the CI of main, then run this job again`;
  const bad = checks.find((r) => r.status !== 'completed' || r.conclusion !== 'success');
  return bad ? `the check "${REQUIRED}" of ${commit} is ${bad.conclusion ?? bad.status}, not success` : undefined;
}

/** Whether [commit] is an ancestor of [branch]; a git that cannot tell (an unknown branch, a shallow history) is an error. */
export function isOn(commit, branch, cwd) {
  const { status, stderr, error } = spawnSync('git', ['merge-base', '--is-ancestor', commit, branch], { cwd, encoding: 'utf8' });
  if (status === 0) return true;
  if (status === 1) return false;
  throw new Error(`git cannot tell whether ${commit} is on ${branch}: ${error?.message ?? stderr.trim()}`);
}

/** Why the commit checked out may not be published, undefined when it may, and the commit. */
function commitRefusal() {
  // The commit checked out: GITHUB_SHA may be the one of an annotated tag.
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const onMain = isOn(commit, 'origin/main');
  const { check_runs: runs } = onMain
    ? JSON.parse(execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/commits/${commit}/check-runs?check_name=${REQUIRED}&filter=latest&per_page=100`], { encoding: 'utf8' }))
    : { check_runs: [] };
  return { commit, why: refusal(commit, onMain, runs) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const off = signatureOff(process.env.SIGN_BINARIES);
  const { commit, why } = off ? { why: off } : commitRefusal();
  if (why) {
    // An annotation of GitHub Actions: read on the page of the run, without opening its log.
    console.log(`::error title=Nothing is published::${why}`);
    process.exitCode = 1;
  } else console.log(`The executables are signed, ${commit} is on main and its check "${REQUIRED}" succeeded`);
}
