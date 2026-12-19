# Nuvio（WebDAV 文件管理）

## Project background

用户(个人)需要一个手机风格的 WebDAV 文件管理应用,用于连接自己的 WebDAV 网盘(坚果云、Alist、InfiniCloud、NAS 等),浏览、上传、下载、整理远端文件。视觉风格仿照用户提供的 ColorOS「文件管理」首页截图:浅灰背景 + 白色大圆角卡片、特粗大标题、彩色底板白色面性图标的分类宫格、存储进度卡片、来源列表、底部毛玻璃胶囊导航。

## Product shape

- 类别:dynamic QW Page(Vite + React + TS 客户端,server.mjs Node 22 服务端)+ 同一前端的 Android APK 壳。前端网络层双后端:`src/api.ts` 检测 `window.DavNative` 桥接——存在走原生直连(APK),否则走服务端代理(网页)。
- 网页后端:服务端 WebDAV 反向代理,解决浏览器 CORS;无数据库。API:`POST /api/dav/list|test|op|ticket|upload`,`GET|HEAD /api/dav/stream/:ticket`(内存 ticket,约 10 分钟 TTL,支持 Range),`GET /healthz`。跨源 30x 重定向自动剥离 `Authorization`;默认拦截云元数据 SSRF 地址,公网部署可通过 `BLOCK_PRIVATE_NETWORKS=1` 禁用内网代理。
- APK 后端:纯本地直连。`src/dav.ts` 为客户端 DAV 协议(优先使用浏览器原生 `DOMParser`,回退至加固的轻量 XML 解析器,带目录尾斜杠支持、href 归一、URL 构造、错误映射),`src/native.ts` 为桥接客户端;网络调用为异步回调协议(requestAsync/uploadUriAsync/uploadChunkAsync/uploadFinishAsync,原生后台线程执行,经 `window.__davResolve(id,json)` 解析 JS Promise),界面线程不被网络阻塞。PROPFIND/MKCOL/MOVE/COPY/DELETE 走 requestAsync(响应带字节上限保护);上传优先走原生 `ACTION_OPEN_DOCUMENT` + `uploadUriAsync` 零拷贝直读 `Uri` 流式上传(支持中途取消与队列进度),兼容回退 3MB 分块上传;下载走 OkHttp 流式写入 Downloads(Android 13+ 按需申请 `POST_NOTIFICATIONS` 展示通知栏进度与点击打开);「外部打开」与「系统分享」下载到应用私有 `open_cache/` 并通过 `FileProvider` 共享(自动清理旧缓存,不污染 Downloads 目录);本地连接凭据由 `SecureStore`(AndroidKeyStore AES-GCM)加密存储并自动迁移旧 localStorage。媒体预览走内置本地代理 `MediaProxy`(127.0.0.1 随机端口,8 线程有界池,跨源重定向剥离 Authorization)。Activity 销毁时自动释放 `MediaProxy` 与线程池;Manifest 已关闭 `allowBackup`。
- 连接管理:多个 WebDAV 连接(名称/地址/用户名/密码)保存在本地(APK 端 AndroidKeyStore 加密,网页端 localStorage);支持 PBKDF2+AES-GCM 加密备份导出/导入(复制文本或 JSON 文件),方便手机、平板与网页端迁移。每个连接可选「允许自签名证书」(Conn.insecure),测试连接与实际请求均透传该开关。
- 首页(浏览 tab):顶部 M3 胶囊搜索栏 + 空间概览卡(含「浏览文件」「空间统计」与刷新按钮)+ 2 列 Google Files 风格分类卡片(图片/视频/音频/文档/安装包/压缩包,可自定义) + 「存储位置」列表;「更多选项」支持手动切换外观主题(自动/浅色/深色,联动原生状态栏与导航栏)。
- 扫描索引:客户端 BFS 逐目录 PROPFIND Depth:1(自适应并发上限 6,带 `visitedDirs` 防循环及 429/503 指数退避重试),无目录上限;每 1.5 秒向 UI 推送中间快照;每 20 秒存档断点至 IDB `scans` 表(先删旧后写新,避免事务竞态)。完整文件明细存 IndexedDB(`idb.ts` v2),首页/最近用 `meta` 即时加载,搜索与分类视图按需加载全量明细并采用分批渐进渲染;上传/删除/移动/重命名(含整个文件夹与非最近 200 条文件)均全量准确增量更新 IDB 与聚合统计;统计面板支持「继续扫描」与「从头重扫」。
- 空间统计:首页「空间统计」按钮或「更多 → 空间统计」面板——总占用大数字、服务器配额进度(如有)、文件/文件夹数、各分类占用明细(数量/大小/占比条,按大小降序)、扫描进度实时刷新、断点续扫/从头重扫按钮。
- 最近与搜索视图:按修改时间倒序展示,均支持行尾 `...` 快捷菜单(预览 / 打开所在文件夹 / 下载 / 系统分享 / 文件详情)。
- 文件浏览器:M3 Small Top App Bar(多选时切为上下文操作栏)、列表/网格视图一键切换、下拉刷新、Filter Chip 面包屑、分批渲染的目录/文件列表与自适应网格、升/降序双向排序(名称/大小/时间)、多选(手机底部操作栏 / 平板悬浮操作条:移动/复制/删除)、右下角 M3 FAB(上传文件/新建文件夹)、多文件上传队列进度卡片(支持取消)、更多菜单;单文件菜单含预览/下载/分享/重命名/移动/复制/文件详情/删除。
- 预览:支持相册式左右滑动、箭头按钮与键盘 `←`/`→` 切换同目录/同分类/同搜索结果相邻文件,并自动预加载相邻图片;图片与 PDF 支持双击/双指缩放与放大后拖拽平移;APK 端内置原生 `PdfRenderer` 分页 PDF 渲染(`/p/<docId>/<pageIndex>`)、ZIP 压缩包目录查看及本地一键解压、内置文本/代码编辑器(`localWriteTextAsync`/WebDAV `PUT`)与安全纯 React Markdown 阅读模式、视频倍速(`0.75x–2x`)与断点续播(100 条 LRU)、音频自动连播。
- 图片视频预览图:开关默认开启;`Thumb` 使用 `IntersectionObserver` 视口懒加载 + 带 8 分钟 TTL/LRU 的 ticket 缓存(404 自动刷新重试一次)+ 视频缩略图最多 2 路并发解码限制(离开视口释放),支持 `fill` 模式铺满网格卡片。
- 效率与平板全能特性:重绘 M3 自适应应用图标(含 Android 13+ 单色主题图标);全局后台传输中心(`TransferProvider`,支持排队/取消/重试与「覆盖/跳过同名/自动重命名」冲突策略);跨网盘 OkHttp 流式直传(`davRelayCopyAsync`);文件夹增量同步(`sync.ts` + `SyncSheet`,支持单向/双向按大小与 2 秒容差时间戳比对);Android 系统分享接收(`ACTION_SEND`/`ACTION_SEND_MULTIPLE` via `singleTask`);常用目录收藏(`PinnedFolder` 首页芯片与平板抽屉快捷入口);双窗分栏管理(`DualPane`,支持本机与任意网盘左右/上下分栏互传);本机 ZIP 打包与解压(`java.util.zip` + Zip Slip 防护)。
- APK 交互与键盘:Android 硬件返回键与 API 33+ `OnBackInvokedCallback`(隔离于静态类 `Api33Back` 保兼容)统一接入前端 LIFO 返回栈;外接键盘支持 `Esc` 返回、`Ctrl/Cmd+F` 搜索、`←`/`→` 切图/翻页、`+`/`-`/`0` 缩放;Manifest 开启 `resizeableActivity="true"` 与 `smallestScreenSize` 以支持平板横竖屏、折叠屏展开与多窗口无缝切换。
- 范围边界:不做应用账号体系/平台 SSO、不做服务端持久化、不做分享外链;自签名证书需用户在连接表单显式开启,默认拒绝。
- 视觉与自适应:Material Design 3(Material You Adaptive)设计系统,支持跟随系统或手动切换浅色(`#F8F9FA` / `#0B57D0`)与深色(`#111318` / `#A8C7FA`)双主题;三档窗口断点:`<600px` 手机底部导航栏 + Modal Bottom Sheet、`600–959px` 竖屏平板/折叠屏 80px 左侧 Navigation Rail + 400px 右侧 Side Sheet + 3 列分类、`≥840px` 首页双栏布局、`≥960px` 横屏平板/桌面端 220px 左侧常驻 Navigation Drawer(附效率工具、切盘与收藏目录);无模糊光斑和重型毛玻璃,保证安卓 WebView 60fps 流畅度与低功耗;尊重 `prefers-reduced-motion`。