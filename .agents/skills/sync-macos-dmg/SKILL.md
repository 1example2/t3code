---
name: sync-macos-dmg
description: 同步上游和 macOS 本机清理改动，在项目的 GitHub 分支仓库构建两种架构的安装包（DMG），或核对已有构建的发布状态。
---

# 同步 macOS 本机清理版

从仓库根目录使用 `run=.agents/skills/sync-macos-dmg/scripts/run.sh`；下文的 `bash "$run"` 都指这个脚本。默认推进到**远程构建已提交且身份已核对**，不在本地完整构建。用户只问状态时，直接执行第 5 步，不合并、不重跑。访问 GitHub 前用 `gh auth status` 核对身份。环境和排错说明都在本技能目录内。

1. **盘点。** 运行 `bash "$run" inspect`。新检出或工具缺失时，按[环境与排错](references/runbook.md#环境)准备。以当前提交、锁文件和远端工作流为准，不按旧交接重放已合入的提交。检查未跟踪文件，保留用户草稿；不要 `git add -A`。若用户说「compose yaml」，先核对实际文件：本流程维护 GitHub 打包工作流，不新建 Docker Compose。
2. **合并。** 在源码分支执行 `bash "$run" sync`。冲突用 `git diff --name-only --diff-filter=U` 定位；按新版调用关系保留代理和本机策略（遥测、更新、云连接、Apple Speech），不整文件选边。按[清理版验收条件](references/runbook.md#清理版验收条件)检查自动合并的打包入口和依赖版本。若 Cursor SDK 已升级，用锁定版本的实际包（含项目补丁）核实三个入口；匹配失效要修适配和测试，不能跳过。仅暂存本轮源码，确认 `git ls-files -u` 为空；若有 `MERGE_HEAD`，完成合并提交，不改写历史。
3. **验证。** 运行 `bash "$run" check`；按实际冲突补跑相邻测试。直接相关失败须修好重跑。工具或本地依赖与锁文件不符时，不把旧依赖的结果当成新版通过；报告具体阻塞，不靠本地完整打包兜底。推送前通过项目的变更检查，不用 `HEAD` 替代上游基线。
4. **核对工作流并提交。** 读 `git show fork/main:.github/workflows/local-macos-dmg.yml`，核对按完整源码提交检出、排除 `.repos/`、显式开启清理模式、两种架构都校验 DMG、两者成功后才发布。若需调整，从该版本导出到临时文件，编辑后 `bash "$run" workflow 临时文件`；不要用来源不明的旧草稿覆盖远端，也不要把 YAML 提交到源码分支。若不需修改，直接继续。`bash "$run" dispatch` 仅推源码到个人仓库并触发。若提示工作流被手动禁用，仅在获准启用时按提示操作。提交是否成功不确定时先按[发布排错](references/runbook.md#发布排错)核对已有运行，不重复触发。
5. **交付。** 对脚本返回的运行编号执行 `bash "$run" status 编号`。回报上游、源码、工作流提交，测试通过及未通过项、运行链接和两种架构各自状态。排队或运行中不算成功；只有发布任务成功、对应发布页确有 arm64 和 x64 两个 DMG，才能说已发布。用户只要提交构建，不必等待产物。
