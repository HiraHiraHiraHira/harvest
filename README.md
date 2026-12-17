# harvest

一个可移植的 Agent Skill + CLI：把抖音、B站、小红书链接里的**视频、图片、评论图**解析并下载下来。

- 任何 agent 可用：SKILL.md 是 Agent Skills 开放标准格式，CLI 只需要 `node >= 18`
- clone 即用：`dist/harvest.mjs` 是打包好的单文件，**不需要 `npm install`**
- 结构化输出：全命令支持 `--json`，带明确的退出码

> 解析和签名基于 [`@ikenxuan/amagi`](https://github.com/ikenxuan/amagi)（GPL-3.0-only）。本仓库同样是 GPL-3.0-only。

## 安装 / 快速开始

```bash
# GitHub
git clone https://github.com/HiraHiraHiraHira/harvest.git
# GitCode 镜像
git clone https://gitcode.com/<你的账号>/harvest.git

cd harvest
node dist/harvest.mjs doctor
```

如果装了 [`vercel-labs/skills`](https://github.com/vercel-labs/skills) 也可以：

```bash
npx skills add HiraHiraHiraHira/harvest
```

## 配置 cookie

三个平台都需要登录 cookie：

```bash
mkdir -p ~/.config/harvest
cat > ~/.config/harvest/cookies.json <<'EOF'
{ "douyin": "…", "bilibili": "…", "xiaohongshu": "…" }
EOF
chmod 600 ~/.config/harvest/cookies.json
```

或者用环境变量 `HARVEST_DOUYIN_COOKIE` / `HARVEST_BILIBILI_COOKIE` / `HARVEST_XIAOHONGSHU_COOKIE`。
本机如果装了 kkk 插件，可以临时用 `--kkk-config /path/to/config.json` 借用它的 cookie。
怎么从浏览器取 cookie、失效症状见 [`references/cookies.md`](./references/cookies.md)。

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
```

完整参数和 JSON 结构见 [`SKILL.md`](./SKILL.md)、[`references/output-schema.md`](./references/output-schema.md)。

## 开发

```bash
npm install
npm test          # 18 个离线单测（fixtures 回放 + CLI 退出码）
npm run build     # esbuild → dist/harvest.mjs
npm run check     # 扫描 cookie 样式串 / 本机绝对路径
```

## 许可

GPL-3.0-only，见 [`LICENSE`](./LICENSE) 与 [`NOTICE`](./NOTICE)。

> 仅用于个人学习与备份；请遵守各平台的服务条款与版权规定，不要用下载的内容做二次分发。
