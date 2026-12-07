#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
branch=local/t3code-macos-clean
file=.github/workflows/local-macos-dmg.yml
gh_cli=${T3_DMG_GH:-gh}
fail() { echo "$*" >&2; exit 1; }
source_ready() {
  [[ $(git branch --show-current) == "$branch" ]] || fail "请在 $branch 源码分支运行"
  git diff --quiet HEAD -- || fail '请先处理已跟踪文件的修改'
  ! git rev-parse -q --verify MERGE_HEAD >/dev/null || fail '合并尚未提交'
}
remote_is() {
  local url=$1 target=$2
  url=${url%/}; url=${url%.git}
  [[ $url == "https://github.com/$target" || $url == "git@github.com:$target" || $url == "ssh://git@github.com/$target" ]] || fail "远端不匹配：应为 $target"
}
if [[ ${1:-inspect} == status && -n ${GH_REPO:-} ]]; then
  repo=$GH_REPO
else
  url=$(git remote get-url fork)
  case $url in
    https://github.com/*|ssh://git@github.com/*) repo=${url#*github.com/} ;;
    git@github.com:*) repo=${url#git@github.com:} ;;
    *) fail 'fork 必须指向 GitHub 仓库' ;;
  esac
  repo=${repo%/}; repo=${repo%.git}
fi
[[ $repo =~ ^[a-zA-Z0-9_-]+/[a-zA-Z0-9._-]+$ ]] || fail '仓库应为 owner/repo'
shopt -s nocasematch
[[ $repo != pingdotgg/t3code ]] || fail '目标不能是上游仓库'
shopt -u nocasematch
api=repos/$repo
export GH_HOST=github.com
case ${1:-inspect} in
  workflow|dispatch|status)
    [[ $gh_cli =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || fail 'T3_DMG_GH 只接受命令名'
    command -v "$gh_cli" >/dev/null || fail "找不到 GitHub 客户端：$gh_cli"
    ;;
esac
if [[ ${1:-inspect} != status ]]; then
  remote_is "$(git remote get-url origin)" pingdotgg/t3code
  remote_is "$(git remote get-url fork)" "$repo"
fi
export PATH="$PWD/node_modules/.bin:$PATH"
case ${1:-inspect} in
  inspect)
    git status --short --branch
    git log -1 --oneline origin/main
    git log -1 --oneline fork/main -- "$file"
    git log --first-parent -5 --oneline HEAD
    ;;
  sync)
    source_ready
    git fetch --no-tags origin main
    git fetch --no-tags fork main "$branch"
    git merge --ff-only "fork/$branch"
    git merge --no-ff --no-commit origin/main
    ;;
  check)
    git diff --check origin/main
    node -e 'const want=require("./apps/server/package.json").dependencies["@cursor/sdk"], got=require("./apps/server/node_modules/@cursor/sdk/package.json").version; if(want!==got) throw Error(`Cursor SDK: expected ${want}, installed ${got}`)'
    vp test run apps/desktop/src/app/DesktopPreReadyPlatform.test.ts apps/server/src/environment/ServerEnvironment.test.ts scripts/build-desktop-artifact.test.ts
    ;;
  workflow)
    draft=${2:?请指定已审阅的 YAML 文件}
    ruby -ryaml -e 'w=YAML.load_file(ARGV.fetch(0)); abort "missing build/publish" unless %w[build publish].all? {|j| w.fetch("jobs").key?(j)}' "$draft"
    old=$(git rev-parse "fork/main:$file")
    [[ $("$gh_cli" api "$api/contents/$file?ref=main" --jq .sha) == "$old" ]] || fail '远端 YAML 已变化，重新获取并审阅'
    new=$(git hash-object "$draft")
    [[ $old != "$new" ]] || { echo '工作流无改动'; exit 0; }
    base64 < "$draft" | tr -d '\n' | "$gh_cli" api -X PUT "$api/contents/$file" -f branch=main -f sha="$old" -f message='ci(mac): update local DMG workflow' -F content=@- --jq .commit.sha
    git fetch --no-tags fork main
    [[ $(git rev-parse "fork/main:$file") == "$new" ]] || fail '远端 YAML 与审阅稿不符'
    ;;
  dispatch)
    source_ready
    remote_is "$(git remote get-url --push --all fork)" "$repo"
    git merge-base --is-ancestor origin/main HEAD || fail '源码未包含已获取的上游版本'
    sha=$(git rev-parse HEAD); main=$(git rev-parse fork/main)
    [[ $("$gh_cli" api "$api/git/ref/heads/main" --jq .object.sha) == "$main" ]] || fail 'fork/main 已更新，需要重新审阅'
    [[ $("$gh_cli" api "$api/actions/workflows/${file##*/}" --jq .state) == active ]] || fail "工作流未启用。获准后执行 $gh_cli workflow enable ${file##*/} -R $repo"
    vp run check:changed origin/main --compact
    git -c credential.helper= -c credential.helper="!$gh_cli auth git-credential" push fork "$sha:refs/heads/$branch"
    [[ $("$gh_cli" api "$api/git/ref/heads/$branch" --jq .object.sha) == "$sha" ]] || fail '远端源码不匹配'
    url=$("$gh_cli" workflow run "${file##*/}" -R "$repo" --ref main -f "branch=$sha")
    echo "$url"
    id=${url##*/}; [[ $id =~ ^[0-9]+$ ]] || fail '请按提交查询已触发的运行，不要重复触发'
    actual=$("$gh_cli" run view "$id" -R "$repo" --json headSha,displayTitle --jq '[.headSha,.displayTitle]|@tsv')
    [[ $actual == "$main"$'\t'"Build macOS DMGs from $sha" ]] || fail '已触发，但运行与预期提交不符；不要重试'
    ;;
  status)
    id=${2:?请提供 GitHub Actions 运行编号}; [[ $id =~ ^[0-9]+$ ]] || fail '运行编号必须为数字'
    "$gh_cli" run view "$id" -R "$repo" --json url,displayTitle,headSha,status,conclusion,jobs --jq '{url,displayTitle,headSha,status,conclusion,jobs:[.jobs[]|{name,status,conclusion}]}'
    tag=$("$gh_cli" run view "$id" -R "$repo" --json number,attempt,jobs --jq 'select(any(.jobs[]; .name=="publish" and .conclusion=="success")) | "macos-\(.number).\(.attempt)"')
    if [[ -n $tag ]]; then "$gh_cli" release view "$tag" -R "$repo" --json url,isDraft,assets --jq '{url,isDraft,assets:[.assets[].name]}'; fi
    ;;
  *) fail '用法：inspect | sync | check | workflow FILE | dispatch | status RUN_ID' ;;
esac
