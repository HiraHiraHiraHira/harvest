# cookie 怎么来

抖音、B站、小红书需要登录 cookie（X 不需要）。推荐顺序：**扫码登录（推荐）→ Cookie Editor 插件 → 浏览器开发者工具**。推荐用小号。

## 方式一：扫码登录（推荐，三个平台都支持）

cookie 不经浏览器插件、也不用手写文件，CLI 自动写入 `~/.config/harvest/cookies.json` 并自检。

```bash
node dist/harvest.mjs login bilibili
node dist/harvest.mjs login douyin
node dist/harvest.mjs login xiaohongshu
```

- 终端会显示二维码（同时把 PNG 存到临时目录并尝试打开），用对应手机 App 扫码并确认即可；按 Ctrl+C 可放弃。
- 抖音约 59 秒、B站/小红书约 180 秒内有效，过期重新执行。
- 抖音遇到短信二次验证会**自动发码**并提示你输入手机收到的 6 位验证码（输错可重试；提示符下输入 `r` 可重发）；小红书遇到安全验证会给出验证地址，完成后按回车继续。
- 成功后自动写入配置并跑 `live` 校验（真实登录态接口）；`live` 未通过时 cookie 仍保存但退出码 2。`--no-live` 可跳过校验，`--no-open` 不自动打开图片。

### 给 Agent 的两阶段用法（JSON）

```bash
node dist/harvest.mjs login start bilibili --json    # 输出 qr.content / terminalQr / pngPath / qr.expiresInSec
node dist/harvest.mjs login poll bilibili --json     # 用户扫码后查询；phase: pending|scanned|challenge|success|expired|failed|risk
node dist/harvest.mjs login answer douyin --code 123456 --json   # 仅抖音短信 2FA / 小红书安全验证后用
node dist/harvest.mjs login answer douyin --resend --json        # 抖音短信没收到时重发验证码
```

- `pending`/`scanned` 时重复 `poll`；`success` 时 cookie 已自动保存并带 `live` 自检结果；`expired`/`failed` 时重新 `start`。
- 首次 poll 到 `challenge.kind=sms` 时会自动调用 `sendCode()` 发码，并返回 `sms {sent, retryAfterSec, resendCommand}`；之后重复 poll 不会重复发码。输错验证码保留会话可再次 `answer`；没收到用 `answer --resend` 重发。
- `login poll` 发现二维码过期（还未扫过）会自动清理旧会话并重新取码，返回 `refreshed: true` 与新的二维码 PNG；扫码进入 `scanned` / `challenge` 后不再按二维码 TTL 过期。扫码成功的凭证不再提示“缺少推荐字段”（该提示只在 `cookie set` 时给出）。
- 会话 blob 仅暂存在 `~/.config/harvest/.login-<platform>.json`（POSIX 0600），结束即清理。注意 blob 里含 amagi 的会话 cookie / token（如果该平台已有 cookie，也会带入），属于敏感临时文件，不要分享或提交。

## 方式二：浏览器插件 Cookie Editor（手动兜底，推荐）

比 F12 更不容易粘错，关键是**导出格式选 Header String**。

1. Chrome 装 [Cookie Editor](https://chromewebstore.google.com/detail/cookie-editor/hlkenndednhfkekhgcdicdfddnkalmdm?hl=zh-CN)，Edge 在扩展商店搜索安装。
2. 浏览器打开并登录对应平台，点工具栏里的 Cookie Editor 图标。
3. 点右下角 **Export** → 选 **Header String** → 复制生成的整条 Cookie 字符串。

## 方式三：浏览器开发者工具（备选）

1. 桌面浏览器打开并登录对应站点。
2. F12 → Network（网络）→ 刷新页面 → 任选一个 XHR 请求 → Request Headers 里的 `Cookie:`。
3. 复制整行值（**不要带 `Cookie:` 前缀**）。

## 把 cookie 填进 harvest

不要手写 JSON 文件，用 `cookie set` 自动完成（清理前缀/引号、校验关键字段、建目录、0600 权限、合并其他平台、默认真实登录态 `live` 校验）：

```bash
# 推荐：从文件或管道传入（避免进 shell 历史 / 聊天记录）
node dist/harvest.mjs cookie set bilibili --from-file ./ck.txt

# Windows PowerShell
Get-Content .\ck.txt -Raw | node dist/harvest.mjs cookie set bilibili --stdin

# macOS / Linux
cat ck.txt | node dist/harvest.mjs cookie set bilibili --stdin
```

- 建议用户**在本机终端自己执行**，不要把 cookie 明文发到对话里让 agent 代贴。
- 命令会先校验关键字段（见下表）并打平台登录态接口校验 cookie：**校验通过才写入；失败不写入、不覆盖原有配置**，返回退出码 2（`saved:false`，`live` 带原因）。缺关键字段只警告不阻断（大概率是游客态或复制错站点）。确认要跳过联网校验并原样保存时加 `--no-live`。
- 读取优先级：环境变量 `HARVEST_DOUYIN_COOKIE` / `HARVEST_BILIBILI_COOKIE` / `HARVEST_XIAOHONGSHU_COOKIE` > `~/.config/harvest/cookies.json` > 显式 `--kkk-config` 借用的 kkk 插件配置（仅当显式给出）。
- `HARVEST_CONFIG` 可指定 `cookies.json` 路径（默认 `~/.config/harvest/cookies.json`）。
- 本机有 kkk 插件时，`doctor` 会自动探测并提示可用 `--kkk-config <path>` 临时借用，无需另配 cookie。

## 各平台要点

| 平台 | 关键字段（required / anyOf） | 推荐字段 | 备注 |
| --- | --- | --- | --- |
| 抖音 | `ttwid` + (`sessionid` 或 `sessionid_ss`) | `msToken`、`s_v_web_id`、`__ac_nonce` | 整条复制最稳，少字段容易触发风控 |
| B站 | `SESSDATA` | `bili_jct`、`buvid3` | `SESSDATA` 过期就掉登录 |
| 小红书 | `web_session`、`a1` | `webId`、`id_token`、`xsecappid` | 详情接口还要求**链接带 `xsec_token`**（App 分享出的链接自带） |

## 失效症状与下一步

- **退出码 2**：`doctor` 显示平台未配置，或解析时报 `auth` → 重新 `harvest login <platform>` 或 `harvest cookie set <platform>`。
- **退出码 3**：报 `risk` / `captcha` / `forbidden`，例如小红书返回 461「当前笔记暂时无法浏览」、抖音要求验证 → 先在浏览器里过一次验证或重新扫码登录，更新 cookie 后再试；**不要连续重试**。
- **返回空作品**：cookie 还在但被降权/游客态，换一条视频试，或重新登录刷新。

## 常见问题

- 二维码过期：重新执行 `login start`（抖音有效期很短）。
- 登录一直 `risk`：先在浏览器手动登录并完成验证，再用 `cookie set` 粘贴整条 Cookie。
- 粘贴后 `live` 校验失败：确认复制的是对应站点的 Cookie、没有带 `Cookie:` 前缀，且账号已登录未过期；若只是网络/风控导致探测失败，可稍后重试或确认后用 `--no-live` 保存。
