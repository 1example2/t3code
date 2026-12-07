# 环境与排错

## 环境

- 同步需要 Git 和 Bash。用 `git remote -v` 核对：`origin` 读取 `pingdotgg/t3code`，确认 `fork` 指向预期的发布仓库，而非上游。脚本从这个远端读取目标，不根据登录账号猜测。新检出先获取两个远端的 `main` 和 `fork` 的 `local/t3code-macos-clean`；不要自动改写已有远端。只查运行时可用 `GH_REPO=owner/repo` 显式指定目标，不需要这两个远端或项目依赖。
- 定向测试使用 `package.json` 指定的 Node 和包管理器版本。按 `pnpm-lock.yaml` 安装依赖，使用仓库的 `vp`。脚本提示 Cursor SDK 版本不符时先同步依赖，不要改版本断言来通过测试。更新工作流需要 Ruby 自带的 YAML 解析器和 `base64`。
- 默认使用 GitHub 官方客户端 `gh`。若需使用另一已授权的兼容客户端，用 `T3_DMG_GH` 指定其命令名。只查状态需要读取 Actions 和 Releases；提交源码、工作流和触发构建还需要对应写权限。脚本不会自动切换身份。不要把凭证写入仓库。

## 清理版验收条件

- 无宿主管理策略时使用清理版内置策略，有正式策略时保留其优先级。核对产品遥测、远程日志与追踪、反馈、云连接、更新及 Provider 版本查询；不要把这些关闭点表述为全面断网。
- 桌面代理只读取允许的代理变量，不执行配置文件。保留已有环境值和回环地址直连，无配置时仍可启动，告警不泄露凭证。不读写开发者的实际用户数据来验证。
- 清理模式由 `T3CODE_LOCAL_CLEAN_BUILD=1` 显式启用，不靠是否签名推断。保留本地日志，避免生成匿名标识或更新配置，不打包 Apple Speech helper 和 Clerk passkey 原生文件。Cursor SDK 升级要验证暂存包的 CJS、ESM 和 bundled 三种入口；不能拿旧安装包的结果作证。

## 发布排错

- `--ref main` 指定工作流版本，`branch` 输入传完整源码提交。GitHub 运行的 `headSha` 应等于工作流提交，不是源码提交。遇到超时或没有拿到运行编号，用所选 CLI 执行 `run list -R OWNER/REPO -w local-macos-dmg.yml --json databaseId,headSha,displayTitle,status`，核对两种提交后再决定，不盲目重发。
- 只有 Artifacts 没有 Release 时，看该次运行所用 YAML 是否有 `publish` 任务，以及两个构建是否使用同一源码。更改 YAML 后要启动新运行；重跑旧任务不会使用新 YAML。按该次运行对应的发布标签核对附件，不用其他运行的 Latest 代替。
