# Java 开发自查与合入检查

## 采用的规则

项目使用 BD 自带的 [Checkstyle](../files/.github/java-quality/checkstyle/checkstyle.xml)、[PMD 7](../files/.github/java-quality/pmd/pmd-ruleset.xml) 和 [Spotless 配置](../files/.github/java-quality/maven-snippets/quality-profile.xml)。本地检查与 Gate 0.16.0 复用[同一份阻断规则清单](../assets/java-blocking-rules.json)。组织规则由 Gate 维护，BD 随版本分发只读副本，可单独离线使用。发布前要对照清单内容和实际正反例。

| 规范 | 自查执行位置 | 核对方式 |
| --- | --- | --- |
| 第 99 条　控制流程 | Checkstyle 的 NeedBraces | 缺大括号时阻断。参考扫描的 P3C NeedBraceRule 保留为同类证据 |
| 第 100 条　方法长度 | Checkstyle 的 MethodLength 计入空行。完整 BD 按 B10 生效阈值执行 | 开发自查先提示。适用的 B10 按项目设置独立判断。快速模式跳过 B10 |
| 第 101 条　无用导入 | UnusedImports、UnnecessaryImport、Spotless | 生成时整理。手写代码在暂存前处理，同位置同类保留原始来源 |
| 第 102 条　空值与比较 | PMD 的 BrokenNullCheck、UseEqualsToCompareStrings | 检查判空短路错误、字符串引用比较。补充空值和不同实例的测试 |
| 第 129 条　异常处理 | PMD 的 EmptyCatchBlock | 发现空异常处理时阻断。业务上不得把异常转换为成功，仍需测试确认 |
| 其他确定性错误 | 资源未关闭、equals 与 hashCode 不匹配、固定密钥或固定初始化向量 | 按清单阻断。具体异常处理、密钥来源与项目业务约束由评审确认 |

Checkstyle 与 PMD 的其他发现默认提示。未修正的格式差异会阻断本地检查。完整严格 Maven profile 可以对更多规则硬失败，启用前须单独确认。普通审计 profile 只生产报告。不得把报告命令退出 0 等同于合入通过。

## 范围与输出

- `java prepare` 在临时工程验证工具是否能执行。默认离线。需要下载工具依赖时显式加 `--online`。可通过 `WL_BUILD_JAVA_HOME` 指定 JDK 8，使用 PATH 中的 mvn。项目的 Maven 扩展和生命周期脚本不会在源码预览中执行。
- `java check` 读取登记模块的标准 `src/main/java`、`src/test/java`。使用临时副本运行源码规则、整理格式并计算差异，不写回项目。单个 Java 文件上限 2 MiB，要求 UTF-8 和普通文件。暂存中的自定义 Java 目录需先明确模块范围。
- `java check --staged` 核对 Git 根、模块和规则，按暂存内容检查新增或变更文件。检查期间若暂存区变化则结果无效。删除文件、XML 变更、模块依赖和跨文件行为还需合入前完整复核。
- `codegen plan` 自动识别接入标记，临时副本先按 Spotless 整理，再核对最终正文。写入仍需同一 planHash、显式确认和原业务问题复核。未接入的历史契约保持原行为，并报告未执行 Java 预检。
- `pass` 表示本次范围内未发现阻断项。暂存无 Java 变更报告 `skipped`。两者退出 0。源码存在阻断项报告 `blocked` 并退出 1。检查不完整报告 `invalid` 并退出 2。JSON 中的 `findings` 保留逐项结果，`groups` 用于阅读，`normalized` 记录临时副本与输入格式存在差异的文件。
- 只在临时副本运行一段对照代码，分别验证格式化、Checkstyle 与 PMD 都实际执行。对照结果不计入用户文件和问题数量。静态检查未加载项目完整类型依赖，仍需实际构建和独立测试。

## 维护与复验

执行 `npm run verify:java-preflight`，验证两份示例契约的生成、配置变化拒绝写入、落盘摘要和重新扫描。运行 `npm run verify:quality-maven` 与 `npm run verify:quality-codecc` 验证编译、字节码、架构与单元测试及专项正反例。源码包的 `WL_GATE_PACKAGE` 可指向配套 Gate 根目录，运行 `node --test tests/java-check.test.js` 对照规则快照。

参考扫描由 Gate 的批准任务运行。PMD 6、P3C 与 PMD 7 分开执行。对同一处重复提示保留原件。链式调用、DTO 可变引用、分页默认值和测试框架异常声明需要结合调用方和契约判断，不能为消除提示破坏已有行为。

## 从暂存问题到修复复验

提交检查直接从本轮结果展示建议。按文件、行和问题类型合并显示，保留每个来源。需要再次查询当前暂存问题，或将结构化建议提供给已授权的开发助手时，可在 Git 根目录运行以下命令。

```sh
node quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js fix advise --staged --json
```

命令重新读取 Git 暂存对象并运行源码自查。退出码沿用 `java check --staged`。核对 `status`、`files` 与 `fingerprint`，逐项查看 `source` 中的文件、行号、来源、处理建议和复验要点。跳过或检查无效时没有修复清单，不能用空清单证明通过。BD 默认只返回终端或 JSON，Gate 独立产生候选合入的正式报告。两处在同一文件中命中的不同问题仍需分别判断。

| 返回标识 | 怎么处理 |
| --- | --- |
| `review-format` | 核对导入与格式差异。可选的 Spotless 命令会修改工作区，作用范围可能超出本次暂存文件，先确认范围再执行 |
| `manual-required` | 核对业务语义。例如判空的短路顺序取决于空值约定，按用例决定处理方式，不能仅凭命中规则批量替换运算符 |

修改后用 `git diff` 核对工作区，用 `git add -p` 只暂存需要的修改，检查 `git diff --cached` 后复跑 `node .github/java-quality/check.cjs --staged`。随后按模块执行针对性用例，合入前由 Gate 独立复扫。独立的 `fix advise`、`fix plan` 和 `fix apply` 仍面向工作区，源码确定性写入只允许符合前提的 B3、B5。不要将 `--staged` 传给写入命令。

维护者运行 `npm run verify:java-staged`，在隔离仓库核对未激活诊断、真实钩子、工作区和暂存内容不一致、按规则给出建议及重新暂存后通过。该检查复用 `java prepare` 所需的离线 Maven 工具。
