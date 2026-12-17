# cookie 怎么来

三个平台都按「浏览器登录后复制整条 Cookie 请求头」的方式。推荐用小号。

## 通用步骤

1. 桌面浏览器打开并登录对应站点
2. F12 → Network → 刷新页面 → 任选一个 XHR 请求 → Request Headers 里的 `Cookie:`
3. 复制整行（不要带 `Cookie:` 前缀），写进 `~/.config/harvest/cookies.json` 对应字段

```bash
mkdir -p ~/.config/harvest
chmod 700 ~/.config/harvest
cat > ~/.config/harvest/cookies.json <<'EOF'
{ "douyin": "…", "bilibili": "…", "xiaohongshu": "…" }
EOF
chmod 600 ~/.config/harvest/cookies.json
```

文件权限建议 600（`doctor` 会显示当前权限但不强制）。

## 各平台要点

| 平台 | 关键字段 | 备注 |
| --- | --- | --- |
| 抖音 | `ttwid`、`sessionid`、`msToken`、`bd_ticket_guard_*`、`__ac_nonce`、`s_v_web_id` | 整条复制最稳，少字段容易触发风控 |
| B站 | `SESSDATA`、`bili_jct`、`buvid3` | `SESSDATA` 过期就掉登录 |
| 小红书 | `web_session`、`a1`、`webId`、`id_token`、`xsecappid` | 详情接口还要求链接带 `xsec_token`（从 App 分享出来的链接自带） |

## 失效症状

- **退出码 2**：`doctor` 显示平台未配置，或解析时报 `auth`
- **退出码 3**：报 `risk` / `captcha` / `forbidden`，例如小红书返回 461「当前笔记暂时无法浏览」、抖音要求验证——需要到浏览器里过一次验证再重新复制 cookie
- **返回空作品**：cookie 还在但被降权/游客态，换一条视频试，或重新登录刷新

## 借 kkk 插件的 cookie（本机已有）

```bash
node dist/harvest.mjs probe "<链接>" --kkk-config ~/karin/@karinjs/karin-plugin-kkk/config/config.json
```

只读取 `amagi.cookies`，不会修改插件配置。插件扫码续期后两边自动同步。
