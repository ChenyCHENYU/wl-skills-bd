"use strict";

const net = require("net");

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 30000;
const validProbeTimeout = value => Number.isInteger(value) && value >= 1 && value <= MAX_TIMEOUT_MS;

function probeTcp(host, port, options = {}) {
  return new Promise((resolve) => {
    const timeout = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
    if (typeof host !== "string" || !host || host.length > 253 || /[^\p{L}\p{N}_.:%-]/u.test(host)
      || !Number.isInteger(port) || port < 1 || port > 65535 || !validProbeTimeout(timeout)) {
      resolve({ ok: false, host, port, reason: "invalid-probe-input", latencyMs: null, hint: "核对主机、1~65535端口与1~30000ms超时；探测未执行" });
      return;
    }
    const start = Date.now();
    const socket = new net.Socket();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeout);
    socket.once("connect", () => {
      finish({ ok: true, host, port, latencyMs: Date.now() - start, reason: null });
    });
    socket.once("timeout", () => {
      finish({ ok: false, host, port, latencyMs: Date.now() - start, reason: "timeout", hint: `TCP 连接 ${host}:${port} 超时（${timeout}ms），检查网络/防火墙/服务是否启动` });
    });
    socket.once("error", (err) => {
      finish({ ok: false, host, port, latencyMs: Date.now() - start, reason: "connection-refused", error: err.message, hint: hintForError(err, host, port) });
    });
    try { socket.connect(port, host); }
    catch (error) { finish({ ok: false, host, port, reason: "invalid-probe-input", error: error.message, latencyMs: Date.now() - start }); }
  });
}

function hintForError(err, host, port) {
  const code = err.code || "";
  if (code === "ECONNREFUSED") return `服务 ${host}:${port} 拒绝连接（可能未启动或端口错误）`;
  if (code === "ENOTFOUND") return `主机 ${host} 无法解析（DNS 错误或主机名错误）`;
  if (code === "EHOSTUNREACH") return `主机 ${host} 不可达（网络/VPN/防火墙）`;
  if (code === "EACCES") return `端口 ${port} 无权限访问`;
  return `TCP 连接 ${host}:${port} 失败：${err.message}`;
}

async function probeDb(host, port, options = {}) {
  const result = await probeTcp(host, port, options);
  return { ...result, kind: "db", label: "数据库" };
}

async function probeRedis(host, port, options = {}) {
  const result = await probeTcp(host, port, options);
  return { ...result, kind: "redis", label: "Redis" };
}

async function probeNacos(host, port, options = {}) {
  const parsed = parseHostPort(host, port === undefined ? 8848 : port);
  const result = await probeTcp(parsed.host, parsed.port, options);
  return { ...result, kind: "nacos", label: "Nacos" };
}

async function probeAll(config, options = {}) {
  if (!validProbeTimeout(options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs)) {
    return { ok: false, results: [{ kind: "input", label: "探测参数", ok: false, reason: "invalid-probe-input", hint: "超时须为1~30000ms；探测未执行" }], summary: { total: 1, ok: 0, fail: 1 } };
  }
  const results = [];
  if (config.dbHost || config.dbPort) {
    results.push(await probeDb(config.dbHost, Number(config.dbPort), options));
  }
  if (config.redisHost) {
    results.push(await probeRedis(config.redisHost, Number(config.redisPort), options));
  }
  if (config.nacosHost) {
    results.push(await probeNacos(config.nacosHost, config.nacosPort, options));
  }
  return {
    ok: results.length > 0 && results.every((r) => r.ok),
    results,
    summary: {
      total: results.length,
      ok: results.filter((r) => r.ok).length,
      fail: results.filter((r) => !r.ok).length,
    },
  };
}

function parseHostPort(hostPortStr, defaultPort) {
  if (!hostPortStr) return { host: null, port: defaultPort };
  const str = String(hostPortStr);
  if (str.startsWith("http://") || str.startsWith("https://")) {
    try {
      const url = new URL(str);
      return { host: url.hostname.replace(/^\[|\]$/g, ""), port: url.port ? Number(url.port) : (url.protocol === "https:" ? 443 : 80) };
    } catch { return { host: null, port: null }; }
  }
  const ipv6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(str);
  if (ipv6) return { host: ipv6[1], port: ipv6[2] ? Number(ipv6[2]) : defaultPort };
  if (str.split(":").length === 2) {
    const [h, p] = str.split(":");
    return { host: h, port: Number(p) };
  }
  return { host: str, port: defaultPort };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  validProbeTimeout,
  parseHostPort,
  probeAll,
  probeDb,
  probeNacos,
  probeRedis,
  probeTcp,
};
