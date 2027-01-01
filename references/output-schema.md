# 输出 schema

## probe --json

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `ok` | boolean | 全部成功为 true；部分文件失败为 false（见 `failures`，退出码 5）；整批失败走 stderr + 退出码 |
| `platform` | `douyin \| bilibili \| xiaohongshu \| x` | 平台 |
| `type` | `video \| gallery \| slides \| article \| opus` | 作品形态 |
| `id` | string | aweme_id / bvid / note_id / opus_id |
| `title` | string | 标题或描述 |
| `author` | `{name, id}` | 作者 |
| `stats` | `{like, comment, share, collect}` | 互动数据，数字 |
| `video` | object 或 null | 首个视频/动画；`url`、`backupUrls[]`、`width`、`height`、`duration`(秒)、`quality{id,label}`、`audio{url,backupUrls[]}`、`merge`(是否分离音轨) |
| `videos` | array | X 专用：全部视频/动画，按推文中的顺序排列，每项结构同 `video`；单视频仍有 `video === videos[0]`，多 GIF 时逐项带 `gif: true` |
| `images` | array | `{index, kind: 'image' \| 'live', url, liveVideo}`；B站视频为空数组、B站 opus 为动态图片；小红书视频笔记的 `images` 是封面 |
| `pages` | array | 仅 B站视频：`{page, cid, title, duration}` |
| `page` | number | 当前选中的分P |
| `comments` | array 或 null | 未传 `--comments` / `--comment-index` 时为 null |
| `comments[]` | `{index, cid, author, text, likes, ip?, images[]}` | 抖音 `ip` 可能为 null；`images` 里含表情包 |
| `music` | string 或 null | 仅抖音：背景音乐直链 |
| `error` | null | 保留字段 |

## fetch --json

```jsonc
{
  "ok": true,
  "dir": "/abs/out/douyin_7614...",
  "probe": { /* 同 probe --json */ },
  "files": [
    { "kind": "video", "index": 0, "path": "/abs/.../video.mp4", "bytes": 30217533, "merged": true },
    { "kind": "image", "index": 0, "path": "/abs/.../image_01.jpg", "bytes": 117318 },
    { "kind": "comment", "comment": 3, "index": 0, "path": "/abs/.../comment_04_01.webp", "bytes": 14298 }
  ],
  "failures": [],              // 单个文件失败不整批中断；非空时 ok=false、退出码 5
  "infoPath": "/abs/out/douyin_7614.../info.json"  // 元数据清单，--no-info 时为 null
}
```

- `kind`: `video | gif | audio | image | live | liveVideo | comment`
- `--dry-run` 时 `path` 为 `null`，`bytes` 为探测到的大小（可能为 null），且不写 `info.json`
- 批量（多链接 / `--batch`）返回 `{ ok, results: [<单条 fetch 结果>], failures: [{input, error, exitCode}] }`
- 文件名固定：单视频仍是 `video.mp4` / `video.m4s` / `video.gif` / `audio.m4a`；多视频/多 GIF 推文按 `index` 命名，如 `gif_01.gif` … `gif_06.gif`（序号是 1-based 的 index+1）；正文图 `image_01.*` / `live_01.*`，评论图 `comment_04_01.*`

## doctor --json

```jsonc
{
  "ok": false,                 // 任一平台缺 cookie / node 过旧 / live 校验失败时为 false（退出码 2）
  "version": "0.4.0",
  "node": "24.19.0",
  "nodeOk": true,
  "config": { "path": "…/cookies.json", "exists": false, "mode": null },
  "proxy": null,
  "kkk": null,                 // 自动探测到本机 kkk 配置时: { "path": "…", "platforms": ["douyin"] }
  "cookies": {
    "douyin": { "present": false, "next": "扫码登录: harvest login douyin，或粘贴导入: harvest cookie set douyin（详见 references/cookies.md）" }
  },
  "nextActions": { "douyin": "…", "bilibili": "…", "xiaohongshu": "…" },
  "warning": "一个平台的 cookie 都没有配置"
}
```

- 已配置时 `cookies[p] = { present: true, length }（不输出 cookie 内容预览）`；`--live` 再加 `live: "ok" | "fail: …"`，失败时附 `next`。`--live` 打的是各平台真实登录态接口（B站 `loginStatus.isLogin` / 抖音 `checkDouyinLoginState` / 小红书 `user/me.guest`），不是公开的 emoji 接口。

## login --json（start / poll / answer）

每个阶段都带 `ok`、`platform`、`phase`、`next: { command?, note }`：

| phase | 含义 | 附加字段 | 退出码 |
| --- | --- | --- | --- |
| `pending` | 等待扫码（start 及首次 poll） | `qr {content, expiresInSec, expiresAt}`、`pngPath`，start 另有 `terminalQr`；二维码过期后 poll 自动重新取码时带 `refreshed: true` + 新的 `qr` / `pngPath` / `terminalQr` | 0 |
| `scanned` | 已扫码，等待手机确认 | `qr`、`pngPath` | 0 |
| `challenge` | 需要二次验证 | `challenge {kind: sms\|captcha, maskedMobile?, imageUrl?, availableWays?, instructions}`；sms 另有 `sms {sent, retryAfterSec?, resendCommand, alreadySent?, resent?}`（首次 poll 已自动发码；发码失败时 `ok:false`、退出码 1） | 0（缺/错 `--code` 或发码失败时 1） |
| `success` | 登录成功并保存 | `saved: true`、`exitCode`、`configPath`、`fields`、`live {ok, …}`、`warnings[]`（扫码登录的字段告警已关闭，通常为空） | 0（live 失败时 2） |
| `expired` / `rejected` / `failed` | 会话结束，需重新 start（未扫码时 poll 已自动换新码，不会走到这里） | `error {kind, code, message}` | 2 |
| `risk` | 平台风控 | `error {…}` | 3 |

- 错误（如没有进行中的会话、不支持的平台、网络失败）走 stderr + 退出码 1/5，不会输出 JSON。
- `login poll` 在二维码还没被扫过（`pending`）且本地 TTL 已过、或服务端先返回 `expired` 时，会**自动清掉旧会话重新申请二维码**，返回 `phase:"pending", refreshed:true` 和新的 `qr/pngPath/terminalQr`（退出码 0）；`scanned` 或 `challenge` 之后会把 `engaged: true` 写入 pending，不再受二维码 TTL 限制。
- 抖音短信验证码输错时 `login answer` 返回 `ok:false, phase:"challenge", error.kind="validation"`、退出码 1，pending 会话保留可直接再次 answer；`login answer <platform> --resend --json` 重发短信并返回 `phase:"challenge"` 且 `sms.resent:true`。阻塞式 `login <platform>` 的验证码提示下输入 `r` 也可重发。
- `cookie set --json` 输出 `{ ok, platform, saved, configPath, fields {hasRequired, missingRequired, missingRecommended, fieldCount}, warnings[], live, exitCode, next }`；`--no-live` 时 `live` 为 null、`saved:true`。默认（联网校验）时：校验通过 → `ok:true, saved:true, exitCode:0`；校验失败 → `ok:false, saved:false, exitCode:2`，且**不写入/不覆盖** cookies.json。`live` 是真实登录态校验结果 `{ok:true}` 或 `{ok:false, kind, message}`。

## 退出码

0 成功 · 1 通用错误 · 2 cookie 缺失/失效 · 3 风控 · 4 不支持/不存在/缺 xsec_token · 5 下载失败
