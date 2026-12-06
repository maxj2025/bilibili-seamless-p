# B站分P无缝连播（Bilibili Seamless P）

消除哔哩哔哩（`bilibili.com`）**多分P选集**与 **UP主合集选集（`ugc_season`）** 在自动连播或手动切集时的黑屏、白闪与转圈卡顿，同时完整保留原生弹幕、清晰度、倍速与播放历史记录。

![功能展示与扩展面板](store-assets/screenshot-1-seamless.png)

![双模式与接力流程](store-assets/screenshot-2-modes.png)

## 核心特性

- **分P 与合集双识别**：同时支持单个视频内的多P选集与跨 BV 号的 `ugc_season` 合集选集，临近片尾自动提前预热下一集。
- **同画质 DASH MSE 离屏热备**：按当前实际观看画质档位请求下一集音视频流并解析 MP4 `sidx` 索引盒，在后台预缓冲开头约 8–10 秒分段；切换瞬间以 60fps 将离屏热备解码帧绘制到顶层 `popover="manual"` Canvas 遮罩，音画零延迟顶上。
- **倍速追帧对齐与平滑接管**：原生播放器加载就绪后，通过 `0.88x` / `1.12x` 微调追帧对齐时间轴并配合 48ms 音量微交叉淡入淡出，无感交还原生播放器继续后续播放。
- **全屏安全与零 DOM 侵入**：全过程页面 DOM 内仅保留原生单个 `<video>`，不修改 B 站播放器内部节点、不劫持原生网络响应、不触发合成 `resize` 事件，兼容网页全屏、系统全屏及第三方页面增强扩展。
- **稳健去黑屏兜底**：在热备流不可用、手动切集或主动切换为「稳健去黑屏」模式时，自动使用最后一帧冻结画布遮挡黑屏与转圈，待下一集首帧解码完成再平滑撤去。
- **智能场景让行**：自动识别单集循环、画中画、后台标签页或未开启原生自动连播的情况，安全退回原生行为不打扰正常播放。

## 安装使用

### 方式一：下载 Release 压缩包

1. 前往本仓库 [Releases](https://github.com/maxj2025/bilibili-seamless-p/releases) 下载最新的 `bilibili-seamless-p-v1.0.0.zip` 并解压到固定文件夹。
2. 在 Microsoft Edge（或 Chrome）地址栏打开 `edge://extensions/`，开启右上角 **开发人员模式**。
3. 点击 **加载解压缩的扩展**，选择解压后的根目录（包含 `manifest.json`）。
4. 刷新任意 B 站多P或合集视频页面即可生效，点击工具栏图标可切换模式与提前预热时间（`10s–45s`）。

### 方式二：从源码克隆安装

```bash
git clone https://github.com/maxj2025/bilibili-seamless-p.git
```

在 `edge://extensions/` 开启 **开发人员模式** 后，点击 **加载解压缩的扩展** 并选择克隆下来的目录即可。

## 目录结构

```text
bilibili-seamless-p/
├── manifest.json          # Manifest V3 扩展清单
├── src/
│   ├── wbi.js             # MD5 与 B 站 WBI 请求签名
│   ├── helpers.js         # 选集解析、DASH/sidx 解析与接力辅助纯函数
│   ├── page-engine.js     # 页面主世界 DASH MSE 离屏热备与无缝接力引擎
│   ├── content-bridge.js  # ISOLATED 世界设置同步与状态桥接
│   ├── overlay.css        # 顶层接力遮罩与状态胶囊样式
│   ├── popup.html         # 扩展弹出控制面板
│   ├── popup.css          # 浅色面板样式
│   └── popup.js           # 面板状态展示与偏好读写
├── icons/                 # 16 / 48 / 128 扩展图标
├── store-assets/          # Edge 加载项商店图标、宣传图与上架文案
└── tests/                 # 单元测试、压力仿真测试与公开 API 集成测试
```

## 运行测试

需要 Node.js（支持原生 `node:test`）：

```bash
# 运行离线单元测试与 VM 压力测试
node --test tests/core.test.mjs tests/stress.test.mjs

# 可选：联网测试 B 站公开视频接口、WBI 与 DASH sidx 解析
node --test tests/live-api.test.mjs
```

## 隐私与开源协议

- **隐私说明**：本扩展仅在 `https://www.bilibili.com/video/*` 页面本地运行，不连接任何第三方服务器，不收集、读取或上传用户账号、Cookie 与浏览记录。
- **开源协议**：[MIT License](LICENSE)
