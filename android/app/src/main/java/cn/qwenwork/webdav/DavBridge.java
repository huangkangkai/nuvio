package cn.qwenwork.webdav;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSink;

/**
 * JS bridge: all WebDAV traffic goes through native OkHttp (no CORS).
 * Network calls are ASYNC: they run on background threads and resolve JS
 * promises via window.__davResolve, so the WebView UI thread never blocks
 * on network I/O. Credentials are kept encrypted in AndroidKeyStore / memory.
 *
 * Per-connection "insecure" opt-in allows self-signed TLS certificates for
 * hosts the user explicitly marked as trusted.
 */
public class DavBridge {
    private static final int MAX_GET_TEXT_BYTES = 4 * 1024 * 1024;
    private static final int MAX_DAV_XML_BYTES = 16 * 1024 * 1024;
    private static final long OPEN_CACHE_MAX_BYTES = 80L * 1024 * 1024;
    private static final long OPEN_CACHE_TTL_MS = 24L * 60 * 60 * 1000;
    private static final String DL_CHANNEL_ID = "webdav_downloads";

    private final MainActivity activity;
    private volatile WebView webView;
    private final SecureStore secureStore;
    private final OkHttpClient client;
    private final OkHttpClient uploadClient;
    private final OkHttpClient downloadClient;
    private volatile OkHttpClient insecureClient;
    private volatile OkHttpClient insecureUploadClient;
    private volatile OkHttpClient insecureDownloadClient;
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Map<String, String[]> authByHost = new ConcurrentHashMap<>();
    private final Set<String> insecureHosts = ConcurrentHashMap.newKeySet();
    private final Map<String, Uri> pickedUris = new ConcurrentHashMap<>();
    private final Map<String, PdfSession> pdfSessions = new ConcurrentHashMap<>();
    private final AtomicInteger notifSeq = new AtomicInteger(2000);
    private volatile String pendingSharedFilesJson = null;

    private static final class PdfSession {
        final ParcelFileDescriptor pfd;
        final PdfRenderer renderer;
        final int pageCount;

        PdfSession(ParcelFileDescriptor pfd, PdfRenderer renderer) {
            this.pfd = pfd;
            this.renderer = renderer;
            this.pageCount = renderer.getPageCount();
        }

        synchronized void closeQuietly() {
            try { renderer.close(); } catch (Throwable ignored) {}
            try { pfd.close(); } catch (Throwable ignored) {}
        }
    }

    private volatile Call uploadCall;
    private BlockingQueue<byte[]> uploadQueue;
    private Future<Integer> uploadFuture;
    private static final byte[] POISON = new byte[0];
    private final MediaProxy mediaProxy = new MediaProxy();
    private volatile boolean destroyed;

    DavBridge(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        this.secureStore = new SecureStore(activity);
        this.client = new OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(120, TimeUnit.SECONDS)
                .writeTimeout(120, TimeUnit.SECONDS)
                .callTimeout(120, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build();
        // Retries would replay an already-consumed upload stream; large
        // uploads must not hit an overall call timeout.
        this.uploadClient = client.newBuilder()
                .retryOnConnectionFailure(false)
                .callTimeout(0, TimeUnit.MILLISECONDS)
                .build();
        // Large downloads / media streams should not hit a 120s overall callTimeout.
        this.downloadClient = client.newBuilder()
                .callTimeout(0, TimeUnit.MILLISECONDS)
                .build();
        ensureDownloadChannel();
        executor.execute(this::pruneOpenCache);
    }

    void shutdown() {
        destroyed = true;
        webView = null;
        uploadAbort();
        for (PdfSession s : pdfSessions.values()) s.closeQuietly();
        pdfSessions.clear();
        mediaProxy.stop();
        executor.shutdownNow();
        authByHost.clear();
        insecureHosts.clear();
        pickedUris.clear();
    }

    void enqueueSharedFiles(String filesJson) {
        this.pendingSharedFilesJson = filesJson;
    }

    @JavascriptInterface
    public String consumeSharedFiles() {
        String s = this.pendingSharedFilesJson;
        this.pendingSharedFilesJson = null;
        return s == null ? "[]" : s;
    }

    String registerPickedUri(Uri uri) {
        String id = UUID.randomUUID().toString();
        pickedUris.put(id, uri);
        return id;
    }

    void resolveExternal(int id, String json) {
        resolve(id, json);
    }

    String[] authFor(String host) {
        return authByHost.get(host);
    }

    boolean isInsecureHost(String host) {
        return host != null && insecureHosts.contains(host);
    }

    private void ensureDownloadChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                NotificationManager nm = (NotificationManager) activity.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    NotificationChannel ch = new NotificationChannel(
                            DL_CHANNEL_ID,
                            "文件下载",
                            NotificationManager.IMPORTANCE_LOW
                    );
                    ch.setDescription("Nuvio 文件下载进度与完成通知");
                    nm.createNotificationChannel(ch);
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private OkHttpClient buildInsecureClient() {
        try {
            X509TrustManager tm = new X509TrustManager() {
                @Override
                public void checkClientTrusted(X509Certificate[] chain, String authType) {
                }

                @Override
                public void checkServerTrusted(X509Certificate[] chain, String authType) {
                }

                @Override
                public X509Certificate[] getAcceptedIssuers() {
                    return new X509Certificate[0];
                }
            };
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, new TrustManager[]{tm}, new SecureRandom());
            return client.newBuilder()
                    .sslSocketFactory(ctx.getSocketFactory(), tm)
                    .hostnameVerifier((hostname, session) -> true)
                    .build();
        } catch (Exception e) {
            return client;
        }
    }

    private OkHttpClient clientFor(boolean insecure) {
        if (!insecure) return client;
        OkHttpClient c = insecureClient;
        if (c == null) {
            synchronized (this) {
                c = insecureClient;
                if (c == null) {
                    c = buildInsecureClient();
                    insecureClient = c;
                }
            }
        }
        return c;
    }

    private OkHttpClient uploadClientFor(boolean insecure) {
        if (!insecure) return uploadClient;
        OkHttpClient c = insecureUploadClient;
        if (c == null) {
            synchronized (this) {
                c = insecureUploadClient;
                if (c == null) {
                    c = clientFor(true).newBuilder()
                            .retryOnConnectionFailure(false)
                            .callTimeout(0, TimeUnit.MILLISECONDS)
                            .build();
                    insecureUploadClient = c;
                }
            }
        }
        return c;
    }

    private OkHttpClient downloadClientFor(boolean insecure) {
        if (!insecure) return downloadClient;
        OkHttpClient c = insecureDownloadClient;
        if (c == null) {
            synchronized (this) {
                c = insecureDownloadClient;
                if (c == null) {
                    c = clientFor(true).newBuilder()
                            .callTimeout(0, TimeUnit.MILLISECONDS)
                            .build();
                    insecureDownloadClient = c;
                }
            }
        }
        return c;
    }

    /**
     * Follow up to 5 HTTP redirects manually, stripping Authorization whenever
     * the target origin changes so credentials never leak to CDN redirect hosts
     * (and third-party direct links like Alist 302 do not reject foreign Basic auth).
     */
    private static Response executeSafeRedirects(OkHttpClient httpClient, Request initial) throws IOException {
        HttpUrl initialUrl = initial.url();
        Request current = initial;
        for (int hop = 0; hop < 5; hop++) {
            Response res = httpClient.newCall(current).execute();
            int code = res.code();
            String loc = res.header("Location");
            if (code >= 300 && code < 400 && loc != null) {
                HttpUrl nextUrl = current.url().resolve(loc);
                if (nextUrl != null && ("http".equals(nextUrl.scheme()) || "https".equals(nextUrl.scheme()))) {
                    res.close();
                    Request.Builder nb = current.newBuilder().url(nextUrl);
                    if (code == 303) {
                        nb.method("GET", null);
                    }
                    boolean sameOrigin = nextUrl.scheme().equals(initialUrl.scheme())
                            && nextUrl.host().equalsIgnoreCase(initialUrl.host())
                            && nextUrl.port() == initialUrl.port();
                    if (!sameOrigin) {
                        nb.removeHeader("Authorization");
                    }
                    current = nb.build();
                    continue;
                }
            }
            return res;
        }
        return httpClient.newCall(current).execute();
    }

