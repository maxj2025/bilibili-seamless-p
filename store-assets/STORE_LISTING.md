# Microsoft Edge 加载项商店提交文案（可直接复制粘贴）

发布后台入口：<https://partner.microsoft.com/dashboard/microsoftedge/overview>

---

## 基本信息

- **扩展名称**：`B站分P无缝连播`
- **分类（Category）**：`娱乐`（Entertainment）
- **一句话简介（Short description，可选）**：`预加载B站分P与合集选集下一集，消除自动切集黑屏与加载卡顿。`

---

## 详细描述（Description，>= 250 字，已按商店规范备好）

> 直接复制下方全文：

「B站分P无缝连播」是一款专为哔哩哔哩（bilibili.com）多P选集与合集选集视频设计的轻量播放增强扩展，彻底消除上一集播完切入下一集时的黑屏、白闪与转圈卡顿。

核心特性：
1. 分P与合集双识别：同时支持同一个视频内的多分P选集，以及跨 BV 号的 UP 主合集选集，自动识别下一集并在片尾临近结束时提前预热。
2. 同画质 DASH MSE 离屏热备：按你当前观看的画质档位预拉下一集开头约 8–10 秒音视频分段；切换瞬间由热备音画零延迟顶上，同时原生播放器在后台完成加载与倍速追帧对齐后无感接管，完整保留弹幕、清晰度、倍速与播放历史记录。
3. 稳健去黑屏兜底：当热备流不可用、手动点击选集切换或用户自行切换为「稳健去黑屏」模式时，自动使用最后一帧冻结画布遮挡黑屏与加载转圈，待下一集首帧解码完成后再平滑撤去。
4. 全屏安全与第三方布局兼容：全过程页面 DOM 内仅保留原生单个 video 元素，采用浏览器原生顶层弹层贴合画面，不修改播放器内部结构，也不篡改原生清晰度选择，完美兼容网页全屏、系统全屏及常见页面增强扩展。
5. 智能场景让行：自动识别单集循环、画中画、后台标签页或未开启原生自动连播的情况，安全退回原生控制不打扰正常播放。

隐私承诺：本扩展仅在 https://www.bilibili.com/video/* 页面本地运行，不连接任何第三方服务器，不收集、上传或读取用户的账号、Cookie 与浏览记录。

---

## 搜索关键词（Search terms，最多 7 个，每个 <= 30 字符）

1. `B站`
2. `bilibili`
3. `分P`
4. `无缝连播`
5. `选集`
6. `预加载`
7. `去黑屏`

---

## 隐私与权限说明

- **是否收集用户数据**：否（No，勾选不收集任何个人或使用数据）。
- **权限说明（若审核表要求填写）**：
  - `storage`：仅用于本地/账号同步保存用户的插件开关、切换模式（无缝热备/稳健去黑屏）与提前预热秒数设置。
  - `activeTab`：仅在用户主动点击插件图标弹窗时读取当前标签页是否为 B 站视频页，以展示当前分P/合集预载状态。

---

## 商店素材对照

- **扩展图标（必需，300×300）**：`store-assets/logo-300x300.png`
- **小宣传磁贴（可选，440×280）**：`store-assets/promo-small-440x280.png`
- **截图（可选，1280×800 或 640×480）**：如需更吸引安装，可自行在全屏/弹窗状态截 1–2 张 1280×800 图上传；只传 `logo-300x300.png` 也能直接提交审核。

---

## 审核备注（Notes for certification，直接复制）

```text
Testing steps (no account login required):
1. Open any public multi-P Bilibili video, for example:
   https://www.bilibili.com/video/BV16u4m1g7fa/?p=1
2. Ensure Bilibili player's built-in "Auto-play next" toggle is ON.
3. Scrub the progress bar to ~25 seconds before the end of P1 (you can optionally enable "画面左上角显示接力状态条" in the extension popup to observe preload readiness).
4. Let P1 finish naturally and transition into P2. Observe that there is no black screen or loading flicker during the transition, and playback continues smoothly with native controls, danmaku, and quality preserved.
5. Clicking the extension toolbar icon allows toggling between "无缝热备" (Hot-Standby Seamless) and "稳健去黑屏" (Freeze-Frame) modes, or adjusting preload lead time (10s-45s).

Privacy note: All logic executes locally in the browser on https://www.bilibili.com/video/*. No user data or cookies are collected or transmitted to any external server.
```
