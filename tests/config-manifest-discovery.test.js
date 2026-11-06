"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { detectK8sManifests, extractK8sConfigMapFields } = require("../lib/config-layering");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-manifest-discovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, value) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  return { root, write };
}

test("发现生成器相同deploy/customer目录，根只看直属，不扫无关源码或依赖", t => {
  const f = fixture(t);
  f.write("deploy/customer/k8s-configmap-dev.yaml", "kind: ConfigMap\ndata:\n  DB_CLUSTER: pt\n");
  f.write("deploy/customer/k8s-deployment-dev.yaml", "kind: Deployment\nspec: {}\n");
  f.write("root-service.YAML", "\uFEFF  kind: 'Service'\n  spec: {}\n");
  f.write("src/fake.yaml", "kind: Deployment\n");
  f.write("node_modules/fake/deployment.yaml", "kind: Deployment\n");
  f.write("deploy/customer/comment.yaml", "# kind: Deployment\nother: ignored\n");
  assert.deepEqual(detectK8sManifests(f.root).map(item => item.rel), ["root-service.YAML", "deploy/customer/k8s-configmap-dev.yaml", "deploy/customer/k8s-deployment-dev.yaml"]);
});

test("ConfigMap文末data能读取，复用既有标量解析且不混入Secret文档", () => {
  assert.deepEqual(extractK8sConfigMapFields({ content: 'kind: ConfigMap\ndata:\n  DB_CLUSTER: "pt"\n  SERVER_PORT: \'9101\'' }), { DB_CLUSTER: "pt", SERVER_PORT: "9101" });
  const content = 'kind: ConfigMap\ndata:\n  DB_CLUSTER: pt # comment\n---\nkind: Secret\ndata:\n  DB_CLUSTER: not-a-configmap-value\n';
  assert.deepEqual(extractK8sConfigMapFields({ content }), { DB_CLUSTER: "pt" });
});

test("不跟随部署符号链接且不把扫描失败当没有清单", t => {
  const f = fixture(t);
  f.write("outside/deployment.yaml", "kind: Deployment\n");
  fs.mkdirSync(path.join(f.root, "deploy"));
  fs.symlinkSync(path.join(f.root, "outside"), path.join(f.root, "deploy/linked"), "dir");
  assert.throws(() => detectK8sManifests(f.root), error => error.code === "CONFIG_INPUT_SCAN_INCOMPLETE" && /符号链接/.test(error.message));
});

test("部署根异常和输入预算超限明确失败", t => {
  const f = fixture(t);
  f.write("deploy", "not a directory");
  assert.throws(() => detectK8sManifests(f.root), error => error.code === "CONFIG_INPUT_SCAN_INCOMPLETE");
  fs.unlinkSync(path.join(f.root, "deploy"));
  f.write("deploy/customer/oversized.yaml", Buffer.alloc(2 * 1024 * 1024 + 1, 32));
  assert.throws(() => detectK8sManifests(f.root), error => error.code === "CONFIG_INPUT_SCAN_INCOMPLETE" && /预算/.test(error.message));
});
