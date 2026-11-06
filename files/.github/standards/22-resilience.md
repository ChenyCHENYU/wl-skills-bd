# 22 · 限流熔断与外部调用规范（✅ 已落地）

> 外部调用先明确有界等待、真实完成与失败语义，复用项目已有 Feign/公共接口。重试、熔断、舱壁、限流按实际故障和容量需求选择，不要求每个接口叠加全部机制；下文数值是示例，需要按项目证据评估。
>
> 强制度：🔴 必遵。
>
> **依据**：Spring Cloud OpenFeign 官方、Resilience4j 官方、Sentinel 官方、Netflix Hystrix 经验总结、Google SRE《SRE Book》。

---

## 1. 外部调用必带超时（线程耗尽事故源）

```yaml
# application.yml
feign:
  client:
    config:
      default:
        connect-timeout: 2000   # 连接超时 2s
        read-timeout: 5000      # 读超时 5s
        logger-level: BASIC
```

| 调用类型 | 连接超时 | 读超时 | 依据 |
|---|---|---|---|
| 内部 RPC（Feign） | 1~2s | 3~5s | Spring Cloud 官方 |
| 外部第三方 | 3s | 10~30s | 业务评估 |
| DB（MyBatis-Plus）| 1s | 5s | 连接池 HikariCP |
| Redis | 200ms | 1s | Lettuce/Jedis |

> **禁止默认无限等待**：超时是"快速失败"的前提，没有超时就是"慢速死亡"。

## 2. 重试策略（重试风暴事故源）

| 场景 | 重试 | 策略 |
|---|---|---|
| 查询（幂等） | 允许 | 3 次，指数退避（1s/2s/4s）|
| 写（非幂等）| **禁止默认重试** | 业务层证明幂等后开启 |
| 网络抖动 | 按操作语义 | 查询可重试；写请求先按写方幂等与结果是否未知判断 |
| 业务异常 | **禁止重试** | 立即抛出 |

```java
// ✅ Resilience4j 重试（只对网络异常）
RetryConfig config = RetryConfig.custom()
    .maxAttempts(3)
    .waitDuration(Duration.ofMillis(500))
    .retryOnException(e -> e instanceof ResourceAccessException)
    .retryExceptions(IOException.class)
    .ignoreExceptions(ServiceException.class)  // 业务异常不重试
    .build();
Retry retry = Retry.of("orderApi", config);
```

> **重试 + 重试 = 重试风暴**：调用链上每层都重试 3 次，总重试 = 3^n。网关层应关闭重试，只在 Service 层重试。

禁用 Feign 自动重试不等于禁用了 outbox、手工补投或业务层重放。调用方的稳定事件键只能保证其本地去重；写方必须证明重复请求不会增加副本或重复推进状态。超时可能发生在远端已写之后，未证明写方幂等时转核验，不把任意失败统一重试。

### 2.1 跨系统集成契约

生产者、消费者或消息投递不得只写在人读说明中。契约应机器声明：方向、producer/consumer、transport、payloadVersion/contractRef、稳定 identityId、排序键、重试次数与退避、确认方式、死信、重放、操作和错误码。

- 逻辑 ID 必须固定来源字段顺序、规范化规则、字符集和算法版本；禁止各模块各写一份可能漂移的 StableBusinessId/PayloadHash。
- 出站/双向投递必须声明 orderingKey；启用重试时必须有 deadLetter，并关联 `retryable=true` 的错误码。
- `integration inspect` 检查单份契约的声明完备性；`integration audit --module <module>` 只扫描当前模块根，报告重复或实现漂移，不自动改业务算法。

### 2.1.1 调用职责与简单实现

先查项目现有公共 Service、Feign 客户端和 DTO，按现行契约直调。调用方负责身份、必填、格式、容量和本方不变式；路由拓扑、复制完整性、当前站推进等由提供方承担的业务裁决，不在调用方另写一套前置门槛。需要调用方代验时，须有明确委托来源。仅用于补充的计划或主数据缺失，按已确认协议继续或显示待补，不擅自改变为拒绝原始事实。

不把另一模组的源表预读当作接口是否成功的替代证据，不因“字段存在”“数据重复”推定对方错误。先定位请求是否真正发出及其真实回执；复制成功与完工成功分别核对目标物件和站别，不能凭 HTTP 200、入队、查到已有数据或固定返回数量宣称完成。

