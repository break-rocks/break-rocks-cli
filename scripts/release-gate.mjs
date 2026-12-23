#!/usr/bin/env node
// What a tag needs before anything is published (.github/workflows/release.yml, the job "gate"): its commit is on main, and
// the check "check" of GitHub Actions (.github/workflows/ci.yml) succeeded on it. Anything else, a check still running or
// that cannot be read included, stops the release. The workflow is read from the tagged commit: this guards against a
// mistake; who may push a tag is the business of a ruleset of the repository.
// Usage, in a checkout with its whole history: GH_TOKEN=… GITHUB_REPOSITORY=<owner>/<name> node scripts/release-gate.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REQUIRED = 'check';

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The commit checked out: GITHUB_SHA may be the one of an annotated tag.
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const onMain = isOn(commit, 'origin/main');
  const { check_runs: runs } = onMain
    ? JSON.parse(execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/commits/${commit}/check-runs?check_name=${REQUIRED}&filter=latest&per_page=100`], { encoding: 'utf8' }))
    : { check_runs: [] };
  const why = refusal(commit, onMain, runs);
  if (why) {
    console.error(`Nothing is published: ${why}`);
    process.exitCode = 1;
  } else console.log(`${commit} is on main and its check "${REQUIRED}" succeeded`);
}
