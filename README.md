<div align="center">
  <img src="docs/icon.png" width="112" height="112" alt="Nuvio Icon" />
  <h1>Nuvio</h1>
  <p><strong>轻盈、无广告的 Material Design 3 本机与 WebDAV 文件管理器</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white" alt="Android 8.0+" />
    <img src="https://img.shields.io/badge/Material%20Design-3%20Adaptive-0B57D0?logo=materialdesign&logoColor=white" alt="Material Design 3" />
    <img src="https://img.shields.io/badge/React%20%2B%20TypeScript-18%20%2F%20Vite-3178C6?logo=typescript&logoColor=white" alt="React + TypeScript" />
    <img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT License" />
  </p>
</div>

---

**Nuvio** 是一款面向手机、折叠屏、平板与桌面端的现代本机与 WebDAV 文件管理应用（支持坚果云、Alist / OpenList、InfiniCloud、群晖 / 飞牛 / 极空间 NAS 等所有标准 WebDAV 服务）。

同一套 React + TypeScript 前端支持**两种运行形态**：
- **Android APK（约 1.7 MB）**：轻量 WebView 壳 + 原生 Java 桥接，直连你的 WebDAV 服务器，零广告、零云端中转，凭据由 Android Keystore 加密留在设备本地。
- **网页版（Node.js 22）**：内置零数据库 WebDAV 反向代理（解决浏览器 CORS），支持 Range 流式媒体播放与单文件托管部署。

## 核心特性

- **Material Design 3 Adaptive（手机 / 折叠屏 / 平板三档自适应）**
  - `<600px` 底部导航栏 + 底部弹出层；`600–959px` 左侧 Navigation Rail + 右侧 Side Sheet；`≥960px` 左侧常驻 Navigation Drawer（直达效率工具、各存储盘与收藏目录）；`≥840px` 首页双栏概览。
  - 支持浅色 / 深色 / 跟随系统手动切换，完整支持外接键盘快捷键（`Esc` 返回、`Ctrl/Cmd+F` 搜索、方向键切图/翻页、`+`/`-`/`0` 缩放）。
- **本机 ⇄ 多网盘无缝流转**
  - **双窗分栏管理**：平板左右分栏（手机上下分栏），两侧独立浏览本机或任意 WebDAV 网盘，多选后一键跨栏复制/移动。
  - **跨网盘流式直传**：多 WebDAV 网盘间通过 OkHttp 流式转发，无需先下载占满手机空间。
  - **全局后台传输中心与冲突策略**：统管本机⇄云端、跨盘直传、增量同步、分享上传与 ZIP 任务，切换页面不中断，支持取消/重试及「覆盖 / 跳过同名 / 自动重命名」。
  - **文件夹增量同步**：自定义本机 ⇄ 云端目录规则（本机→云端 / 云端→本机 / 双向），按路径、大小与时间戳智能跳过相同文件。
  - **Android 系统分享接收**：从微信、相册或任意 App「分享到 Nuvio」即可直接选目录上传。
  - **常用目录收藏**：一键收藏高频本机或云端目录，在首页与侧栏快捷直达。
- **全能内置预览与轻量编辑**
  - **原生分页 PDF 阅读**：基于 Android `PdfRenderer` 高清分页渲染，支持双指缩放与键盘翻页。
  - **ZIP 压缩包管理**：云端与本机 `.zip` 免解压预览目录；本机支持单/多选打包为 ZIP 与一键安全解压（含 Zip Slip 路径防护）。
  - **文本 / 代码编辑与 Markdown 阅读**：本机与云端文本可直接修改保存，`.md` 支持阅读 / 源码切换。
  - **媒体增强**：相册式左右滑屏切图与相邻预加载、视频 `0.75x–2x` 倍速与断点续播、音频自动连播。
- **安全与隐私**
  - APK 端连接密码通过 `AndroidKeyStore` AES-GCM 硬件级加密存储；Manifest 关闭 `allowBackup`。
  - 支持 **PBKDF2 + AES-GCM 加密备份导出 / 导入**，方便在手机、平板与网页端之间安全迁移连接。
  - 网页版默认拦截云元数据 SSRF 地址，跨源 30x 重定向自动剥离 `Authorization`，公网部署可开启 `BLOCK_PRIVATE_NETWORKS=1`。

