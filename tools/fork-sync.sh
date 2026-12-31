#!/usr/bin/env bash
# Fork only: merge an upstream release into a branch and open a pull request. See FORK.md.
# Usage: tools/fork-sync.sh [vX.Y.Z]   (default: upstream's latest release)
set -euo pipefail
cd "$(dirname "$0")/.."

upstream=Valen-Team/valen-skydive
fork="$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')"
[ "$fork" != "$upstream" ] || { echo "origin is upstream, not a fork" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit or stash your changes first" >&2; exit 1; }

[ "$(gh api "repos/$fork" --jq .permissions.push)" = true ] || {
  echo "The active gh account cannot push to $fork. Switch account, or set GH_TOKEN for one that can." >&2
  exit 1
}

tag="${1:-$(gh api "repos/$upstream/releases/latest" --jq .tag_name)}"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a release tag: $tag" >&2; exit 1; }

git fetch --quiet origin main
# --no-tags keeps upstream's tags out of this clone, so they cannot be pushed to the fork by accident.
git fetch --quiet --no-tags "https://github.com/$upstream.git" "refs/tags/$tag"
release="$(git rev-parse 'FETCH_HEAD^{commit}')"
if git merge-base --is-ancestor "$release" origin/main; then
  echo "Up to date: the fork already contains upstream $tag"
  exit 0
fi

branch="sync/$tag"
title="Merge upstream $tag"
body="Brings in [$upstream $tag](https://github.com/$upstream/releases/tag/$tag).

Merge this with **Create a merge commit**, not squash, so the next sync knows this release is already in."
if git show-ref --verify --quiet "refs/heads/$branch"; then
  echo "Branch $branch exists from an earlier run. Finish it, or delete it with: git branch -D $branch" >&2
  exit 1
fi
git switch --no-track -c "$branch" origin/main
if ! git merge --no-ff -m "$title" "$release"; then
  cat >&2 <<MSG

Resolve the conflicts above, keeping the changes listed in FORK.md. Then:
  git add -A && git commit --no-edit
  npm ci --ignore-scripts && npm test   # Node 24
  git push -u origin $branch
  gh pr create --repo $fork --base main --head $branch --title "$title" --body "$body"
To give up instead: git merge --abort && git switch main && git branch -D $branch
MSG
  exit 1
fi
git push -u origin "$branch"
gh pr create --repo "$fork" --base main --head "$branch" --title "$title" --body "$body"
