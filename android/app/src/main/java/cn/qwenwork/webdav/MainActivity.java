package cn.qwenwork.webdav;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.HttpAuthHandler;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int NATIVE_UPLOAD_PICK_REQ = 1003;
    private static final int NOTIF_PERM_REQ = 1004;

    private WebView webView;
    private DavBridge bridge;
    private ValueCallback<Uri[]> filePathCallback;
    private Object backCallback;
    private volatile String themeMode = "system";
    private volatile boolean notifPermissionRequested = false;
    private int pendingPickCallId = -1;

    /** Isolate API 30+ WindowInsetsController references from older ART verifiers. */
    private static final class Api30SystemBars {
        static void applyAppearance(Window window, boolean dark) {
            View decor = window.getDecorView();
            if (decor == null) return;
            WindowInsetsController ctrl = decor.getWindowInsetsController();
            if (ctrl == null) ctrl = window.getInsetsController();
            if (ctrl != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        }
    }

    /** Isolate API 33+ OnBackInvokedCallback references so API 26-32 never loads the class. */
    private static final class Api33Back {
        static Object register(Activity activity, Runnable onBack) {
            OnBackInvokedCallback cb = onBack::run;
            activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    cb
            );
            return cb;
        }

        static void unregister(Activity activity, Object cb) {
            if (cb instanceof OnBackInvokedCallback) {
                activity.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(
                        (OnBackInvokedCallback) cb
                );
            }
        }
    }

    /** Isolate API 30+ MANAGE_EXTERNAL_STORAGE calls so API 26-29 never loads them. */
    private static final class Api30Storage {
        static boolean isGranted() {
            return Environment.isExternalStorageManager();
        }

        static void openSettings(Activity activity) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                i.setData(Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(i);
            } catch (Exception e) {
                try {
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                } catch (Exception ignored) {
                    Toast.makeText(activity, "请在系统设置中授予文件访问权限", Toast.LENGTH_SHORT).show();
                }
            }
        }
    }

    boolean hasLocalStoragePermission() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                return Api30Storage.isGranted();
            }
            return checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED
                    && checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    void requestLocalStoragePermission() {
        runOnUiThread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    Api30Storage.openSettings(this);
                } else {
                    requestPermissions(
                            new String[]{
                                    android.Manifest.permission.READ_EXTERNAL_STORAGE,
                                    android.Manifest.permission.WRITE_EXTERNAL_STORAGE
                            },
                            1005
                    );
                }
            } catch (Throwable ignored) {
            }
        });
    }

    void setThemeMode(String mode) {
        if ("light".equals(mode) || "dark".equals(mode) || "system".equals(mode)) {
            themeMode = mode;
        } else {
            themeMode = "system";
        }
        runOnUiThread(this::applySystemBarStyle);
    }

    void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33 || notifPermissionRequested) return;
        notifPermissionRequested = true;
        runOnUiThread(() -> {
            try {
                if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                        != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, NOTIF_PERM_REQ);
                }
            } catch (Throwable ignored) {
            }
        });
    }

    void startNativeFilePicker(int callId) {
        runOnUiThread(() -> {
            if (pendingPickCallId != -1 && bridge != null) {
                bridge.resolveExternal(pendingPickCallId, "{\"ok\":true,\"files\":[]}");
            }
            pendingPickCallId = callId;
            try {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(intent, NATIVE_UPLOAD_PICK_REQ);
            } catch (Exception e) {
                pendingPickCallId = -1;
                if (bridge != null) {
                    bridge.resolveExternal(callId, "{\"ok\":false,\"error\":\"无法打开文件选择器\"}");
                }
            }
        });
    }

    private void applySystemBarStyle() {
        try {
            Window window = getWindow();
            if (window == null) return;
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            int nightMask = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            boolean systemDark = nightMask == Configuration.UI_MODE_NIGHT_YES;
            boolean dark = "dark".equals(themeMode) || ("system".equals(themeMode) && systemDark);
            int statusColor = dark ? Color.parseColor("#111318") : Color.parseColor("#F8F9FA");
            int navColor = dark ? Color.parseColor("#1E2128") : Color.parseColor("#EDF2FA");
            window.setStatusBarColor(statusColor);
            window.setNavigationBarColor(navColor);
            if (Build.VERSION.SDK_INT >= 30) {
                Api30SystemBars.applyAppearance(window, dark);
            } else {
                View decor = window.getDecorView();
                if (decor != null) {
                    @SuppressWarnings("deprecation")
                    int flags = decor.getSystemUiVisibility();
                    if (dark) {
                        flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    } else {
                        flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    }
                    decor.setSystemUiVisibility(flags);
                }
            }
        } catch (Throwable ignored) {
            // Never let cosmetic system-bar styling crash app launch on OEM ROMs.
        }
    }

    private void dispatchJsBack() {
        if (webView != null) {
            webView.evaluateJavascript("window.__onNativeBack && window.__onNativeBack()", null);
        } else {
            finish();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);
        // Apply system bar style AFTER setContentView so DecorView is initialized.
        applySystemBarStyle();
        bridge = new DavBridge(this, webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // LAN NAS boxes are often plain http; the page itself is served from
        // the secure appassets origin.
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setAllowFileAccess(false);
        // Needed so the WebView can read content:// URIs returned by the
        // system file picker for uploads.
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        // No setTextZoom override: follow the system font scale, and the
        // CSS system-ui/sans-serif stack follows the system typeface.

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.addJavascriptInterface(bridge, "DavNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String realm) {
                String[] cred = bridge.authFor(host);
                if (handler.useHttpAuthUsernamePassword() && cred != null && cred[0] != null && !cred[0].isEmpty()) {
                    handler.proceed(cred[0], cred[1]);
                } else {
                    handler.cancel();
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                // Only proceed for hosts the user explicitly marked as
                // allowing self-signed certificates in the connection form.
                Uri u = Uri.parse(error.getUrl());
                String host = u.getHost();
                int port = u.getPort();
                String key = (port != -1 && port != 443 && port != 80) ? host + ":" + port : host;
                if (bridge.isInsecureHost(key)) {
                    handler.proceed();
                } else {
                    handler.cancel();
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String host = request.getUrl().getHost();
                return !"appassets.androidplatform.net".equals(host);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    Toast.makeText(MainActivity.this, "页面加载失败", Toast.LENGTH_SHORT).show();
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                Intent intent = params.createIntent();
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQ);
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });

        if (Build.VERSION.SDK_INT >= 33) {
            try {
                backCallback = Api33Back.register(this, this::dispatchJsBack);
            } catch (Throwable ignored) {
                backCallback = null;
            }
        }

        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");
        handleShareIntent(getIntent());

        // Legacy (API 26-28) downloads to the public Downloads dir need this.
        if (Build.VERSION.SDK_INT < 29
                && checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, 1002);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    @SuppressWarnings("deprecation")
    private void handleShareIntent(Intent intent) {
        if (intent == null || bridge == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }
        try {
            JSONArray arr = new JSONArray();
            if (Intent.ACTION_SEND.equals(action)) {
                Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null) {
                    arr.put(describePickedUri(u));
                } else if (intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                    Uri cu = intent.getClipData().getItemAt(0).getUri();
                    if (cu != null) arr.put(describePickedUri(cu));
                }
            } else {
                java.util.ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) {
                    for (Uri u : list) {
                        if (u != null) arr.put(describePickedUri(u));
                    }
                } else if (intent.getClipData() != null) {
                    int n = intent.getClipData().getItemCount();
                    for (int i = 0; i < n; i++) {
                        Uri cu = intent.getClipData().getItemAt(i).getUri();
                        if (cu != null) arr.put(describePickedUri(cu));
                    }
                }
            }
            if (arr.length() > 0) {
                bridge.enqueueSharedFiles(arr.toString());
                if (webView != null) {
                    webView.evaluateJavascript("window.__onNativeShare && window.__onNativeShare()", null);
                }
            }
            // Clear action so configuration changes don't re-trigger the same share.
            intent.setAction(Intent.ACTION_MAIN);
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySystemBarStyle();
    }

    private JSONObject describePickedUri(Uri uri) throws Exception {
        String name = "file";
        long size = -1;
        String mime = getContentResolver().getType(uri);
        if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0) {
                    String n = c.getString(nameIdx);
                    if (n != null && !n.trim().isEmpty()) name = n.trim();
                }
                int sizeIdx = c.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !c.isNull(sizeIdx)) {
                    size = c.getLong(sizeIdx);
                }
            }
        } catch (Throwable ignored) {
        }
        String uriId = bridge.registerPickedUri(uri);
        JSONObject item = new JSONObject();
        item.put("uriId", uriId);
        item.put("name", name);
        item.put("size", Math.max(0, size));
        item.put("type", mime);
        return item;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == NATIVE_UPLOAD_PICK_REQ) {
            int callId = pendingPickCallId;
            pendingPickCallId = -1;
            if (callId == -1 || bridge == null) return;
            try {
                JSONArray arr = new JSONArray();
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int n = data.getClipData().getItemCount();
                        for (int i = 0; i < n; i++) {
                            Uri u = data.getClipData().getItemAt(i).getUri();
                            if (u != null) arr.put(describePickedUri(u));
                        }
                    } else if (data.getData() != null) {
                        arr.put(describePickedUri(data.getData()));
                    }
                }
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("files", arr);
                bridge.resolveExternal(callId, res.toString());
            } catch (Exception e) {
                bridge.resolveExternal(callId, "{\"ok\":false,\"error\":\"读取选中文件失败\"}");
            }
            return;
        }
        if (requestCode != FILE_CHOOSER_REQ || filePathCallback == null) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                results = new Uri[n];
                for (int i = 0; i < n; i++) {
                    results[i] = data.getClipData().getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.evaluateJavascript("window.__onNativeResume && window.__onNativeResume()", null);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (webView != null) {
            webView.evaluateJavascript("window.__onNativeResume && window.__onNativeResume()", null);
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        dispatchJsBack();
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            try {
                Api33Back.unregister(this, backCallback);
            } catch (Throwable ignored) {
            }
            backCallback = null;
        }
        if (bridge != null) {
            bridge.shutdown();
            bridge = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
