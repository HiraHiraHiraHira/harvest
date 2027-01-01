# harvest

一个可移植的 Agent Skill + CLI：把抖音、B站、小红书、X 链接里的**视频、GIF、图片、评论图**解析并下载下来。

- 任何 agent 可用：SKILL.md 是 Agent Skills 开放标准格式，CLI 只需要 `node >= 18`
- clone 即用：`dist/harvest.mjs` 是打包好的单文件，**不需要 `npm install`**
- 结构化输出：全命令支持 `--json`，带明确的退出码

> 解析和签名基于 [`@ikenxuan/amagi`](https://github.com/ikenxuan/amagi)（GPL-3.0-only）。本仓库同样是 GPL-3.0-only。

## 安装 / 快速开始

```bash
# GitHub
git clone https://github.com/HiraHiraHiraHira/harvest.git
# GitCode 镜像
git clone https://gitcode.com/HiraHiraHiraHira/harvest.git

cd harvest
node dist/harvest.mjs doctor
```

`main` 分支由 GitHub Actions（`.github/workflows/sync-gitcode.yml`）自动单向镜像到 GitCode；要改代码请提交到 GitHub，GitCode 上的手动改动会被覆盖。

如果装了 [`vercel-labs/skills`](https://github.com/vercel-labs/skills) 也可以：

```bash
npx skills add HiraHiraHiraHira/harvest
```

## 配置 cookie（向导式，不用手写文件）

抖音、B站、小红书需要登录 cookie；**X 不需要**，直接给链接就行。装完直接跑扫码向导，三个平台都支持：

```bash
node dist/harvest.mjs login bilibili      # 终端显示二维码，App 扫码确认后自动保存并自检
node dist/harvest.mjs login douyin        # 短信 2FA 会提示输入 6 位验证码
node dist/harvest.mjs login xiaohongshu
```

不方便扫码时用粘贴导入（自动清理前缀/校验字段/建目录/设权限，无需手写 JSON）：

```bash
node dist/harvest.mjs cookie set bilibili --from-file ./ck.txt
# Windows PowerShell:  Get-Content .\ck.txt -Raw | node dist/harvest.mjs cookie set bilibili --stdin
# macOS / Linux:        cat ck.txt | node dist/harvest.mjs cookie set bilibili --stdin
```

默认会打各平台的**真实登录态接口**校验 cookie：通过才写入，失败不写入也不覆盖原有配置（退出码 2）；确认要跳过校验直接保存可加 `--no-live`。

也可以继续用环境变量 `HARVEST_DOUYIN_COOKIE` / `HARVEST_BILIBILI_COOKIE` / `HARVEST_XIAOHONGSHU_COOKIE`，或手动写 `~/.config/harvest/cookies.json`（`{ "douyin": "…", "bilibili": "…", "xiaohongshu": "…" }`，权限 600）。
本机如果装了 kkk 插件，可以临时用 `--kkk-config /path/to/config.json` 借用它的 cookie（`doctor` 会自动探测并提示）。
怎么取 cookie、失效症状与下一步见 [`references/cookies.md`](./references/cookies.md)。

Agent 场景用两阶段 JSON 扫码（`login start` / `login poll` / `login answer`），完整引导 SOP 见 [`SKILL.md`](./SKILL.md) 的「Agent 引导 SOP」。

## 例子

```bash
# 看结构
node dist/harvest.mjs probe "https://www.douyin.com/note/7718094549549763813" --json

# 只下正文的第 1、3 张图
node dist/harvest.mjs fetch "<链接>" --out ./out --images-only --image-index 0,2

# 只要评论区第 5 条评论的第 1 张图
node dist/harvest.mjs fetch "<链接>" --out ./out --comment-index 3 --comment-image-index 0

# B站 1080p
node dist/harvest.mjs fetch "BV16EmUz3EH1" --out ./out --quality 1080p

# 先看会下多少，不落盘
node dist/harvest.mjs fetch "<链接>" --out ./out --dry-run --json

# 批量：多个链接，或从文件逐行读（# 开头为注释）
node dist/harvest.mjs fetch "<链接1>" "<链接2>" --out ./out
node dist/harvest.mjs fetch --batch links.txt --out ./out
```

下载目录里会写一份 `info.json`（标题/作者/数据/文件清单/失败项，`--no-info` 可关）。
单个文件失败不会整批中断：成功的照常落盘，失败的进 JSON 的 `failures` 并以退出码 5 结束。
下载支持断点续传（`.part` + Range）、传输卡住超时重试、图片并发（`--concurrency`，默认 4）和进度（`--progress`）。
代理 `HARVEST_PROXY` 对解析和下载全链路生效，支持 `http://user:pass@host:port` 与 `socks5://host:port`。
X 解析默认 syndication 失败后回退第三方 fxtwitter，不想把链接发给第三方可加 `--no-fx`。

完整参数和 JSON 结构见 [`SKILL.md`](./SKILL.md)、[`references/output-schema.md`](./references/output-schema.md)。

## 开发

```bash
npm install
npm test          # 66 个离线单测（fixtures 回放 + CLI 退出码 + cookie 向导 + 登录状态机 mock）
npm run build     # esbuild → dist/harvest.mjs
npm run check     # 扫描 cookie 样式串 / 本机绝对路径
```

## 许可

GPL-3.0-only，见 [`LICENSE`](./LICENSE) 与 [`NOTICE`](./NOTICE)。

> 仅用于个人学习与备份；请遵守各平台的服务条款与版权规定，不要用下载的内容做二次分发。
