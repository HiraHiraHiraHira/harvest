// 离线测试用的 axios adapter：通过 `node --import <本文件>` 预加载，
// 替换 amagi 内部 axios 默认实例的 adapter，模拟扫码登录 / 登录态校验接口。
// 状态与请求日志分别落盘到 MOCK_STATE / MOCK_LOG 指定的 JSON / JSONL 文件。
import fs from 'node:fs'
import axios from 'axios'

const stateFile = process.env.MOCK_STATE
const logFile = process.env.MOCK_LOG

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  } catch {
    return {}
  }
}
function writeState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))
}
function log(entry) {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
}
function jsonResponse(config, data, headers = {}, status = 200) {
  return { data, status, statusText: 'OK', headers, config, request: {} }
}

axios.defaults.adapter = async (config) => {
  const url = new URL(config.url)
  const state = readState()
  log({ method: String(config.method).toUpperCase(), url: config.url })

  // ---- Bilibili 扫码登录 ----
  if (url.pathname === '/x/passport-login/web/qrcode/generate') {
    state.seq = (state.seq || 0) + 1
    const token = `T${state.seq}`
    state.tokens = { ...(state.tokens || {}), [token]: true }
    state.lastToken = token
    if (state.autoSuccess) state.scan = { ...(state.scan || {}), [token]: 'success' }
    writeState(state)
    return jsonResponse(config, { code: 0, message: '0', data: { url: `https://mock.bili/qr/${token}`, qrcode_key: token } })
  }
  if (url.pathname === '/x/passport-login/web/qrcode/poll') {
    const token = url.searchParams.get('qrcode_key')
    if (!state.tokens?.[token]) {
      return jsonResponse(config, { code: 0, message: '0', data: { code: 86038, message: '二维码已失效' } })
    }
    const mode = state.scan?.[token] || 'pending'
    if (mode === 'success') {
      return jsonResponse(
        config,
        { code: 0, message: '0', data: { code: 0, message: '', url: 'https://www.bilibili.com', refresh_token: 'rt', timestamp: 1 } },
        {
          'set-cookie': [
            'SESSDATA=mock_sess; Path=/; Domain=.bilibili.com',
            'bili_jct=mock_jct; Path=/; Domain=.bilibili.com',
          ],
        },
      )
    }
    if (mode === 'scanned') return jsonResponse(config, { code: 0, message: '0', data: { code: 86090, message: '已扫码未确认' } })
    if (mode === 'expired') return jsonResponse(config, { code: 0, message: '0', data: { code: 86038, message: '二维码已失效' } })
    return jsonResponse(config, { code: 0, message: '0', data: { code: 86101, message: '未扫码' } })
  }

  // ---- Bilibili 登录态（x/web-interface/nav）----
  if (url.pathname === '/x/web-interface/nav') {
    if (state.live?.bilibili === true) {
      return jsonResponse(config, { code: 0, message: '0', ttl: 1, data: { isLogin: true, mid: 10001, uname: 'mock_bili_user' } })
    }
    return jsonResponse(config, { code: -101, message: '账号未登录', ttl: 1, data: { isLogin: false } })
  }

  // ---- 抖音登录态（passport/account/info/v2）----
  if (url.pathname === '/passport/account/info/v2/') {
    if (state.live?.douyin === true) {
      return jsonResponse(config, { message: 'success', data: { is_visitor_account: false, user_id: '10002', user_id_str: '10002', nickname: 'mock_dy_user' } })
    }
    return jsonResponse(config, { message: 'error', data: { error_code: 13, description: '会话过期，请重新登录' } })
  }

  // ---- 小红书登录态（/api/sns/web/v2/user/me）----
  if (url.pathname === '/api/sns/web/v2/user/me') {
    if (state.live?.xiaohongshu === true) {
      return jsonResponse(config, { success: true, code: 0, msg: '成功', data: { guest: false, user_id: 'mock_xhs_user', userId: 'mock_xhs_user', nickname: 'mock_xhs' } })
    }
    return jsonResponse(config, { success: true, code: 0, msg: '成功', data: { guest: true, user_id: 'mock_guest', xsec_token: 'mock' } })
  }

  // 记录未处理请求，返回 500 让用例能明确失败
  return jsonResponse(config, { success: false, error: { kind: 'unknown', code: 'MOCK_UNHANDLED', message: `mock: unhandled ${config.url}` } }, {}, 500)
}