    private static String readBodyCapped(ResponseBody body, int maxBytes) throws IOException {
        if (body == null) return "";
        try (InputStream in = body.byteStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16 * 1024];
            int total = 0;
            int n;
            boolean truncated = false;
            while ((n = in.read(buf)) != -1) {
                int remain = maxBytes - total;
                if (remain <= 0) {
                    truncated = true;
                    break;
                }
                int write = Math.min(n, remain);
                out.write(buf, 0, write);
                total += write;
                if (write < n) {
                    truncated = true;
                    break;
                }
            }
            String text = out.toString(StandardCharsets.UTF_8.name());
            return truncated ? text + "\n\n[文件内容超过预览上限,已截断,请下载查看完整内容]" : text;
        }
    }

    /** Resolve the pending JS promise for `id` on the UI thread. */
    private void resolve(int id, String json) {
        if (destroyed) return;
        final String js = "window.__davResolve && window.__davResolve(" + id + "," + JSONObject.quote(json) + ")";
        activity.runOnUiThread(() -> {
            WebView wv = webView;
            if (!destroyed && wv != null) wv.evaluateJavascript(js, null);
        });
    }

    private void toast(String msg) {
        if (destroyed) return;
        activity.runOnUiThread(() -> Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show());
    }

    private static String okJson() {
        return "{\"ok\":true}";
    }

    private static String errJson(String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("status", 0);
            o.put("bodyText", "");
            o.put("error", message);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"status\":0,\"bodyText\":\"\",\"error\":\"unknown\"}";
        }
    }

    private static void applyHeaders(Request.Builder rb, JSONObject headers) throws Exception {
        Iterator<String> it = headers.keys();
        while (it.hasNext()) {
            String k = it.next();
            rb.header(k, headers.getString(k));
        }
    }

    private String doRequest(String method, String url, String headersJson, String body, boolean insecure) {
        try {
            JSONObject headers = new JSONObject(headersJson == null ? "{}" : headersJson);
            Request.Builder rb = new Request.Builder().url(url);
            applyHeaders(rb, headers);
            RequestBody reqBody = null;
            if (body != null) {
                String ct = headers.optString("Content-Type", "application/xml; charset=utf-8");
                reqBody = RequestBody.create(body, MediaType.parse(ct));
            }
            String upper = method.toUpperCase(Locale.ROOT);
            rb.method(upper, reqBody);
            int maxBytes = "GET".equals(upper) ? MAX_GET_TEXT_BYTES : MAX_DAV_XML_BYTES;
            try (Response res = executeSafeRedirects(clientFor(insecure), rb.build())) {
                String text = readBodyCapped(res.body(), maxBytes);
                JSONObject o = new JSONObject();
                o.put("status", res.code());
                o.put("bodyText", text);
                return o.toString();
            }
        } catch (IOException e) {
            return errJson("无法连接服务器,请检查地址与网络(自签名证书请开启对应开关)");
        } catch (Exception e) {
            return errJson("请求失败:" + e.getMessage());
        }
    }

    @JavascriptInterface
    public void requestAsync(int id, String method, String url, String headersJson, String body, boolean insecure) {
        if (destroyed) return;
        executor.execute(() -> resolve(id, doRequest(method, url, headersJson, body, insecure)));
    }

    @JavascriptInterface
    public String uploadStart(String url, String headersJson, double totalSize, boolean insecure) {
        try {
            uploadAbort();
            final JSONObject headers = new JSONObject(headersJson == null ? "{}" : headersJson);
            Request.Builder rb = new Request.Builder().url(url);
            applyHeaders(rb, headers);
            final long length = (long) totalSize;
            uploadQueue = new LinkedBlockingQueue<>(4);
            final BlockingQueue<byte[]> queue = uploadQueue;
            RequestBody streamBody = new RequestBody() {
                @Override
                public MediaType contentType() {
                    return MediaType.parse(headers.optString("Content-Type", "application/octet-stream"));
                }

                @Override
                public long contentLength() {
                    return length;
                }

                @Override
                public void writeTo(BufferedSink sink) throws IOException {
                    try {
                        while (true) {
                            byte[] chunk = queue.take();
                            if (chunk == POISON) break;
                            sink.write(chunk);
                        }
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new InterruptedIOException("upload interrupted");
                    }
                }
            };
            rb.method("PUT", streamBody);
            uploadCall = uploadClientFor(insecure).newCall(rb.build());
            final Call call = uploadCall;
            uploadFuture = executor.submit(() -> {
                try (Response res = call.execute()) {
                    return res.code();
                }
            });
            return okJson();
        } catch (Exception e) {
            return errJson("上传初始化失败:" + e.getMessage());
        }
    }

    @JavascriptInterface
    public void uploadChunkAsync(int id, String base64) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                BlockingQueue<byte[]> q = uploadQueue;
                if (q == null) {
                    resolve(id, errJson("没有进行中的上传"));
                    return;
                }
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                q.put(data);
                resolve(id, okJson());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                resolve(id, errJson("上传中断"));
            } catch (Exception e) {
                resolve(id, errJson("上传数据无效"));
            }
        });
    }

    @JavascriptInterface
    public void uploadFinishAsync(int id) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                Future<Integer> fut = uploadFuture;
                BlockingQueue<byte[]> q = uploadQueue;
                if (fut == null || q == null) {
                    resolve(id, errJson("没有进行中的上传"));
                    return;
                }
                q.put(POISON);
                int status = fut.get(600, TimeUnit.SECONDS);
                cleanupUpload();
                resolve(id, "{\"status\":" + status + "}");
            } catch (ExecutionException e) {
                cleanupUpload();
                resolve(id, errJson("无法连接服务器,请检查地址与网络"));
            } catch (Exception e) {
                cleanupUpload();
                resolve(id, errJson("上传失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void uploadAbort() {
        try {
            if (uploadCall != null) uploadCall.cancel();
            if (uploadQueue != null) {
                uploadQueue.clear();
                uploadQueue.offer(POISON);
            }
            if (uploadFuture != null) uploadFuture.cancel(true);
        } catch (Exception ignored) {
        }
        cleanupUpload();
    }

    private void cleanupUpload() {
        uploadCall = null;
        uploadQueue = null;
        uploadFuture = null;
    }

    private static String inferMime(String filename, String serverHeader) {
        String ct = serverHeader != null ? serverHeader.split(";")[0].trim() : "";
        if (!ct.isEmpty() && !"application/octet-stream".equalsIgnoreCase(ct)) {
            return ct;
        }
        int dot = filename.lastIndexOf('.');
        if (dot > 0 && dot < filename.length() - 1) {
            String ext = filename.substring(dot + 1).toLowerCase(Locale.ROOT);
            String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (guessed != null && !guessed.isEmpty()) return guessed;
        }
        return "application/octet-stream";
    }

    private void postDownloadNotification(int id, String title, String text, int pct, boolean ongoing, PendingIntent intent) {
        try {
            NotificationManager nm = (NotificationManager) activity.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(activity, DL_CHANNEL_ID)
                    : new Notification.Builder(activity);
            b.setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setOngoing(ongoing)
                    .setAutoCancel(!ongoing);
            if (ongoing) {
                b.setProgress(100, Math.max(0, Math.min(100, pct)), pct < 0);
            } else {
                b.setSmallIcon(android.R.drawable.stat_sys_download_done);
            }
            if (intent != null) b.setContentIntent(intent);
            nm.notify(id, b.build());
        } catch (SecurityException ignored) {
            // POST_NOTIFICATIONS not granted on Android 13+; fallback to Toast.
        } catch (Exception ignored) {
        }
    }

    private void emitUploadProgress(int id, int pct) {
        if (destroyed) return;
        final String js = "window.__davUploadProgress && window.__davUploadProgress(" + id + "," + pct + ")";
        activity.runOnUiThread(() -> {
            WebView wv = webView;
            if (!destroyed && wv != null) wv.evaluateJavascript(js, null);
        });
    }

    private long queryUriSize(Uri uri) {
        try (Cursor c = activity.getContentResolver().query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !c.isNull(idx)) {
                    long sz = c.getLong(idx);
                    if (sz >= 0) return sz;
                }
            }
        } catch (Throwable ignored) {
        }
        return -1L;
    }

    @JavascriptInterface
    public void pickFilesAsync(int id) {
        if (destroyed) return;
        activity.startNativeFilePicker(id);
    }

    @JavascriptInterface
    public void releasePickedUri(String uriId) {
        if (uriId != null) pickedUris.remove(uriId);
    }

    @JavascriptInterface
    public void uploadUriAsync(int id, String uriId, String url, String headersJson, boolean insecure) {
        if (destroyed) return;
        executor.execute(() -> {
            Uri uri = pickedUris.remove(uriId);
            if (uri == null) {
                resolve(id, errJson("未找到待上传的文件引用"));
                return;
            }
            try {
                final JSONObject headers = new JSONObject(headersJson == null ? "{}" : headersJson);
                final long totalSize = queryUriSize(uri);
                final String ctStr = headers.optString("Content-Type", "application/octet-stream");
                Request.Builder rb = new Request.Builder().url(url);
                applyHeaders(rb, headers);
                RequestBody streamBody = new RequestBody() {
                    @Override
                    public MediaType contentType() {
                        return MediaType.parse(ctStr);
                    }

                    @Override
                    public long contentLength() {
                        return totalSize;
                    }

                    @Override
                    public void writeTo(BufferedSink sink) throws IOException {
                        try (InputStream in = activity.getContentResolver().openInputStream(uri)) {
                            if (in == null) throw new IOException("无法读取所选文件");
                            byte[] buf = new byte[64 * 1024];
                            long sent = 0;
                            int lastPct = -1;
                            long lastEmit = 0;
                            int n;
                            while ((n = in.read(buf)) != -1) {
                                sink.write(buf, 0, n);
                                sent += n;
                                long now = System.currentTimeMillis();
                                if (totalSize > 0 && (now - lastEmit >= 150 || sent >= totalSize)) {
                                    int pct = (int) Math.min(100, (sent * 100L) / totalSize);
                                    if (pct != lastPct) {
                                        lastPct = pct;
                                        lastEmit = now;
                                        emitUploadProgress(id, pct);
                                    }
                                }
                            }
                            emitUploadProgress(id, 100);
                        }
                    }
                };
                rb.method("PUT", streamBody);
                Call call = uploadClientFor(insecure).newCall(rb.build());
                uploadCall = call;
                try (Response res = call.execute()) {
                    resolve(id, "{\"status\":" + res.code() + "}");
                } finally {
                    if (uploadCall == call) uploadCall = null;
                }
            } catch (IOException e) {
                String msg = e.getMessage();
                if (msg != null && (msg.contains("Canceled") || msg.contains("closed"))) {
                    resolve(id, errJson("上传已取消"));
                } else {
                    resolve(id, errJson("无法连接服务器,请检查地址与网络"));
                }
            } catch (Exception e) {
                resolve(id, errJson("上传失败:" + e.getMessage()));
            }
        });
    }

    private File getOpenCacheDir() {
        File dir = new File(activity.getCacheDir(), "open_cache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private void pruneOpenCache() {
        try {
            File dir = new File(activity.getCacheDir(), "open_cache");
            if (!dir.isDirectory()) return;
            File[] files = dir.listFiles();
            if (files == null || files.length == 0) return;
            long cutoff = System.currentTimeMillis() - OPEN_CACHE_TTL_MS;
            long total = 0;
            for (File f : files) {
                if (f.lastModified() < cutoff) {
                    f.delete();
                } else {
                    total += f.length();
                }
            }
            if (total > OPEN_CACHE_MAX_BYTES) {
                File[] rem = dir.listFiles();
                if (rem != null) {
                    Arrays.sort(rem, Comparator.comparingLong(File::lastModified));
                    for (File f : rem) {
                        if (total <= OPEN_CACHE_MAX_BYTES / 2) break;
                        long len = f.length();
                        if (f.delete()) total -= len;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void openUriExternally(Uri uri, String mime) {
        activity.runOnUiThread(() -> {
            try {
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(uri, mime);
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(Intent.createChooser(view, "选择打开方式"));
            } catch (Exception e) {
                Toast.makeText(activity, "没有找到可打开此文件的应用", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void shareUriExternally(Uri uri, String mime, String filename) {
        activity.runOnUiThread(() -> {
            try {
                Intent share = new Intent(Intent.ACTION_SEND);
                share.setType(mime);
                share.putExtra(Intent.EXTRA_STREAM, uri);
                share.putExtra(Intent.EXTRA_SUBJECT, filename);
                share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(Intent.createChooser(share, "分享文件"));
            } catch (Exception e) {
                Toast.makeText(activity, "无法调起系统分享", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private String startStreamDownload(String url, String authHeader, String filename, boolean insecure) {
        if (destroyed) return errJson("应用已关闭");
        activity.requestNotificationPermissionIfNeeded();
        String safe = filename.replaceAll("[/\\\\]", "_").trim();
        if (safe.isEmpty()) safe = "download";
        final String finalName = safe;
        final int notifId = notifSeq.incrementAndGet();
        executor.execute(() -> {
            postDownloadNotification(notifId, finalName, "正在连接…", -1, true, null);
            try {
                Request.Builder rb = new Request.Builder().url(url);
                if (authHeader != null && !authHeader.isEmpty()) {
                    rb.header("Authorization", authHeader);
                }
                try (Response res = executeSafeRedirects(downloadClientFor(insecure), rb.build())) {
                    if (!res.isSuccessful() || res.body() == null) {
                        postDownloadNotification(notifId, finalName, "下载失败(" + res.code() + ")", 0, false, null);
                        toast("下载失败(" + res.code() + ")");
                        return;
                    }
                    String mime = inferMime(finalName, res.header("Content-Type"));
                    long total = res.body().contentLength();
                    OutputStream out;
                    Uri savedUri = null;
                    if (Build.VERSION.SDK_INT >= 29) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, finalName);
                        values.put(MediaStore.Downloads.MIME_TYPE, mime);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                        savedUri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (savedUri == null) {
                            postDownloadNotification(notifId, finalName, "下载失败:无法写入存储", 0, false, null);
                            toast("下载失败:无法写入存储");
                            return;
                        }
                        out = activity.getContentResolver().openOutputStream(savedUri);
                    } else {
                        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                        dir.mkdirs();
                        File f = new File(dir, finalName);
                        out = new FileOutputStream(f);
                    }
                    if (out == null) {
                        postDownloadNotification(notifId, finalName, "下载失败:无法写入存储", 0, false, null);
                        toast("下载失败:无法写入存储");
                        return;
                    }
                    try (OutputStream o = out; InputStream in = res.body().byteStream()) {
                        byte[] buf = new byte[64 * 1024];
                        long written = 0;
                        int lastPct = -1;
                        long lastNotify = 0;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            o.write(buf, 0, n);
                            written += n;
                            long now = System.currentTimeMillis();
                            if (now - lastNotify >= 450) {
                                int pct = total > 0 ? (int) Math.min(99, (written * 100L) / total) : -1;
                                if (pct != lastPct || pct < 0) {
                                    lastPct = pct;
                                    lastNotify = now;
                                    String label = pct >= 0 ? ("正在下载 " + pct + "%") : "正在下载…";
                                    postDownloadNotification(notifId, finalName, label, pct, true, null);
                                }
                            }
                        }
                    }
                    PendingIntent pi = null;
                    if (savedUri != null) {
                        Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                        viewIntent.setDataAndType(savedUri, mime);
                        viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                        pi = PendingIntent.getActivity(activity, notifId, viewIntent, flags);
                    }
                    postDownloadNotification(notifId, finalName, "下载完成 · 点击打开", 100, false, pi);
                    toast("已保存到下载目录:" + finalName);
                }
            } catch (Exception e) {
                postDownloadNotification(notifId, finalName, "下载失败:" + e.getMessage(), 0, false, null);
                toast("下载失败:" + e.getMessage());
            }
        });
        return okJson();
    }

    /**
     * Download into app-private open_cache/ and share via FileProvider so
     * repeated external opens or shares never pollute the user's Downloads folder
     * and work identically across Android 8-16.
     */
    private String openOrShareCached(String url, String authHeader, String filename, boolean insecure, boolean share) {
        if (destroyed) return errJson("应用已关闭");
        String safe = filename.replaceAll("[/\\\\]", "_").trim();
        if (safe.isEmpty()) safe = "file";
        final String finalName = safe;
        executor.execute(() -> {
            try {
                pruneOpenCache();
                Request.Builder rb = new Request.Builder().url(url);
                if (authHeader != null && !authHeader.isEmpty()) {
                    rb.header("Authorization", authHeader);
                }
                try (Response res = executeSafeRedirects(downloadClientFor(insecure), rb.build())) {
                    if (!res.isSuccessful() || res.body() == null) {
                        toast((share ? "分享" : "打开") + "失败(" + res.code() + ")");
                        return;
                    }
                    String mime = inferMime(finalName, res.header("Content-Type"));
                    File outFile = new File(getOpenCacheDir(), finalName);
                    try (OutputStream o = new FileOutputStream(outFile); InputStream in = res.body().byteStream()) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            o.write(buf, 0, n);
                        }
                    }
                    Uri contentUri = FileProvider.getUriForFile(
                            activity,
                            activity.getPackageName() + ".fileprovider",
                            outFile
                    );
                    if (share) {
                        shareUriExternally(contentUri, mime, finalName);
                    } else {
                        openUriExternally(contentUri, mime);
                    }
                }
            } catch (Exception e) {
                toast((share ? "分享" : "打开") + "失败:" + e.getMessage());
            }
        });
        return okJson();
    }

    @JavascriptInterface
    public String download(String url, String authHeader, String filename, boolean insecure) {
        return startStreamDownload(url, authHeader, filename, insecure);
    }

    @JavascriptInterface
    public String openFile(String url, String authHeader, String filename, boolean insecure) {
        return openOrShareCached(url, authHeader, filename, insecure, false);
    }

    @JavascriptInterface
    public String shareFile(String url, String authHeader, String filename, boolean insecure) {
        return openOrShareCached(url, authHeader, filename, insecure, true);
    }

    @JavascriptInterface
    public String saveTextFile(String filename, String content) {
        if (destroyed) return errJson("应用已关闭");
        try {
            String safe = filename.replaceAll("[/\\\\]", "_").trim();
            if (safe.isEmpty()) safe = "webdav-backup.json";
            byte[] bytes = (content == null ? "" : content).getBytes(StandardCharsets.UTF_8);
            OutputStream out;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return errJson("无法写入下载目录");
                out = activity.getContentResolver().openOutputStream(uri);
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                dir.mkdirs();
                out = new FileOutputStream(new File(dir, safe));
            }
            if (out == null) return errJson("无法写入下载目录");
            try (OutputStream o = out) {
                o.write(bytes);
            }
            return okJson();
        } catch (Exception e) {
            return errJson("保存失败:" + e.getMessage());
        }
    }

    @JavascriptInterface
    public String readSecure(String key) {
        String val = secureStore.read(key);
        return val == null ? "" : val;
    }

    @JavascriptInterface
    public boolean writeSecure(String key, String value) {
        return secureStore.write(key, value);
    }

    @JavascriptInterface
    public void setTheme(String mode) {
        activity.setThemeMode(mode);
    }

    @JavascriptInterface
    public void setAuth(String host, String username, String password, boolean insecure) {
        authByHost.put(host, new String[]{username, password});
        if (insecure) {
            insecureHosts.add(host);
        } else {
            insecureHosts.remove(host);
        }
    }

    @JavascriptInterface
    public void clearAuth() {
        authByHost.clear();
        insecureHosts.clear();
    }

    @JavascriptInterface
    public void exitApp() {
        activity.runOnUiThread(activity::finish);
    }

    /* =========================================================================
       Local Storage Browsing & Bidirectional Local <-> WebDAV Transfer
       ========================================================================= */

    private File localRoot() {
        return Environment.getExternalStorageDirectory();
    }

    private File resolveLocalFile(String relPath) throws IOException {
        File root = localRoot().getCanonicalFile();
        String clean = relPath == null ? "" : relPath.trim();
        while (clean.startsWith("/")) clean = clean.substring(1);
        File target = clean.isEmpty() ? root : new File(root, clean);
        File canonical = target.getCanonicalFile();
        String rootPath = root.getPath();
        String targetPath = canonical.getPath();
        if (!targetPath.equals(rootPath) && !targetPath.startsWith(rootPath + File.separator)) {
            throw new SecurityException("非法路径");
        }
        return canonical;
    }

    private static boolean deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File child : children) {
                    if (!deleteRecursive(child)) return false;
                }
            }
        }
        return !f.exists() || f.delete();
    }

    private static void copyRecursive(File src, File dst) throws IOException {
        File srcCanon = src.getCanonicalFile();
        File dstCanon = dst.getCanonicalFile();
        if (dstCanon.equals(srcCanon) || dstCanon.getPath().startsWith(srcCanon.getPath() + File.separator)) {
            throw new IOException("不能复制到自身或其子文件夹");
        }
        if (src.isDirectory()) {
            if (!dst.exists() && !dst.mkdirs()) {
                throw new IOException("无法创建目录:" + dst.getName());
            }
            File[] children = src.listFiles();
            if (children != null) {
                for (File child : children) {
                    copyRecursive(child, new File(dst, child.getName()));
                }
            }
            return;
        }
        File parent = dst.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (InputStream in = new FileInputStream(src); OutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        }
    }

    @JavascriptInterface
    public String localStatus() {
        try {
            boolean granted = activity.hasLocalStoragePermission();
            File root = localRoot();
            long total = 0;
            long free = 0;
            try {
                StatFs sf = new StatFs(root.getAbsolutePath());
                total = sf.getTotalBytes();
                free = sf.getAvailableBytes();
            } catch (Throwable ignored) {
            }
            JSONObject o = new JSONObject();
            o.put("granted", granted);
            o.put("root", root.getAbsolutePath());
            o.put("totalBytes", total);
            o.put("freeBytes", free);
            o.put("usedBytes", Math.max(0, total - free));
            return o.toString();
        } catch (Exception e) {
            return "{\"granted\":false,\"root\":\"\",\"totalBytes\":0,\"freeBytes\":0,\"usedBytes\":0}";
        }
    }

    @JavascriptInterface
    public void requestLocalPermission() {
        activity.requestLocalStoragePermission();
    }

    @JavascriptInterface
    public void localListAsync(int id, String relPath, boolean showHidden) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                File root = localRoot().getCanonicalFile();
                File dir = resolveLocalFile(relPath);
                if (!dir.exists() || !dir.isDirectory()) {
                    resolve(id, errJson("文件夹不存在"));
                    return;
                }
                File[] children = dir.listFiles();
                if (children == null) {
                    resolve(id, errJson("无法读取该目录（系统受限目录或权限不足）"));
                    return;
                }
                String rootPrefix = root.getPath() + File.separator;
                JSONArray arr = new JSONArray();
                for (File f : children) {
                    String name = f.getName();
                    if (!showHidden && name.startsWith(".")) continue;
                    String full = f.getCanonicalPath();
                    String rel = full.startsWith(rootPrefix) ? full.substring(rootPrefix.length()) : name;
                    rel = rel.replace(File.separatorChar, '/');
                    boolean isDir = f.isDirectory();
                    JSONObject item = new JSONObject();
                    item.put("name", name);
                    item.put("path", rel);
                    item.put("dir", isDir);
                    item.put("size", isDir ? 0L : Math.max(0L, f.length()));
                    item.put("mtime", Math.max(0L, f.lastModified()));
                    arr.put(item);
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("entries", arr);
                resolve(id, res.toString());
            } catch (Exception e) {
                resolve(id, errJson("读取失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void localOpAsync(int id, String op, String relPath, String destRelPath) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                String upper = op == null ? "" : op.toUpperCase(Locale.ROOT);
                File src = resolveLocalFile(relPath);
                if ("MKCOL".equals(upper)) {
                    if (src.exists()) {
                        resolve(id, okJson());
                        return;
                    }
                    if (!src.mkdirs()) {
                        resolve(id, errJson("创建文件夹失败"));
                        return;
                    }
                    resolve(id, okJson());
                    return;
                }
                if ("DELETE".equals(upper)) {
                    if (src.equals(localRoot().getCanonicalFile())) {
                        resolve(id, errJson("不能删除存储根目录"));
                        return;
                    }
                    if (!deleteRecursive(src)) {
                        resolve(id, errJson("删除失败，部分文件可能受系统保护"));
                        return;
                    }
                    resolve(id, okJson());
                    return;
                }
                if ("MOVE".equals(upper) || "COPY".equals(upper)) {
                    if (destRelPath == null || destRelPath.trim().isEmpty()) {
                        resolve(id, errJson("缺少目标路径"));
                        return;
                    }
                    File dst = resolveLocalFile(destRelPath);
                    if (!src.exists()) {
                        resolve(id, errJson("源文件不存在"));
                        return;
                    }
                    if (dst.equals(src)) {
                        resolve(id, okJson());
                        return;
                    }
                    if (dst.exists()) {
                        resolve(id, errJson("目标位置已存在同名文件或文件夹"));
                        return;
                    }
                    String srcCanon = src.getCanonicalPath();
                    String dstCanon = dst.getCanonicalPath();
                    if (dstCanon.startsWith(srcCanon + File.separator)) {
                        resolve(id, errJson("不能操作到自身或其子文件夹"));
                        return;
                    }
                    File parent = dst.getParentFile();
                    if (parent != null && !parent.exists()) parent.mkdirs();
                    if ("MOVE".equals(upper)) {
                        if (!src.renameTo(dst)) {
                            copyRecursive(src, dst);
                            deleteRecursive(src);
                        }
                    } else {
                        copyRecursive(src, dst);
                    }
                    resolve(id, okJson());
                    return;
                }
                resolve(id, errJson("不支持的本地操作:" + op));
            } catch (Exception e) {
                resolve(id, errJson("操作失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void localReadTextAsync(int id, String relPath) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                File f = resolveLocalFile(relPath);
                if (!f.exists() || !f.isFile()) {
                    resolve(id, errJson("文件不存在"));
                    return;
                }
                try (InputStream in = new FileInputStream(f); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[16 * 1024];
                    int total = 0;
                    int n;
                    boolean truncated = false;
                    while ((n = in.read(buf)) != -1) {
                        int remain = MAX_GET_TEXT_BYTES - total;
                        if (remain <= 0) {
                            truncated = true;
                            break;
                        }
                        int write = Math.min(n, remain);
                        out.write(buf, 0, write);
                        total += write;
                        if (write < n) {
                            truncated = true;
                            break;
                        }
                    }
                    String text = out.toString(StandardCharsets.UTF_8.name());
                    if (truncated) text += "\n\n[文件内容超过预览上限,已截断]";
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("text", text);
                    resolve(id, o.toString());
                }
            } catch (Exception e) {
                resolve(id, errJson("读取失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public String localMediaTicket(String relPath) {
        if (destroyed) return "";
        try {
            if (!activity.hasLocalStoragePermission()) return "";
            File f = resolveLocalFile(relPath);
            if (!f.exists() || !f.isFile()) return "";
            int port = mediaProxy.ensureStarted();
            String token = mediaProxy.addLocalTicket(f);
            return "http://127.0.0.1:" + port + "/m/" + token;
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public String localOpenFile(String relPath) {
        if (destroyed) return errJson("应用已关闭");
        try {
            File f = resolveLocalFile(relPath);
            if (!f.exists() || !f.isFile()) return errJson("文件不存在");
            String mime = inferMime(f.getName(), null);
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", f);
            openUriExternally(uri, mime);
            return okJson();
        } catch (Exception e) {
            return errJson("打开失败:" + e.getMessage());
        }
    }

    @JavascriptInterface
    public String localShareFile(String relPath) {
        if (destroyed) return errJson("应用已关闭");
        try {
            File f = resolveLocalFile(relPath);
            if (!f.exists() || !f.isFile()) return errJson("文件不存在");
            String mime = inferMime(f.getName(), null);
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", f);
            shareUriExternally(uri, mime, f.getName());
            return okJson();
        } catch (Exception e) {
            return errJson("分享失败:" + e.getMessage());
        }
    }

    @JavascriptInterface
    public void localUploadToDavAsync(int id, String localRelPath, String url, String headersJson, boolean insecure, boolean deleteAfter) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                File f = resolveLocalFile(localRelPath);
                if (!f.exists() || !f.isFile()) {
                    resolve(id, errJson("本地文件不存在"));
                    return;
                }
                final JSONObject headers = new JSONObject(headersJson == null ? "{}" : headersJson);
                final long totalSize = f.length();
                final String ctStr = headers.optString("Content-Type", inferMime(f.getName(), null));
                Request.Builder rb = new Request.Builder().url(url);
                applyHeaders(rb, headers);
                RequestBody streamBody = new RequestBody() {
                    @Override
                    public MediaType contentType() {
                        return MediaType.parse(ctStr);
                    }

                    @Override
                    public long contentLength() {
                        return totalSize;
                    }

                    @Override
                    public void writeTo(BufferedSink sink) throws IOException {
                        try (InputStream in = new FileInputStream(f)) {
                            byte[] buf = new byte[64 * 1024];
                            long sent = 0;
                            int lastPct = -1;
                            long lastEmit = 0;
                            int n;
                            while ((n = in.read(buf)) != -1) {
                                sink.write(buf, 0, n);
                                sent += n;
                                long now = System.currentTimeMillis();
                                if (totalSize > 0 && (now - lastEmit >= 150 || sent >= totalSize)) {
                                    int pct = (int) Math.min(100, (sent * 100L) / totalSize);
                                    if (pct != lastPct) {
                                        lastPct = pct;
                                        lastEmit = now;
                                        emitUploadProgress(id, pct);
                                    }
                                }
                            }
                            emitUploadProgress(id, 100);
                        }
                    }
                };
                rb.method("PUT", streamBody);
                Call call = uploadClientFor(insecure).newCall(rb.build());
                uploadCall = call;
                try (Response res = call.execute()) {
                    int code = res.code();
                    if (deleteAfter && code >= 200 && code < 300) {
                        f.delete();
                    }
                    resolve(id, "{\"status\":" + code + "}");
                } finally {
                    if (uploadCall == call) uploadCall = null;
                }
            } catch (IOException e) {
                String msg = e.getMessage();
                if (msg != null && (msg.contains("Canceled") || msg.contains("closed"))) {
                    resolve(id, errJson("传输已取消"));
                } else {
                    resolve(id, errJson("无法连接服务器,请检查地址与网络"));
                }
            } catch (Exception e) {
                resolve(id, errJson("上传失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void davDownloadToLocalAsync(int id, String url, String authHeader, String localDestRelPath, boolean insecure) {
        if (destroyed) return;
        executor.execute(() -> {
            File partFile = null;
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                File dest = resolveLocalFile(localDestRelPath);
                File parent = dest.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    resolve(id, errJson("无法创建本地目标文件夹"));
                    return;
                }
                partFile = new File(dest.getParentFile(), "." + dest.getName() + ".wdavpart");
                Request.Builder rb = new Request.Builder().url(url);
                if (authHeader != null && !authHeader.isEmpty()) {
                    rb.header("Authorization", authHeader);
                }
                // Follow redirects safely, keeping the final Call cancellable via uploadCall.
                HttpUrl initialUrl = HttpUrl.parse(url);
                Request current = rb.build();
                OkHttpClient dlClient = downloadClientFor(insecure);
                Response res = null;
                for (int hop = 0; hop < 5; hop++) {
                    Call call = dlClient.newCall(current);
                    uploadCall = call;
                    Response r = call.execute();
                    int code = r.code();
                    String loc = r.header("Location");
                    if (code >= 300 && code < 400 && loc != null) {
                        HttpUrl nextUrl = current.url().resolve(loc);
                        if (nextUrl != null && ("http".equals(nextUrl.scheme()) || "https".equals(nextUrl.scheme()))) {
                            r.close();
                            Request.Builder nb = current.newBuilder().url(nextUrl);
                            if (code == 303) nb.method("GET", null);
                            boolean sameOrigin = initialUrl != null
                                    && nextUrl.scheme().equals(initialUrl.scheme())
                                    && nextUrl.host().equalsIgnoreCase(initialUrl.host())
                                    && nextUrl.port() == initialUrl.port();
                            if (!sameOrigin) nb.removeHeader("Authorization");
                            current = nb.build();
                            continue;
                        }
                    }
                    res = r;
                    break;
                }
                if (res == null) {
                    Call call = dlClient.newCall(current);
                    uploadCall = call;
                    res = call.execute();
                }
                try (Response response = res) {
                    if (!response.isSuccessful() || response.body() == null) {
                        resolve(id, "{\"ok\":false,\"status\":" + response.code() + ",\"error\":\"下载失败(" + response.code() + ")\"}");
                        return;
                    }
                    long total = response.body().contentLength();
                    try (OutputStream out = new FileOutputStream(partFile); InputStream in = response.body().byteStream()) {
                        byte[] buf = new byte[64 * 1024];
                        long written = 0;
                        int lastPct = -1;
                        long lastEmit = 0;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            written += n;
                            long now = System.currentTimeMillis();
                            if (total > 0 && (now - lastEmit >= 150 || written >= total)) {
                                int pct = (int) Math.min(100, (written * 100L) / total);
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    lastEmit = now;
                                    emitUploadProgress(id, pct);
                                }
                            }
                        }
                    }
                    if (dest.exists()) dest.delete();
                    if (!partFile.renameTo(dest)) {
                        copyRecursive(partFile, dest);
                        partFile.delete();
                    }
                    partFile = null;
                    emitUploadProgress(id, 100);
                    resolve(id, okJson());
                } finally {
                    uploadCall = null;
                }
            } catch (IOException e) {
                if (partFile != null && partFile.exists()) partFile.delete();
                String msg = e.getMessage();
                if (msg != null && (msg.contains("Canceled") || msg.contains("closed"))) {
                    resolve(id, errJson("传输已取消"));
                } else {
                    resolve(id, errJson("下载失败:" + msg));
                }
            } catch (Exception e) {
                if (partFile != null && partFile.exists()) partFile.delete();
                resolve(id, errJson("下载失败:" + e.getMessage()));
            }
        });
    }

    /**
     * Local streaming proxy for media previews: the WebView loads
     * http://127.0.0.1:PORT/m/TOKEN and native fetches the WebDAV resource
     * (or serves a local file directly) with auth/redirects/Range handled.
     */
    @JavascriptInterface
    public String mediaTicket(String connJson, String path) {
        if (destroyed) return "";
        try {
            JSONObject c = new JSONObject(connJson);
            String target = buildTarget(c.getString("url"), path);
            String auth = null;
            String user = c.optString("username", "");
            if (!user.isEmpty()) {
                String raw = user + ":" + c.optString("password", "");
                auth = "Basic " + Base64.encodeToString(raw.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            }
            boolean insecure = c.optBoolean("insecure", false);
            int port = mediaProxy.ensureStarted();
            String token = mediaProxy.addTicket(target, auth, insecure);
            return "http://127.0.0.1:" + port + "/m/" + token;
        } catch (Exception e) {
            return "";
        }
    }

    private static String buildTarget(String baseUrl, String path) throws Exception {
        HttpUrl parsed = HttpUrl.parse(baseUrl.trim());
        if (parsed == null) throw new IllegalArgumentException("invalid base url");
        HttpUrl.Builder b = parsed.newBuilder().query(null).fragment(null).encodedPath("/");
        for (String seg : parsed.pathSegments()) {
            if (!seg.isEmpty()) b.addPathSegment(seg);
        }
        if (path != null && !path.isEmpty()) {
            for (String seg : path.split("/")) {
                if (!seg.isEmpty()) b.addPathSegment(seg);
            }
        }
        return b.build().toString();
    }

    private static String reasonPhrase(int code) {
        switch (code) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 304: return "Not Modified";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 416: return "Range Not Satisfiable";
            case 429: return "Too Many Requests";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            case 503: return "Service Unavailable";
            default: return code >= 400 ? "Error" : "OK";
        }
    }

    private class MediaProxy {
        private static final long TTL_MS = 30 * 60 * 1000L;
        private static final int MAX_TICKETS = 400;
        private final Map<String, Ticket> tickets = new ConcurrentHashMap<>();
        private final ExecutorService pool = Executors.newFixedThreadPool(8);
        private ServerSocket server;
        private int port;
        private boolean started;
        private volatile boolean stopped;

        class Ticket {
            final String url;
            final String auth;
            final boolean insecure;
            final File localFile;
            final long expires;

            Ticket(String url, String auth, boolean insecure) {
                this.url = url;
                this.auth = auth;
                this.insecure = insecure;
                this.localFile = null;
                this.expires = System.currentTimeMillis() + TTL_MS;
            }

            Ticket(File localFile) {
                this.url = null;
                this.auth = null;
                this.insecure = false;
                this.localFile = localFile;
                this.expires = System.currentTimeMillis() + TTL_MS;
            }
        }

        synchronized int ensureStarted() throws IOException {
            if (!started && !stopped) {
                server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
                port = server.getLocalPort();
                started = true;
                Thread t = new Thread(this::acceptLoop, "dav-media-proxy");
                t.setDaemon(true);
                t.start();
            }
            return port;
        }

        synchronized void stop() {
            stopped = true;
            started = false;
            tickets.clear();
            if (server != null) {
                try {
                    server.close();
                } catch (IOException ignored) {
                }
                server = null;
            }
            pool.shutdownNow();
        }

        private void pruneTickets() {
            long now = System.currentTimeMillis();
            for (Map.Entry<String, Ticket> e : tickets.entrySet()) {
                if (e.getValue().expires < now) tickets.remove(e.getKey());
            }
            if (tickets.size() >= MAX_TICKETS) {
                Iterator<String> it = tickets.keySet().iterator();
                if (it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
        }

        String addTicket(String url, String auth, boolean insecure) {
            pruneTickets();
            String token = UUID.randomUUID().toString();
            tickets.put(token, new Ticket(url, auth, insecure));
            return token;
        }

        String addLocalTicket(File localFile) {
            pruneTickets();
            String token = UUID.randomUUID().toString();
            tickets.put(token, new Ticket(localFile));
            return token;
        }

        private void acceptLoop() {
            while (!stopped) {
                try {
                    final Socket s = server.accept();
                    pool.execute(() -> handle(s));
                } catch (IOException e) {
                    return;
                }
            }
        }

        private void respond(Socket s, int code, String msg) throws IOException {
            byte[] body = msg.getBytes(StandardCharsets.UTF_8);
            String hdr = "HTTP/1.1 " + code + " " + reasonPhrase(code)
                    + "\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: " + body.length
                    + "\r\nConnection: close\r\n\r\n";
            OutputStream out = s.getOutputStream();
            out.write(hdr.getBytes(StandardCharsets.US_ASCII));
            out.write(body);
            out.flush();
        }

        private void serveLocal(Socket s, File file, String method, String range) throws IOException {
            if (!file.exists() || !file.isFile()) {
                respond(s, 404, "not found");
                return;
            }
            long len = file.length();
            long start = 0;
            long end = len > 0 ? len - 1 : 0;
            boolean partial = false;
            if (range != null && range.startsWith("bytes=") && len > 0) {
                String spec = range.substring(6).split(",")[0].trim();
                int dash = spec.indexOf('-');
                if (dash != -1) {
                    try {
                        String a = spec.substring(0, dash).trim();
                        String b = spec.substring(dash + 1).trim();
                        if (!a.isEmpty()) {
                            start = Long.parseLong(a);
                            end = b.isEmpty() ? len - 1 : Math.min(len - 1, Long.parseLong(b));
                        } else if (!b.isEmpty()) {
                            long suffix = Long.parseLong(b);
                            start = Math.max(0, len - suffix);
                            end = len - 1;
                        }
                        if (start >= len || start > end) {
                            respond(s, 416, "range not satisfiable");
                            return;
                        }
                        partial = true;
                    } catch (NumberFormatException ignored) {
                    }
                }
            }
            long sendLen = len == 0 ? 0 : (end - start + 1);
            String mime = inferMime(file.getName(), null);
            StringBuilder hdr = new StringBuilder();
            int code = partial ? 206 : 200;
            hdr.append("HTTP/1.1 ").append(code).append(" ").append(reasonPhrase(code)).append("\r\n");
            hdr.append("Content-Type: ").append(mime).append("\r\n");
            hdr.append("Content-Length: ").append(sendLen).append("\r\n");
            if (partial) {
                hdr.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(len).append("\r\n");
            }
            hdr.append("Accept-Ranges: bytes\r\nCache-Control: private, max-age=300\r\nConnection: close\r\n\r\n");
            OutputStream out = s.getOutputStream();
            out.write(hdr.toString().getBytes(StandardCharsets.US_ASCII));
            if (!"HEAD".equals(method) && sendLen > 0) {
                try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                    raf.seek(start);
                    byte[] buf = new byte[64 * 1024];
                    long rem = sendLen;
                    while (rem > 0) {
                        int n = raf.read(buf, 0, (int) Math.min(buf.length, rem));
                        if (n == -1) break;
                        out.write(buf, 0, n);
                        rem -= n;
                    }
                }
            }
            out.flush();
        }

        private void servePdfPage(Socket s, String docId, int pageIndex, String method) throws IOException {
            PdfSession session = pdfSessions.get(docId);
            if (session == null || pageIndex < 0 || pageIndex >= session.pageCount) {
                respond(s, 404, "pdf page not found");
                return;
            }
            byte[] png;
            synchronized (session) {
                if (!pdfSessions.containsKey(docId)) {
                    respond(s, 404, "pdf closed");
                    return;
                }
                try (PdfRenderer.Page page = session.renderer.openPage(pageIndex)) {
                    int pw = Math.max(1, page.getWidth());
                    int ph = Math.max(1, page.getHeight());
                    float scale = Math.min(2.4f, 1440f / pw);
                    int bw = Math.max(1, Math.round(pw * scale));
                    int bh = Math.max(1, Math.round(ph * scale));
                    if (bh > 2200) {
                        float shrink = 2200f / bh;
                        bw = Math.max(1, Math.round(bw * shrink));
                        bh = 2200;
                    }
                    Bitmap bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888);
                    try {
                        Canvas canvas = new Canvas(bmp);
                        canvas.drawColor(Color.WHITE);
                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.PNG, 95, baos);
                        png = baos.toByteArray();
                    } finally {
                        bmp.recycle();
                    }
                }
            }
            String hdr = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: " + png.length
                    + "\r\nCache-Control: private, max-age=600\r\nConnection: close\r\n\r\n";
            OutputStream out = s.getOutputStream();
            out.write(hdr.getBytes(StandardCharsets.US_ASCII));
            if (!"HEAD".equals(method)) {
                out.write(png);
            }
            out.flush();
        }

        private void handle(Socket s) {
            try {
                s.setSoTimeout(60_000);
                BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
                String line = in.readLine();
                if (line == null) return;
                String[] parts = line.split(" ");
                if (parts.length < 2) return;
                String method = parts[0];
                String target = parts[1];
                String range = null;
                String h;
                while ((h = in.readLine()) != null && !h.isEmpty()) {
                    if (h.toLowerCase(Locale.ROOT).startsWith("range:")) range = h.substring(6).trim();
                }
                if (target.startsWith("/p/")) {
                    String rest = target.substring(3);
                    int qIdx = rest.indexOf('?');
                    if (qIdx != -1) rest = rest.substring(0, qIdx);
                    String[] segs = rest.split("/");
                    if (segs.length == 2) {
                        int pageIdx = Integer.parseInt(segs[1]);
                        servePdfPage(s, segs[0], pageIdx, method);
                    } else {
                        respond(s, 404, "not found");
                    }
                    return;
                }
                if (!target.startsWith("/m/")) {
                    respond(s, 404, "not found");
                    return;
                }
                String token = target.substring(3);
                int qIdx = token.indexOf('?');
                if (qIdx != -1) token = token.substring(0, qIdx);
                Ticket t = tickets.get(token);
                if (t == null || t.expires < System.currentTimeMillis()) {
                    respond(s, 404, "expired");
                    return;
                }
                if (t.localFile != null) {
                    serveLocal(s, t.localFile, method, range);
                    return;
                }
                Request.Builder rb = new Request.Builder().url(t.url);
                if ("HEAD".equals(method)) rb.head();
                if (t.auth != null) rb.header("Authorization", t.auth);
                if (range != null) rb.header("Range", range);
                try (Response res = executeSafeRedirects(downloadClientFor(t.insecure), rb.build())) {
                    OutputStream out = s.getOutputStream();
                    StringBuilder hdr = new StringBuilder();
                    int code = res.code();
                    hdr.append("HTTP/1.1 ").append(code).append(" ").append(reasonPhrase(code)).append("\r\n");
                    hdr.append("Content-Type: ").append(res.header("Content-Type", "application/octet-stream")).append("\r\n");
                    String cl = res.header("Content-Length");
                    if (cl != null) hdr.append("Content-Length: ").append(cl).append("\r\n");
                    String cr = res.header("Content-Range");
                    if (cr != null) hdr.append("Content-Range: ").append(cr).append("\r\n");
                    hdr.append("Accept-Ranges: bytes\r\nCache-Control: private, max-age=300\r\nConnection: close\r\n\r\n");
                    out.write(hdr.toString().getBytes(StandardCharsets.US_ASCII));
                    if (!"HEAD".equals(method) && res.body() != null) {
                        byte[] buf = new byte[64 * 1024];
                        InputStream is = res.body().byteStream();
                        int n;
                        while ((n = is.read(buf)) != -1) out.write(buf, 0, n);
                    }
                    out.flush();
                }
            } catch (Exception ignored) {
            } finally {
                try {
                    s.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    /* =========================================================================
       v4.0 Native Power Features: Local Write, Cloud Relay, ZIP, Native PDF
       ========================================================================= */

    @JavascriptInterface
    public void localWriteTextAsync(int id, String relPath, String text) {
        if (destroyed) return;
        executor.execute(() -> {
            File part = null;
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                File dest = resolveLocalFile(relPath);
                File parent = dest.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                part = new File(parent, "." + dest.getName() + ".wdavpart");
                byte[] bytes = (text == null ? "" : text).getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = new FileOutputStream(part)) {
                    out.write(bytes);
                }
                if (dest.exists()) dest.delete();
                if (!part.renameTo(dest)) {
                    copyRecursive(part, dest);
                    part.delete();
                }
                part = null;
                resolve(id, okJson());
            } catch (Exception e) {
                if (part != null && part.exists()) part.delete();
                resolve(id, errJson("保存失败:" + e.getMessage()));
            }
        });
    }

    /**
     * Stream a file directly from WebDAV A to WebDAV B via OkHttp without
     * persisting a temporary file on user storage.
     */
    @JavascriptInterface
    public void davRelayCopyAsync(
            int id,
            String srcUrl,
            String srcAuth,
            boolean srcInsecure,
            String dstUrl,
            String dstAuth,
            boolean dstInsecure
    ) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                Request.Builder srcRb = new Request.Builder().url(srcUrl);
                if (srcAuth != null && !srcAuth.isEmpty()) srcRb.header("Authorization", srcAuth);
                try (Response srcRes = executeSafeRedirects(downloadClientFor(srcInsecure), srcRb.build())) {
                    if (!srcRes.isSuccessful() || srcRes.body() == null) {
                        resolve(id, errJson("读取源文件失败(" + srcRes.code() + ")"));
                        return;
                    }
                    final long totalSize = srcRes.body().contentLength();
                    final String ct = srcRes.header("Content-Type", "application/octet-stream");
                    final InputStream in = srcRes.body().byteStream();
                    RequestBody streamBody = new RequestBody() {
                        @Override
                        public MediaType contentType() {
                            return MediaType.parse(ct);
                        }

                        @Override
                        public long contentLength() {
                            return totalSize;
                        }

                        @Override
                        public void writeTo(BufferedSink sink) throws IOException {
                            byte[] buf = new byte[64 * 1024];
                            long sent = 0;
                            int lastPct = -1;
                            long lastEmit = 0;
                            int n;
                            while ((n = in.read(buf)) != -1) {
                                sink.write(buf, 0, n);
                                sent += n;
                                long now = System.currentTimeMillis();
                                if (totalSize > 0 && (now - lastEmit >= 150 || sent >= totalSize)) {
                                    int pct = (int) Math.min(100, (sent * 100L) / totalSize);
                                    if (pct != lastPct) {
                                        lastPct = pct;
                                        lastEmit = now;
                                        emitUploadProgress(id, pct);
                                    }
                                }
                            }
                            emitUploadProgress(id, 100);
                        }
                    };
                    Request.Builder dstRb = new Request.Builder().url(dstUrl).method("PUT", streamBody);
                    if (dstAuth != null && !dstAuth.isEmpty()) dstRb.header("Authorization", dstAuth);
                    Call call = uploadClientFor(dstInsecure).newCall(dstRb.build());
                    uploadCall = call;
                    try (Response dstRes = call.execute()) {
                        resolve(id, "{\"status\":" + dstRes.code() + "}");
                    } finally {
                        if (uploadCall == call) uploadCall = null;
                    }
                }
            } catch (IOException e) {
                String msg = e.getMessage();
                if (msg != null && (msg.contains("Canceled") || msg.contains("closed"))) {
                    resolve(id, errJson("传输已取消"));
                } else {
                    resolve(id, errJson("跨盘传输失败:" + msg));
                }
            } catch (Exception e) {
                resolve(id, errJson("跨盘传输失败:" + e.getMessage()));
            }
        });
    }

    private File downloadToCacheFile(String url, String authHeader, String cacheName, boolean insecure) throws IOException {
        pruneOpenCache();
        String safe = cacheName.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (safe.length() > 64) safe = safe.substring(safe.length() - 64);
        File outFile = new File(getOpenCacheDir(), safe);
        Request.Builder rb = new Request.Builder().url(url);
        if (authHeader != null && !authHeader.isEmpty()) rb.header("Authorization", authHeader);
        try (Response res = executeSafeRedirects(downloadClientFor(insecure), rb.build())) {
            if (!res.isSuccessful() || res.body() == null) {
                throw new IOException("下载失败(" + res.code() + ")");
            }
            try (OutputStream o = new FileOutputStream(outFile); InputStream in = res.body().byteStream()) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) o.write(buf, 0, n);
            }
        }
        return outFile;
    }

    @JavascriptInterface
    public void zipListAsync(int id, String mode, String target, String authHeader, boolean insecure) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                File zipFile;
                if ("local".equals(mode)) {
                    if (!activity.hasLocalStoragePermission()) {
                        resolve(id, errJson("未授予本机存储权限"));
                        return;
                    }
                    zipFile = resolveLocalFile(target);
                } else {
                    String hash = Integer.toHexString(target.hashCode());
                    zipFile = downloadToCacheFile(target, authHeader, "zip_" + hash + ".zip", insecure);
                }
                if (!zipFile.exists() || !zipFile.isFile()) {
                    resolve(id, errJson("压缩包不存在"));
                    return;
                }
                JSONArray arr = new JSONArray();
                int count = 0;
                try (ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile))) {
                    ZipEntry ze;
                    while ((ze = zis.getNextEntry()) != null && count < 1000) {
                        String raw = ze.getName().replace('\\', '/');
                        if (raw.contains("..")) continue;
                        while (raw.startsWith("/")) raw = raw.substring(1);
                        if (raw.isEmpty()) continue;
                        JSONObject item = new JSONObject();
                        item.put("path", raw);
                        item.put("dir", ze.isDirectory());
                        item.put("size", Math.max(0L, ze.getSize()));
                        item.put("mtime", Math.max(0L, ze.getTime()));
                        arr.put(item);
                        count++;
                    }
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("entries", arr);
                resolve(id, res.toString());
            } catch (Exception e) {
                resolve(id, errJson("读取压缩包失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void zipExtractLocalAsync(int id, String zipRelPath, String destDirRelPath) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                File zipFile = resolveLocalFile(zipRelPath);
                if (!zipFile.exists() || !zipFile.isFile()) {
                    resolve(id, errJson("压缩包不存在"));
                    return;
                }
                File destDir = resolveLocalFile(destDirRelPath);
                if (!destDir.exists() && !destDir.mkdirs()) {
                    resolve(id, errJson("无法创建解压目录"));
                    return;
                }
                String destPrefix = destDir.getCanonicalPath() + File.separator;
                int extracted = 0;
                try (ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile))) {
                    byte[] buf = new byte[64 * 1024];
                    ZipEntry ze;
                    while ((ze = zis.getNextEntry()) != null) {
                        String name = ze.getName().replace('\\', '/');
                        while (name.startsWith("/")) name = name.substring(1);
                        if (name.isEmpty()) continue;
                        File out = new File(destDir, name).getCanonicalFile();
                        // Zip Slip protection
                        if (!out.getPath().startsWith(destPrefix) && !out.getPath().equals(destDir.getCanonicalPath())) {
                            continue;
                        }
                        if (ze.isDirectory()) {
                            out.mkdirs();
                        } else {
                            File p = out.getParentFile();
                            if (p != null && !p.exists()) p.mkdirs();
                            try (OutputStream fos = new FileOutputStream(out)) {
                                int n;
                                while ((n = zis.read(buf)) != -1) fos.write(buf, 0, n);
                            }
                            extracted++;
                        }
                    }
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("count", extracted);
                resolve(id, res.toString());
            } catch (Exception e) {
                resolve(id, errJson("解压失败:" + e.getMessage()));
            }
        });
    }

    private static void addFileToZip(ZipOutputStream zos, File file, String entryName) throws IOException {
        if (file.isDirectory()) {
            String dirEntry = entryName.endsWith("/") ? entryName : entryName + "/";
            zos.putNextEntry(new ZipEntry(dirEntry));
            zos.closeEntry();
            File[] children = file.listFiles();
            if (children != null) {
                for (File c : children) {
                    addFileToZip(zos, c, dirEntry + c.getName());
                }
            }
            return;
        }
        ZipEntry ze = new ZipEntry(entryName);
        ze.setTime(file.lastModified());
        zos.putNextEntry(ze);
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) zos.write(buf, 0, n);
        }
        zos.closeEntry();
    }

    @JavascriptInterface
    public void zipCreateLocalAsync(int id, String srcRelPathsJson, String destZipRelPath) {
        if (destroyed) return;
        executor.execute(() -> {
            File part = null;
            try {
                if (!activity.hasLocalStoragePermission()) {
                    resolve(id, errJson("未授予本机存储权限"));
                    return;
                }
                JSONArray paths = new JSONArray(srcRelPathsJson);
                if (paths.length() == 0) {
                    resolve(id, errJson("没有要压缩的文件"));
                    return;
                }
                File dest = resolveLocalFile(destZipRelPath);
                File parent = dest.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                part = new File(parent, "." + dest.getName() + ".wdavpart");
                try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(part))) {
                    for (int i = 0; i < paths.length(); i++) {
                        File f = resolveLocalFile(paths.getString(i));
                        if (f.exists()) addFileToZip(zos, f, f.getName());
                    }
                }
                if (dest.exists()) dest.delete();
                if (!part.renameTo(dest)) {
                    copyRecursive(part, dest);
                    part.delete();
                }
                part = null;
                resolve(id, okJson());
            } catch (Exception e) {
                if (part != null && part.exists()) part.delete();
                resolve(id, errJson("压缩失败:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void pdfOpenAsync(int id, String mode, String target, String authHeader, boolean insecure) {
        if (destroyed) return;
        executor.execute(() -> {
            try {
                File pdfFile;
                if ("local".equals(mode)) {
                    if (!activity.hasLocalStoragePermission()) {
                        resolve(id, errJson("未授予本机存储权限"));
                        return;
                    }
                    pdfFile = resolveLocalFile(target);
                } else {
                    String hash = Integer.toHexString(target.hashCode());
                    pdfFile = downloadToCacheFile(target, authHeader, "pdf_" + hash + ".pdf", insecure);
                }
                if (!pdfFile.exists() || !pdfFile.isFile()) {
                    resolve(id, errJson("PDF 文件不存在"));
                    return;
                }
                // Keep at most 2 open PDF renderers to conserve memory.
                if (pdfSessions.size() >= 2) {
                    Iterator<Map.Entry<String, PdfSession>> it = pdfSessions.entrySet().iterator();
                    if (it.hasNext()) {
                        Map.Entry<String, PdfSession> old = it.next();
                        old.getValue().closeQuietly();
                        it.remove();
                    }
                }
                ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                PdfRenderer renderer = new PdfRenderer(pfd);
                int port = mediaProxy.ensureStarted();
                String docId = UUID.randomUUID().toString();
                PdfSession session = new PdfSession(pfd, renderer);
                pdfSessions.put(docId, session);
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("docId", docId);
                res.put("pageCount", session.pageCount);
                res.put("baseUrl", "http://127.0.0.1:" + port + "/p/" + docId);
                resolve(id, res.toString());
            } catch (Exception e) {
                resolve(id, errJson("无法渲染 PDF:" + e.getMessage()));
            }
        });
    }

    @JavascriptInterface
    public void pdfClose(String docId) {
        if (docId == null) return;
        PdfSession s = pdfSessions.remove(docId);
        if (s != null) s.closeQuietly();
    }
}
