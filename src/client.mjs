import {
  checkDouyinLoginState,
  createAmagiClient,
  createBoundDouyinFetcher,
  createBoundBilibiliFetcher,
  createBoundXiaohongshuFetcher,
} from '@ikenxuan/amagi'
import { configPath, nextActionFor, PLATFORMS, requestConfig } from './config.mjs'
import { HarvestError, EXIT } from './errors.mjs'

const FACTORIES = {
  douyin: createBoundDouyinFetcher,
  bilibili: createBoundBilibiliFetcher,
  xiaohongshu: createBoundXiaohongshuFetcher,
}

export function makeFetchers(cookies) {
  const req = requestConfig()
  const out = {}
  for (const p of PLATFORMS) {
    if (cookies[p]) out[p] = FACTORIES[p](cookies[p], req)
  }
  return out
}

export function requireFetcher(fetchers, platform) {
  const f = fetchers[platform]
  if (!f) {
    const env = `HARVEST_${platform.toUpperCase()}_COOKIE`
    throw new HarvestError(
      EXIT.AUTH,
      `缺少 ${platform} cookie：${nextActionFor(platform)}；或设置环境变量 ${env}；或写进 ${configPath()} 的 "${platform}" 字段`,
    )
  }
  return f
}

/**
 * amagi v7 门面（带 login.qrcode() 扫码会话；bound fetcher 没有登录能力）
 * cookies 传当前已有值（可为空串），request 与其他 fetcher 共用同一份配置
 */
export function makeAmagiClient(cookies = {}) {
  return createAmagiClient({
    cookies: { douyin: cookies.douyin || '', bilibili: cookies.bilibili || '', xiaohongshu: cookies.xiaohongshu || '' },
    request: requestConfig(),
  })
}

const XHS_ME_URL = 'https://edith.xiaohongshu.com/api/sns/web/v2/user/me'

/**
 * 用各平台的“登录态”接口校验一枚 cookie；不抛错，返回结构化结果。
 * 不能用 fetchEmojiList 之类公开/游客接口：假 cookie 也会成功。
 *   - B 站: x/web-interface/nav（fetchLoginStatus）→ data.isLogin
 *   - 抖音: checkDouyinLoginState → state === 'login'
 *   - 小红书: /api/sns/web/v2/user/me → data.guest === false 且带 user_id
 */
export async function checkCookieLive(platform, cookie) {
  try {
    if (platform === 'bilibili') {
      const fetcher = makeFetchers({ bilibili: cookie }).bilibili
      const r = await fetcher.fetchLoginStatus()
      if (r?.success) {
        // 信封 shape：{ success, data: <平台原始响应 { code, message, data }> }
        if (r.data?.isLogin === true || r.data?.data?.isLogin === true) return { ok: true }
        return { ok: false, kind: 'auth', message: 'B 站账号未登录（isLogin=false）' }
      }
      return { ok: false, kind: r?.error?.kind ?? 'unknown', message: r?.error?.message ?? r?.message ?? 'B 站登录态查询失败' }
    }
    if (platform === 'douyin') {
      const r = await checkDouyinLoginState(cookie, { requestConfig: requestConfig(), force: true })
      if (r?.state === 'login') return { ok: true }
      if (r?.state === 'unknown') return { ok: false, kind: 'unknown', message: '无法确认抖音登录态（探测失败）' }
      if (r?.state === 'expired') {
        return { ok: false, kind: 'auth', message: `抖音登录态已过期${r.errorCode ? `（${r.errorCode}）` : ''}${r.description ? `: ${r.description}` : ''}` }
      }
      if (r?.state === 'guest') return { ok: false, kind: 'auth', message: '抖音为游客态，未登录' }
      return { ok: false, kind: 'auth', message: '抖音 cookie 不可用' }
    }
    if (platform === 'xiaohongshu') {
      const client = makeAmagiClient({ xiaohongshu: cookie })
      const res = await client.xiaohongshu.request.get(XHS_ME_URL)
      const body = res?.data
      const data = body?.data
      if (body?.success !== false && data?.guest === false && (data?.user_id || data?.userId)) return { ok: true }
      return { ok: false, kind: 'auth', message: data?.guest ? '小红书为游客态，未登录' : (body?.msg || '小红书未登录') }
    }
    return { ok: false, kind: 'unknown', message: `不支持的平台: ${platform}` }
  } catch (err) {
    const envelopeError = err?.response?.data?.error
    return {
      ok: false,
      kind: envelopeError?.kind ?? err?.kind ?? '',
      message: envelopeError?.message ?? err?.message ?? String(err),
    }
  }
}