引入 outbox、锁或跨库预检前说明实际业务需求、调用顺序和失败语义。项目已有身份/哈希算法优先复用；不为统一外观再加空接口和仅转发的公共层。行为与门禁字段按 [集成失败场景与交付证据](../guides/integration-failure-contracts.md) 采用。

### 2.2 平台封装适配

MQ/HTTP 客户端可能由不同平台二次封装。通用契约不得硬编码 RocketMQTemplate、KafkaListener 或某个公司内部注解；由项目 `integration-adapters.json` 登记真实 Maven 坐标、Producer/Consumer/配置/测试证据和方向门禁，再用 `integration adapters --module <module>` 对账。

环境、Nacos 配置、公共 starter、Inbox/Outbox 任一单独存在都不等于 Transport 已接线。成熟度按 declared/dependency/configured/wired/tested/runtime-evidenced 逐级取证；BD 不连接 Broker，也不读取远端配置猜结果。详见 standards/30。

### 2.3 增量消费与运行观察

有限批次配非唯一时间水位时，必须核对稳定续页、时间精度与恢复边界；B33 对典型 MyBatis 单时间续页给出 warning，禁止自动将 `>=` 改为 `>`。同水位行数超过批量上限、认领后退出、完成状态更新 0 行、无新业务积压驱动分别验收，具体流程见 [集成失败场景与交付证据](../guides/integration-failure-contracts.md) §2.2。

故障定位前、修改集成逻辑后和修复复验时主动查看已授权可用日志/告警。`troubleshoot --file <项目内日志> --json` 提供有界严重信号检查；日志分类不能代替根因与业务效果验证，未命中也不能排除消息丢失。持续监控复用已有授权工具，不在业务代码或本包中加轮询/开关。

## 3. 熔断（级联雪崩事故源）

错误率 / 慢调用达到阈值时熔断，半开探测恢复：

```java
CircuitBreakerConfig config = CircuitBreakerConfig.custom()
    .failureRateThreshold(50)              // 错误率 50% 触发
    .slowCallRateThreshold(60)             // 慢调用占比 60% 触发
    .slowCallDurationThreshold(Duration.ofSeconds(2))
    .waitDurationInOpenState(Duration.ofSeconds(30))
    .slidingWindowSize(20)                 // 滑动窗口 20 次调用
    .minimumNumberOfCalls(10)              // 最少 10 次才统计
    .permittedNumberOfCallsInHalfOpenState(5)
    .build();
```

| 状态 | 行为 | 转移条件 |
|---|---|---|
| CLOSED | 正常调用 | 错误率/慢调用率超阈值 → OPEN |
| OPEN | 直接失败（不调用）| 等待 waitDuration → HALF_OPEN |
| HALF_OPEN | 探测性放行 5 次 | 成功 → CLOSED；失败 → OPEN |

## 4. 舱壁隔离（线程耗尽事故源）

```java
// ✅ 不同下游用独立线程池
ThreadPoolExecutor orderPool = new ThreadPoolExecutor(
    10, 20, 60, TimeUnit.SECONDS, new LinkedBlockingQueue<>(100));
ThreadPoolExecutor inventoryPool = ...;
```

| 方案 | 隔离方式 | 适用 |
|---|---|---|
| 线程池隔离 | 不同下游独立线程池 | 强隔离 |
| 信号量隔离 | 共享线程池 + 计数 | 性能优先 |

> 一个下游慢不要拖垮其他下游。jh4j-cloud 默认共享线程池场景下，敏感下游（支付/库存）用独立线程池。

## 5. 限流（突发流量事故源）

| 限流维度 | 工具 | 场景 |
|---|---|---|
| 接口级 | Sentinel / Resilience4j RateLimiter | 公开接口、查询接口 |
| 用户级 | Redis + Lua | 防刷、防自动化 |
| 租户级 | 网关层 | 大租户不挤占小租户 |
| 全局 | 网关层 | 兜底保护 |

```java
// ✅ Resilience4j RateLimiter
RateLimiterConfig config = RateLimiterConfig.custom()
    .limitForPeriod(100)              // 周期内 100 次
    .limitRefreshPeriod(Duration.ofSeconds(1))
    .timeoutDuration(Duration.ofMillis(500))  // 限流后等待 500ms
    .build();

// ✅ Redis + Lua 用户级限流（防刷）
String key = "prod:sale:ratelimit:userId:" + userId;
Long count = redisTemplate.execute(rateLimitScript, Collections.singletonList(key), 60, 10);
if (count > 10) throw new ServiceException("操作过于频繁");
```

