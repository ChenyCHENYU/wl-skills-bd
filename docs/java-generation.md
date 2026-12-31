# Java 生成模板与分页验证

分页 POST 接口要求 JSON 请求体。按 [DTO 规范](../files/.github/standards/07-entity-dto-vo.md)，请求体内的 `current` 和 `size` 可以分别省略。默认值和每页上限来自生效的 `.wl-skills-bd/contracts/wl-delivery-profile.v1.json` 中的 `transport.pagination`。

| 输入 | 默认配置下的处理 |
| --- | --- |
| `{}` | 第 1 页，每页 10 条 |
| `{"current":3}` | 第 3 页，每页 10 条 |
| `{"size":200}` | 第 1 页，每页 200 条，上限可取 |
| `{"current":null}`、`{"size":null}` | 拒绝显式空值 |
| `current` 或 `size` 为 0 或负数 | 拒绝非正数 |
| `{"size":201}` | 拒绝超过上限的每页条数 |
| 空请求体、整个请求体为 `null` | 缺少有效的请求对象，拒绝请求 |

表中假设业务筛选条件已满足契约。字段是否必须提供还要看各自的 `requiredOnQuery`。

## 如何核对

1. 在生成预览中查看 `PageDTO`、`*.backend-contract.json` 和 `*.api.md`。三处使用相同的默认值。OpenAPI 的 `required` 列表不包含这两个分页字段，字段带有 `default`，不能声明 `nullable: true`。换用项目自定义配置时，示例值和每页上限也随之变化。
2. 用实际的 Jackson 配置绑定请求，再执行 Bean Validation。省略字段时保留初始化值，显式 `null` 由 `@NotNull` 拒绝，范围由 `@Min` 和 `@Max` 校验。采用忽略空值的自定义反序列化配置时，应单独复测显式 `null`，防止误用默认值。
3. 离线 HTTP 核对仅在请求模型明确标为可选、模型与传输契约默认值一致、请求体确实没有该字段时采用默认值。旧的必填模型仍要求显式传值。若 `expected.params` 指定了字段，核对时必须在原始请求中找到它。

重新生成协作文件会将旧模板的两个 `required: true` 改为 `false`。前后端应一起核对契约差异。已传合法分页值的调用保持原行为。既有工程不会因本包更新自动重写生成文件。

## 服务测试的身份隔离

在 jh4j-cloud 3.1.0 中，`AuthUtil` 首次获取登录公司或用户时，会通过 Spring 查找并缓存 `AuthService`。直接用 Mockito 模拟 Mapper 仍会触发这次查找。模板在每个测试前保存原引用，设置只返回测试公司和测试用户的替身，并在 `@AfterEach` 中恢复原引用，包括原值为 `null` 的情况。只有两项身份存根允许未调用，Mapper 断言和 Mockito 严格检查保持不变。

测试类用 JUnit Jupiter 的 `@Isolated` 和 `@Execution(SAME_THREAD)` 隔离同进程中的共享状态。实际复验使用 JUnit 5.7.2、Mockito 3.9.0 与 Spring Test 5.3.8。平台升级时应核对 `AuthUtil.authService` 的字段名和类型，再复验正常及异常路径的恢复。此测试只模拟身份提供者，不证明线上身份鉴权或 Spring 装配已通过。

### 独立运行本次生成的测试

默认质量作业按单元测试目录、`*UnitTest` 和架构测试类筛选。生成的 `*ServiceTest`、`*ControllerTest` 需要单独执行。预览中的 `generatedTests` 列出本次生成的完整类名，空数组表示没有生成这两类测试。写入后，在测试所属 Maven 模块使用对应的类名。以下命令对应包内销售订单示例。

```sh
mvn -Dtest=com.jhict.sale.order.service.SaleOrderMasterServiceTest,com.jhict.sale.order.controller.SaleOrderMasterControllerTest test
```

核对本次 `target/surefire-reports` 下两份 XML 中的类名和实际执行数。每个类都应有用例执行，失败、错误、跳过均应为零。保留原有全量作业，单独执行生成测试不能替代覆盖率和架构检查。

## 参考扫描提示

- 实体业务字段使用逐字段 Javadoc。字段说明以纯文本写入注释，保留原始的 OpenAPI 描述。
- 控制器测试直接读取契约指定的 Spring 映射注解。查找方法只声明 `NoSuchMethodException`。调用 `MockMvc.perform` 和 `andExpect` 的用例保留框架要求的 `throws Exception`，让失败传给测试执行器。
- P3C 的 `PojoNoDefaultValueRule` 仍会报告两个分页初始化值。按默认值、漏传、显式空值与边界用例复核这两处。其他 DTO 的初始化值需独立评估。
- PMD 的 `LawOfDemeter` 提示要看具体调用。优先复核跨对象访问和写入边界，保留含义明确的复制选项、Mockito 和 MockMvc 链式调用。销售订单示例的九个业务场景加上准备和恢复方法，还会触发 `TooManyMethods`。这两段生命周期代码用于防止身份状态泄漏，模板未添加规则屏蔽。

在 BD 源码目录可运行 `node --test tests/java-generation.test.js tests/collaboration.test.js tests/http-exchange.test.js` 核对模板与协作产物。Java 8 编译夹具另见 `tests/java-compile-fixture.test.js`。项目验收还需用实际依赖、实际接口文档和参数绑定配置复验。
