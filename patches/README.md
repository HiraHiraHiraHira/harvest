# patches

这里是对 `@ikenxuan/amagi@7.0.0-beta.12` 的本地补丁（`patch-package` 生成，`postinstall` 自动应用）。

## 修复内容

- 上游 issue：<https://github.com/ikenxuan/amagi/issues/208>
- 现象：`client.<platform>.login.resume(blob)` 恢复出来的会话 `started` 仍为 `false`，第一次 `next()` 会再次调用 `strategy.start()` 去申请一张新二维码（新 token），而不是按 `serialize()` 的 blob 轮询原 `qrcode_key`。跨进程的两阶段扫码流程因此永远停在 `pending`。
- 改法：给 `createLoginSession` 的选项加 `started`（`let started = options.started === true`），并在 `makeLogin(...).resume` 里传 `started: true`。同步修改 ESM / CJS 两个 bundle。
- 上游 main 截至 2026-12-16 的 `e28c8b48` 仍存在该问题。

## 测试与守护

- `tests/login-flow.test.mjs`：覆盖 `start → poll` 使用同一个 `qrcode_key`、过期自动重新取码、`scanned` 后不再按二维码 TTL 过期。
- `scripts/build.mjs`：构建前检查补丁已应用，避免用未打补丁的 amagi 打 `dist/harvest.mjs`。
- `package.json` 的 `postinstall`：`patch-package`。

## 何时可以删除这个补丁

等上游 issue 修复并发布新版本后：

1. 升级 `@ikenxuan/amagi`（`package.json` 的精确版本、`package-lock.json`）；
2. 删除 `patches/`、`postinstall` 与 devDependency `patch-package`，去掉 `scripts/build.mjs` 里的补丁检查（或改成正向回归测试）；
3. `npm install` 后重跑 `npm test`（特别是 `tests/login-flow.test.mjs` 的 `start → poll` 用例）并做一次真实扫码/`login poll` 冒烟；
4. 重新 `npm run build` 提交 `dist/harvest.mjs`。
