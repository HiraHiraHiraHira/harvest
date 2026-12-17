---
name: harvest
description: Use when 要解析或下载抖音/B站/小红书链接里的视频、图片、评论图
---

# harvest

从一条链接里「收割」媒体：抖音（视频 / 图文 / 合辑 / 评论）、B站（视频 / 分P / 评论）、小红书（图文 / 视频 / 评论）。

解析和签名由 [`@ikenxuan/amagi`](https://github.com/ikenxuan/amagi) 负责，本仓库只做 CLI、归一化和落盘。**clone 即用，不需要 npm install。**

## 前置：cookie（必须）

三个平台都要登录 cookie，按优先级：

1. 环境变量 `HARVEST_DOUYIN_COOKIE` / `HARVEST_BILIBILI_COOKIE` / `HARVEST_XIAOHONGSHU_COOKIE`
2. `~/.config/harvest/cookies.json`：`{ "douyin": "...", "bilibili": "...", "xiaohongshu": "..." }`
3. 本机装了 kkk 插件时可加 `--kkk-config <path/to/config.json>` 临时借用（`amagi.cookies` 字段）

取 cookie 的步骤见 `references/cookies.md`。先跑 `doctor` 确认：

```bash
node dist/harvest.mjs doctor            # 看哪个平台缺 cookie
node dist/harvest.mjs doctor --live     # 真实请求校验登录态
```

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
  "type": "video",               // video | gallery | slides | article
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

`fetch --json` 返回 `{ ok, dir, probe, files: [{ kind, index, path, bytes }] }`，`kind` 为 `video | audio | image | live | liveVideo | comment`。`--dry-run` 时 `path` 为 `null`。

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
- **B站**：默认取 720p（`--quality 1080p|1080p+|4k` 可调）。DASH 音视频分离，有 `ffmpeg` 会自动合成 `video.mp4`，没有则分别落 `video.m4s` + `audio.m4a` 并标 `merge:false`。CDN 主链常被 WAF 拦（567/403），CLI 自动带 `Range` 并回退 `backupUrl`
- **抖音**：图文里的 live 图，`--live-photo` 才会额外下动态视频；评论图/表情包在 `comments[].images` 里

更多见 `references/platforms.md`、`references/cookies.md`、`references/output-schema.md`。
