# 输出 schema

## probe --json

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `ok` | boolean | 恒为 true（失败走 stderr + 退出码） |
| `platform` | `douyin \| bilibili \| xiaohongshu` | 平台 |
| `type` | `video \| gallery \| slides \| article` | 作品形态 |
| `id` | string | aweme_id / bvid / note_id |
| `title` | string | 标题或描述 |
| `author` | `{name, id}` | 作者 |
| `stats` | `{like, comment, share, collect}` | 互动数据，数字 |
| `video` | object 或 null | `url`、`backupUrls[]`、`width`、`height`、`duration`(秒)、`quality{id,label}`、`audio{url,backupUrls[]}`、`merge`(是否分离音轨) |
| `images` | array | `{index, kind: 'image' \| 'live', url, liveVideo}`；B站为空数组；小红书视频笔记的 `images` 是封面 |
| `pages` | array | 仅 B站：`{page, cid, title, duration}` |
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
  ]
}
```

- `kind`: `video | audio | image | live | liveVideo | comment`
- `--dry-run` 时 `path` 为 `null`，`bytes` 为探测到的大小（可能为 null）
- 文件名固定：`video.mp4` / `video.m4s` / `audio.m4a` / `image_01.*` / `live_01.*` / `comment_04_01.*`（序号是 1-based 的 index+1）

## 退出码

0 成功 · 1 通用错误 · 2 cookie 缺失/失效 · 3 风控 · 4 不支持/不存在/缺 xsec_token · 5 下载失败
