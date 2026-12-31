# 新建 Java 工程接入开发自查

从实际 Maven 工程根执行。先准备 Node.js 22 或更高版本、JDK 8 和 Maven，检查 `mvn -v` 显示的 Java 版本。这个流程不需要安装 Gate。已有 `init` 接入的团队可以单独运行 `java setup`。

## 首次接入

纯 Java 项目可在 `quality-tools` 固定开发依赖。已有根 `package.json` 的项目也可省去 `--prefix quality-tools`，相应使用 `node node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js`。使用本地交付包时，用已核对的 `.tgz` 路径替换下面的包名和版本。

```sh
npm install --prefix quality-tools --save-dev --save-exact @agile-team/wl-skills-bd@0.47.1
node quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js java prepare --target .
node quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js java setup --target . --hook --json
```

`java prepare` 用隔离样例核对源码工具能否离线运行。如果缺少 Maven 依赖，在允许访问依赖仓库的环境单独执行 `java prepare --online --target .` 后复测。该预检不能证明业务代码通过。

预览会列出 `modules`、四个 `profiles`、逐文件 `actions`、钩子位置和 `warnings`。核对模块、规则路径、执行权限及 POM 变更范围。JSON 只展示文件摘要，四个 profile 原文见包内 [Maven 模板](../files/.github/java-quality/maven-snippets/README.md)。可选的 `--hook` 只新增提交前脚本。无需钩子时，预览与确认都去掉该参数。

把下行的 `HASH` 换成预览返回的 `planHash`，保留相同工作目录、参数和包版本。

```sh
node quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js java setup --target . --hook --confirm --plan-hash HASH
git diff -- pom.xml
git status --short
```

确认后再次预览，`actions` 应为空。文件、权限、配置的钩子目录或包版本变化后，须重新预览。写入中断时，工具尝试恢复本次已写文件。若其他程序同时编辑了这些文件，工具保留并在 `unresolved` 中列出，请逐项核对。

## 交给开发人员的内容

| 文件 | 用法 |
| --- | --- |
| 根 `pom.xml` | 在顶层 `profiles` 中加入四个独立 profile 和接入标记。保留其他 profile，不把任何一个设为默认激活 |
| `.github/java-quality/` | 共享 Checkstyle、PMD 7、SpotBugs XML，以及 `IDEA.md` 和项目入口 `check.cjs` |
| 根 `.editorconfig` | 新建时只约束 Java 文件。已有配置保持原样，按 `IDEA.md` 核对 Java 段 |
| 可选 `pre-commit` | 在 `.githooks` 或已启用的 `scripts/quality/git-hooks` 执行暂存检查。保留原有 `commit-msg` 和 `pre-push` |

纳入版本管理的内容还包括开发工具的 `package.json`、锁文件及所有模块 POM。排除 `node_modules` 和构建产物。开发人员拉取后执行 `npm ci --prefix quality-tools`，根安装时执行 `npm ci`。两处同时有 BD 时，项目脚本优先使用 `quality-tools`，建议只保留一处。缺少本地 BD 会明确失败，检查不会临时下载执行器。

```sh
node .github/java-quality/check.cjs
node .github/java-quality/check.cjs --staged
node .github/java-quality/check.cjs --json
```

- 源码自查看 Maven 模块的 `src/main/java` 和 `src/test/java`。刚建好的空项目可以接入，尚无源码时无法验收。分别在每个实际业务模块跑正反例，核对 JSON 中的文件路径、检查工具和定位。
- 在 IDEA 按工程生成的 `.github/java-quality/IDEA.md` 导入同一份 Checkstyle XML，启用 EditorConfig。用 `mvn -Pwl-quality spotless:check` 核对实际排版。开发人员明确要改格式时单独执行 `mvn -Pwl-quality spotless:apply`，再审阅差异。
- 暂存检查读取将提交的文件。首次提交前也要暂存根和各模块 POM、三份规则以及 `check.cjs`。可在隔离样例中暂存一个缺大括号的分支，再只修正工作区。此时暂存检查应拦截，重新暂存修正后应通过。检查不会替你修改暂存内容。
- 用 `git config --get core.hooksPath` 核对实际目录。没有配置时，`--hook` 仅准备 `.githooks/pre-commit`。接入工具从不修改 Git 配置。先核对团队现有钩子，再决定是否启用该目录。已有自定义入口时去掉 `--hook`，在原流程中调用 `node .github/java-quality/check.cjs --staged || exit $?` 并保留其他检查。使用 Git 自身的 `git hook run pre-commit` 核实活动入口。
- 提交说明验证、编译、字节码检查、单元测试和覆盖率分别核对。对每个模块查看报告实际产生位置，聚合工程成功、空报告或未执行用例都不能单独证明通过。

## 父 POM 与受支持的模块

支持 UTF-8 的 Maven 4.0.0 模型，根 POM 可为单模块，或使用固定相对路径声明多层 `modules`。工具逐级核对模块的本地 `parent` 坐标和 `relativePath`。子模块可继承中间父工程，也可直接继承根工程。只有聚合关系、动态模块、外部模块、符号链接、同名 profile 冲突和规则定制需要先人工处理。工具不会重写子模块继承关系，也不会覆盖自定义规则、项目脚本或钩子。

每次 Maven 调用选一个 profile，在工程根执行，并按项目要求准备隔离测试环境。

| 目标 | 示例 |
| --- | --- |
| 编译及生产静态报告 | `mvn -B -ntp -Pwl-quality-audit compile checkstyle:checkstyle pmd:pmd spotbugs:spotbugs` |
| 批准的单元与架构测试及覆盖率 | `mvn -B -ntp -Pwl-quality-unit verify` |
| 已确认严格检查要求的工程 | `mvn -B -ntp -Pwl-quality verify` |
| PMD 6 / P3C 兼容审计 | `mvn -B -ntp -Pwl-p3c-legacy pmd:check` |

PMD 6 与 PMD 7 分开执行。父 POM 模板保留各 profile 原有的测试选择范围。开发自查在隔离目录额外包含测试源码。升级包时重新预览并核对差异，尤其注意项目已编辑的 profile 和规则。

## 每个工作副本的验证

1. 由工程负责人决定本项目是否启用 Java 提交检查。新克隆先按仓库锁文件恢复工具，再按团队方案恢复 Git 钩子。Git 本地配置不会随仓库文件自动生效。仅当新仓库未配置 `core.hooksPath`、没有其他活动钩子且技术负责人已核对脚本时，可在该副本使用 `git config --local core.hooksPath .githooks`。已由 Gate 管理的入口沿用现有目录。
2. 在已启用提交检查的工作副本执行 `node quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js java doctor --hook --json`。核对 `ok` 和 `hook.active`。脚本未激活、缺失、无执行权限、路径含符号链接或内容与受管版本不同，退出码为 2。自定义钩子须由维护者单独核验，不会被覆盖。仅使用手动检查时去掉 `--hook`，此时钩子状态供参考，仍须检查项目的 POM、规则、入口和实际本地 BD。
3. 静态诊断不会执行项目脚本或证明构建通过。另在隔离工程中使用 `git hook run pre-commit` 拦截一处缺少大括号的已暂存改动。只改工作区时仍须拦截，重新暂存修复后应通过。没有 Java 变更的跳过状态不算验收。
4. `commit-msg` 与 `pre-commit` 分别处理提交说明和暂存 Java。BD 提供的提交说明脚本按 `quality-tools`、项目根、工具源码和全局命令的顺序解析，首个可用入口一旦失败，直接返回错误。