## 项目结构

```text
.
├── webapp/                         # 共用前端 + Node.js 22 网页版服务
│   ├── src/
│   │   ├── App.tsx                 # 根状态、自适应导航、Share-In 与浮层调度
│   │   ├── api.ts                  # 双后端适配（检测 window.DavNative 自动分流）
│   │   ├── native.ts               # Android 原生异步 Promise 桥接客户端
│   │   ├── dav.ts                  # 客户端 WebDAV 协议与 XML 解析
│   │   ├── transfer.ts             # 递归传输引擎（本机⇄云端、跨盘直传、冲突策略）
│   │   ├── transferCenter.tsx      # 全局后台传输队列与悬浮状态胶囊
│   │   ├── sync.ts                 # 文件夹增量同步引擎
│   │   ├── scanner.ts              # 全盘 BFS 扫描与断点续扫
│   │   ├── idb.ts                  # IndexedDB 全量索引缓存
│   │   ├── screens/                # Home / Browser / LocalBrowser / DualPane / SyncSheet / Preview ...
│   │   └── styles.css              # Material Design 3 Adaptive 主题与布局样式
│   ├── server.mjs                  # Node 22 静态托管 + /api/dav/* 反向代理
│   └── tests/                      # 代理边界与独立构建自动化测试
├── android/                        # Android APK 壳工程（Gradle 8.8 / JDK 17 / SDK 34）
│   ├── app/src/main/java/cn/qwenwork/webdav/
│   │   ├── MainActivity.java       # WebView 宿主、系统栏适配、返回栈与分享接收
│   │   └── DavBridge.java          # OkHttp 直连、流式上传/转发、本地存储、PDF/ZIP、MediaProxy
│   └── signing.properties.example  # 本地签名配置模板
├── tools/dav-test-server.mjs       # 内存版 WebDAV 本地测试服务
├── .github/workflows/              # CI 自动化测试 & Tag 自动发布 Release APK
└── build-apk.sh                    # 一键构建 APK 脚本
```

## 快速开始

### 1. 运行网页版（Node.js 22+）

```bash
cd webapp
npm ci
npm run dev -- --port 3000      # 开发预览

# 生产构建与启动
npm run build
HOST=0.0.0.0 PORT=3000 npm start

# 运行类型检查与自动化测试
npm run typecheck
npm test
```

> 本地调试可启动内置测试盘：`node tools/dav-test-server.mjs`，然后在应用中连接 `http://127.0.0.1:8090/dav/`（账号 `demo`，密码 `demo123`）。

### 2. 构建 Android APK

依赖：**JDK 17+**、**Android SDK**（`platform-34`、`build-tools 34.0.0`）、**Gradle 8.7+**、**Node.js 22+**。

```bash
export ANDROID_HOME=/path/to/android-sdk   # 或创建 android/local.properties 写入 sdk.dir=...
./build-apk.sh
# 产物：android/app/build/outputs/apk/release/app-release.apk
```

未配置正式签名时，Gradle 会自动回退到 debug 签名以便本地开发与 PR 验证。

## 正式签名与 GitHub Actions 自动发版

### 本地正式签名
复制 [android/signing.properties.example](android/signing.properties.example) 为 `android/signing.properties`（已被 `.gitignore` 忽略），填入你的 Keystore 路径与密码后运行 `./build-apk.sh` 即可。

### GitHub Actions 自动发布 Release APK
在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加以下 4 个 Secrets：

| Secret 名称 | 说明 |
| --- | --- |
| `NUVIO_KEYSTORE_BASE64` | `base64 -w 0 your-release.keystore` 的输出内容 |
| `NUVIO_STORE_PASSWORD` | Keystore 密码 |
| `NUVIO_KEY_ALIAS` | Key 别名 |
| `NUVIO_KEY_PASSWORD` | Key 密码 |

配置完成后，只需推送版本标签即可自动完成测试、签名打包并创建带 `SHA256SUMS.txt` 的 GitHub Release：

```bash
git tag v1.0.0
git push origin v1.0.0
```

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
