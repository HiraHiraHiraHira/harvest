# 平台差异与已知坑

## 抖音（douyin）

- 解析走 `aweme/detail`（`parseWork` 自动识别形态）：`aweme_type` 0/4/55/61 视频，68 图文/合辑，163 文章
- 图文图片：`images[].url_list` 只有两条时 `[0]` 是 webp、`[1]` 是 jpeg，CLI 取 `url_list[2] ?? url_list[1]`
- live 图：`clip_type` 为 4/5，静态封面在 `images[].url_list[0]`，动态视频在 `images[].video.play_addr_h264.url_list[0]`
- 评论：`comment/list`，按点赞降序、`label_type === 1` 的作者评论置顶——**和 kkk 插件一致**；`image_list[].origin_url.url_list[0]` + `sticker.animate_url` 都算图
- 评论里的图看的是单条评论的**全部** `image_list`，`--comment-image-index` 取其中第 j 张
- 直链会自动带 `Referer: https://www.douyin.com/`
- 风控时 `error.kind` 为 `risk` / `captcha` → 退出码 3

## B站（bilibili）

- `fetchVideoInfo` → `data.pages[]`（分P，`cid`）；`fetchVideoStreamUrl({aid, cid})` 取流
- 只有 `dash`，没有 `durl`：**音视频分离**，视频 `dash.video[]`、音频 `dash.audio[]`，选了同一 codecid 下清晰度最高的一路（id 16/32/64/80/112 对应 360p…1080p+），`codecid` 优先 7(avc) > 12(hevc) > 13(av1)
- 默认 `--quality 720p`，可选 `360p 480p 720p 1080p 1080p+ 1080p60 4k`
- 合并：有 `ffmpeg` 就 `-c copy` 合成 `video.mp4` 并删中间文件；没有就保留 `video.m4s` + `audio.m4a`，JSON 里 `merge:false`
- **CDN 坑**：`upos-sz-mirrorcosov.bilivideo.com` 被腾讯云 EdgeOne 拦，整段 GET 返回 567/403，只有带 `Range` 的请求才放行（206）。CLI 对 B站媒体下载固定带 `Range: bytes=0-`，并在主链失败时回退 `backupUrl`（`upos-hz-mirrorakam.akamaized.net`）
- 评论：`fetchComments({ oid: aid, type: 1 })`，返回在 `data.data.replies`
- `av123` 会自动用 `convertAvToBv` 转成 BV 再取详情
- **opus 图文动态**（`https://www.bilibili.com/opus/<id>`）：`fetchDynamicDetail({ dynamic_id })` → `data.item.modules.module_dynamic.major.opus`，封面/摘要图取 `opus.pics[]`（`live_url` 非空算 live 图，`--live-photo` 才下动态视频），`type: "opus"`、`video: null`；纯文字 opus 没有可下载内容会退出码 4。**注意**：`item.type === "DYNAMIC_TYPE_ARTICLE"` 的专栏型 opus，detail 里的 `opus.pics` 只有封面，摘要正文里的图片是占位符；必须再用 `item.basic.rid_str` 调 `fetchArticleContent({ id })`，从 `data.opus.content.paragraphs[]`（`para_type: 2` → `pic.pics[]`）取正文内嵌图并按顺序去重追加。opus 评论用 `item.basic.comment_id_str` + `comment_type`（`fetchComments` 的 type，通常是 12）

## 小红书（xiaohongshu）

- 详情接口**必须**带 `xsec_token`（链接 query 里那一段），否则直接退出码 4
- 链接形态：`/explore/<id>`、`/discovery/item/<id>`、短链 `xhslink.com/*`（自动展开）
- 图片：`image_list[].url_default`（webp）；live 图 `live_photo:true`，动态视频在 `image_list[].stream.h264[0].master_url`
- 视频：`note_card.video.media.stream` 是按 EF4/EF5/… 分组的对象，CLI 把所有流打平后取 `size` 最大的一路
- 评论图：`fetchNoteComments` → `data.data.comments[].pictures[].url_default`
- 461 / `kind: risk` → 退出码 3（过验证或换 cookie）

## 通用

- 所有下载都走系统 `fetch`，30s 超时、3 次退避重试；非 2xx/206 直接算失败
- 输出目录 `<out>/<platform>_<id>/`；同名文件会覆盖
- `HARVEST_PROXY` 对解析（amagi/axios）与下载（fetch dispatcher）全链路生效，支持 http/https（含账号密码）与 socks4/5

## X（x / twitter）

- **不需要 cookie**：先用官方 syndication（`cdn.syndication.twimg.com/tweet-result?id=<id>&token=<算出来的>`），失败再回退 fxtwitter（`api.fxtwitter.com/status/<id>`，第三方，只发公开链接；`--no-fx` / `HARVEST_NO_FX` 可禁用）
- URL：`x.com|twitter.com/<user>/status/<id>`、`/i/status/<id>`、带 `/video/1` `/photo/1` 后缀；`t.co` 短链走 `expandShortLink`（注意短链展开用精简 UA：桌面 Chrome UA 会让 t.co 返回 200 过渡页而不是 301）
- 类型：有视频/动画 → `type: video`（`gif: true` 表示 X 的 GIF，实际是无音轨 mp4）；只有图片 → `type: gallery`
- **多 GIF**：syndication 的顶层 `video` 只给第一段，必须读 `mediaDetails[]`（`animated_gif` / `video` / `photo`）；fxtwitter 则读 `media.all[]`。归一化后的 `videos[]` 保留全部动画/视频（`video` 仍指向第一个，兼容旧调用），下载时逐个处理，多 GIF 输出 `gif_01.gif`、`gif_02.gif` …
- 图片：syndication 用 `mediaDetails[].media_url_https`（旧响应回退 `photos[].url`），fxtwitter 用 `media.all[].url`，补 `?name=orig` 取原图
- 视频：从 `video_info.variants[]`（syndication）或 `formats[]`（fxtwitter）里挑分辨率最高的 mp4（按 URL 里的 `宽x高` 排序），其余进 `backupUrls`
- GIF 转换：每个 GIF 下载 mp4 后 ffmpeg `fps=15,scale='min(480,iw)':-2` + palettegen/paletteuse 转成真 gif；单 GIF 输出 `video.gif`，多 GIF 输出 `gif_01.gif` 等；没有 ffmpeg 时保留 mp4 并提示；`--no-gif` 跳过转换
- 拿不到评论（`comments` 恒为 null），也不支持需要登录的敏感/受限推文（401/403 两路都失败 → 退出码 2）