## 6. 降级（用户体验事故源）

熔断/限流触发后必须有降级策略：

| 场景 | 降级策略 |
|---|---|
| 查询类 | 返回缓存 / 默认值 / 空结果 |
| 推荐类 | 返回热门列表 |
| 写入类（非核心）| 异步队列补偿 + 友好提示 |
| 核心写入（支付）| **禁止降级**，直接失败 + 告警 |

```java
@CircuitBreaker(name = "userApi", fallbackMethod = "getUserFallback")
public UserVO getUser(String id) {
    return userFeignClient.getById(id);
}
private UserVO getUserFallback(String id, Throwable t) {
    log.warn("getUser 调用失败，降级返回缓存 id={}", id, t);
    return userCacheService.getById(id); // 缓存或默认值
}
```

## 7. Feign 客户端规范（Spring Cloud 官方）

```java
@FeignClient(
    name = "sale-service",
    configuration = SaleFeignConfig.class,
    fallbackFactory = SaleClientFallbackFactory.class  // 推荐 fallbackFactory（带异常）
)
public interface SaleClient {
    @PostMapping("/sale/order/create")
    ApiResult<String> createOrder(@RequestBody OrderDTO dto);
}

@Component
public class SaleClientFallbackFactory implements FallbackFactory<SaleClient> {
    @Override
    public SaleClient create(Throwable cause) {
        return new SaleClient() {
            @Override
            public ApiResult<String> createOrder(OrderDTO dto) {
                log.error("createOrder 熔断降级 dto={}", dto, cause);
                return ApiResult.fail("SALE-503", "订单服务暂不可用");
            }
        };
    }
}
```

- **推荐 `fallbackFactory`** 而非 `fallback`：能拿到触发异常
- **禁用 ribbon 默认重试**：`ribbon.MaxAutoRetries=0`，重试在 Service 层显式控制
- **Feign 不进事务**（见 10-transaction）

## 8. jh4j-cloud 集成

团队默认技术栈：

| 能力 | 推荐实现 | 备注 |
|---|---|---|
| Feign 超时 | `feign.client.config.default` | yml 声明式 |
| 熔断 | Resilience4j / Sentinel | 二选一，不混用 |
| 限流 | Sentinel 注解 `@SentinelResource` | 网关 + 应用层 |
| 降级 | fallbackFactory | 带异常日志 |
| 链路追踪 | SkyWalking / jaeger | traceId 透传 |

> 接入 Sentinel 或 Resilience4j 后，更新 `.wl-skills-bd/config.json` 的 `resilience.provider` 字段，doctor 体检校验。

## 9. 正反例

```java
// ✅ Feign + 超时 + 熔断 + 降级
@FeignClient(name = "sale", fallbackFactory = SaleFallback.class)
public interface SaleClient { ... }

// ✅ 限流注解
@SentinelResource(value = "createOrder", blockHandler = "blockHandler")
@PostMapping("save")
public ApiResult<String> save(@RequestBody DTO dto) { ... }

// ❌ 无超时（默认无限等待）
@FeignClient(name = "sale")  // 没有 configuration
public interface SaleClient { ... }

// ❌ Feign 进事务（长事务）
@Transactional
public void save() { saleClient.call(); } // 网络调用进事务
```

## 10. 接入检查清单（doctor 未来扩展）

| 检查项 | 风险 |
|---|---|
| Feign 客户端缺超时配置 | 🔴 线程耗尽 |
| 重试无上限或重试写操作 | 🔴 数据不一致 |
| 无熔断器 | 🔴 级联雪崩 |
| 公开接口无限流 | 🔴 被刷 |
| 降级方法吞异常（不记日志）| 🟡 隐蔽故障 |

## 变更记录

- 2026-08-31 v0.24：增加平台封装适配描述符与接线成熟度证据，禁止把特定 MQ API 固化为通用规则。
- 2026-08-31 v0.23：新增逻辑 ID、载荷版本、排序、重试/确认/死信/重放和重复工具机器审计。
- 2026-07-18 v0.10：新增限流熔断与外部调用规范，落地 Feign/Resilience4j/Sentinel 团队基线。
