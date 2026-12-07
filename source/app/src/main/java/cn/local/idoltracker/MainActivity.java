package cn.local.idoltracker;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.AtomicFile;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.MimeTypeMap;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.TextView;
import android.widget.VideoView;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 离线宿主 Activity。仅允许内置离线前端页面通过安全桥接访问本机私有存储与媒体选择。
 */
public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://idol.local";
    private static final int MAX_BYTES = 50 * 1024 * 1024;
    private static final int IMPORT_REQUEST = 101;
    private static final int EXPORT_REQUEST = 102;
    private static final int AVATAR_REQUEST = 103;
    private static final int PHOTO_REQUEST = 104;
    private static final int SAVE_PHOTO_REQUEST = 105;
    private static final int EXPORT_CSV_REQUEST = 106;
    private static final int MAX_LOCAL_SNAPSHOTS = 5;
    private static final long ORPHAN_MEDIA_GRACE_MS = 24L * 60 * 60 * 1000L;
    private static final int LIGHT_BG_COLOR = Color.rgb(253, 246, 248);
    private static final int DARK_BG_COLOR = Color.rgb(24, 16, 20);
    private static final Pattern SNAPSHOT_NAME_PATTERN = Pattern.compile("^snap-\\d{10,16}(?:-\\d+)?\\.json$");

    private static final Set<String> IMAGE_FIELDS = new HashSet<>(Arrays.asList(
        "image", "image_name", "photo", "photo_name", "images", "photos", "image_files",
        "image_data", "photo_data", "image_url", "photo_url", "image_path", "photo_path"
    ));
    private static final Pattern IMAGE_DATA = Pattern.compile(
        "^[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*data:image/",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern VIDEO_DATA = Pattern.compile(
        "^[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*data:video/",
        Pattern.CASE_INSENSITIVE
    );

    private final Object storageLock = new Object();
    private final ArrayList<String> pendingCallbacks = new ArrayList<>();

    private String photoToken = "";
    private String avatarToken = "";
    private int photoPickLimit = BackupArchive.MAX_ATTACHMENTS_PER_ITEM;
    private boolean photoAllowVideo = false;
    private byte[] pendingSaveBytes;
    private String pendingSaveMediaUrl = "";

    private FrameLayout rootLayout;
    private View customVideoView;
    private WebChromeClient.CustomViewCallback customVideoCallback;
    private WebView webView;
    private BackupArchive media;
    private boolean pageReady;
    private boolean chooserPending;
    private boolean isDarkAppearance;
    private long snapshotSeq = 0L;
    private static final String SNAPSHOT_INDEX_NAME = "index.json";
    private File snapshotsDir;
    private AtomicFile snapshotIndexFile;
    private JSONObject activeStateMeta;
    private AtomicFile stateFile;
    private AtomicFile previousFile;
    private AtomicFile exportFile;
    private AtomicFile exportCsvFile;

    private static final class SanitizeResult {
        final byte[] bytes;
        final boolean changed;

        SanitizeResult(byte[] bytes, boolean changed) {
            this.bytes = bytes;
            this.changed = changed;
        }
    }

    private static final class GalleryMediaSource {
        final boolean isVideo;
        final String mediaUrl;
        final byte[] inlineBytes;
        final String mime;
        final String ext;

        GalleryMediaSource(boolean isVideo, String mediaUrl, byte[] inlineBytes, String mime, String ext) {
            this.isVideo = isVideo;
            this.mediaUrl = mediaUrl;
            this.inlineBytes = inlineBytes;
            this.mime = mime;
            this.ext = ext;
        }
    }

    /**
     * 暴露从 0 字节开始的有界文件流：Chromium 的 AndroidStreamReaderURLLoader 会先读取
     * available() 作为总长度，再调用 skip() 跳转到请求起始位置，由此避免两次 seek 造成错位。
     */
    private static final class RangeWindowInputStream extends InputStream {
        private final FileInputStream wrapped;
        private final long totalLength;
        private final long limitFromZero;
        private long pos = 0L;

        RangeWindowInputStream(FileInputStream wrapped, long totalLength, long limitFromZero) {
            this.wrapped = wrapped;
            this.totalLength = Math.max(0L, totalLength);
            this.limitFromZero = Math.max(0L, Math.min(this.totalLength, limitFromZero));
        }

        @Override public int read() throws IOException {
            if (pos >= limitFromZero) return -1;
            int value = wrapped.read();
            if (value >= 0) pos++;
            return value;
        }

        @Override public int read(byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (pos >= limitFromZero) return -1;
            int capped = (int) Math.min(length, limitFromZero - pos);
            int count = wrapped.read(buffer, offset, capped);
            if (count > 0) pos += count;
            return count;
        }

        @Override public long skip(long n) throws IOException {
            if (n <= 0) return 0L;
            long remaining = limitFromZero - pos;
            if (remaining <= 0) return 0L;
            long target = Math.min(n, remaining);
            wrapped.getChannel().position(pos + target);
            pos += target;
            return target;
        }

        @Override public int available() {
            return (int) Math.min(Integer.MAX_VALUE, pos == 0L ? totalLength : Math.max(0L, limitFromZero - pos));
        }

        @Override public void close() throws IOException {
            wrapped.close();
        }
    }

    private void hideCustomVideoView() {
        if (customVideoView == null) return;
        if (rootLayout != null) rootLayout.removeView(customVideoView);
        customVideoView = null;
        if (webView != null) webView.setVisibility(View.VISIBLE);
        if (customVideoCallback != null) {
            try { customVideoCallback.onCustomViewHidden(); } catch (Exception ignored) {}
            customVideoCallback = null;
        }
    }

    private static void applySystemWindowInsets(View container) {
        container.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout()
                );
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            }
            view.setPadding(
                insets.getSystemWindowInsetLeft(),
                insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),
                insets.getSystemWindowInsetBottom()
            );
            return insets.consumeSystemWindowInsets();
        });
    }

    @SuppressWarnings("deprecation")
    private void applySystemAppearance(boolean dark) {
        isDarkAppearance = dark;
        getSharedPreferences("ui-prefs", MODE_PRIVATE).edit().putBoolean("darkMode", dark).apply();
        int bgColor = dark ? DARK_BG_COLOR : LIGHT_BG_COLOR;
        if (rootLayout != null) rootLayout.setBackgroundColor(bgColor);
        if (webView != null) webView.setBackgroundColor(bgColor);
        Window win = getWindow();
        if (win == null) return;
        win.setStatusBarColor(bgColor);
        win.setNavigationBarColor(bgColor);
        View decor = win.getDecorView();
        decor.setBackgroundColor(bgColor);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = win.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else {
            int flags = decor.getSystemUiVisibility();
            int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(dark ? (flags & ~lightFlags) : (flags | lightFlags));
        }
    }

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            media = new BackupArchive(getFilesDir());
        } catch (IOException error) {
            throw new IllegalStateException("无法初始化照片存储", error);
        }
        snapshotsDir = new File(getFilesDir(), "snapshots");
        if (!snapshotsDir.isDirectory() && !snapshotsDir.mkdirs()) {
            throw new IllegalStateException("无法创建快照目录");
        }
        snapshotIndexFile = new AtomicFile(new File(snapshotsDir, SNAPSHOT_INDEX_NAME));
        stateFile = new AtomicFile(new File(getFilesDir(), "state.json"));
        previousFile = new AtomicFile(new File(getFilesDir(), "previous-state.json"));
        exportFile = new AtomicFile(new File(getFilesDir(), "pending-export.json"));
        exportCsvFile = new AtomicFile(new File(getFilesDir(), "pending-export.csv"));

        // 仅迁移清理应用私有存储文件，不触碰外部备份或桌面端文件
        cleanStoredFile(stateFile, true);
        cleanStoredFile(previousFile, true);
        cleanStoredFile(exportFile, false);
        exportCsvFile.delete();

        chooserPending = savedInstanceState != null && savedInstanceState.getBoolean("chooserPending");
        if (savedInstanceState != null) {
            avatarToken = savedInstanceState.getString("avatarToken", "");
            photoToken = savedInstanceState.getString("photoToken", "");
            photoPickLimit = savedInstanceState.getInt("photoPickLimit", BackupArchive.MAX_ATTACHMENTS_PER_ITEM);
            photoAllowVideo = savedInstanceState.getBoolean("photoAllowVideo", false);
        }

        isDarkAppearance = getSharedPreferences("ui-prefs", MODE_PRIVATE).getBoolean("darkMode", false);
        webView = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        rootLayout = root;
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        // 适配 Android 15 强制全面屏边到边与挖孔区显示，避免系统栏和软键盘遮挡表单
        applySystemWindowInsets(root);
        setContentView(root);
        applySystemAppearance(isDarkAppearance);

        configureWebView();
        webView.loadUrl(ORIGIN + "/index.html");
        startStartupMediaCleanup();
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        WebView.setWebContentsDebuggingEnabled(false);

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }

            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customVideoView != null) {
                    if (callback != null) try { callback.onCustomViewHidden(); } catch (Exception ignored) {}
                    return;
                }
                customVideoView = view;
                customVideoCallback = callback;
                webView.setVisibility(View.GONE);
                rootLayout.addView(view, new FrameLayout.LayoutParams(-1, -1));
            }

            @Override public void onHideCustomView() {
                hideCustomVideoView();
            }

            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("偶像活动手账")
                    .setMessage(message)
                    .setPositiveButton("确定", (d, w) -> result.confirm())
                    .setNegativeButton("取消", (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .create()
                    .show();
                return true;
            }

            @Override public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("偶像活动手账")
                    .setMessage(message)
                    .setPositiveButton("知道了", (d, w) -> result.confirm())
                    .setOnCancelListener(d -> result.confirm())
                    .create()
                    .show();
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isEntryUri(request.getUrl());
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isEntryUri(Uri.parse(url));
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetResponse(request);
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (!isEntryUri(Uri.parse(url))) return;
                pageReady = true;
                for (String script : new ArrayList<>(pendingCallbacks)) view.evaluateJavascript(script, null);
                pendingCallbacks.clear();
            }
        });
    }

    private boolean isEntryUri(Uri uri) {
        String path = uri.getPath();
        return "https".equals(uri.getScheme())
            && "idol.local".equals(uri.getHost())
            && uri.getPort() == -1
            && ("/".equals(path) || "/index.html".equals(path));
    }

    private static WebResourceResponse rangeNotSatisfiable(long totalLength) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Range", "bytes */" + Math.max(0, totalLength));
        headers.put("Accept-Ranges", "bytes");
        return new WebResourceResponse("text/plain", "UTF-8", 416, "Range Not Satisfiable", headers, new ByteArrayInputStream(new byte[0]));
    }

    private File ensureVideoThumb(File videoFile) throws IOException {
        File dir = new File(getCacheDir(), "video-thumbs");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建缩略图目录");
        File thumb = new File(dir, videoFile.getName() + ".jpg");
        if (thumb.isFile() && thumb.length() > 0) return thumb;

        Bitmap frame = null;
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(videoFile.getAbsolutePath());
            frame = retriever.getFrameAtTime(100_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (frame == null) frame = retriever.getFrameAtTime(-1);
        } catch (Exception ignored) {
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }

        Bitmap target = null;
        try {
            if (frame != null && frame.getWidth() > 0 && frame.getHeight() > 0) {
                double scale = Math.min(1.0, 480.0 / Math.max(frame.getWidth(), frame.getHeight()));
                int width = Math.max(1, (int) Math.round(frame.getWidth() * scale));
                int height = Math.max(1, (int) Math.round(frame.getHeight() * scale));
                target = Bitmap.createScaledBitmap(frame, width, height, true);
            } else {
                target = Bitmap.createBitmap(320, 240, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(target);
                canvas.drawColor(Color.rgb(253, 232, 240));
                Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
                paint.setColor(Color.rgb(226, 101, 146));
                canvas.drawCircle(160, 120, 42, paint);
            }
            File temp = File.createTempFile("thumb-", ".tmp", dir);
            try (FileOutputStream out = new FileOutputStream(temp)) {
                target.compress(Bitmap.CompressFormat.JPEG, 82, out);
                out.flush();
            }
            if (!thumb.isFile() && !temp.renameTo(thumb)) {
                try (FileInputStream in = new FileInputStream(temp); FileOutputStream out = new FileOutputStream(thumb)) {
                    BackupArchive.copyStream(in, out);
                }
                temp.delete();
            } else if (temp.exists()) {
                temp.delete();
            }
            return thumb;
        } finally {
            if (target != null && target != frame) target.recycle();
            if (frame != null) frame.recycle();
        }
    }

    private WebResourceResponse assetResponse(WebResourceRequest request) {
        try {
            Uri uri = request.getUrl();
            String path = uri.getPath();
            if (!"https".equals(uri.getScheme()) || !"idol.local".equals(uri.getHost()) || uri.getPort() != -1
                || path == null || path.contains("..") || path.contains("\\") || path.contains("\0")) {
                return denied();
            }
            if (path.startsWith("/thumbs/") && path.endsWith(".jpg")) return serveVideoThumbnail(path);
            if (path.startsWith("/photos/")) return serveMediaFile(request, path);
            return serveStaticAsset(path);
        } catch (IOException error) {
            return denied();
        }
    }

    private WebResourceResponse serveVideoThumbnail(String path) throws IOException {
        String mediaName = path.substring("/thumbs/".length(), path.length() - 4);
        String mediaUrl = ORIGIN + "/photos/" + mediaName;
        if (!BackupArchive.isVideoUrl(mediaUrl)) return denied();
        File videoFile = media.resolveMediaFile(mediaUrl);
        if (!videoFile.isFile()) return denied();
        File thumbFile = ensureVideoThumb(videoFile);
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "private, max-age=3600");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Content-Length", String.valueOf(thumbFile.length()));
        return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new FileInputStream(thumbFile));
    }

    private static long[] parseByteRange(String rangeHeader, long totalLength) {
        if (rangeHeader == null || !rangeHeader.trim().toLowerCase(Locale.US).startsWith("bytes=")) return null;
        String spec = rangeHeader.trim().substring(6).split(",", 2)[0].trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return new long[]{-1, -1};
        String startText = spec.substring(0, dash).trim();
        String endText = spec.substring(dash + 1).trim();
        try {
            long start;
            long end;
            if (startText.isEmpty()) {
                if (endText.isEmpty()) return new long[]{-1, -1};
                long suffix = Long.parseLong(endText);
                if (suffix <= 0) return new long[]{-1, -1};
                start = Math.max(0L, totalLength - suffix);
                end = totalLength - 1;
            } else {
                start = Long.parseLong(startText);
                end = endText.isEmpty() ? totalLength - 1 : Math.min(totalLength - 1, Long.parseLong(endText));
            }
            if (totalLength <= 0 || start < 0 || start >= totalLength || end < start) return new long[]{-1, -1};
            return new long[]{start, end};
        } catch (NumberFormatException bad) {
            return new long[]{-1, -1};
        }
    }

    private WebResourceResponse serveMediaFile(WebResourceRequest request, String path) throws IOException {
        String photoUrl = ORIGIN + path;
        if (!BackupArchive.isPhotoUrl(photoUrl)) return denied();
        File file = media.resolveMediaFile(photoUrl);
        if (!file.isFile()) return denied();

        String mime = BackupArchive.webViewMediaMime(path);
        long totalLength = file.length();
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "private, max-age=3600");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Accept-Ranges", "bytes");
        headers.put("Access-Control-Allow-Origin", ORIGIN);
        headers.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        headers.put("Access-Control-Allow-Headers", "Range");
        headers.put("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");

        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            return new WebResourceResponse("text/plain", "UTF-8", 204, "No Content", headers, new ByteArrayInputStream(new byte[0]));
        }
        if ("HEAD".equalsIgnoreCase(request.getMethod())) {
            headers.put("Content-Length", String.valueOf(totalLength));
            return new WebResourceResponse(mime, null, 200, "OK", headers, new ByteArrayInputStream(new byte[0]));
        }

        String rangeHeader = null;
        Map<String, String> reqHeaders = request.getRequestHeaders();
        if (reqHeaders != null) {
            for (Map.Entry<String, String> entry : reqHeaders.entrySet()) {
                if ("range".equalsIgnoreCase(entry.getKey())) {
                    rangeHeader = entry.getValue();
                    break;
                }
            }
        }
        long[] range = parseByteRange(rangeHeader, totalLength);
        if (range != null) {
            if (range[0] < 0) return rangeNotSatisfiable(totalLength);
            headers.put("Content-Range", "bytes " + range[0] + "-" + range[1] + "/" + totalLength);
            // 206 响应不显式设置 Content-Length，交由 Chromium AndroidStreamReaderURLLoader 自行计算以免冲突
            return new WebResourceResponse(mime, null, 206, "Partial Content", headers, new RangeWindowInputStream(new FileInputStream(file), totalLength, range[1] + 1));
        }

        headers.put("Content-Length", String.valueOf(totalLength));
        return new WebResourceResponse(mime, null, 200, "OK", headers, new FileInputStream(file));
    }

    private WebResourceResponse serveStaticAsset(String path) throws IOException {
        if ("/".equals(path)) path = "/index.html";
        String type = path.endsWith(".html") ? "text/html"
            : path.endsWith(".js") ? "text/javascript"
            : path.endsWith(".css") ? "text/css"
            : path.endsWith(".svg") ? "image/svg+xml"
            : path.endsWith(".png") ? "image/png"
            : path.endsWith(".woff2") ? "font/woff2"
            : "application/octet-stream";
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                + "img-src 'self' data:; media-src 'self' data: blob:; font-src 'self'; "
                + "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
        );
        return new WebResourceResponse(type, "UTF-8", 200, "OK", headers, getAssets().open("www" + path));
    }

    private WebResourceResponse denied() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private static String readUtf8(InputStream stream) throws IOException {
        if (stream == null) throw new IOException("无法打开文件");
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > MAX_BYTES) throw new IOException("文件超过 50 MB，无法读取");
                output.write(buffer, 0, count);
            }
            try {
                String text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(output.toByteArray()))
                    .toString();
                return text.startsWith("\uFEFF") ? text.substring(1) : text;
            } catch (CharacterCodingException error) {
                throw new IOException("请选择 UTF-8 编码的 JSON 文件");
            }
        }
    }

    private static void writeAtomic(AtomicFile target, byte[] payload) throws IOException {
        FileOutputStream output = null;
        try {
            output = target.startWrite();
            output.write(payload);
            target.finishWrite(output);
        } catch (IOException error) {
            target.failWrite(output);
            throw error;
        }
    }

    private static boolean existsAtomic(AtomicFile file) {
        return file.getBaseFile().exists() || new File(file.getBaseFile().getPath() + ".bak").exists();
    }

    private static boolean isImageData(Object value) {
        return value instanceof String && IMAGE_DATA.matcher((String) value).find();
    }

    private static void removeObsoleteImages(Object value, JSONObject rootAssets, boolean[] changed, int depth) throws Exception {
        if (depth > 80) throw new IOException("数据嵌套过深");
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            for (int index = array.length() - 1; index >= 0; index--) {
                Object child = array.get(index);
                if (isImageData(child)) {
                    array.remove(index);
                    changed[0] = true;
                } else {
                    removeObsoleteImages(child, rootAssets, changed, depth + 1);
                }
            }
        } else if (value instanceof JSONObject) {
            JSONObject object = (JSONObject) value;
            ArrayList<String> keys = new ArrayList<>();
            object.keys().forEachRemaining(keys::add);
            for (String key : keys) {
                Object child = object.get(key);
                // 保留早期 schema-2 空 images 兼容容器，避免触发无谓重写
                if (object == rootAssets && "images".equals(key) && child instanceof JSONObject && ((JSONObject) child).length() == 0) continue;
                if ("attachments".equals(key)) {
                    validateAttachmentArray(child);
                    continue;
                }
                if ("avatar".equals(key) && child instanceof String && ((String) child).length() <= 250_000
                    && ((String) child).matches(BackupArchive.IMAGE_DATA_URL_REGEX)) {
                    continue;
                }
                if (IMAGE_FIELDS.contains(key.toLowerCase(Locale.ROOT)) || isImageData(child)) {
                    object.remove(key);
                    changed[0] = true;
                } else {
                    removeObsoleteImages(child, rootAssets, changed, depth + 1);
                }
            }
        }
    }

    private static void validateAttachmentArray(Object value) throws Exception {
        if (!(value instanceof JSONArray) || ((JSONArray) value).length() > BackupArchive.MAX_ATTACHMENTS_PER_ITEM) {
            throw new IOException("媒体列表无效");
        }
        Set<String> ids = new HashSet<>();
        JSONArray attachments = (JSONArray) value;
        for (int index = 0; index < attachments.length(); index++) {
            JSONObject mediaItem = attachments.getJSONObject(index);
            String id = mediaItem.optString("id", "");
            String data = mediaItem.optString("data", "");
            String mediaType = mediaItem.optString("media_type", "");
            boolean validImage = data.length() <= BackupArchive.MAX_IMAGE_DATA_LENGTH && data.matches(BackupArchive.IMAGE_DATA_URL_REGEX);
            boolean validVideo = data.length() <= BackupArchive.MAX_VIDEO_DATA_LENGTH && data.matches(BackupArchive.VIDEO_DATA_URL_REGEX);
            if (id.isEmpty() || id.length() > 300 || !ids.add(id)
                || (!validImage && !validVideo && !BackupArchive.isPhotoUrl(data))
                || (!mediaType.isEmpty() && !"image".equals(mediaType) && !"video".equals(mediaType))
                || mediaItem.optString("caption", "").length() > 500) {
                throw new IOException("媒体内容无效");
            }
        }
    }

    private static SanitizeResult sanitizeJsonBytesWithStatus(String json, boolean requireState) throws Exception {
        if (json == null) throw new IOException("数据为空");
        byte[] payload = json.getBytes(StandardCharsets.UTF_8);
        if (payload.length > MAX_BYTES) throw new IOException("数据超过 50 MB");
        String trimmed = json.trim();
        Object parsed;
        if (trimmed.startsWith("{")) {
            JSONObject object = new JSONObject(trimmed);
            if (requireState && !(object.opt("records") instanceof JSONArray)) throw new IOException("记录格式不正确");
            parsed = object;
        } else if (!requireState && trimmed.startsWith("[")) {
            parsed = new JSONArray(trimmed);
        } else {
            throw new IOException("不是有效的 JSON 备份");
        }
        JSONObject rootAssets = parsed instanceof JSONObject ? ((JSONObject) parsed).optJSONObject("assets") : null;
        boolean[] changed = {false};
        removeObsoleteImages(parsed, rootAssets, changed, 0);
        if (rootAssets != null && !rootAssets.has("images")) {
            rootAssets.put("images", new JSONObject());
            changed[0] = true;
        }
        return changed[0] ? new SanitizeResult(parsed.toString().getBytes(StandardCharsets.UTF_8), true) : new SanitizeResult(payload, false);
    }

    private static byte[] sanitizeJsonBytes(String json, boolean requireState) throws Exception {
        return sanitizeJsonBytesWithStatus(json, requireState).bytes;
    }

    @SuppressWarnings("deprecation")
    private long appVersionCodeValue() {
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private String storedFileSignature(AtomicFile file) {
        File base = file.getBaseFile();
        return appVersionCodeValue() + ":" + base.lastModified() + ":" + base.length();
    }

    private boolean isStoredFileCleaned(AtomicFile file) {
        if (!existsAtomic(file)) return false;
        String sigKey = "clean_sig_" + file.getBaseFile().getName();
        return storedFileSignature(file).equals(getSharedPreferences("storage-meta", MODE_PRIVATE).getString(sigKey, ""));
    }

    private void recordCleanedSignature(AtomicFile file) {
        getSharedPreferences("storage-meta", MODE_PRIVATE)
            .edit()
            .putString("clean_sig_" + file.getBaseFile().getName(), storedFileSignature(file))
            .apply();
    }

    private void cleanStoredFile(AtomicFile file, boolean requireState) {
        if (!existsAtomic(file)) return;
        if (isStoredFileCleaned(file)) return;
        synchronized (storageLock) {
            try {
                String original = readUtf8(file.openRead());
                BackupArchive.ExternalizeResult ext = media.externalizeWithStatus(original);
                SanitizeResult san = sanitizeJsonBytesWithStatus(ext.json, requireState);
                if (ext.changed || san.changed) writeAtomic(file, san.bytes);
                recordCleanedSignature(file);
            } catch (Exception ignored) {
                // 保留损坏文件以供恢复页面处理，绝不主动清空账本
            }
        }
    }

    private static long[] parseSnapshotOrderKey(String name) {
        try {
            String core = name.substring(5, name.length() - 5);
            int dash = core.indexOf('-');
            if (dash < 0) return new long[]{Long.parseLong(core), 0L};
            return new long[]{Long.parseLong(core.substring(0, dash)), Long.parseLong(core.substring(dash + 1))};
        } catch (Exception ignored) {
            return new long[]{0L, 0L};
        }
    }

    private File[] listSnapshotFilesDesc() {
        File[] files = snapshotsDir != null ? snapshotsDir.listFiles((dir, name) -> SNAPSHOT_NAME_PATTERN.matcher(name).matches()) : null;
        if (files == null || files.length == 0) return new File[0];
        Arrays.sort(files, (a, b) -> {
            long[] ka = parseSnapshotOrderKey(a.getName());
            long[] kb = parseSnapshotOrderKey(b.getName());
            int cmp = Long.compare(kb[0], ka[0]);
            return cmp != 0 ? cmp : Long.compare(kb[1], ka[1]);
        });
        return files;
    }

    private static JSONObject extractStateSummary(String jsonText) {
        JSONObject summary = new JSONObject();
        try {
            JSONObject rootObj = new JSONObject(jsonText);
            JSONArray recs = rootObj.optJSONArray("records");
            int interactions = 0;
            if (recs != null) {
                for (int i = 0; i < recs.length(); i++) {
                    JSONObject ev = recs.optJSONObject(i);
                    JSONArray items = ev != null ? ev.optJSONArray("interactions") : null;
                    if (items != null) interactions += items.length();
                }
            }
            summary.put("savedAt", rootObj.optString("updated_at", ""));
            summary.put("records", recs != null ? recs.length() : 0);
            summary.put("interactions", interactions);
        } catch (Exception ignored) {}
        return summary;
    }

    private JSONObject buildSnapshotMeta(File snap, JSONObject summary) throws JSONException {
        JSONObject meta = summary != null ? summary : extractStateSummaryFromFile(snap);
        JSONObject item = new JSONObject();
        item.put("id", snap.getName());
        item.put("savedAt", meta.optString("savedAt", ""));
        item.put("mtime", parseSnapshotOrderKey(snap.getName())[0]);
        item.put("records", meta.optInt("records", 0));
        item.put("interactions", meta.optInt("interactions", 0));
        item.put("bytes", snap.length());
        return item;
    }

    private JSONObject extractStateSummaryFromFile(File snap) {
        try {
            return extractStateSummary(readUtf8(new AtomicFile(snap).openRead()));
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private JSONArray readOrRebuildSnapshotIndexLocked() {
        File[] ordered = listSnapshotFilesDesc();
        Set<String> diskIds = new LinkedHashSet<>();
        for (File f : ordered) diskIds.add(f.getName());
        if (snapshotIndexFile != null && existsAtomic(snapshotIndexFile)) {
            try {
                JSONArray cached = new JSONArray(readUtf8(snapshotIndexFile.openRead()));
                Set<String> indexIds = new LinkedHashSet<>();
                JSONArray valid = new JSONArray();
                for (int i = 0; i < cached.length() && valid.length() < MAX_LOCAL_SNAPSHOTS; i++) {
                    JSONObject row = cached.optJSONObject(i);
                    String id = row != null ? row.optString("id", "") : "";
                    if (diskIds.contains(id) && indexIds.add(id)) valid.put(row);
                }
                if (indexIds.equals(diskIds)) return valid;
            } catch (Exception ignored) {}
        }
        JSONArray rebuilt = new JSONArray();
        for (int i = 0; i < ordered.length && i < MAX_LOCAL_SNAPSHOTS; i++) {
            try {
                rebuilt.put(buildSnapshotMeta(ordered[i], null));
            } catch (Exception ignored) {}
        }
        if (snapshotIndexFile != null) {
            try { writeAtomic(snapshotIndexFile, rebuilt.toString().getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) {}
        }
        return rebuilt;
    }

    private void saveSnapshotLocked(byte[] payload, JSONObject summary) throws IOException {
        if (snapshotsDir == null) return;
        if (!snapshotsDir.isDirectory() && !snapshotsDir.mkdirs()) throw new IOException("无法创建快照目录");
        String fileName = "snap-" + System.currentTimeMillis() + "-" + (++snapshotSeq) + ".json";
        File snapFile = new File(snapshotsDir, fileName);
        AtomicFile snapshot = new AtomicFile(snapFile);
        writeAtomic(snapshot, payload);
        File[] ordered = listSnapshotFilesDesc();
        for (int index = MAX_LOCAL_SNAPSHOTS; index < ordered.length; index++) {
            ordered[index].delete();
            new File(ordered[index].getPath() + ".bak").delete();
        }
        if (snapshotIndexFile != null) {
            try {
                JSONArray existing = readOrRebuildSnapshotIndexLocked();
                JSONArray nextIndex = new JSONArray();
                nextIndex.put(buildSnapshotMeta(snapFile, summary));
                Set<String> validNames = new HashSet<>();
                for (int i = 0; i < Math.min(ordered.length, MAX_LOCAL_SNAPSHOTS); i++) validNames.add(ordered[i].getName());
                for (int i = 0; i < existing.length() && nextIndex.length() < MAX_LOCAL_SNAPSHOTS; i++) {
                    JSONObject row = existing.optJSONObject(i);
                    String id = row != null ? row.optString("id", "") : "";
                    if (!fileName.equals(id) && validNames.contains(id)) nextIndex.put(row);
                }
                writeAtomic(snapshotIndexFile, nextIndex.toString().getBytes(StandardCharsets.UTF_8));
            } catch (Exception ignored) {}
        }
    }

    private boolean collectProtectedUrlsLocked(Set<String> outUrls) {
        boolean allReadable = true;
        if (existsAtomic(stateFile)) {
            try {
                outUrls.addAll(BackupArchive.collectMediaUrls(readUtf8(stateFile.openRead())));
            } catch (Exception error) {
                allReadable = false;
            }
        }
        if (existsAtomic(previousFile)) {
            try {
                outUrls.addAll(BackupArchive.collectMediaUrls(readUtf8(previousFile.openRead())));
            } catch (Exception error) {
                allReadable = false;
            }
        }
        for (File snap : listSnapshotFilesDesc()) {
            try {
                outUrls.addAll(BackupArchive.collectMediaUrls(readUtf8(new AtomicFile(snap).openRead())));
            } catch (Exception error) {
                allReadable = false;
            }
        }
        File[] damaged = getFilesDir().listFiles((dir, name) -> name.startsWith("damaged-state-") && name.endsWith(".json"));
        if (damaged != null) {
            for (File file : damaged) {
                try {
                    outUrls.addAll(BackupArchive.collectMediaUrls(readUtf8(new FileInputStream(file))));
                } catch (Exception ignored) {
                    // 损坏文件中的完整或部分 URL 按前缀兜底提取失败时保守禁止清理
                    allReadable = false;
                }
            }
        }
        return allReadable;
    }

    private void startStartupMediaCleanup() {
        new Thread(() -> {
            try {
                Set<String> protectedUrls = new HashSet<>();
                boolean gcSafe;
                synchronized (storageLock) {
                    gcSafe = collectProtectedUrlsLocked(protectedUrls);
                }
                if (gcSafe) {
                    media.pruneUnreferencedMedia(protectedUrls, new File(getCacheDir(), "video-thumbs"), ORPHAN_MEDIA_GRACE_MS);
                }
            } catch (Exception ignored) {}
        }, "media-gc").start();
    }

    private static String jsonResult(boolean ok, String error) {
        try {
            return new JSONObject().put("ok", ok).put("error", error == null ? "" : error).toString();
        } catch (JSONException ignored) {
            return "{\"ok\":false,\"error\":\"操作失败\"}";
        }
    }

    private void runJsCallback(String script) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (pageReady) webView.evaluateJavascript(script, null);
            else pendingCallbacks.add(script);
        });
    }

    private void notifyWebView(String message, boolean success) {
        runJsCallback("if(window.onNativeNotice)window.onNativeNotice(" + JSONObject.quote(message) + "," + success + ");");
    }

    private void notifyProgress(String action, int done, int total, long bytes, boolean finished) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", action);
            payload.put("done", done);
            payload.put("total", total);
            payload.put("bytes", bytes);
            payload.put("finished", finished);
            runJsCallback("if(window.onNativeProgress)window.onNativeProgress(" + payload.toString() + ");");
        } catch (JSONException ignored) {}
    }

    private void notifyPickedPhotos(String token, JSONArray savedUrls) {
        String quotedToken = JSONObject.quote(token);
        String payload = savedUrls == null ? "[]" : savedUrls.toString();
        String firstPhoto = (savedUrls != null && savedUrls.length() > 0) ? JSONObject.quote(savedUrls.optString(0, "")) : "null";
        runJsCallback(
            "if(window.onNativePhotos)window.onNativePhotos(" + quotedToken + "," + payload
                + ");else if(window.onNativePhoto)window.onNativePhoto(" + quotedToken + "," + firstPhoto + ");"
        );
    }

    public final class Bridge {
        @JavascriptInterface public String readState() {
            synchronized (storageLock) {
                if (!existsAtomic(stateFile)) {
                    return existsAtomic(previousFile)
                        ? "{\"__storageError\":\"主数据缺失，请从上一次保存的数据或外部备份恢复\"}"
                        : "";
                }
                try {
                    String state = readUtf8(stateFile.openRead());
                    sanitizeJsonBytes(state, true);
                    activeStateMeta = extractStateSummary(state);
                    return state;
                } catch (Exception error) {
                    // 返回非空错误哨兵，防止损坏数据被误判为全新空白安装
                    try {
                        return new JSONObject().put("__storageError", "本机数据读取失败，请从备份恢复：" + error.getMessage()).toString();
                    } catch (JSONException ignored) {
                        return "{\"__storageError\":\"本机数据读取失败\"}";
                    }
                }
            }
        }

        @JavascriptInterface public String readPreviousState() {
            synchronized (storageLock) {
                if (!existsAtomic(previousFile)) return "";
                try {
                    return readUtf8(previousFile.openRead());
                } catch (Exception error) {
                    notifyWebView("无法读取上一次保存的数据：" + error.getMessage(), false);
                    return "";
                }
            }
        }

        @JavascriptInterface public String writeState(String json) {
            synchronized (storageLock) {
                try {
                    BackupArchive.ExternalizeResult ext = media.externalizeWithStatus(json);
                    SanitizeResult san = sanitizeJsonBytesWithStatus(ext.json, true);
                    String cleanJson = new String(san.bytes, StandardCharsets.UTF_8);
                    media.commitStaged(cleanJson);
                    if (existsAtomic(stateFile)) {
                        byte[] previousBytes = null;
                        JSONObject previousSummary = activeStateMeta;
                        if (isStoredFileCleaned(stateFile) && stateFile.getBaseFile().isFile()) {
                            try {
                                previousBytes = stateFile.readFully();
                            } catch (Exception ignored) {
                                previousBytes = null;
                            }
                        }
                        if (previousBytes == null) {
                            try {
                                String previousRaw = readUtf8(stateFile.openRead());
                                previousBytes = sanitizeJsonBytes(previousRaw, true);
                                previousSummary = extractStateSummary(new String(previousBytes, StandardCharsets.UTF_8));
                            } catch (Exception invalidOld) {
                                previousBytes = null;
                            }
                        }
                        if (previousBytes != null) {
                            writeAtomic(previousFile, previousBytes);
                            recordCleanedSignature(previousFile);
                            saveSnapshotLocked(previousBytes, previousSummary);
                        } else {
                            // 单独封存损坏的旧主文件，避免覆盖最后一份已知正常的 previous-state
                            Files.copy(
                                stateFile.getBaseFile().toPath(),
                                new File(getFilesDir(), "damaged-state-" + System.currentTimeMillis() + ".json").toPath()
                            );
                        }
                    }
                    writeAtomic(stateFile, san.bytes);
                    recordCleanedSignature(stateFile);
                    activeStateMeta = extractStateSummary(cleanJson);
                    JSONObject response = new JSONObject();
                    response.put("ok", true);
                    if (ext.changed || san.changed) response.put("state", new JSONObject(cleanJson));
                    return response.toString();
                } catch (Exception error) {
                    return jsonResult(false, "保存失败：" + error.getMessage());
                }
            }
        }

        @JavascriptInterface public void setSystemAppearance(boolean dark) {
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) applySystemAppearance(dark);
            });
        }

        @JavascriptInterface public String listSnapshots() {
            synchronized (storageLock) {
                return readOrRebuildSnapshotIndexLocked().toString();
            }
        }

        @JavascriptInterface public String readSnapshot(String id) {
            if (id == null || !SNAPSHOT_NAME_PATTERN.matcher(id).matches()) return "";
            synchronized (storageLock) {
                File snap = new File(snapshotsDir, id);
                if (!snap.isFile()) return "";
                try {
                    return readUtf8(new AtomicFile(snap).openRead());
                } catch (Exception error) {
                    notifyWebView("无法读取历史快照：" + error.getMessage(), false);
                    return "";
                }
            }
        }

        @JavascriptInterface public String getStorageStats() {
            synchronized (storageLock) {
                try {
                    Set<String> protectedUrls = new HashSet<>();
                    boolean gcSafe = collectProtectedUrlsLocked(protectedUrls);
                    JSONObject report = media.inspectStorage(protectedUrls, new File(getCacheDir(), "video-thumbs"));
                    report.put("snapshotCount", listSnapshotFilesDesc().length);
                    report.put("gcSafe", gcSafe);
                    report.put("ok", true);
                    return report.toString();
                } catch (Exception error) {
                    return jsonResult(false, "统计存储失败：" + error.getMessage());
                }
            }
        }

        @JavascriptInterface public String cleanupUnusedMedia() {
            synchronized (storageLock) {
                try {
                    Set<String> protectedUrls = new HashSet<>();
                    boolean gcSafe = collectProtectedUrlsLocked(protectedUrls);
                    if (!gcSafe) return jsonResult(false, "存在待恢复的异常数据文件，暂不清理媒体文件");
                    File thumbDir = new File(getCacheDir(), "video-thumbs");
                    JSONObject cleaned = media.pruneUnreferencedMedia(protectedUrls, thumbDir, 0L);
                    JSONObject stats = media.inspectStorage(protectedUrls, thumbDir);
                    stats.put("snapshotCount", listSnapshotFilesDesc().length);
                    stats.put("gcSafe", true);
                    cleaned.put("ok", true);
                    cleaned.put("stats", stats);
                    return cleaned.toString();
                } catch (Exception error) {
                    return jsonResult(false, "清理失败：" + error.getMessage());
                }
            }
        }

        @JavascriptInterface public void exportCsv(String csvContent, String suggestedFileName) {
            final byte[] payload;
            try {
                if (csvContent == null || csvContent.isEmpty()) throw new IOException("CSV 内容为空");
                payload = csvContent.getBytes(StandardCharsets.UTF_8);
                if (payload.length > MAX_BYTES) throw new IOException("CSV 文件超过 50 MB");
            } catch (Exception error) {
                notifyWebView("无法导出表格：" + error.getMessage(), false);
                return;
            }
            final String cleanName = (suggestedFileName == null ? "" : suggestedFileName.trim())
                .replaceAll("[\\\\/:*?\"<>|]", "-");
            final String fileName = cleanName.isEmpty()
                ? "偶像活动账单-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".csv"
                : (cleanName.toLowerCase(Locale.US).endsWith(".csv") ? cleanName : cleanName + ".csv");
            runOnUiThread(() -> {
                if (chooserPending) {
                    notifyWebView("请先完成当前文件选择", false);
                    return;
                }
                try {
                    synchronized (storageLock) { writeAtomic(exportCsvFile, payload); }
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("text/csv");
                    intent.putExtra(Intent.EXTRA_TITLE, fileName);
                    intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                    chooserPending = true;
                    startActivityForResult(intent, EXPORT_CSV_REQUEST);
                } catch (Exception error) {
                    chooserPending = false;
                    exportCsvFile.delete();
                    notifyWebView("无法打开保存位置：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public String getSeed() {
            try {
                return readUtf8(getAssets().open("seed-backup.json"));
            } catch (IOException error) {
                notifyWebView("内置迁移数据读取失败：" + error.getMessage(), false);
                return "";
            }
        }

        @JavascriptInterface public void exportBackup(String json) {
            final byte[] payload;
            if (json != null && json.trim().startsWith("[")) {
                notifyWebView("已停止导出桌面兼容记录，请导出完整手机备份", false);
                return;
            }
            try {
                payload = sanitizeJsonBytes(media.externalize(json), true);
            } catch (Exception error) {
                notifyWebView("无法导出：" + error.getMessage(), false);
                return;
            }
            runOnUiThread(() -> {
                if (chooserPending) {
                    notifyWebView("请先完成当前文件选择", false);
                    return;
                }
                try {
                    synchronized (storageLock) { writeAtomic(exportFile, payload); }
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("application/zip");
                    intent.putExtra(Intent.EXTRA_TITLE, "偶像活动备份-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".zip");
                    chooserPending = true;
                    startActivityForResult(intent, EXPORT_REQUEST);
                } catch (Exception error) {
                    chooserPending = false;
                    exportFile.delete();
                    notifyWebView("无法打开保存位置：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public void pickAvatar(String token) {
            runOnUiThread(() -> {
                if (chooserPending) {
                    notifyWebView("请先完成当前文件选择", false);
                    return;
                }
                try {
                    avatarToken = token;
                    chooserPending = true;
                    launchAlbumPicker(AVATAR_REQUEST, 1, false);
                } catch (Exception error) {
                    chooserPending = false;
                    notifyWebView("无法选择头像：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public long lastExportTime() {
            return getSharedPreferences("backup-info", MODE_PRIVATE).getLong("lastExport", 0);
        }

        @JavascriptInterface public void pickPhoto(String token) {
            pickMedia(token, 1, false);
        }

        @JavascriptInterface public void pickPhotos(String token, int maxCount) {
            pickMedia(token, maxCount, false);
        }

        @JavascriptInterface public void pickMedia(String token, int maxCount, boolean allowVideo) {
            final int limit = Math.max(1, Math.min(BackupArchive.MAX_ATTACHMENTS_PER_ITEM, maxCount));
            runOnUiThread(() -> {
                if (chooserPending) {
                    notifyPickedPhotos(token, null);
                    notifyWebView("请先完成当前文件选择", false);
                    return;
                }
                try {
                    photoToken = token;
                    photoPickLimit = limit;
                    photoAllowVideo = allowVideo;
                    chooserPending = true;
                    launchAlbumPicker(PHOTO_REQUEST, limit, allowVideo);
                } catch (Exception error) {
                    chooserPending = false;
                    notifyPickedPhotos(token, null);
                    notifyWebView("无法选择" + (allowVideo ? "照片或视频" : "照片") + "：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public void importBackup() {
            runOnUiThread(() -> {
                if (chooserPending) {
                    notifyWebView("请先完成当前文件选择", false);
                    return;
                }
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                    chooserPending = true;
                    startActivityForResult(intent, IMPORT_REQUEST);
                } catch (ActivityNotFoundException error) {
                    chooserPending = false;
                    notifyWebView("系统未提供文件选择器", false);
                }
            });
        }

        @JavascriptInterface public void playVideo(String source, String title) {
            final String trimmed = source == null ? "" : source.trim();
            if (trimmed.isEmpty()) {
                notifyWebView("没有可播放的视频", false);
                return;
            }
            runOnUiThread(() -> showNativeVideoDialog(trimmed, title));
        }

        @JavascriptInterface public void savePhotoToGallery(String source) {
            final String trimmed = source == null ? "" : source.trim();
            if (trimmed.isEmpty()) {
                notifyWebView("没有可保存的照片或视频", false);
                return;
            }
            new Thread(() -> {
                try {
                    GalleryMediaSource mediaSource = resolveGalleryMediaSource(trimmed);
                    String fileName = "idol-recorder-" + new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date()) + "." + mediaSource.ext;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        saveMediaToStore(mediaSource, fileName);
                    } else {
                        requestLegacyDocumentSave(mediaSource, fileName);
                    }
                } catch (Exception error) {
                    notifyWebView("保存失败：" + error.getMessage(), false);
                }
            }, "photo-save").start();
        }
    }

    private void showNativeVideoDialog(String source, String title) {
        if (BackupArchive.isPhotoUrl(source)) {
            try {
                File targetFile = media.resolveMediaFile(source);
                if (!targetFile.isFile() || targetFile.length() == 0) throw new IOException("视频文件不存在");
                presentNativeVideoDialog(targetFile, source, title, null);
            } catch (Exception error) {
                notifyWebView("无法播放视频：" + error.getMessage(), false);
            }
            return;
        }
        if (!VIDEO_DATA.matcher(source).find()) {
            notifyWebView("无法播放视频：不支持的视频来源", false);
            return;
        }
        new Thread(() -> {
            File tempFile = null;
            try {
                int prefixEnd = source.toLowerCase(Locale.ROOT).indexOf(";base64,");
                if (prefixEnd < 0) throw new IOException("视频数据格式无效");
                byte[] bytes = Base64.decode(source.substring(prefixEnd + ";base64,".length()), Base64.DEFAULT);
                tempFile = File.createTempFile("play-", ".mp4", getCacheDir());
                try (FileOutputStream out = new FileOutputStream(tempFile)) {
                    out.write(bytes);
                    out.flush();
                }
                final File prepared = tempFile;
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) {
                        prepared.delete();
                        return;
                    }
                    presentNativeVideoDialog(prepared, source, title, prepared);
                });
            } catch (Exception error) {
                if (tempFile != null && tempFile.exists()) tempFile.delete();
                notifyWebView("无法播放视频：" + error.getMessage(), false);
            }
        }, "video-prep").start();
    }

    private void presentNativeVideoDialog(File targetFile, String rawSource, String title, File cleanupTemp) {
        try {
            Dialog dialog = new Dialog(MainActivity.this, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
            LinearLayout root = new LinearLayout(MainActivity.this);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setBackgroundColor(Color.BLACK);
            applySystemWindowInsets(root);

            LinearLayout bar = new LinearLayout(MainActivity.this);
            bar.setOrientation(LinearLayout.HORIZONTAL);
            bar.setGravity(Gravity.CENTER_VERTICAL);
            int pad = Math.round(14 * getResources().getDisplayMetrics().density);
            bar.setPadding(pad, pad, pad, pad);

            TextView label = new TextView(MainActivity.this);
            label.setText(title == null || title.trim().isEmpty() ? "视频播放" : title);
            label.setTextColor(Color.WHITE);
            label.setTextSize(15);
            label.setLayoutParams(new LinearLayout.LayoutParams(0, -2, 1f));

            Button saveBtn = new Button(MainActivity.this);
            saveBtn.setText("保存");
            saveBtn.setTextColor(Color.WHITE);
            saveBtn.setBackgroundColor(Color.rgb(92, 46, 68));
            saveBtn.setOnClickListener(v -> new Bridge().savePhotoToGallery(rawSource));

            Button closeBtn = new Button(MainActivity.this);
            closeBtn.setText("关闭");
            closeBtn.setTextColor(Color.WHITE);
            closeBtn.setBackgroundColor(Color.rgb(66, 36, 50));
            LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(-2, -2);
            closeLp.setMarginStart(Math.round(8 * getResources().getDisplayMetrics().density));
            closeBtn.setLayoutParams(closeLp);
            closeBtn.setOnClickListener(v -> dialog.dismiss());
            bar.addView(label);
            bar.addView(saveBtn);
            bar.addView(closeBtn);

            FrameLayout stage = new FrameLayout(MainActivity.this);
            VideoView videoView = new VideoView(MainActivity.this);
            FrameLayout.LayoutParams vlp = new FrameLayout.LayoutParams(-1, -1);
            vlp.gravity = Gravity.CENTER;
            stage.addView(videoView, vlp);

            MediaController controller = new MediaController(MainActivity.this);
            controller.setAnchorView(stage);
            videoView.setMediaController(controller);
            stage.setOnClickListener(v -> controller.show(3000));
            videoView.setVideoPath(targetFile.getAbsolutePath());
            videoView.setOnPreparedListener(mp -> {
                mp.setLooping(false);
                videoView.start();
                controller.show(3000);
            });
            videoView.setOnErrorListener((mp, what, extra) -> {
                notifyWebView("该视频格式暂无法解码播放（error " + what + "）", false);
                dialog.dismiss();
                return true;
            });

            root.addView(bar, new LinearLayout.LayoutParams(-1, -2));
            root.addView(stage, new LinearLayout.LayoutParams(-1, 0, 1f));
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            dialog.setContentView(root);
            dialog.setOnDismissListener(d -> {
                try { videoView.stopPlayback(); } catch (Exception ignored) {}
                if (cleanupTemp != null && cleanupTemp.exists()) cleanupTemp.delete();
            });
            dialog.show();
            Window win = dialog.getWindow();
            if (win != null) win.setLayout(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        } catch (Exception error) {
            if (cleanupTemp != null && cleanupTemp.exists()) cleanupTemp.delete();
            notifyWebView("无法播放视频：" + error.getMessage(), false);
        }
    }

    private GalleryMediaSource resolveGalleryMediaSource(String source) throws IOException {
        if (BackupArchive.isPhotoUrl(source)) {
            boolean isVideo = BackupArchive.isVideoUrl(source);
            File file = media.resolveMediaFile(source);
            if (!file.isFile() || file.length() == 0) throw new IOException("媒体文件不存在或为空");
            String lowerUrl = source.toLowerCase(Locale.ROOT);
            if (isVideo) {
                String ext = extractExtensionFromText(lowerUrl);
                if (!BackupArchive.isSupportedVideoExtension(ext)) ext = "mp4";
                return new GalleryMediaSource(true, source, null, BackupArchive.galleryVideoMime(ext), ext);
            }
            byte[] head = new byte[12];
            int headLen;
            try (InputStream probe = media.open(source)) { headLen = probe.read(head); }
            if ((headLen >= 8 && head[0] == (byte) 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47) || lowerUrl.endsWith(".png")) {
                return new GalleryMediaSource(false, source, null, "image/png", "png");
            }
            if ((headLen >= 12 && head[0] == 'R' && head[1] == 'I' && head[2] == 'F' && head[3] == 'F'
                && head[8] == 'W' && head[9] == 'E' && head[10] == 'B' && head[11] == 'P') || lowerUrl.endsWith(".webp")) {
                return new GalleryMediaSource(false, source, null, "image/webp", "webp");
            }
            return new GalleryMediaSource(false, source, null, "image/jpeg", "jpg");
        }

        boolean isVideoData = VIDEO_DATA.matcher(source).find();
        boolean isImageData = !isVideoData && IMAGE_DATA.matcher(source).find();
        if (!isVideoData && !isImageData) throw new IOException("不支持的媒体来源");

        String lower = source.toLowerCase(Locale.ROOT);
        String prefix = isVideoData ? "data:video/" : "data:image/";
        int colon = lower.indexOf(prefix);
        int prefixEnd = lower.indexOf(";base64,", colon);
        if (colon < 0 || prefixEnd < colon) throw new IOException(isVideoData ? "不支持的视频编码格式" : "不支持的照片编码格式");
        String subType = lower.substring(colon + prefix.length(), prefixEnd);

        String mime;
        String ext;
        if (isVideoData) {
            if (!Arrays.asList("mp4", "webm", "quicktime", "x-matroska", "3gpp").contains(subType)) {
                throw new IOException("不支持的视频格式：" + subType);
            }
            ext = BackupArchive.normalizeVideoExtension(subType);
            mime = BackupArchive.galleryVideoMime(ext);
        } else {
            if ("png".equals(subType)) { mime = "image/png"; ext = "png"; }
            else if ("webp".equals(subType)) { mime = "image/webp"; ext = "webp"; }
            else if ("jpeg".equals(subType) || "jpg".equals(subType)) { mime = "image/jpeg"; ext = "jpg"; }
            else throw new IOException("不支持的照片格式：" + subType);
        }

        byte[] bytes = Base64.decode(source.substring(prefixEnd + ";base64,".length()), Base64.DEFAULT);
        if (bytes == null || bytes.length == 0) throw new IOException(isVideoData ? "视频数据为空" : "照片数据为空");
        return new GalleryMediaSource(isVideoData, "", bytes, mime, ext);
    }

    private void saveMediaToStore(GalleryMediaSource mediaSource, String fileName) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mediaSource.mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, (mediaSource.isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/IdolRecorder");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri collection = mediaSource.isVideo
            ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri inserted = getContentResolver().insert(collection, values);
        if (inserted == null) throw new IOException("无法写入系统相册");

        try {
            try (OutputStream out = getContentResolver().openOutputStream(inserted)) {
                if (out == null) throw new IOException("无法打开相册输出流");
                if (!mediaSource.mediaUrl.isEmpty()) {
                    try (InputStream srcStream = media.open(mediaSource.mediaUrl)) {
                        BackupArchive.copyStream(srcStream, out);
                    }
                } else {
                    out.write(mediaSource.inlineBytes);
                }
                out.flush();
            }
            ContentValues ready = new ContentValues();
            ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContentResolver().update(inserted, ready, null, null);
        } catch (Exception writeError) {
            getContentResolver().delete(inserted, null, null);
            throw writeError;
        }
        notifyWebView(mediaSource.isVideo ? "已保存到系统相册 Movies/IdolRecorder" : "已保存到系统相册 Pictures/IdolRecorder", true);
    }

    private void requestLegacyDocumentSave(GalleryMediaSource mediaSource, String fileName) {
        runOnUiThread(() -> {
            if (chooserPending) {
                notifyWebView("请先完成当前文件操作", false);
                return;
            }
            try {
                pendingSaveBytes = mediaSource.inlineBytes;
                pendingSaveMediaUrl = mediaSource.mediaUrl;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mediaSource.mime);
                intent.putExtra(Intent.EXTRA_TITLE, fileName);
                intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                chooserPending = true;
                startActivityForResult(intent, SAVE_PHOTO_REQUEST);
            } catch (Exception error) {
                chooserPending = false;
                pendingSaveBytes = null;
                pendingSaveMediaUrl = "";
                notifyWebView("无法打开保存窗口：" + error.getMessage(), false);
            }
        });
    }

    private Bitmap decodeSampledBitmap(Uri uri, int maxSidePx, String decodeError) throws IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(input, null, bounds);
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("无法读取图片");
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / options.inSampleSize > maxSidePx) options.inSampleSize *= 2;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap source;
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            source = BitmapFactory.decodeStream(input, null, options);
        }
        if (source == null) throw new IOException(decodeError);
        return source;
    }

    private Bitmap applyExifOrientation(Uri uri, Bitmap source) {
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input != null) {
                orientation = new ExifInterface(input).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            }
        } catch (IOException ignored) {}

        Matrix matrix = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrix.setScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_180: matrix.setRotate(180); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: matrix.setScale(1, -1); break;
            case ExifInterface.ORIENTATION_TRANSPOSE: matrix.setRotate(90); matrix.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_90: matrix.setRotate(90); break;
            case ExifInterface.ORIENTATION_TRANSVERSE: matrix.setRotate(270); matrix.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_270: matrix.setRotate(270); break;
            default: break;
        }
        return matrix.isIdentity() ? source : Bitmap.createBitmap(source, 0, 0, source.getWidth(), source.getHeight(), matrix, true);
    }

    private String avatarData(Uri uri) throws IOException {
        Bitmap decoded;
        try {
            decoded = decodeSampledBitmap(uri, 1024, "无法解码头像");
        } catch (IOException error) {
            if ("无法读取图片".equals(error.getMessage())) throw new IOException("无法读取图片，请选择 JPG、PNG 或 WebP");
            throw error;
        }
        Bitmap oriented = applyExifOrientation(uri, decoded);
        Bitmap target = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888);
        try {
            Canvas canvas = new Canvas(target);
            canvas.drawColor(Color.WHITE);
            int size = Math.min(oriented.getWidth(), oriented.getHeight());
            int left = (oriented.getWidth() - size) / 2;
            int top = (oriented.getHeight() - size) / 2;
            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
            canvas.drawBitmap(oriented, new Rect(left, top, left + size, top + size), new Rect(0, 0, 256, 256), paint);
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            target.compress(Bitmap.CompressFormat.JPEG, 85, output);
            return "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } finally {
            if (oriented != decoded) oriented.recycle();
            decoded.recycle();
            target.recycle();
        }
    }

    private String photoData(Uri uri) throws IOException {
        Bitmap source = decodeSampledBitmap(uri, 2048, "无法解码照片");
        Bitmap rotated = source;
        Bitmap target = null;
        try {
            rotated = applyExifOrientation(uri, source);
            double scale = Math.min(1.0, 1280.0 / Math.max(rotated.getWidth(), rotated.getHeight()));
            int width = Math.max(1, (int) Math.round(rotated.getWidth() * scale));
            int height = Math.max(1, (int) Math.round(rotated.getHeight() * scale));
            target = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(target);
            canvas.drawColor(Color.WHITE);
            canvas.drawBitmap(rotated, null, new Rect(0, 0, width, height), new Paint(Paint.FILTER_BITMAP_FLAG));

            ByteArrayOutputStream output = new ByteArrayOutputStream();
            int quality = 85;
            do {
                output.reset();
                target.compress(Bitmap.CompressFormat.JPEG, quality, output);
                quality -= 10;
            } while (output.size() > 450_000 && quality >= 35);
            if (output.size() > 500_000) throw new IOException("照片压缩后仍过大，请选择较小的图片");
            return "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } finally {
            if (target != null) target.recycle();
            if (rotated != source) rotated.recycle();
            source.recycle();
        }
    }

    private Intent buildMediaDocumentIntent(String action, int maxCount, boolean allowVideo) {
        Intent intent = new Intent(action);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(allowVideo ? "*/*" : "image/*");
        if (allowVideo) intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
        intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        if (maxCount > 1) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        return intent;
    }

    private void launchAlbumPicker(int requestCode, int maxCount, boolean allowVideo) {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                Intent picker = new Intent(MediaStore.ACTION_PICK_IMAGES);
                if (!allowVideo) picker.setType("image/*");
                if (maxCount > 1) {
                    picker.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.min(maxCount, MediaStore.getPickImagesMaxLimit()));
                }
                startActivityForResult(picker, requestCode);
                return;
            } catch (ActivityNotFoundException | IllegalArgumentException ignored) {}
        }
        if (!allowVideo) {
            try {
                Intent gallery = new Intent(Intent.ACTION_PICK);
                gallery.setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*");
                if (maxCount > 1) gallery.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(gallery, requestCode);
                return;
            } catch (ActivityNotFoundException ignored) {}
        }
        try {
            startActivityForResult(buildMediaDocumentIntent(Intent.ACTION_GET_CONTENT, maxCount, allowVideo), requestCode);
            return;
        } catch (ActivityNotFoundException ignored) {}
        startActivityForResult(buildMediaDocumentIntent(Intent.ACTION_OPEN_DOCUMENT, maxCount, allowVideo), requestCode);
    }

    private static String extractExtensionFromText(String text) {
        if (text == null) return "";
        int dot = text.lastIndexOf('.');
        if (dot >= 0 && dot + 1 < text.length()) {
            String tail = text.substring(dot + 1).toLowerCase(Locale.US);
            if (tail.matches("[a-z0-9]{2,5}")) return tail;
        }
        return "";
    }

    private String displayNameExtension(Uri uri) {
        if (uri == null) return "";
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) return extractExtensionFromText(cursor.getString(0));
        } catch (Exception ignored) {}
        return "";
    }

    private String sniffContainerExt(Uri uri) {
        if (uri == null) return "";
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return "";
            byte[] head = new byte[16];
            int n = in.read(head);
            if (n >= 12 && head[4] == 'f' && head[5] == 't' && head[6] == 'y' && head[7] == 'p') {
                String brand = new String(head, 8, 4, StandardCharsets.US_ASCII).toLowerCase(Locale.US);
                if (brand.startsWith("qt")) return "mov";
                if (brand.startsWith("3gp")) return "3gp";
                if (brand.startsWith("m4v")) return "m4v";
                return "mp4";
            }
            if (n >= 4 && head[0] == 0x1A && head[1] == 0x45 && head[2] == (byte) 0xDF && head[3] == (byte) 0xA3) {
                return "mkv";
            }
        } catch (Exception ignored) {}
        return "";
    }

    private String uriExtension(Uri uri) {
        if (uri == null) return "";
        String byColumn = displayNameExtension(uri);
        if (!byColumn.isEmpty()) return byColumn;
        String byPath = extractExtensionFromText(uri.getPath());
        if (!byPath.isEmpty()) return byPath;
        String fromUrl = MimeTypeMap.getFileExtensionFromUrl(uri.toString());
        if (fromUrl != null && !fromUrl.isEmpty()) return fromUrl.toLowerCase(Locale.US);
        return sniffContainerExt(uri);
    }

    private boolean isVideoUri(Uri uri) {
        if (uri == null) return false;
        String mime = getContentResolver().getType(uri);
        if (mime != null && mime.toLowerCase(Locale.US).startsWith("video/")) return true;
        return BackupArchive.isSupportedVideoExtension(uriExtension(uri));
    }

    private String videoExtForUri(Uri uri) {
        String mime = getContentResolver().getType(uri);
        if (mime != null) {
            String lower = mime.toLowerCase(Locale.US);
            if (lower.contains("webm")) return "webm";
            if (lower.contains("quicktime")) return "mov";
            if (lower.contains("matroska")) return "mkv";
            if (lower.contains("3gpp")) return "3gp";
            if (lower.contains("m4v")) return "m4v";
            if (lower.contains("mp4")) return "mp4";
        }
        String ext = uriExtension(uri);
        return BackupArchive.isSupportedVideoExtension(ext) ? ext : "mp4";
    }

    private static ArrayList<Uri> collectPickedUris(Intent data) {
        ArrayList<Uri> uris = new ArrayList<>();
        if (data == null) return uris;
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri itemUri = clip.getItemAt(i).getUri();
                if (itemUri != null && !uris.contains(itemUri)) uris.add(itemUri);
            }
        }
        if (uris.isEmpty() && data.getData() != null) uris.add(data.getData());
        return uris;
    }

    private void handleSaveMediaResult(Uri uri) throws IOException {
        byte[] bytes = pendingSaveBytes;
        String mediaUrl = pendingSaveMediaUrl;
        pendingSaveBytes = null;
        pendingSaveMediaUrl = "";
        if ((bytes == null || bytes.length == 0) && mediaUrl.isEmpty()) throw new IOException("没有待保存的媒体数据");
        try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
            if (output == null) throw new IOException("无法打开目标文件");
            if (!mediaUrl.isEmpty()) {
                try (InputStream srcStream = media.open(mediaUrl)) {
                    BackupArchive.copyStream(srcStream, output);
                }
            } else {
                output.write(bytes);
            }
            output.flush();
        }
        notifyWebView("已保存到本地", true);
    }

    private void handlePickedMediaResult(ArrayList<Uri> pickedUris, int limit, boolean allowVideo) throws Exception {
        JSONArray saved = new JSONArray();
        int skipped = 0;
        int videoCount = 0;
        int count = Math.min(pickedUris.size(), limit);
        for (int i = 0; i < count; i++) {
            try {
                Uri itemUri = pickedUris.get(i);
                if (isVideoUri(itemUri)) {
                    if (!allowVideo) { skipped++; continue; }
                    try (InputStream in = getContentResolver().openInputStream(itemUri)) {
                        saved.put(media.saveVideo(in, videoExtForUri(itemUri)));
                        videoCount++;
                    }
                } else {
                    saved.put(media.savePhoto(photoData(itemUri)));
                }
            } catch (Exception itemError) {
                skipped++;
            }
        }
        if (saved.length() == 0 && skipped > 0) throw new IOException(allowVideo ? "无法读取所选照片或视频" : "无法读取所选照片");
        if (pickedUris.size() > limit) skipped += pickedUris.size() - limit;
        if (skipped > 0) {
            notifyWebView("已添加 " + saved.length() + (videoCount > 0 ? " 项媒体（" : " 张照片（") + skipped + " 项超出上限、不支持或无法读取）", true);
        } else if (videoCount > 0) {
            notifyWebView("已添加 " + saved.length() + " 项媒体", true);
        } else if (saved.length() > 1) {
            notifyWebView("已添加 " + saved.length() + " 张照片", true);
        }
        notifyPickedPhotos(photoToken, saved);
    }

    private void handlePickedAvatarResult(Uri uri) throws IOException {
        String avatar = avatarData(uri);
        runJsCallback("if(window.onNativeAvatar)window.onNativeAvatar(" + JSONObject.quote(avatarToken) + "," + JSONObject.quote(avatar) + ");");
    }

    private void handleImportBackupResult(Uri uri) throws Exception {
        long[] lastEmit = {0L};
        try {
            String raw = media.importBackup(getContentResolver().openInputStream(uri), getCacheDir(), (done, total, bytes) -> {
                long now = System.currentTimeMillis();
                if (done == 0 || done == total || now - lastEmit[0] >= 120L) {
                    lastEmit[0] = now;
                    notifyProgress("import", done, total, bytes, false);
                }
            });
            String content = new String(sanitizeJsonBytes(raw, false), StandardCharsets.UTF_8);
            runJsCallback("if(window.onNativeImport)window.onNativeImport(" + JSONObject.quote(content) + ");");
        } finally {
            notifyProgress("import", 0, 0, 0L, true);
        }
    }

    private void handleExportBackupResult(Uri uri) throws Exception {
        long[] lastEmit = {0L};
        try {
            byte[] payload;
            synchronized (storageLock) { payload = sanitizeJsonBytes(readUtf8(exportFile.openRead()), true); }
            try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException("无法打开目标文件");
                media.exportArchive(new String(payload, StandardCharsets.UTF_8), output, (done, total, bytes) -> {
                    long now = System.currentTimeMillis();
                    if (done == 0 || done == total || now - lastEmit[0] >= 120L) {
                        lastEmit[0] = now;
                        notifyProgress("export", done, total, bytes, false);
                    }
                });
                output.flush();
            }
            synchronized (storageLock) { exportFile.delete(); }
            long exportedAt = System.currentTimeMillis();
            getSharedPreferences("backup-info", MODE_PRIVATE).edit().putLong("lastExport", exportedAt).apply();
            runJsCallback("if(window.onNativeExported)window.onNativeExported(" + exportedAt + ");");
            notifyWebView("备份已导出", true);
        } finally {
            notifyProgress("export", 0, 0, 0L, true);
        }
    }

    private void handleExportCsvResult(Uri uri) throws Exception {
        byte[] payload;
        synchronized (storageLock) {
            try (InputStream in = exportCsvFile.openRead(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                BackupArchive.copyStream(in, out);
                payload = out.toByteArray();
            }
        }
        try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
            if (output == null) throw new IOException("无法打开目标文件");
            output.write(payload);
            output.flush();
        }
        synchronized (storageLock) { exportCsvFile.delete(); }
        notifyWebView("CSV 表格已导出", true);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != IMPORT_REQUEST && requestCode != EXPORT_REQUEST && requestCode != AVATAR_REQUEST
            && requestCode != PHOTO_REQUEST && requestCode != SAVE_PHOTO_REQUEST && requestCode != EXPORT_CSV_REQUEST) {
            return;
        }
        final ArrayList<Uri> pickedUris = resultCode == RESULT_OK ? collectPickedUris(data) : new ArrayList<>();
        if (resultCode != RESULT_OK || pickedUris.isEmpty()) {
            chooserPending = false;
            if (requestCode == EXPORT_REQUEST) exportFile.delete();
            if (requestCode == EXPORT_CSV_REQUEST) exportCsvFile.delete();
            if (requestCode == SAVE_PHOTO_REQUEST) { pendingSaveBytes = null; pendingSaveMediaUrl = ""; }
            if (requestCode == PHOTO_REQUEST) {
                photoAllowVideo = false;
                notifyPickedPhotos(photoToken, null);
            }
            String cancelMsg = requestCode == SAVE_PHOTO_REQUEST ? "已取消保存"
                : requestCode == PHOTO_REQUEST ? "已取消选择媒体"
                : requestCode == AVATAR_REQUEST ? "已取消选择头像"
                : (requestCode == EXPORT_REQUEST || requestCode == EXPORT_CSV_REQUEST) ? "已取消导出" : "已取消导入";
            notifyWebView(cancelMsg, false);
            return;
        }

        final Uri primaryUri = pickedUris.get(0);
        final int limit = Math.max(1, Math.min(BackupArchive.MAX_ATTACHMENTS_PER_ITEM, photoPickLimit));
        final boolean allowVideo = photoAllowVideo;
        if (requestCode == PHOTO_REQUEST) photoAllowVideo = false;

        new Thread(() -> {
            try {
                if (requestCode == SAVE_PHOTO_REQUEST) handleSaveMediaResult(primaryUri);
                else if (requestCode == PHOTO_REQUEST) handlePickedMediaResult(pickedUris, limit, allowVideo);
                else if (requestCode == AVATAR_REQUEST) handlePickedAvatarResult(primaryUri);
                else if (requestCode == IMPORT_REQUEST) handleImportBackupResult(primaryUri);
                else if (requestCode == EXPORT_CSV_REQUEST) handleExportCsvResult(primaryUri);
                else handleExportBackupResult(primaryUri);
            } catch (Exception error) {
                if (requestCode == SAVE_PHOTO_REQUEST) { pendingSaveBytes = null; pendingSaveMediaUrl = ""; }
                if (requestCode == PHOTO_REQUEST) notifyPickedPhotos(photoToken, null);
                String failPrefix = requestCode == SAVE_PHOTO_REQUEST ? "保存照片失败："
                    : requestCode == PHOTO_REQUEST ? "照片读取失败："
                    : requestCode == AVATAR_REQUEST ? "头像读取失败："
                    : requestCode == IMPORT_REQUEST ? "导入失败：" : "导出失败：";
                notifyWebView(failPrefix + error.getMessage(), false);
            } finally {
                runOnUiThread(() -> chooserPending = false);
            }
        }, "backup-file-io").start();
    }

    @Override protected void onSaveInstanceState(Bundle outState) {
        outState.putBoolean("chooserPending", chooserPending);
        outState.putString("avatarToken", avatarToken);
        outState.putString("photoToken", photoToken);
        outState.putInt("photoPickLimit", photoPickLimit);
        outState.putBoolean("photoAllowVideo", photoAllowVideo);
        super.onSaveInstanceState(outState);
    }

    @Override public void onBackPressed() {
        if (customVideoView != null) {
            hideCustomVideoView();
            return;
        }
        if (!pageReady) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript("typeof window.onNativeBack==='function' ? !!window.onNativeBack() : false", value -> {
            if (!"true".equals(value)) {
                new AlertDialog.Builder(this)
                    .setMessage("退出偶像活动手账？已保存的数据会保留。")
                    .setNegativeButton("继续使用", null)
                    .setPositiveButton("退出", (dialog, which) -> finish())
                    .show();
            }
        });
    }

    @Override protected void onDestroy() {
        hideCustomVideoView();
        if (webView != null) {
            webView.removeJavascriptInterface("AndroidBridge");
            webView.destroy();
        }
        super.onDestroy();
    }
}
