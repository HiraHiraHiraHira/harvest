import tls from 'node:tls'
import { createRequire } from 'node:module'
import { EXIT, HarvestError } from './errors.mjs'

// undici/socks 只在真的配了代理时才加载，doctor/--help 等命令保持轻快
const require = createRequire(import.meta.url)

const SOCKS_TYPES = { 'socks4:': 4, 'socks4a:': 4, 'socks5:': 5, 'socks5h:': 5 }
const DEFAULT_PORTS = { 'http:': 80, 'https:': 443, 'socks4:': 1080, 'socks4a:': 1080, 'socks5:': 1080, 'socks5h:': 1080 }

/**
 * 解析 HARVEST_PROXY。支持 http/https（可带账号密码）与 socks4/4a/5/5h。
 * 返回 null 表示没配代理；配错了直接抛错，不静默直连。
 */
export function parseProxy(raw) {
  if (!raw) return null
  let u
  try {
    u = new URL(raw)
  } catch {
    throw new HarvestError(EXIT.ERROR, `HARVEST_PROXY 不是合法 URL: ${raw}（例: http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）`)
  }
  if (!(u.protocol in DEFAULT_PORTS)) {
    throw new HarvestError(EXIT.ERROR, `HARVEST_PROXY 不支持的协议 ${u.protocol}（支持 http/https/socks4/socks5）`)
  }
  if (!u.hostname) throw new HarvestError(EXIT.ERROR, 'HARVEST_PROXY 缺少主机名')
  const port = u.port ? Number(u.port) : DEFAULT_PORTS[u.protocol]
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HarvestError(EXIT.ERROR, `HARVEST_PROXY 端口不合法: ${u.port}`)
  }
  return {
    protocol: u.protocol.replace(':', ''),
    host: u.hostname,
    port,
    username: u.username ? decodeURIComponent(u.username) : null,
    password: u.password ? decodeURIComponent(u.password) : null,
    socksType: SOCKS_TYPES[u.protocol] ?? null,
    // 给 undici ProxyAgent / socks-proxy-agent 用的完整 URL（含认证）
    url: u.href,
  }
}

export function proxyFromEnv() {
  return parseProxy(process.env.HARVEST_PROXY || '')
}

/** doctor 输出用：不带账号密码 */
export function publicProxy(proxy) {
  if (!proxy) return null
  return { protocol: proxy.protocol, host: proxy.host, port: proxy.port, auth: Boolean(proxy.username) }
}

/** 给 amagi/axios 的 request 配置：http 代理走 axios 原生 proxy（含 auth），socks 走 agent */
export function axiosProxyConfig(proxy) {
  if (!proxy) return {}
  if (proxy.socksType) {
    const { SocksProxyAgent } = require('socks-proxy-agent')
    const agent = new SocksProxyAgent(proxy.url)
    return { proxy: false, httpAgent: agent, httpsAgent: agent }
  }
  const cfg = { protocol: proxy.protocol, host: proxy.host, port: proxy.port }
  if (proxy.username) cfg.auth = { username: proxy.username, password: proxy.password ?? '' }
  return { proxy: cfg }
}

let cachedDispatcher = null
let cachedKey = null

function socksDispatcher(proxy) {
  const { Agent } = require('undici')
  const { SocksClient } = require('socks')
  return new Agent({
    connect(opts, callback) {
      const host = opts.hostname || opts.host
      const port = Number(opts.port) || (opts.protocol === 'https:' ? 443 : 80)
      SocksClient.createConnection({
        proxy: {
          host: proxy.host,
          port: proxy.port,
          type: proxy.socksType,
          userId: proxy.username ?? undefined,
          password: proxy.password ?? undefined,
        },
        command: 'connect',
        destination: { host, port },
        timeout: 30000,
      })
        .then(({ socket }) => {
          if (opts.protocol !== 'https:') {
            callback(null, socket)
            return
          }
          const secure = tls.connect({
            socket,
            servername: opts.servername || host,
            ALPNProtocols: ['http/1.1'],
          })
          secure.once('secureConnect', () => callback(null, secure))
          secure.once('error', (err) => callback(err, null))
        })
        .catch((err) => callback(err, null))
    },
  })
}

/** 给全局 fetch 的 dispatcher；没配代理返回 undefined（直连） */
export function fetchDispatcher(proxy = proxyFromEnv()) {
  if (!proxy) return undefined
  if (cachedKey === proxy.url && cachedDispatcher) return cachedDispatcher
  cachedDispatcher = proxy.socksType ? socksDispatcher(proxy) : new (require('undici').ProxyAgent)(proxy.url)
  cachedKey = proxy.url
  return cachedDispatcher
}

/** 统一出口：所有自有 fetch 都走这里，保证 HARVEST_PROXY 全链路生效 */
export function proxyFetch(url, opts = {}) {
  const { dispatcher, ...rest } = opts
  const d = dispatcher ?? fetchDispatcher()
  return fetch(url, d ? { ...rest, dispatcher: d } : rest)
}
