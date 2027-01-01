---
name: harvest
description: Use when 要解析或下载抖音/B站/小红书/X 链接里的视频、图片、GIF、评论图
---

# harvest

从一条链接里「收割」媒体：抖音（视频 / 图文 / 合辑 / 评论）、B站（视频 / 分P / opus 图文动态 / 评论）、小红书（图文 / 视频 / 评论）、X（视频 / GIF / 多图）。

解析和签名由 [`@ikenxuan/amagi`](https://github.com/ikenxuan/amagi) 负责，本仓库只做 CLI、归一化和落盘。**clone 即用，不需要 npm install。**

## 前置：cookie（抖音/B站/小红书必须，X 不要）

抖音、B站、小红书要登录 cookie，读取优先级：

1. 环境变量 `HARVEST_DOUYIN_COOKIE` / `HARVEST_BILIBILI_COOKIE` / `HARVEST_XIAOHONGSHU_COOKIE`
2. `~/.config/harvest/cookies.json`：`{ "douyin": "...", "bilibili": "...", "xiaohongshu": "..." }`
3. 本机装了 kkk 插件时可加 `--kkk-config <path/to/config.json>` 临时借用（`amagi.cookies` 字段，`doctor` 会自动探测并提示）

**不要让用户手写 cookies.json**，用内置向导（自动建目录/合并/设权限/校验）：

```bash
# 扫码登录（三个平台都支持；人在终端直接跑，阻塞式向导）
node dist/harvest.mjs login bilibili

# 粘贴导入（扫码不可用时的兜底；从文件或 stdin 传入整条 Cookie）
node dist/harvest.mjs cookie set bilibili --from-file cookie.txt
Get-Content cookie.txt -Raw | node dist/harvest.mjs cookie set bilibili --stdin
```

先跑 `doctor` 确认：

```bash
node dist/harvest.mjs doctor            # 看哪个平台缺 cookie + 每平台下一步
node dist/harvest.mjs doctor --json     # 结构化：cookies[*].next / nextActions / kkk 探测
node dist/harvest.mjs doctor --live     # 打各平台登录态接口校验 cookie 是否真已登录
```

## Agent 引导 SOP（用户没配 cookie 或 cookie 失效时）

1. 先跑 `doctor --json`。`nextActions[platform]` 和 `cookies[platform].next` 里已带下一步；若 `kkk` 非空（本机有 kkk 配置），可提示用户用 `--kkk-config "<kkk.path>"` 借用。
2. 需要配 cookie 时优先走扫码（cookie 不经聊天窗口，最安全），用两阶段 JSON 命令：
   - `node dist/harvest.mjs login start <platform> --json` → 把 `terminalQr` 或 `pngPath` 给用户看，告诉用户用对应 App 扫码，注意 `qr.expiresInSec`（抖音约 59 秒，B站/小红书约 180 秒）。
   - 用户确认已扫码后运行 `node dist/harvest.mjs login poll <platform> --json`。按 `phase` 分支：
     - `pending` / `scanned`：展示状态，让用户扫码/在手机上确认后再 poll（别空转，等用户回复）；若 poll 返回 `refreshed: true`，说明二维码过期并已自动换新，把新的 `terminalQr` / `pngPath` 给用户重扫，并重新计时 `qr.expiresInSec`；
     - `challenge`：`challenge.kind=sms` 时本次 poll **已自动调用 sendCode 把 6 位验证码发到手机**（看 `sms.sent`），让用户把验证码发回来，再运行 `harvest login answer <platform> --code <验证码> --json`；输错会保留会话并返回 `phase: challenge` + `error.kind=validation`，可直接再次 answer；没收到可运行 `harvest login answer <platform> --resend --json` 重发。`kind=captcha` 时把 `challenge.imageUrl` 给用户完成验证后运行 `harvest login answer <platform> --json`；
     - `success`：已自动写入 cookies.json 并做了**真实登录态** `live` 自检，看 `ok` / `live`；`live` 失败时退出码 2（cookie 已保存，可提示用户重新登录或改用粘贴导入）；扫码登录不再提示“缺少推荐字段”（该警告只在 `cookie set` 出现）；
     - `expired` / `failed` / `risk`：重新 `login start`；进入 `scanned` / `challenge` 后已不再按二维码 TTL 判过期（直到平台终态），持续 `risk` 就停止重试，让用户先人工过验证或改用粘贴导入。
   - 用户不方便扫码时，让用户**在本机终端自己执行**粘贴导入，**不要把 cookie 明文发到对话里**：
     `harvest cookie set <platform> --stdin`（管道/文件传入，详见 `references/cookies.md`）。`cookie set` 默认先做真实登录态校验，**校验不通过不会写入/不会覆盖原有 cookie**，退出码 2；确认要原样强制保存才加 `--no-live`。
3. 保存成功后让用户确认，再用原链接重试一次 `probe` / `fetch`。退出码 2/3 的报错文本里也自带下一步，直接转述即可；不要循环重试触发风控。**交付下载文件时用附件/文件卡片（如 DSH 的 present），不要只贴本机绝对路径 Markdown**（Web GUI 通常无法解析）。

## 用法

```bash
# 只看结构（推荐先 probe，再决定下什么）
node dist/harvest.mjs probe "<链接或分享文本>" --json
node dist/harvest.mjs probe "<链接>" --json --comments 20        # 带上评论
node dist/harvest.mjs probe "<链接>" --json --comments 20 --replies 3

# 下载（--out 必填）
node dist/harvest.mjs fetch "<链接>" --out ./out --json
node dist/harvest.mjs fetch "<链接>" --out ./out --images-only --image-index 0,2  # 只要第 1、3 张正文图
node dist/harvest.mjs fetch "<链接>" --out ./out --video-only
node dist/harvest.mjs fetch "<链接>" --out ./out --comment-index 3 --comment-image-index 0   # 评论区第 5 条评论的第 1 张图
node dist/harvest.mjs fetch "<链接>" --out ./out --comment-images  # 全部评论图
node dist/harvest.mjs fetch "<链接>" --out ./out --dry-run --json  # 只探测大小
```

也可以直接跑源码（有 node_modules 时）：`node src/cli.mjs ...`。产物默认落 `<out>/<platform>_<id>/`，文件名 `image_01.jpg` / `video.mp4` / `comment_04_01.webp`。

**序号规则**：`index` 全部以 `probe --json` 的输出为准。抖音评论按点赞降序且作者评论置顶（与 kkk 插件一致）；图片序号即 `images[].index`。

## probe --json 输出

```jsonc
{
  "ok": true,
  "platform": "douyin",          // douyin | bilibili | xiaohongshu
  "type": "video",               // video | gallery | slides | article | opus
  "id": "7614...",
  "title": "...",
  "author": { "name": "...", "id": "..." },
  "stats": { "like": 0, "comment": 0, "share": 0, "collect": 0 },
  "video": { "url": "...", "backupUrls": [], "width": 0, "height": 0, "duration": 0,
             "quality": { "id": 64, "label": "720p" }, "audio": { "url": "...", "backupUrls": [] }, "merge": true },
  "images": [ { "index": 0, "kind": "image|live", "url": "...", "liveVideo": null } ],
  "pages": [ { "page": 1, "cid": 0, "title": "", "duration": 0 } ],   // 仅 B站
  "page": 1,
  "comments": [ { "index": 0, "cid": "", "author": "", "text": "", "likes": 0, "images": ["..."] } ],
  "music": "https://...",        // 仅抖音，可空
  "error": null
}
```

`fetch --json` 返回 `{ ok, dir, probe, files: [{ kind, index, path, bytes }], failures, infoPath }`，`kind` 为 `video | gif | audio | image | live | liveVideo | comment`。`--dry-run` 时 `path` 为 `null`。单个文件失败不整批中断：成功的在 `files`，失败的在 `failures`，此时 `ok:false` 且退出码 5。下载目录默认写 `info.json` 元数据清单（`--no-info` 关）。批量：`fetch <链接1> <链接2> ...` 或 `fetch --batch <文件>`，返回 `{ ok, results: [...], failures: [...] }`。

## 退出码

| code | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 通用错误 / 参数错误 |
| 2 | cookie 缺失或失效 |
| 3 | 触发风控（需人工过验证，更新 cookie 后重试） |
| 4 | 链接不支持 / 作品不存在 / 缺 xsec_token |
| 5 | 下载失败 |

## 平台注意点

- **小红书**：链接必须带 `xsec_token`（`?xsec_token=...`），光有 `/explore/<id>` 拿不到详情；缺了会 exit 4 并提示
- **B站**：默认取 720p（`--quality 1080p|1080p+|4k` 可调）。DASH 音视频分离，有 `ffmpeg` 会自动合成 `video.mp4`，没有则分别落 `video.m4s` + `audio.m4a` 并标 `merge:false`。CDN 主链常被 WAF 拦（567/403），CLI 自动带 `Range` 并回退 `backupUrl`。`/opus/<id>` 图文动态走 `fetchDynamicDetail` 取封面/摘要图；专栏型（`DYNAMIC_TYPE_ARTICLE`）还会查 `fetchArticleContent` 补上正文 `opus.content.paragraphs[].pic.pics` 里的内嵌图（`type: "opus"`；纯文字 opus 暂不支持）
- **抖音**：图文里的 live 图，`--live-photo` 才会额外下动态视频；评论图/表情包在 `comments[].images` 里
- **X**：不需要 cookie；先走官方 syndication 接口，失败自动回退 fxtwitter（会把公开链接发给第三方；`--no-fx` 或环境变量 `HARVEST_NO_FX` 可禁用兜底）。`x.com` / `twitter.com` / `t.co` 短链都认。一条推文可含多个 GIF/视频：`probe` 的 `videos[]` 按顺序列出全部（`video` 只是第一个）；默认全部下载，GIF 用 ffmpeg 转真 gif（多 GIF 输出 `gif_01.gif` 等，单 GIF 仍是 `video.gif`），没有 ffmpeg 就保留 mp4，`--no-gif` 可关掉；视频走最高码率 mp4

更多见 `references/platforms.md`、`references/cookies.md`、`references/output-schema.md`。
