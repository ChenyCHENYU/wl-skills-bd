"use strict";

const assert = require("assert");
require("./be-mapper-resource.test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runBeRules } = require("../lib/be-rules");

function withFixture(files, callback) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-rules-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const file = path.join(root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, "utf8");
    }
    callback(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function count(result, rule) {
  return result.issues.filter((value) => value.rule === rule).length;
}

withFixture({
  "controller/demo/BadController.java": `package x;
public class BadController {
    @PostMapping("save")
    public Object save() { return null; }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B1"), 1);
  assert.strictEqual(count(result, "B2"), 1);
});

withFixture({
  "controller/demo/ClassGuardController.java": `package x;
@PreAuthorize("@pms.authenticated()")
public class ClassGuardController {
    @Operation(summary = "save")
    @PostMapping("save")
    public Object save() { return null; }
}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B1"), 0));

withFixture({
  "controller/demo/PartialController.java": `package x;
public class PartialController {
    @PostMapping("save")
    public Object save() { return null; }
}`,
  ".be-rules-ignore": "B1:controller/demo/PartialController.java # SEC-123 公开接口已评审\n",
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B1"), 0, "豁免 B1 不能触发 B1");
  assert.strictEqual(count(result, "B2"), 1, "豁免 B1 不能连带关闭 B2");
  assert.strictEqual(result.suppressed.length, 1);
});

withFixture({
  "resources/mapper/StarMapper.xml": `<mapper>
<!-- SELECT * FROM ignored -->
<select id="a">SELECT t.* FROM T t WHERE t.COMPANY_ID = #{companyId}</select>
<select id="b">SELECT COUNT(*) FROM T t WHERE t.COMPANY_ID = #{companyId}</select>
</mapper>`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B3"), 1, "只报 t.*，不误报注释和 COUNT(*)"));

withFixture({
  "resources/mapper/SubstitutionMapper.xml": `<mapper><select id="x">SELECT ID FROM T WHERE ${"${ew.customSqlSegment}"}</select></mapper>`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B4"), 1, "默认基线禁止 MyBatis 文本替换"));

withFixture({
  "resources/mapper/TenantMapper.xml": `<mapper>
<select id="bad">SELECT a.ID FROM A a JOIN B b ON a.ID=b.ID</select>
<select id="good">SELECT a.ID FROM A a WHERE a.COMPANY_ID = #{companyId,jdbcType=VARCHAR}</select>
</mapper>`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B7"),
  1,
  "JOIN 不能绕过租户检查，带 jdbcType 的 companyId 谓词必须识别",
));

withFixture({
  "config/TenantConfig.java": "class TenantConfig { TenantLineInnerInterceptor interceptor; }",
  "resources/mapper/TenantMapper.xml": `<mapper><select id="all">SELECT ID FROM T</select></mapper>`,
  ".wl-skills-bd/rules.local.json": JSON.stringify({ schemaVersion: 1, tenant: { mode: "interceptor", evidence: "config/TenantConfig.java" } }),
}, (root) => assert.strictEqual(count(runBeRules(root), "B7"), 0));

withFixture({
  "service/demo/WriteService.java": `package x;
public class WriteService {
    public void updateById(String id) { }
    public void note() {
        String text = "throw new RuntimeException(";
        // throw new RuntimeException("ignored");
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B5"), 1, "updateById 必须识别为写用例");
  assert.strictEqual(count(result, "B8"), 0, "字符串和注释不得误报 B8");
});

withFixture({
  "service/demo/TransactionalService.java": `package x;
@Transactional(rollbackFor = Exception.class)
public class TransactionalService {
    /** save */
    public void saveAll() { }
}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B5"), 0));

withFixture({
  "service/demo/BadExceptionService.java": `package x;
public class BadExceptionService {
    /** save */
    @Transactional(rollbackFor = Exception.class)
    public void save() { throw new RuntimeException("x"); }
}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B8"), 1));

withFixture({
  "service/demo/LongService.java": `package x;
public class LongService {
    public void complex(int x) {
${Array.from({ length: 85 }, (_, index) => `        if (x == ${index}) { x++; }`).join("\n")}
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B10"), 1);
  assert.strictEqual(count(result, "B11"), 1);
  const quick = runBeRules(root, { quick: true });
  assert.strictEqual(count(quick, "B10"), 0);
  assert.strictEqual(count(quick, "B11"), 0);
});

withFixture({
  "service/demo/NoDocService.java": `package x;
public class NoDocService {
    @Transactional
    public void save(String dto) { }
}`,
  "mapper/demo/NoDocMapper.java": `package x;
public interface NoDocMapper {
    String findById(
            String id);
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B12"), 2, "Service 与多行 Mapper 方法都要检查 Javadoc");
});

withFixture({
  ".be-rules-ignore": "B1:**/*.java\n",
}, (root) => assert.strictEqual(count(runBeRules(root), "WLS_CONFIG"), 1, "无理由豁免必须失败"));

withFixture({}, (root) => {
  const result = runBeRules(root, { scanRel: "../outside" });
  assert.strictEqual(count(result, "WLS_CONFIG"), 1, "扫描路径越界必须失败");
  assert.strictEqual(result.stats.error, 1);
  assert.strictEqual(result.stats.total, result.stats.error + result.stats.warn + result.stats.info);
});

console.log("✅ be-rules：B1~B32、独立豁免、租户证据、误报保护和路径边界通过");

// ─── B13~B19 数据安全规则（v0.10）───

withFixture({
  "service/demo/RedisNoTtlService.java": `package x;
public class RedisNoTtlService {
    private RedisTemplate redis;
    public void cache(String k, String v) {
        redis.opsForValue().set(k, v);
    }
    public void safeCache(String k, String v) {
        redis.opsForValue().set(k, v, 30, TimeUnit.MINUTES);
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B13"), 1, "缺 TTL 的 set 应报 B13");
});

withFixture({
  "service/demo/RedisSelfLockService.java": `package x;
public class RedisSelfLockService {
    private StringRedisTemplate redis;
    public boolean lock(String k) {
        return Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(k, "1"));
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B14"), 1, "setIfAbsent 两参数自实现锁应报 B14");
});

withFixture({
  "service/demo/RedisDangerousService.java": `package x;
public class RedisDangerousService {
    public void scan() {
        Set keys = redisTemplate.keys("*");
    }
    public void flush() {
        redisTemplate.execute("FLUSHDB");
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B15") >= 2, "KEYS * 与 FLUSHDB 都应报 B15");
});

withFixture({
  "config/RedisConfig.java": `package x;
public class RedisConfig {
    public Object serializer() {
        return new JdkSerializationRedisSerializer();
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B16"), 1, "JdkSerializationRedisSerializer 应报 B16");
});

withFixture({
  "service/demo/PhysicalDeleteService.java": `package x;
public class PhysicalDeleteService {
    private BaseMapper mapper;
    public void purge(String id) {
        mapper.deleteById(id);
    }
    public void batch(java.util.List ids) {
        mapper.deleteBatchIds(ids);
    }
    public void truncate() {
        jdbcTemplate.execute("TRUNCATE TABLE X");
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B17"), 3, "deleteById/deleteBatchIds/TRUNCATE 都应报 B17");
});

withFixture({
  "resources/mapper/NoWhereMapper.xml": `<mapper>
<update id="resetAll">UPDATE T SET STATUS = 'X'</update>
<delete id="purgeAll">DELETE FROM T</delete>
<update id="ok">UPDATE T SET STATUS='X' WHERE ID=#{id}</update>
</mapper>`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B18"), 3, "无 WHERE 或缺少租户谓词的 update/delete 应报 B18");
});

withFixture({
  "service/demo/BatchService.java": `package x;
public class BatchService {
    public void batch() {
        service.saveBatch(list, 5000);
    }
    public void defaultBatch() {
        service.saveBatch(list);
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B19"), 1, "saveBatch(list, 5000) 应报 B19，默认 saveBatch(list) 不报");
});

withFixture({
  "service/demo/SafeRedisService.java": `package x;
public class SafeRedisService {
    public void cache(RedisTemplate redis, String k, String v) {
        redis.opsForValue().set(k, v, 30, TimeUnit.MINUTES);
    }
    public RLock lock(RedissonClient client, String k) {
        return client.getLock(k);
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B13"), 0, "带 TTL 的 set 不应报 B13");
  assert.strictEqual(count(result, "B14"), 0, "Redisson RLock 不应报 B14");
});

console.log("✅ be-rules v0.10：B13~B19 Redis/敏感写/全表写/批量分批规则通过");

// ─── B14 扩展 + B20~B23 数据安全稳定性规则（v0.11）───

withFixture({
  "service/demo/LongLockService.java": `package x;
public class LongLockService {
    public void longTask(String k) {
        redisTemplate.opsForValue().setIfAbsent(k, "1", 1, TimeUnit.HOURS);
    }
    public void safeLock(String k) {
        redisTemplate.opsForValue().setIfAbsent(k, "1", 30, TimeUnit.SECONDS);
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B14") >= 1, "setIfAbsent 1 HOURS 应报 B14（长 TTL 缺 watchdog）");
});

withFixture({
  "service/demo/TxMqService.java": `package x;
public class TxMqService {
    @Transactional(rollbackFor = Exception.class)
    public void saveAndSend() {
        baseMapper.insert(entity);
        rocketMQTemplate.syncSend("topic", "msg");
    }
    @Transactional(rollbackFor = Exception.class)
    public void saveAndHttp() {
        baseMapper.insert(entity);
        HttpUtil.createPost(url).body(data).execute();
    }
    public void noTx() {
        rocketMQTemplate.syncSend("topic", "msg");
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B20") >= 2, "@Transactional 内 MQ/HTTP 各 1 个 B20");
});

withFixture({
  "service/demo/HttpNoTimeoutService.java": `package x;
public class HttpNoTimeoutService {
    public void call() {
        HttpResponse resp = HttpUtil.createPost(url).body(data).execute();
    }
    public void safeCall() {
        HttpResponse resp = HttpUtil.createPost(url).timeout(5000).body(data).execute();
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B21"), 1, "HttpUtil 无 timeout 应报 B21");
});

withFixture({
  "controller/demo/MixedSwaggerController.java": `package x;
import io.swagger.annotations.Api;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
@Api(value = "x")
@Tag(name = "x")
public class MixedSwaggerController {
    @Operation(summary = "save")
    @org.springframework.web.bind.annotation.PostMapping("save")
    public Object save() { return null; }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B22") >= 1, "同类混用 Swagger 2 + OpenAPI 3 应报 B22 error");
});

withFixture({
  "controller/demo/LegacySwaggerController.java": `package x;
import io.swagger.annotations.Api;
import io.swagger.annotations.ApiOperation;
@Api(value = "x")
public class LegacySwaggerController {
    @ApiOperation(value = "save")
    @org.springframework.web.bind.annotation.PostMapping("save")
    public Object save() { return null; }
}`,
}, (root) => {
  const result = runBeRules(root);
  const b22Issues = result.issues.filter((i) => i.rule === "B22");
  assert.ok(b22Issues.length >= 1, "纯 Swagger 2 Controller 应报 B22 warn");
  assert.strictEqual(b22Issues[0].severity, "warn", "纯 Swagger 2 是 warn 不是 error");
});

withFixture({
  "service/demo/OverInjectedService.java": `package x;
public class OverInjectedService {
    @org.springframework.beans.factory.annotation.Autowired
    private OrderService orderService;
    @org.springframework.beans.factory.annotation.Autowired
    private UserService userService;
    @org.springframework.beans.factory.annotation.Autowired
    private ProductService productService;
    @org.springframework.beans.factory.annotation.Autowired
    private InventoryService inventoryService;
    @org.springframework.beans.factory.annotation.Autowired
    private PromotionService promotionService;
    @org.springframework.beans.factory.annotation.Autowired
    private PaymentService paymentService;
    @org.springframework.beans.factory.annotation.Autowired
    private LogisticsService logisticsService;
    @org.springframework.beans.factory.annotation.Autowired
    private InvoiceService invoiceService;
    @org.springframework.beans.factory.annotation.Autowired
    private SmsService smsService;
    @org.springframework.beans.factory.annotation.Autowired
    private EmailService emailService;
    @org.springframework.beans.factory.annotation.Autowired
    private AuditService auditService;
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B23") >= 1, "11 个 @Autowired 注入应报 B23");
});

console.log("✅ be-rules v0.11：B14 扩展 + B20~B23 事务内 MQ/HTTP 超时/Swagger 混用/巨型 Service 规则通过");

withFixture({
  "src/main/resources/mapper/DangerMapper.xml": `<?xml version="1.0" encoding="UTF-8"?>
<mapper namespace="demo.DangerMapper">
  <update id="wipe">UPDATE DEMO SET STATUS = 0 WHERE 1=1</update>
  <delete id="physical">DELETE FROM DEMO WHERE COMPANY_ID = #{companyId}</delete>
</mapper>`,
  "src/main/java/demo/DangerRepository.java": `package demo;
class DangerRepository {
    void wipe(org.springframework.jdbc.core.JdbcTemplate jdbcTemplate) {
        jdbcTemplate.update("DELETE FROM DEMO WHERE 1=1");
    }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B17") >= 2, "XML <delete> 和 JDBC DELETE FROM 必须识别为物理删除");
  assert.ok(count(result, "B18") >= 2, "XML/JDBC WHERE 1=1 必须识别为全表写");
});

console.log("✅ be-rules v0.14：XML/JDBC 物理删除、WHERE 1=1 与跨租户写漏报回归通过");

withFixture({
  "src/main/java/demo/DemoController.java": `package demo;
@PreAuthorize("@pms.hasPermission('demo_query')")
public class DemoController {
    @Operation(summary = "query")
    @GetMapping("query")
    public Object query() { return null; }
}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B24"), 1, "有 @PreAuthorize 但未启用方法安全必须阻断"));

withFixture({
  "src/main/java/demo/DemoController.java": `package demo;
@PreAuthorize("@pms.hasPermission('demo_query')")
public class DemoController {
    @Operation(summary = "query")
    @GetMapping("query")
    public Object query() { return null; }
}`,
  "src/main/java/demo/SecurityConfiguration.java": `package demo;
@EnableGlobalMethodSecurity(prePostEnabled = true)
public class SecurityConfiguration {}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B24"), 0, "Spring Boot 2 方法安全启用证据应通过"));

withFixture({
  "src/main/java/demo/DemoController.java": `package demo;
@PreAuthorize("@pms.hasPermission('demo_query')")
public class DemoController {
    @Operation(summary = "query")
    @GetMapping("query")
    public Object query() { return null; }
}`,
  "src/main/java/demo/DemoApplication.java": `package demo;
@EnableJhResourceServer
public class DemoApplication {}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B24"),
  0,
  "jh4j-cloud 资源服务启用注解应作为平台方法安全证据",
));

withFixture({
  "src/main/java/demo/LoginDTO.java": `package demo;
@ToString
public class LoginDTO {
    private String accessToken;
}`,
  "src/main/java/demo/SafeLoginDTO.java": `package demo;
@ToString
public class SafeLoginDTO {
    @ToString.Exclude
    private String refreshToken;
}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B25"), 1, "敏感字段缺 ToString.Exclude 必须阻断"));

withFixture({
  "src/main/java/demo/DangerService.java": `package demo;
public class DangerService {
    public Object find(String id) { return baseMapper.selectById(id); }
    public Object list() { return lambdaQuery().eq(Demo::getStatus, 1).list(); }
    public void remove(String id) { removeById(id); }
    public void update() { lambdaUpdate().eq(Demo::getId, "1").set(Demo::getStatus, 1).update(); }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B7") >= 2, "selectById 和缺 companyId 的 lambdaQuery 必须识别");
  assert.ok(count(result, "B17") >= 1, "removeById 必须按团队显式软删口径阻断");
  assert.ok(count(result, "B18") >= 1, "缺租户/软删/版本约束的 Wrapper 更新必须阻断");
});

withFixture({
  ".be-rules-ignore": "B24:src/main/java/demo/DemoController.java # SEC-PLATFORM-123 平台统一启用方法安全\n",
  "src/main/java/demo/DemoController.java": `package demo;
@PreAuthorize("@pms.hasPermission('demo_query')")
public class DemoController {
    @Operation(summary = "query")
    @GetMapping("query")
    public Object query() { return null; }
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B24"), 0, "B24 应支持带审批依据的精确豁免");
  assert.ok(result.suppressed.some((item) => item.rule === "B24"));
});

console.log("✅ be-rules v0.17：方法安全、敏感日志、Java 租户查询、显式软删和 Wrapper 原子写门禁通过");

withFixture({
  "src/main/java/com/produce/pl/PlApplication.java": `package com.produce.pl;
@MapperScan({"com.produce.**", "com.jhict.**"})
public class PlApplication {}`,
  "src/main/java/com/produce/pl/mapper/BaseDataMapper.java": `package com.produce.pl.mapper;
@Mapper
public interface BaseDataMapper<E extends CoreEntity> extends JhBaseMapper<E> {}`,
  "src/main/java/com/produce/pl/mapper/SteelGradeMapper.java": `package com.produce.pl.mapper;
public interface SteelGradeMapper extends BaseDataMapper<SteelGrade> {}`,
  "src/main/resources/mybatis/SteelGradeMapper.xml": `<mapper namespace="com.produce.pl.mapper.MissingMapper"></mapper>`,
}, (root) => {
  const result = runBeRules(root);
  assert.ok(count(result, "B26") >= 3, "Mapper 通配扫描、泛型 @Mapper、具体 Mapper 不可发现、XML namespace 漂移必须阻断");
});

withFixture({
  "src/main/java/com/produce/pl/PlApplication.java": `package com.produce.pl;
@MapperScans({
  @MapperScan(basePackages = "com.produce", annotationClass = Mapper.class),
  @MapperScan(basePackages = "com.jhict")
})
public class PlApplication {}`,
  "src/main/java/com/produce/pl/mapper/BaseDataMapper.java": `package com.produce.pl.mapper;
public interface BaseDataMapper<E extends CoreEntity> extends JhBaseMapper<E> {}`,
  "src/main/java/com/produce/pl/mapper/SteelGradeMapper.java": `package com.produce.pl.mapper;
@Mapper
public interface SteelGradeMapper extends BaseDataMapper<SteelGrade> {}`,
  "src/main/resources/mybatis/SteelGradeMapper.xml": `<mapper namespace="com.produce.pl.mapper.SteelGradeMapper"></mapper>`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B26"), 0, "具体 Mapper 注解 + 精确扫描 + namespace 一致应通过"));

withFixture({
  "src/main/java/com/example/mapper/DemoMapper.java": `package com.example.mapper;
public interface DemoMapper extends BaseMapper<Demo> {}`,
  "src/main/java/com/example/MapperConfiguration.java": `package com.example;
@MapperScan("com.example.mapper")
public class MapperConfiguration {}`,
}, (root) => assert.strictEqual(count(runBeRules(root), "B26"), 0, "非注解限制的精确 @MapperScan 可发现具体 Mapper"));

console.log("✅ be-rules v0.17.8：Mapper 精确扫描、泛型契约与 XML namespace 绑定门禁通过");

withFixture({
  "pom.xml": `<project>
  <parent><groupId>com.jhict</groupId><artifactId>jh4j-cloud</artifactId><version>3.1.0</version></parent>
  <dependencyManagement><dependencies><dependency>
    <groupId>com.alibaba</groupId><artifactId>easyexcel</artifactId><version>3.1.0</version>
  </dependency></dependencies></dependencyManagement>
  <dependencies><dependency>
    <groupId>com.alibaba</groupId><artifactId>easyexcel</artifactId><version>2.2.5</version>
  </dependency></dependencies>
</project>`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B27"),
  1,
  "平台 BOM 管理依赖在业务 dependencies 中显式锁版本必须阻断",
));

withFixture({
  "pom.xml": `<project>
  <parent><groupId>com.jhict</groupId><artifactId>jh4j-cloud</artifactId><version>3.1.0</version></parent>
  <dependencies>
  <dependency><groupId>com.alibaba</groupId><artifactId>easyexcel</artifactId></dependency>
  <dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.9.3</version></dependency>
</dependencies></project>`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B27"),
  0,
  "父 BOM 托管的依赖不写版本、普通测试依赖写版本均应通过",
));

withFixture({
  "pom.xml": `<project>
  <parent><groupId>org.example</groupId><artifactId>independent-parent</artifactId><version>1.0.0</version></parent>
  <dependencies><dependency>
    <groupId>com.alibaba</groupId><artifactId>easyexcel</artifactId><version>2.2.5</version>
  </dependency></dependencies>
</project>`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B27"),
  0,
  "非 jh4j-cloud 3.1.0 项目自行管理 EasyExcel 版本时不得误报",
));

console.log("✅ be-rules v0.17.9：平台 BOM 运行时依赖版本漂移门禁通过");

const jh4jParentPom = `<project><parent>
  <groupId>com.jhict</groupId><artifactId>jh4j-cloud</artifactId><version>3.1.0</version>
</parent></project>`;

withFixture({
  "pom.xml": jh4jParentPom,
  "src/main/java/demo/UnsafeHandler.java": `package demo;
import com.baomidou.mybatisplus.core.handlers.MetaObjectHandler;
import org.springframework.stereotype.Component;
@Component
public class UnsafeHandler implements MetaObjectHandler {
  public void insertFill(org.apache.ibatis.reflection.MetaObject metaObject) {}
  public void updateFill(org.apache.ibatis.reflection.MetaObject metaObject) {}
}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B28"),
  1,
  "jh4j 工程新增未声明唯一选择的 MetaObjectHandler 必须阻断",
));

withFixture({
  "pom.xml": jh4jParentPom,
  "src/main/java/demo/ReplacingHandler.java": `package demo;
import com.baomidou.mybatisplus.core.handlers.MetaObjectHandler;
import org.springframework.context.annotation.Primary;
import org.springframework.stereotype.Component;
@Component
@Primary
public class ReplacingHandler implements MetaObjectHandler {
  public void insertFill(org.apache.ibatis.reflection.MetaObject metaObject) {}
  public void updateFill(org.apache.ibatis.reflection.MetaObject metaObject) {}
}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B28"),
  1,
  "仅加 @Primary 却不委托平台 Handler 会丢失框架语义，必须阻断",
));

const safeDecorator = `package demo;
import com.baomidou.mybatisplus.core.handlers.MetaObjectHandler;
import org.apache.ibatis.reflection.MetaObject;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Primary;
import org.springframework.stereotype.Component;
@Component
@Primary
public class SafeHandler implements MetaObjectHandler {
  private final MetaObjectHandler delegate;
  public SafeHandler(@Qualifier("metaHandlerConfig") MetaObjectHandler platformHandler) {
    this.delegate = platformHandler;
  }
  public void insertFill(MetaObject metaObject) { delegate.insertFill(metaObject); }
  public void updateFill(MetaObject metaObject) { delegate.updateFill(metaObject); }
}`;

withFixture({
  "pom.xml": jh4jParentPom,
  "src/main/java/demo/SafeHandler.java": safeDecorator,
}, (root) => {
  const issues = runBeRules(root).issues.filter((value) => value.rule === "B28");
  assert.strictEqual(issues.length, 2, "安全装饰器仍必须有容器唯一性和平台委托两类回归证据");
  assert.ok(issues.every((issue) => issue.severity === "warn"), "缺回归测试只提醒，不误阻断存量工程");
});

withFixture({
  "pom.xml": jh4jParentPom,
  "src/main/java/demo/SafeHandler.java": safeDecorator,
  "src/test/java/demo/SafeHandlerTest.java": `package demo;
import com.baomidou.mybatisplus.core.handlers.MetaObjectHandler;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
@SpringBootTest
class SafeHandlerTest {
  void resolves(ApplicationContext context) {
    context.getBean(MetaObjectHandler.class);
  }
  @Test void delegates() {
    MetaObjectHandler delegate = mock(MetaObjectHandler.class);
    SafeHandler handler = new SafeHandler(delegate);
    handler.insertFill(null);
    handler.updateFill(null);
    verify(delegate).insertFill(null);
    verify(delegate).updateFill(null);
  }
}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B28"),
  0,
  "@Primary + 限定委托 + 真实容器唯一解析 + delegate 调用验证应完整通过",
));

withFixture({
  "pom.xml": `<project><parent>
    <groupId>org.example</groupId><artifactId>app-parent</artifactId><version>1.0.0</version>
  </parent></project>`,
  "src/main/java/demo/CustomHandler.java": safeDecorator.replace("SafeHandler", "CustomHandler"),
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B28"),
  0,
  "非兼容矩阵中的父工程不得套用 jh4j 专属扩展点约束",
));

console.log("✅ be-rules v0.17.10：框架扩展点 Bean 唯一性、委托语义与容器测试门禁通过");

const pageDto1000 = `package demo;
import javax.validation.constraints.Max;
public class SamplePageDTO {
  private static final long DEFAULT_PAGE_SIZE = 20L;
  private Long current = 1L;
  @Max(value = 1000, message = "too large")
  private Long size = DEFAULT_PAGE_SIZE;
}`;

withFixture({
  "src/main/java/demo/SamplePageDTO.java": pageDto1000,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B29"),
  2,
  "未声明项目 Profile 时，20/1000 必须被识别为相对基线 10/200 的实现漂移",
));

const customDeliveryProfile = JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "files", ".wl-skills-bd", "contracts", "wl-delivery-profile.v1.json"),
  "utf8",
));
customDeliveryProfile.transport.pagination.defaultSize = 20;
customDeliveryProfile.transport.pagination.maxSize = 1000;
withFixture({
  ".wl-skills-bd/contracts/wl-delivery-profile.v1.json": JSON.stringify(customDeliveryProfile),
  "src/main/java/demo/SamplePageDTO.java": pageDto1000,
}, (root) => assert.strictEqual(
  count(runBeRules(root), "B29"),
  0,
  "项目 Profile 明确采用 20/1000 时必须兼容，不得按包内基线误报",
));

console.log("✅ be-rules v0.18：分页 DTO 按生效 Profile 校验并兼容项目级默认值通过");

const controller = (className, basePath, methodName, methodPath) => `package demo;
import org.springframework.web.bind.annotation.*;
@RequestMapping("${basePath}")
public class ${className} {
  @PostMapping("${methodPath}")
  public void ${methodName}() {}
}`;

withFixture({
  "src/main/java/demo/FirstController.java": controller("FirstController", "/demo", "save", "/save"),
  "src/main/java/demo/SecondController.java": controller("SecondController", "/demo", "saveAgain", "/save"),
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B30"), 1, "相同 HTTP 方法+完整路径必须阻断");
  assert.strictEqual(result.endpoints.length, 2, "必须保留可审计的 Controller endpoint 清单");
  assert.strictEqual(result.endpoints[0].path, "/demo/save");
});

withFixture({
  "src/main/java/demo/QueryController.java": `package demo;
import org.springframework.web.bind.annotation.*;
@RequestMapping(path = "/demo")
public class QueryController {
  @GetMapping
  public void list() {}
  @RequestMapping(path = "/query", method = RequestMethod.POST)
  public void query() {}
  @PostMapping(consumes = "application/json")
  public void consume() {}
}`,
}, (root) => {
  const result = runBeRules(root);
  assert.strictEqual(count(result, "B30"), 0);
  assert.deepStrictEqual(result.endpoints.map((item) => `${item.method} ${item.path}`), [
    "GET /demo",
    "POST /demo",
    "POST /demo/query",
  ]);
});

console.log("✅ be-rules v0.18.2：Controller 完整路由清单与重复端点门禁通过");

withFixture({
  "src/main/java/demo/dto/response/MpsPlanReceiveResultVO.java": `package demo.dto.response;
import lombok.AllArgsConstructor;
import lombok.Getter;
@Getter
@AllArgsConstructor
public class MpsPlanReceiveResultVO {
  private final String planNo;
  private final int detailCount;
}`,
}, (root) => {
  const result = runBeRules(root, { rules: ["B32"] });
  assert.strictEqual(count(result, "B32"), 1);
  assert.strictEqual(result.issues[0].severity, "warn", "未证实 Java 消费端的返回模型仅提示核实");
  assert.strictEqual(result.stats.error, 0);
});

withFixture({
  "src/main/java/demo/dto/request/ReceiveRequestDTO.java": `package demo.dto.request;
@AllArgsConstructor
public class ReceiveRequestDTO { private final String id; }`,
}, (root) => {
  const result = runBeRules(root, { rules: ["B32"] });
  assert.strictEqual(result.issues[0].severity, "error", "请求入口缺失仍阻断");
});

withFixture({
  "src/main/java/demo/BaseDataController.java": `package demo;
@RequestMapping("base-data/{resource}")
public class BaseDataController {
  // comment with ; and }
  @PostMapping("queryPages")
  public void queryPages() {}
}`,
}, (root) => {
  const result = runBeRules(root, { rules: ["B30"] });
  assert.deepStrictEqual(result.endpoints.map((endpoint) => endpoint.path), ["/base-data/{resource}/queryPages"]);
});

withFixture({
  "src/main/java/demo/ArrayRouteController.java": `package demo;
@RequestMapping({"base-data/{resource}", "archive/{resource}"})
public class ArrayRouteController {
  @GetMapping("detail")
  public void detail() {}
}`,
}, (root) => {
  const result = runBeRules(root, { rules: ["B30"] });
  assert.deepStrictEqual(result.endpoints.map((endpoint) => endpoint.path), ["/archive/{resource}/detail", "/base-data/{resource}/detail"]);
});

// 合法 Spring 注解的顶层参数与字面量须区分；不靠截断/拆链消除告警。
const routeParserCases = [
  { name: "LiteralValue", classMapping: '@RequestMapping("/literal/value=preview")', paths: ["/literal/value=preview/detail"] },
  { name: "LiteralPath", classMapping: '@RequestMapping("/literal/path=preview")', paths: ["/literal/path=preview/detail"] },
  { name: "NamedAfterString", classMapping: '@RequestMapping(name="path=preview", value="/actual")', paths: ["/actual/detail"] },
  { name: "MethodNamedAfterString", classMapping: '@RequestMapping("/scope")', methodMapping: '@GetMapping(name="value=preview", path="/method/path=literal")', paths: ["/scope/method/path=literal"] },
  { name: "NamedArray", classMapping: '@RequestMapping(value /* path="/ignored" */ = {"/archive/{resource}", /* "/phantom" */ "/base-data/{resource}",})', paths: ["/archive/{resource}/detail", "/base-data/{resource}/detail"] },
  { name: "PositionalArray", classMapping: '@RequestMapping({"/a/value=x", "/b/path=y"})', paths: ["/a/value=x/detail", "/b/path=y/detail"] },
  { name: "CommentsAroundAssignment", classMapping: '@RequestMapping(/* value="/ignored" */ path /* name="path=fake" */ = /* path="/ignored" */ "/real")', paths: ["/real/detail"] },
  { name: "NestedOtherExpression", classMapping: '@RequestMapping(headers=("path=" + "hidden"), name="value=hidden", path="/scope")', paths: ["/scope/detail"] },
  { name: "RegexParentheses", classMapping: '@RequestMapping("/record/{id:(foo|bar)}")', methodMapping: '@GetMapping("/detail/{kind:(x|y)}")', paths: ["/record/{id:(foo|bar)}/detail/{kind:(x|y)}"] },
  { name: "NonRouteStrings", classMapping: '@RequestMapping(name="path=hidden", headers={"value=hidden"})', paths: ["/detail"] },
  { name: "MethodEnumStrings", classMapping: '@RequestMapping("/scope")', methodMapping: '@RequestMapping(path="/detail", name="RequestMethod.POST", method=RequestMethod.GET /* RequestMethod.DELETE */)', paths: ["/scope/detail"] },
  { name: "CommentedMapping", classMapping: '@RequestMapping("/scope")', methodMapping: '/* @PostMapping("/phantom") */ @GetMapping("/detail")', paths: ["/scope/detail"] },
  { name: "MultilineArray", classMapping: '@RequestMapping("/scope")', methodMapping: `@GetMapping(
    // path="/ignored" and a closing bracket )
    headers={"path=hidden", "value=hidden"},
    path={"/a", // "/phantom"
      "/b"}
  )`, paths: ["/scope/a", "/scope/b"] },
  { name: "NoArguments", classMapping: "@RequestMapping", methodMapping: "@GetMapping", paths: ["/"] },
];
for (const fixture of routeParserCases) {
  const className = `${fixture.name}Controller`;
  withFixture({
    [`src/main/java/demo/${className}.java`]: `package demo;
${fixture.classMapping}
public class ${className} {
  ${fixture.methodMapping || '@GetMapping("detail")'}
  public void detail() {}
}`,
  }, (root) => {
    const result = runBeRules(root, { rules: ["B30"] });
    assert.deepStrictEqual(result.endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`), fixture.paths.map((value) => `GET ${value}`), fixture.name);
    assert.strictEqual(count(result, "B30"), 0, `${fixture.name} 不得新增假路由或重复告警`);
  });
}

withFixture({
  "src/main/java/demo/LeftLiteralController.java": controller("LeftLiteralController", "/value=left", "detail", "/detail"),
  "src/main/java/demo/RightLiteralController.java": controller("RightLiteralController", "/path=right", "detail", "/detail"),
}, (root) => {
  const result = runBeRules(root, { rules: ["B30"] });
  assert.strictEqual(count(result, "B30"), 0, "不同字面量路由不可因解析丢失前缀而误报冲突");
  assert.deepStrictEqual(result.endpoints.map((endpoint) => endpoint.path), ["/path=right/detail", "/value=left/detail"]);
});

withFixture({
  "src/main/java/demo/NamedLiteralController.java": controller("NamedLiteralController", "/value=same", "first", "/detail"),
  "src/main/java/demo/EquivalentLiteralController.java": `package demo;
@RequestMapping(name="path=other", value="/value=same")
public class EquivalentLiteralController {
  @PostMapping(path="/detail")
  public void second() {}
}`,
}, (root) => {
  const result = runBeRules(root, { rules: ["B30"] });
  assert.strictEqual(count(result, "B30"), 1, "相同完整字面量路由仍须真实阻断");
  assert.deepStrictEqual(result.endpoints.map((endpoint) => endpoint.path), ["/value=same/detail", "/value=same/detail"]);
});

console.log("✅ B30 路由词法边界：字符串/注释、命名与数组、括号与多行注解、真实/伪冲突通过");

const jsonPost = "@PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE)";
const formPost = `@PostMapping(
    consumes = {MediaType.MULTIPART_FORM_DATA_VALUE, /* also */ MediaType.APPLICATION_FORM_URLENCODED_VALUE}
  )`;
for (const [scenario, mapping, expected, classCondition = "", left = jsonPost, imported = true] of [
  ["JSON 与表单", formPost, 0],
  ["多值全互斥", formPost, 0, "", '@PostMapping(consumes={"application/json","text/plain"})'],
  ["同类型不同大小写", '@PostMapping(consumes="Application/JSON")', 1],
  ["多值部分相交", '@PostMapping(consumes={"text/plain","multipart/form-data"})', 1, "", formPost],
  ["通配", '@PostMapping(consumes="text/*")', 1],
  ["否定", '@PostMapping(consumes="!application/json")', 1],
  ["未指定", "@PostMapping", 1],
  ["外部常量", "@PostMapping(consumes = Company.FORM)", 1],
  ["非 Spring 同名常量", formPost, 1, "", jsonPost, false],
  ["表达式", '@PostMapping(consumes="text/" + TYPE)', 1],
  ["数组部分不可知", '@PostMapping(consumes={"text/plain", TYPE})', 1],
  ["额外 Content-Type", '@PostMapping(consumes="text/plain", headers="Content-Type=application/json")', 1],
  ["继承类级", formPost, 0, ', consumes="application/json"', "@PostMapping"],
  ["类级同型", "@PostMapping", 1, ', consumes="application/json"'],
  ["方法覆盖类级", formPost, 0, ', consumes="application/json"'],
  ["方法未知不可回退", "@PostMapping(consumes=TYPE)", 1, ', consumes="text/plain"'],
  ["任意方法交集", '@RequestMapping(consumes="application/json")', 1],
  ["任意方法互斥", '@RequestMapping(consumes="text/plain")', 0],
]) {
  withFixture({
    "src/main/java/demo/BodyController.java": `package demo;
${imported ? "import org.springframework.http.MediaType;" : "import demo.MediaType;"}
@RequestMapping(path = "/body"${classCondition})
public class BodyController {
  ${left}
  public void first() {}
  ${mapping}
  public void second() {}
}`,
  }, root => {
    const result = runBeRules(root, { rules: ["B30"] });
    assert.strictEqual(count(result, "B30"), expected, scenario);
    assert.deepStrictEqual(result.endpoints.map(item => item.path), ["/body", "/body"], scenario);
    assert(result.endpoints.every(item => !Object.hasOwn(item, "consumes")), "端点清单保持既有结构");
  });
}

withFixture({
  "src/main/java/demo/BodyController.java": `package demo;
@RequestMapping("/body")
public class BodyController {
  @PutMapping(path="/{id}", consumes="application/json")
  public void json() {}
  @PutMapping(consumes="text/plain", path="/{id}")
  public void text() {}
  @PutMapping(path="/{id}", consumes={"text/plain","multipart/form-data"})
  public void overlap() {}
  @PutMapping(path="/{id}", consumes="multipart/form-data")
  public void last() {}
}`,
}, root => {
  const clashes = runBeRules(root, { rules: ["B30"] }).issues.filter(issue => issue.rule === "B30");
  assert.strictEqual(clashes.length, 2);
  assert(clashes[0].message.includes("#text"));
  assert(clashes[1].message.includes("#overlap"));
});

withFixture({
  "src/main/java/demo/dto/response/MpsPlanReceiveResultVO.java": `package demo.dto.response;
import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
public class MpsPlanReceiveResultVO {
  private String planNo;
  private int detailCount;
}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root, { rules: ["B32"] }), "B32"),
  0,
  "无参构造和可写属性组成的 JavaBean DTO 必须通过 B32",
));

withFixture({
  "src/main/java/demo/dto/response/ImmutableResultVO.java": `package demo.dto.response;
public class ImmutableResultVO {
  private final String id;
  @JsonCreator
  public ImmutableResultVO(@JsonProperty("id") String id) { this.id = id; }
}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root, { rules: ["B32"] }), "B32"),
  0,
  "显式 JsonCreator 的不可变 DTO 必须通过 B32",
));

withFixture({
  "src/main/java/demo/internal/InternalValue.java": `package demo.internal;
@Value
public class InternalValue { String id; }`,
}, (root) => assert.strictEqual(
  count(runBeRules(root, { rules: ["B32"] }), "B32"),
  0,
  "非传输层值对象不能被 B32 误报",
));

withFixture({
  "src/main/java/demo/dto/request/ReceiveRequestDTO.java": `package demo.dto.request;
@Data
public class ReceiveRequestDTO implements java.io.Serializable {
  private static final long serialVersionUID = 1L;
  private String planNo;
}`,
}, (root) => assert.strictEqual(
  count(runBeRules(root, { rules: ["B32"] }), "B32"),
  0,
  "@Data 的 static final serialVersionUID 不能被误判为必参构造字段",
));

console.log("✅ be-rules v0.28：跨服务 JSON DTO 反序列化构造契约门禁通过");
