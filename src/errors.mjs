export const EXIT = {
  OK: 0,
  ERROR: 1,
  AUTH: 2,
  RISK: 3,
  UNSUPPORTED: 4,
  DOWNLOAD: 5,
}

export class HarvestError extends Error {
  constructor(exitCode, message) {
    super(message)
    this.name = 'HarvestError'
    this.exitCode = exitCode
  }
}

import { nextActionFor } from './config.mjs'

/** 把 amagi 失败信封（{success:false,error:{kind,code,message}}）翻译成退出码，再抛 */
export function failFrom(result, platform) {
  const err = result?.error ?? {}
  const kind = err.kind ?? 'unknown'
  const message = err.message || result?.message || `${platform} 解析失败`
  const detail = err.code ? `${message} (${err.code})` : message
  switch (kind) {
    case 'auth':
      return new HarvestError(EXIT.AUTH, `${platform} cookie 失效或未登录: ${detail}（下一步：${nextActionFor(platform)}）`)
    case 'risk':
    case 'captcha':
    case 'forbidden':
      return new HarvestError(EXIT.RISK, `${platform} 触发风控，需要人工验证后更新 cookie: ${detail}（先在浏览器里过验证或重新扫码登录，不要反复请求；然后重试。下一步：${nextActionFor(platform)}）`)
    case 'not_found':
    case 'unavailable':
      return new HarvestError(EXIT.UNSUPPORTED, `${platform} 作品不存在或不可见: ${detail}`)
    case 'network':
      return new HarvestError(EXIT.DOWNLOAD, `${platform} 网络错误: ${detail}`)
    default:
      return new HarvestError(EXIT.ERROR, `${platform} 解析失败: ${detail}`)
  }
}
