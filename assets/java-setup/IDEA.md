# IDEA 中的 Java 开发自查

用 JDK 8 打开仓库根 `pom.xml`，重新加载 Maven 项目。确认终端的 `mvn -v` 也显示 Java 8。按仓库锁文件在 `quality-tools` 或根目录执行 `npm ci`，使用 Node.js 22 或更高版本。

1. 安装 Checkstyle-IDEA，添加本地规则文件 `$PROJECT_DIR$/.github/java-quality/checkstyle/checkstyle.xml`，设为项目活动规则。选用与 Maven 插件依赖一致的 Checkstyle 9.3 引擎，扫描主代码和测试代码。先在临时 Java 文件中用未使用的导入核对提示，再删除该导入复查。
2. 启用 EditorConfig 支持。若仓库已有 `.editorconfig`，请核对 Java 段。默认值如下。

```ini
{{editorconfig}}
```

3. 在 IDEA 的 Maven 运行配置中将工作目录设为仓库根，命令填 `-Pwl-quality spotless:check`。项目的 Spotless 按 AOSP 规则检查排版，EditorConfig 只处理基础缩进和换行。需要整理时单独执行 `mvn -Pwl-quality spotless:apply`，检查 `git diff`，按文件选择要暂存的修改。
4. 在根目录运行 `node .github/java-quality/check.cjs` 做源码自查。提交前运行 `node .github/java-quality/check.cjs --staged`。也可在 IDEA 外部工具中配置程序 `node`，工作目录 `$ProjectFileDir$`，参数 `.github/java-quality/check.cjs` 或 `.github/java-quality/check.cjs --staged`。

源码自查与编译、字节码分析、单元测试分别验收。父 POM 中四个 profile 每次只启用一个。静态报告用 `wl-quality-audit`，单元测试与覆盖率用 `wl-quality-unit`，严格检查用 `wl-quality`，PMD 6 兼容审计单独用 `wl-p3c-legacy`。不要把没有报告、没有实际测试或只检查了聚合 POM 当成通过。

可选的 `.githooks/pre-commit` 需仓库已启用该钩子目录。若已启用 Gate 的 `scripts/quality/git-hooks`，安装会在该目录中新增 `pre-commit`。用 `git config --get core.hooksPath` 核对。若团队已有其他提交钩子，在原流程中调用 `node .github/java-quality/check.cjs --staged || exit $?`，保留原有检查与提交说明校验。接入工具不会自动更改 Git 配置。
