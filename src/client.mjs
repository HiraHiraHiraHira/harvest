import {
  createBoundDouyinFetcher,
  createBoundBilibiliFetcher,
  createBoundXiaohongshuFetcher,
} from '@ikenxuan/amagi'
import { PLATFORMS, requestConfig } from './config.mjs'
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
      `缺少 ${platform} cookie：设置 ${env}，或写进 ~/.config/harvest/cookies.json 的 "${platform}" 字段`,
    )
  }
  return f
}
