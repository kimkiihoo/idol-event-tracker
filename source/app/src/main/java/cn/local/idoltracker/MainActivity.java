package cn.local.idoltracker;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.media.MediaMetadataRetriever;
import android.util.Base64;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.AtomicFile;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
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
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** Offline UI. Only packaged assets are reachable from the bridge-enabled WebView. */
public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://idol.local";
    private static final int MAX_BYTES = 50 * 1024 * 1024;
    private static final int IMPORT_REQUEST = 101;
    private static final int EXPORT_REQUEST = 102;
    private static final int AVATAR_REQUEST = 103;
    private static final int PHOTO_REQUEST = 104;
    private static final int SAVE_PHOTO_REQUEST = 105;
    private String photoToken = "";
    private String avatarToken = "";
    private int photoPickLimit = 20;
    private boolean photoAllowVideo = false;
    private byte[] pendingSaveBytes;
    private String pendingSaveMediaUrl = "";
    private String pendingSaveMime = "";
    private static final Set<String> IMAGE_FIELDS = new HashSet<>(Arrays.asList(
        "image", "image_name", "photo", "photo_name", "images", "photos", "image_files",
        "image_data", "photo_data", "image_url", "photo_url", "image_path", "photo_path"));
    private static final Pattern IMAGE_DATA = Pattern.compile(
        "^[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*data:image/", Pattern.CASE_INSENSITIVE);
    private static final Pattern VIDEO_DATA = Pattern.compile(
        "^[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*data:video/", Pattern.CASE_INSENSITIVE);
    private final Object storageLock = new Object();
    private final ArrayList<String> pendingCallbacks = new ArrayList<>();
    private FrameLayout rootLayout;
    private View customVideoView;
    private WebChromeClient.CustomViewCallback customVideoCallback;
    private WebView webView;
    private BackupArchive media;
    private boolean pageReady;
    private boolean chooserPending;
    private AtomicFile stateFile;
    private AtomicFile previousFile;
    private AtomicFile exportFile;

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

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try { media=new BackupArchive(getFilesDir()); } catch(IOException error) { throw new IllegalStateException("无法初始化照片存储",error); }
        stateFile = new AtomicFile(new File(getFilesDir(), "state.json"));
        previousFile = new AtomicFile(new File(getFilesDir(), "previous-state.json"));
        exportFile = new AtomicFile(new File(getFilesDir(), "pending-export.json"));
        // Upgrade only app-owned JSON files. External backups and desktop data stay untouched.
        cleanStoredFile(stateFile, true);
        cleanStoredFile(previousFile, true);
        cleanStoredFile(exportFile, false);
        chooserPending = savedInstanceState != null && savedInstanceState.getBoolean("chooserPending");
        if (savedInstanceState != null) {avatarToken = savedInstanceState.getString("avatarToken", "");photoToken=savedInstanceState.getString("photoToken", "");photoPickLimit=savedInstanceState.getInt("photoPickLimit", 20);photoAllowVideo=savedInstanceState.getBoolean("photoAllowVideo", false);}
        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(253,246,248));
        FrameLayout root = new FrameLayout(this);
        rootLayout = root;
        root.addView(webView, new FrameLayout.LayoutParams(-1,-1));
        // Android 15 enforces edge-to-edge. Keep system bars and keyboard outside the form.
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(root);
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
            @Override public boolean onJsConfirm(WebView view, String url, String message, android.webkit.JsResult result) {
                AlertDialog dialog = new AlertDialog.Builder(MainActivity.this)
                    .setTitle("偶像活动手账")
                    .setMessage(message)
                    .setPositiveButton("确定", (d, w) -> result.confirm())
                    .setNegativeButton("取消", (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .create();
                dialog.show();
                return true;
            }
            @Override public boolean onJsAlert(WebView view, String url, String message, android.webkit.JsResult result) {
                AlertDialog dialog = new AlertDialog.Builder(MainActivity.this)
                    .setTitle("偶像活动手账")
                    .setMessage(message)
                    .setPositiveButton("知道了", (d, w) -> result.confirm())
                    .setOnCancelListener(d -> result.confirm())
                    .create();
                dialog.show();
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isEntry(request.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isEntry(Uri.parse(url));
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetResponse(request);
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (!isEntry(Uri.parse(url))) return;
                pageReady = true;
                for (String callback : new ArrayList<>(pendingCallbacks)) view.evaluateJavascript(callback, null);
                pendingCallbacks.clear();
            }
        });
        webView.loadUrl(ORIGIN + "/index.html");
    }

    private boolean isEntry(Uri uri) {
        String path = uri.getPath();
        return "https".equals(uri.getScheme()) && "idol.local".equals(uri.getHost())
            && uri.getPort() == -1 && ("/".equals(path) || "/index.html".equals(path));
    }

    private static String mediaMime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v") || lower.endsWith(".mov")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".3gp")) return "video/3gpp";
        return "image/jpeg";
    }

    private static WebResourceResponse rangeNotSatisfiable(long totalLength) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Range", "bytes */" + Math.max(0, totalLength));
        headers.put("Accept-Ranges", "bytes");
        return new WebResourceResponse("text/plain", "UTF-8", 416, "Range Not Satisfiable", headers, new ByteArrayInputStream(new byte[0]));
    }

    /**
     * Exposes an un-seeked file stream starting at byte 0 so Chromium's AndroidStreamReaderURLLoader
     * can query totalLength via available() and perform O(1) channel skip() without double-seeking.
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
        @Override public int available() throws IOException {
            return (int) Math.min(Integer.MAX_VALUE, pos == 0L ? totalLength : Math.max(0L, limitFromZero - pos));
        }
        @Override public void close() throws IOException {
            wrapped.close();
        }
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
            frame = retriever.getFrameAtTime(100000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (frame == null) frame = retriever.getFrameAtTime(-1);
        } catch (Exception ignored) {
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
        Bitmap target = null;
        try {
            if (frame != null && frame.getWidth() > 0 && frame.getHeight() > 0) {
                double scale = Math.min(1.0, 480.0 / Math.max(frame.getWidth(), frame.getHeight()));
                int w = Math.max(1, (int) Math.round(frame.getWidth() * scale));
                int h = Math.max(1, (int) Math.round(frame.getHeight() * scale));
                target = Bitmap.createScaledBitmap(frame, w, h, true);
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
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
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
                || path == null || path.contains("..") || path.contains("\\") || path.contains("\0")) return denied();
            if (path.startsWith("/thumbs/") && path.endsWith(".jpg")) {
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
            if (path.startsWith("/photos/")) {
                String photoUrl = ORIGIN + path;
                if (!BackupArchive.isPhotoUrl(photoUrl)) return denied();
                File file = media.resolveMediaFile(photoUrl);
                if (!file.isFile()) return denied();
                String mime = mediaMime(path);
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
                        if ("range".equalsIgnoreCase(entry.getKey())) { rangeHeader = entry.getValue(); break; }
                    }
                }
                if (rangeHeader != null && rangeHeader.trim().toLowerCase(Locale.US).startsWith("bytes=")) {
                    String spec = rangeHeader.trim().substring(6).split(",", 2)[0].trim();
                    int dash = spec.indexOf('-');
                    if (dash < 0) return rangeNotSatisfiable(totalLength);
                    String a = spec.substring(0, dash).trim(), b = spec.substring(dash + 1).trim();
                    long start, end;
                    try {
                        if (a.isEmpty()) {
                            if (b.isEmpty()) return rangeNotSatisfiable(totalLength);
                            long suffix = Long.parseLong(b);
                            if (suffix <= 0) return rangeNotSatisfiable(totalLength);
                            start = Math.max(0L, totalLength - suffix);
                            end = totalLength - 1;
                        } else {
                            start = Long.parseLong(a);
                            end = b.isEmpty() ? totalLength - 1 : Math.min(totalLength - 1, Long.parseLong(b));
                        }
                    } catch (NumberFormatException bad) {
                        return rangeNotSatisfiable(totalLength);
                    }
                    if (totalLength <= 0 || start < 0 || start >= totalLength || end < start) return rangeNotSatisfiable(totalLength);
                    FileInputStream fis = new FileInputStream(file);
                    headers.put("Content-Range", "bytes " + start + "-" + end + "/" + totalLength);
                    // Omit Content-Length on 206 so Chromium's AndroidStreamReaderURLLoader populates it without conflict.
                    return new WebResourceResponse(mime, null, 206, "Partial Content", headers, new RangeWindowInputStream(fis, totalLength, end + 1));
                }
                headers.put("Content-Length", String.valueOf(totalLength));
                return new WebResourceResponse(mime, null, 200, "OK", headers, new FileInputStream(file));
            }
            if ("/".equals(path)) path = "/index.html";
            String type = path.endsWith(".html") ? "text/html" : path.endsWith(".js") ? "text/javascript" :
                path.endsWith(".css") ? "text/css" : path.endsWith(".svg") ? "image/svg+xml" :
                path.endsWith(".png") ? "image/png" : path.endsWith(".woff2") ? "font/woff2" : "application/octet-stream";
            Map<String,String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                + "img-src 'self' data:; media-src 'self' data: blob:; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
            return new WebResourceResponse(type, "UTF-8", 200, "OK", headers, getAssets().open("www" + path));
        } catch (IOException error) { return denied(); }
    }

    private WebResourceResponse denied() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", new HashMap<>(),
            new ByteArrayInputStream(new byte[0]));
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
                String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(output.toByteArray())).toString();
                return text.startsWith("\uFEFF") ? text.substring(1) : text;
            } catch (CharacterCodingException error) { throw new IOException("请选择 UTF-8 编码的 JSON 文件"); }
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

    private static boolean imageData(Object value) {
        return value instanceof String && IMAGE_DATA.matcher((String) value).find();
    }

    private static void removeImages(Object value, JSONObject rootAssets, boolean[] changed, int depth) throws Exception {
        if (depth > 80) throw new IOException("数据嵌套过深");
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            for (int index = array.length() - 1; index >= 0; index--) {
                Object child = array.get(index);
                if (imageData(child)) { array.remove(index); changed[0] = true; }
                else removeImages(child, rootAssets, changed, depth + 1);
            }
        } else if (value instanceof JSONObject) {
            JSONObject object = (JSONObject) value;
            ArrayList<String> keys = new ArrayList<>();
            object.keys().forEachRemaining(keys::add);
            for (String key : keys) {
                Object child = object.get(key);
                // Keep the existing empty schema-2 compatibility container without rewriting it.
                if (object == rootAssets && "images".equals(key) && child instanceof JSONObject
                    && ((JSONObject) child).length() == 0) continue;
                if ("attachments".equals(key)) { validatePhotos(child); continue; }
                if ("avatar".equals(key) && child instanceof String && ((String) child).length() <= 250000
                    && ((String) child).matches("data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}")) continue;
                if (IMAGE_FIELDS.contains(key.toLowerCase(Locale.ROOT)) || imageData(child)) {
                    object.remove(key);
                    changed[0] = true;
                } else removeImages(child, rootAssets, changed, depth + 1);
            }
        }
    }

    private static void validatePhotos(Object value) throws Exception {
        if (!(value instanceof JSONArray) || ((JSONArray)value).length() > 20) throw new IOException("媒体列表无效");
        Set<String> ids = new HashSet<>();
        JSONArray photos=(JSONArray)value;
        for(int index=0;index<photos.length();index++){
            JSONObject photo=photos.getJSONObject(index);
            String id=photo.optString("id", ""),data=photo.optString("data", ""),mediaType=photo.optString("media_type","");
            boolean validImage = data.length() <= 700000 && data.matches("data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}");
            boolean validVideo = data.length() <= 15000000 && data.matches("data:video/(?:mp4|webm|quicktime|x-matroska|3gpp);base64,[A-Za-z0-9+/]+={0,2}");
            if(id.isEmpty()||id.length()>300||!ids.add(id)||(!validImage&&!validVideo&&!BackupArchive.isPhotoUrl(data))||(!mediaType.isEmpty()&&!"image".equals(mediaType)&&!"video".equals(mediaType))||photo.optString("caption", "").length()>500)throw new IOException("媒体内容无效");
        }
    }

    private static byte[] jsonBytes(String json, boolean requireState) throws Exception {
        if (json == null) throw new IOException("数据为空");
        byte[] payload = json.getBytes(StandardCharsets.UTF_8);
        if (payload.length > MAX_BYTES) throw new IOException("数据超过 50 MB");
        String value = json.trim();
        Object parsed;
        if (value.startsWith("{")) {
            JSONObject object = new JSONObject(value);
            if (requireState && !(object.opt("records") instanceof JSONArray)) throw new IOException("记录格式不正确");
            parsed = object;
        } else if (!requireState && value.startsWith("[")) { parsed = new JSONArray(value); }
        else throw new IOException("不是有效的 JSON 备份");
        JSONObject rootAssets = parsed instanceof JSONObject ? ((JSONObject) parsed).optJSONObject("assets") : null;
        boolean[] changed = {false};
        removeImages(parsed, rootAssets, changed, 0);
        if (rootAssets != null && !rootAssets.has("images")) {
            rootAssets.put("images", new JSONObject());
            changed[0] = true;
        }
        return changed[0] ? parsed.toString().getBytes(StandardCharsets.UTF_8) : payload;
    }

    private void cleanStoredFile(AtomicFile file, boolean requireState) {
        if (!existsAtomic(file)) return;
        synchronized (storageLock) {
            try {
                String original = readUtf8(file.openRead());
                byte[] clean = jsonBytes(media.externalize(original), requireState);
                if (!original.equals(new String(clean, StandardCharsets.UTF_8))) writeAtomic(file, clean);
            } catch (Exception ignored) {
                // Preserve damaged originals for the existing recovery path; never clear the ledger.
            }
        }
    }

    private static String result(boolean ok, String error) {
        try { return new JSONObject().put("ok", ok).put("error", error == null ? "" : error).toString(); }
        catch (JSONException ignored) { return "{\"ok\":false,\"error\":\"操作失败\"}"; }
    }

    private void callback(String script) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (pageReady) webView.evaluateJavascript(script, null); else pendingCallbacks.add(script);
        });
    }

    private void notice(String message, boolean success) {
        callback("if(window.onNativeNotice)window.onNativeNotice(" + JSONObject.quote(message) + "," + success + ");");
    }

    public final class Bridge {
        @JavascriptInterface public String readState() {
            synchronized (storageLock) {
                if (!existsAtomic(stateFile)) return existsAtomic(previousFile)
                    ? "{\"__storageError\":\"主数据缺失，请从上一次保存的数据或外部备份恢复\"}" : "";
                try {
                    String state = readUtf8(stateFile.openRead());
                    jsonBytes(state, true);
                    return state;
                } catch (Exception error) {
                    // Nonempty sentinel prevents a damaged database from becoming a fresh installation.
                    try { return new JSONObject().put("__storageError", "本机数据读取失败，请从备份恢复：" + error.getMessage()).toString(); }
                    catch (JSONException ignored) { return "{\"__storageError\":\"本机数据读取失败\"}"; }
                }
            }
        }

        @JavascriptInterface public String readPreviousState() {
            synchronized (storageLock) {
                if (!existsAtomic(previousFile)) return "";
                try { return readUtf8(previousFile.openRead()); }
                catch (Exception error) { notice("无法读取上一次保存的数据：" + error.getMessage(), false); return ""; }
            }
        }

        @JavascriptInterface public String writeState(String json) {
            synchronized (storageLock) {
                try {
                    byte[] payload = jsonBytes(media.externalize(json), true);
                    media.commitStaged(new String(payload,StandardCharsets.UTF_8));
                    if (existsAtomic(stateFile)) {
                        String old = null;
                        try { old = readUtf8(stateFile.openRead()); jsonBytes(old, true); }
                        catch (Exception invalidOld) { old = null; }
                        if (old != null) writeAtomic(previousFile, jsonBytes(old, true));
                        else {
                            // Preserve damaged bytes separately; never replace the last known previous copy with them.
                            java.nio.file.Files.copy(stateFile.getBaseFile().toPath(),
                                new File(getFilesDir(), "damaged-state-" + System.currentTimeMillis() + ".json").toPath());
                        }
                    }
                    writeAtomic(stateFile, payload);
                    JSONObject response=new JSONObject();response.put("ok",true);response.put("state",new JSONObject(new String(payload,StandardCharsets.UTF_8)));return response.toString();
                } catch (Exception error) { return result(false, "保存失败：" + error.getMessage()); }
            }
        }

        @JavascriptInterface public String getSeed() {
            try { return readUtf8(getAssets().open("seed-backup.json")); }
            catch (IOException error) {
                notice("内置迁移数据读取失败：" + error.getMessage(), false);
                return "";
            }
        }

        @JavascriptInterface public void exportBackup(String json) {
            final byte[] payload;
            if (json != null && json.trim().startsWith("[")) { notice("已停止导出桌面兼容记录，请导出完整手机备份", false); return; }
            try { payload = jsonBytes(media.externalize(json), true); }
            catch (Exception error) { notice("无法导出：" + error.getMessage(), false); return; }
            runOnUiThread(() -> {
                if (chooserPending) { notice("请先完成当前文件选择", false); return; }
                try {
                    synchronized (storageLock) { writeAtomic(exportFile, payload); }
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("application/zip");
                    intent.putExtra(Intent.EXTRA_TITLE, "偶像活动备份-"
                        + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".zip");
                    chooserPending = true;
                    startActivityForResult(intent, EXPORT_REQUEST);
                } catch (Exception error) {
                    chooserPending = false;
                    exportFile.delete();
                    notice("无法打开保存位置：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public void pickAvatar(String token) {
            runOnUiThread(() -> {
                if (chooserPending) { notice("请先完成当前文件选择", false); return; }
                try {
                    avatarToken = token;
                    chooserPending = true;
                    launchAlbumPicker(AVATAR_REQUEST, 1, false);
                } catch (Exception error) {
                    chooserPending = false;
                    notice("无法选择头像：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public long lastExportTime() {
            return getSharedPreferences("backup-info",MODE_PRIVATE).getLong("lastExport",0);
        }
        @JavascriptInterface public void pickPhoto(String token) {
            pickMedia(token, 1, false);
        }
        @JavascriptInterface public void pickPhotos(String token, int maxCount) {
            pickMedia(token, maxCount, false);
        }
        @JavascriptInterface public void pickMedia(String token, int maxCount, boolean allowVideo) {
            final int limit = Math.max(1, Math.min(20, maxCount));
            runOnUiThread(()->{
                if(chooserPending){
                    callback("if(window.onNativePhotos)window.onNativePhotos("+JSONObject.quote(token)+",[]);else if(window.onNativePhoto)window.onNativePhoto("+JSONObject.quote(token)+",null);");
                    notice("请先完成当前文件选择",false);
                    return;
                }
                try{
                    photoToken=token;
                    photoPickLimit=limit;
                    photoAllowVideo=allowVideo;
                    chooserPending=true;
                    launchAlbumPicker(PHOTO_REQUEST, limit, allowVideo);
                }catch(Exception error){
                    chooserPending=false;
                    callback("if(window.onNativePhotos)window.onNativePhotos("+JSONObject.quote(token)+",[]);else if(window.onNativePhoto)window.onNativePhoto("+JSONObject.quote(token)+",null);");
                    notice("无法选择"+(allowVideo?"照片或视频":"照片")+"："+error.getMessage(),false);
                }
            });
        }

        @JavascriptInterface public void importBackup() {
            runOnUiThread(() -> {
                if (chooserPending) { notice("请先完成当前文件选择", false); return; }
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                    chooserPending = true;
                    startActivityForResult(intent, IMPORT_REQUEST);
                } catch (ActivityNotFoundException error) {
                    chooserPending = false;
                    notice("系统未提供文件选择器", false);
                }
            });
        }

        @JavascriptInterface public void playVideo(String source, String title) {
            final String trimmed = source == null ? "" : source.trim();
            if (trimmed.isEmpty()) { notice("没有可播放的视频", false); return; }
            runOnUiThread(() -> {
                try {
                    File targetFile;
                    boolean tempPlayFile = false;
                    if (BackupArchive.isPhotoUrl(trimmed)) {
                        targetFile = media.resolveMediaFile(trimmed);
                        if (!targetFile.isFile() || targetFile.length() == 0) throw new IOException("视频文件不存在");
                    } else if (VIDEO_DATA.matcher(trimmed).find()) {
                        int prefixEnd = trimmed.toLowerCase(Locale.ROOT).indexOf(";base64,");
                        if (prefixEnd < 0) throw new IOException("视频数据格式无效");
                        byte[] bytes = Base64.decode(trimmed.substring(prefixEnd + ";base64,".length()), Base64.DEFAULT);
                        targetFile = File.createTempFile("play-", ".mp4", getCacheDir());
                        tempPlayFile = true;
                        try (FileOutputStream out = new FileOutputStream(targetFile)) { out.write(bytes); out.flush(); }
                    } else {
                        throw new IOException("不支持的视频来源");
                    }
                    final File cleanupTemp = tempPlayFile ? targetFile : null;
                    Dialog dialog = new Dialog(MainActivity.this, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
                    LinearLayout root = new LinearLayout(MainActivity.this);
                    root.setOrientation(LinearLayout.VERTICAL);
                    root.setBackgroundColor(Color.BLACK);
                    root.setOnApplyWindowInsetsListener((view, insets) -> {
                        view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                            insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
                        return insets.consumeSystemWindowInsets();
                    });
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
                    Button closeBtn = new Button(MainActivity.this);
                    closeBtn.setText("关闭");
                    closeBtn.setTextColor(Color.WHITE);
                    closeBtn.setBackgroundColor(Color.rgb(66, 36, 50));
                    closeBtn.setOnClickListener(v -> dialog.dismiss());
                    bar.addView(label);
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
                        notice("该视频格式暂无法解码播放（error " + what + "）", false);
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
                    notice("无法播放视频：" + error.getMessage(), false);
                }
            });
        }

        @JavascriptInterface public void savePhotoToGallery(String source) {
            final String trimmed = source == null ? "" : source.trim();
            if (trimmed.isEmpty()) { notice("没有可保存的照片或视频", false); return; }
            new Thread(() -> {
                try {
                    boolean isVideo = false;
                    byte[] bytes = null;
                    String mediaUrl = "";
                    String mime;
                    String ext;
                    if (BackupArchive.isPhotoUrl(trimmed)) {
                        mediaUrl = trimmed;
                        isVideo = BackupArchive.isVideoUrl(trimmed);
                        File file = media.resolveMediaFile(trimmed);
                        if (!file.isFile() || file.length() == 0) throw new IOException("媒体文件不存在或为空");
                        String lowerUrl = trimmed.toLowerCase(Locale.ROOT);
                        if (isVideo) {
                            if (lowerUrl.endsWith(".webm")) { mime = "video/webm"; ext = "webm"; }
                            else if (lowerUrl.endsWith(".mov")) { mime = "video/quicktime"; ext = "mov"; }
                            else if (lowerUrl.endsWith(".mkv")) { mime = "video/x-matroska"; ext = "mkv"; }
                            else if (lowerUrl.endsWith(".3gp")) { mime = "video/3gpp"; ext = "3gp"; }
                            else if (lowerUrl.endsWith(".m4v")) { mime = "video/mp4"; ext = "m4v"; }
                            else { mime = "video/mp4"; ext = "mp4"; }
                        } else {
                            byte[] head = new byte[12];
                            int headLen;
                            try (InputStream probe = media.open(trimmed)) { headLen = probe.read(head); }
                            if ((headLen >= 8 && head[0] == (byte) 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47) || lowerUrl.endsWith(".png")) {
                                mime = "image/png"; ext = "png";
                            } else if ((headLen >= 12 && head[0] == 'R' && head[1] == 'I' && head[2] == 'F' && head[3] == 'F' && head[8] == 'W' && head[9] == 'E' && head[10] == 'B' && head[11] == 'P') || lowerUrl.endsWith(".webp")) {
                                mime = "image/webp"; ext = "webp";
                            } else {
                                mime = "image/jpeg"; ext = "jpg";
                            }
                        }
                    } else if (VIDEO_DATA.matcher(trimmed).find()) {
                        isVideo = true;
                        String lower = trimmed.toLowerCase(Locale.ROOT);
                        int colon = lower.indexOf("data:video/");
                        int prefixEnd = lower.indexOf(";base64,", colon);
                        if (colon < 0 || prefixEnd < colon) throw new IOException("不支持的视频编码格式");
                        String sub = lower.substring(colon + "data:video/".length(), prefixEnd);
                        if ("mp4".equals(sub)) { mime = "video/mp4"; ext = "mp4"; }
                        else if ("webm".equals(sub)) { mime = "video/webm"; ext = "webm"; }
                        else if ("quicktime".equals(sub)) { mime = "video/quicktime"; ext = "mov"; }
                        else if ("x-matroska".equals(sub)) { mime = "video/x-matroska"; ext = "mkv"; }
                        else if ("3gpp".equals(sub)) { mime = "video/3gpp"; ext = "3gp"; }
                        else throw new IOException("不支持的视频格式：" + sub);
                        bytes = Base64.decode(trimmed.substring(prefixEnd + ";base64,".length()), Base64.DEFAULT);
                        if (bytes == null || bytes.length == 0) throw new IOException("视频数据为空");
                    } else if (IMAGE_DATA.matcher(trimmed).find()) {
                        String lower = trimmed.toLowerCase(Locale.ROOT);
                        int colon = lower.indexOf("data:image/");
                        int prefixEnd = lower.indexOf(";base64,", colon);
                        if (colon < 0 || prefixEnd < colon) throw new IOException("不支持的照片编码格式");
                        String sub = lower.substring(colon + "data:image/".length(), prefixEnd);
                        if ("png".equals(sub)) { mime = "image/png"; ext = "png"; }
                        else if ("webp".equals(sub)) { mime = "image/webp"; ext = "webp"; }
                        else if ("jpeg".equals(sub) || "jpg".equals(sub)) { mime = "image/jpeg"; ext = "jpg"; }
                        else throw new IOException("不支持的照片格式：" + sub);
                        bytes = Base64.decode(trimmed.substring(prefixEnd + ";base64,".length()), Base64.DEFAULT);
                        if (bytes == null || bytes.length == 0) throw new IOException("照片数据为空");
                    } else {
                        throw new IOException("不支持的媒体来源");
                    }
                    String fileName = "idol-recorder-" + new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date()) + "." + ext;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, (isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/IdolRecorder");
                        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                        Uri collection = isVideo
                            ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                            : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                        Uri inserted = getContentResolver().insert(collection, values);
                        if (inserted == null) throw new IOException("无法写入系统相册");
                        try {
                            try (OutputStream out = getContentResolver().openOutputStream(inserted)) {
                                if (out == null) throw new IOException("无法打开相册输出流");
                                if (!mediaUrl.isEmpty()) {
                                    try (InputStream srcStream = media.open(mediaUrl)) {
                                        byte[] buf = new byte[65536];
                                        int n;
                                        while ((n = srcStream.read(buf)) != -1) out.write(buf, 0, n);
                                    }
                                } else {
                                    out.write(bytes);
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
                        notice(isVideo ? "已保存到系统相册 Movies/IdolRecorder" : "已保存到系统相册 Pictures/IdolRecorder", true);
                    } else {
                        final byte[] inlineBytes = bytes;
                        final String saveUrl = mediaUrl;
                        runOnUiThread(() -> {
                            if (chooserPending) { notice("请先完成当前文件操作", false); return; }
                            try {
                                pendingSaveBytes = inlineBytes;
                                pendingSaveMediaUrl = saveUrl;
                                pendingSaveMime = mime;
                                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                                intent.addCategory(Intent.CATEGORY_OPENABLE);
                                intent.setType(mime);
                                intent.putExtra(Intent.EXTRA_TITLE, fileName);
                                intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                                chooserPending = true;
                                startActivityForResult(intent, SAVE_PHOTO_REQUEST);
                            } catch (Exception error) {
                                chooserPending = false;
                                pendingSaveBytes = null;
                                pendingSaveMediaUrl = "";
                                notice("无法打开保存窗口：" + error.getMessage(), false);
                            }
                        });
                    }
                } catch (Exception error) {
                    notice("保存失败：" + error.getMessage(), false);
                }
            }, "photo-save").start();
        }
    }

    private String avatarData(Uri uri) throws IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(input, null, bounds);
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("无法读取图片，请选择 JPG、PNG 或 WebP");
        BitmapFactory.Options options = new BitmapFactory.Options();
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / sample > 1024) sample *= 2;
        options.inSampleSize = sample;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap source;
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            source = BitmapFactory.decodeStream(input, null, options);
        }
        if (source == null) throw new IOException("无法解码头像");
        Bitmap target = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888);
        try {
            Canvas canvas = new Canvas(target);
            canvas.drawColor(Color.WHITE);
            int size = Math.min(source.getWidth(), source.getHeight());
            int left = (source.getWidth() - size) / 2, top = (source.getHeight() - size) / 2;
            android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG);
            canvas.drawBitmap(source, new Rect(left, top, left + size, top + size), new Rect(0, 0, 256, 256), paint);
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            target.compress(Bitmap.CompressFormat.JPEG, 85, output);
            return "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } finally { source.recycle(); target.recycle(); }
    }

    private String photoData(Uri uri) throws IOException {
        BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
        try(InputStream input=getContentResolver().openInputStream(uri)){BitmapFactory.decodeStream(input,null,bounds);}
        if(bounds.outWidth<=0||bounds.outHeight<=0)throw new IOException("无法读取图片");
        BitmapFactory.Options options=new BitmapFactory.Options();options.inSampleSize=1;
        while(Math.max(bounds.outWidth,bounds.outHeight)/options.inSampleSize>2048)options.inSampleSize*=2;
        options.inPreferredConfig=Bitmap.Config.ARGB_8888;
        Bitmap source;
        try(InputStream input=getContentResolver().openInputStream(uri)){source=BitmapFactory.decodeStream(input,null,options);}
        if(source==null)throw new IOException("无法解码照片");
        Bitmap rotated=source,target=null;
        try{
            int orientation=1;
            try(InputStream input=getContentResolver().openInputStream(uri)){orientation=new android.media.ExifInterface(input).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION,1);}catch(IOException ignored){}
            android.graphics.Matrix matrix=new android.graphics.Matrix();
            switch(orientation){case 2:matrix.setScale(-1,1);break;case 3:matrix.setRotate(180);break;case 4:matrix.setScale(1,-1);break;case 5:matrix.setRotate(90);matrix.postScale(-1,1);break;case 6:matrix.setRotate(90);break;case 7:matrix.setRotate(270);matrix.postScale(-1,1);break;case 8:matrix.setRotate(270);break;default:break;}
            if(!matrix.isIdentity())rotated=Bitmap.createBitmap(source,0,0,source.getWidth(),source.getHeight(),matrix,true);
            double scale=Math.min(1.0,1280.0/Math.max(rotated.getWidth(),rotated.getHeight()));
            int width=Math.max(1,(int)Math.round(rotated.getWidth()*scale)),height=Math.max(1,(int)Math.round(rotated.getHeight()*scale));
            target=Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888);Canvas canvas=new Canvas(target);canvas.drawColor(Color.WHITE);
            canvas.drawBitmap(rotated,null,new Rect(0,0,width,height),new android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG));
            ByteArrayOutputStream output=new ByteArrayOutputStream();int quality=85;
            do{output.reset();target.compress(Bitmap.CompressFormat.JPEG,quality,output);quality-=10;}while(output.size()>450000&&quality>=35);
            if(output.size()>500000)throw new IOException("照片压缩后仍过大，请选择较小的图片");
            return "data:image/jpeg;base64,"+Base64.encodeToString(output.toByteArray(),Base64.NO_WRAP);
        }finally{if(target!=null)target.recycle();if(rotated!=source)rotated.recycle();source.recycle();}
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
            Intent content = new Intent(Intent.ACTION_GET_CONTENT);
            content.setType(allowVideo ? "*/*" : "image/*");
            if (allowVideo) content.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
            content.addCategory(Intent.CATEGORY_OPENABLE);
            content.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            if (maxCount > 1) content.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(content, requestCode);
            return;
        } catch (ActivityNotFoundException ignored) {}
        Intent document = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        document.addCategory(Intent.CATEGORY_OPENABLE);
        document.setType(allowVideo ? "*/*" : "image/*");
        if (allowVideo) document.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
        document.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        if (maxCount > 1) document.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        startActivityForResult(document, requestCode);
    }

    private String displayNameExtension(Uri uri) {
        if (uri == null) return "";
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null) {
                    int dot = name.lastIndexOf('.');
                    if (dot >= 0 && dot + 1 < name.length()) {
                        String tail = name.substring(dot + 1).toLowerCase(Locale.US);
                        if (tail.matches("[a-z0-9]{2,5}")) return tail;
                    }
                }
            }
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
        String path = uri.getPath();
        if (path != null) {
            int dot = path.lastIndexOf('.');
            if (dot >= 0 && dot + 1 < path.length()) {
                String tail = path.substring(dot + 1).toLowerCase(Locale.US);
                if (tail.matches("[a-z0-9]{2,5}")) return tail;
            }
        }
        String ext = MimeTypeMap.getFileExtensionFromUrl(uri.toString());
        if (ext != null && !ext.isEmpty()) return ext.toLowerCase(Locale.US);
        return sniffContainerExt(uri);
    }

    private boolean isVideoUri(Uri uri) {
        if (uri == null) return false;
        String mime = getContentResolver().getType(uri);
        if (mime != null && mime.toLowerCase(Locale.US).startsWith("video/")) return true;
        String ext = uriExtension(uri);
        return "mp4".equals(ext) || "mov".equals(ext) || "webm".equals(ext) || "mkv".equals(ext) || "3gp".equals(ext) || "m4v".equals(ext);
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
        if ("webm".equals(ext) || "mov".equals(ext) || "mkv".equals(ext) || "3gp".equals(ext) || "m4v".equals(ext) || "mp4".equals(ext)) return ext;
        return "mp4";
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

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != IMPORT_REQUEST && requestCode != EXPORT_REQUEST && requestCode != AVATAR_REQUEST && requestCode != PHOTO_REQUEST && requestCode != SAVE_PHOTO_REQUEST) return;
        final ArrayList<Uri> pickedUris = resultCode == RESULT_OK ? collectPickedUris(data) : new ArrayList<>();
        if (resultCode != RESULT_OK || pickedUris.isEmpty()) {
            chooserPending = false;
            if (requestCode == EXPORT_REQUEST) exportFile.delete();
            if (requestCode == SAVE_PHOTO_REQUEST) { pendingSaveBytes = null; pendingSaveMediaUrl = ""; pendingSaveMime = ""; }
            if (requestCode == PHOTO_REQUEST) {
                photoAllowVideo = false;
                callback("if(window.onNativePhotos)window.onNativePhotos("+JSONObject.quote(photoToken)+",[]);else if(window.onNativePhoto)window.onNativePhoto("+JSONObject.quote(photoToken)+",null);");
            }
            notice(requestCode == SAVE_PHOTO_REQUEST ? "已取消保存" : requestCode == PHOTO_REQUEST ? "已取消选择媒体" : requestCode == AVATAR_REQUEST ? "已取消选择头像" : requestCode == EXPORT_REQUEST ? "已取消导出" : "已取消导入", false);
            return;
        }
        final Uri uri = pickedUris.get(0);
        final int limit = Math.max(1, Math.min(20, photoPickLimit));
        final boolean allowVideo = photoAllowVideo;
        if (requestCode == PHOTO_REQUEST) photoAllowVideo = false;
        new Thread(() -> {
            try {
                if (requestCode == SAVE_PHOTO_REQUEST) {
                    byte[] bytes = pendingSaveBytes;
                    String mediaUrl = pendingSaveMediaUrl;
                    pendingSaveBytes = null;
                    pendingSaveMediaUrl = "";
                    pendingSaveMime = "";
                    if ((bytes == null || bytes.length == 0) && mediaUrl.isEmpty()) throw new IOException("没有待保存的媒体数据");
                    try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                        if (output == null) throw new IOException("无法打开目标文件");
                        if (!mediaUrl.isEmpty()) {
                            try (InputStream srcStream = media.open(mediaUrl)) {
                                byte[] buf = new byte[65536];
                                int n;
                                while ((n = srcStream.read(buf)) != -1) output.write(buf, 0, n);
                            }
                        } else {
                            output.write(bytes);
                        }
                        output.flush();
                    }
                    notice("已保存到本地", true);
                } else if (requestCode == PHOTO_REQUEST) {
                    JSONArray saved = new JSONArray();
                    int skipped = 0;
                    int videoCount = 0;
                    int count = Math.min(pickedUris.size(), limit);
                    for (int n = 0; n < count; n++) {
                        try {
                            Uri itemUri = pickedUris.get(n);
                            if (isVideoUri(itemUri)) {
                                if (!allowVideo) { skipped++; continue; }
                                try (InputStream in = getContentResolver().openInputStream(itemUri)) {
                                    saved.put(media.saveVideo(in, videoExtForUri(itemUri), getCacheDir()));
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
                    if (skipped > 0) notice("已添加 " + saved.length() + (videoCount > 0 ? " 项媒体（" : " 张照片（") + skipped + " 项超出上限、不支持或无法读取）", true);
                    else if (videoCount > 0) notice("已添加 " + saved.length() + " 项媒体", true);
                    else if (saved.length() > 1) notice("已添加 " + saved.length() + " 张照片", true);
                    String firstPhoto = saved.length() > 0 ? JSONObject.quote(saved.getString(0)) : "null";
                    callback("if(window.onNativePhotos)window.onNativePhotos(" + JSONObject.quote(photoToken) + "," + saved.toString() + ");else if(window.onNativePhoto)window.onNativePhoto(" + JSONObject.quote(photoToken) + "," + firstPhoto + ");");
                } else if (requestCode == AVATAR_REQUEST) {
                    String avatar = avatarData(uri);
                    callback("if(window.onNativeAvatar)window.onNativeAvatar(" + JSONObject.quote(avatarToken) + "," + JSONObject.quote(avatar) + ");");
                } else if (requestCode == IMPORT_REQUEST) {
                    String content = new String(jsonBytes(media.importBackup(getContentResolver().openInputStream(uri),getCacheDir()), false), StandardCharsets.UTF_8);
                    callback("if(window.onNativeImport)window.onNativeImport(" + JSONObject.quote(content) + ");");
                } else {
                    byte[] payload;
                    synchronized (storageLock) { payload = jsonBytes(readUtf8(exportFile.openRead()), true); }
                    try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                        if (output == null) throw new IOException("无法打开目标文件");
                        media.exportArchive(new String(payload, StandardCharsets.UTF_8), output);
                        output.flush();
                    }
                    synchronized (storageLock) { exportFile.delete(); }
                    long exportedAt=System.currentTimeMillis();getSharedPreferences("backup-info",MODE_PRIVATE).edit().putLong("lastExport",exportedAt).apply();
                    callback("if(window.onNativeExported)window.onNativeExported("+exportedAt+");");
                    notice("备份已导出", true);
                }
            } catch (Exception error) {
                if (requestCode == SAVE_PHOTO_REQUEST) { pendingSaveBytes = null; pendingSaveMediaUrl = ""; pendingSaveMime = ""; }
                if(requestCode==PHOTO_REQUEST)callback("if(window.onNativePhotos)window.onNativePhotos("+JSONObject.quote(photoToken)+",[]);else if(window.onNativePhoto)window.onNativePhoto("+JSONObject.quote(photoToken)+",null);");
                notice((requestCode == SAVE_PHOTO_REQUEST ? "保存照片失败：" : requestCode == PHOTO_REQUEST ? "照片读取失败：" : requestCode == AVATAR_REQUEST ? "头像读取失败：" : requestCode == IMPORT_REQUEST ? "导入失败：" : "导出失败：") + error.getMessage(), false);
            } finally {
                runOnUiThread(() -> chooserPending = false);
            }
        }, "backup-file-io").start();
    }

    @Override protected void onSaveInstanceState(Bundle outState) {
        outState.putBoolean("chooserPending", chooserPending);
        outState.putString("avatarToken", avatarToken);
        outState.putString("photoToken",photoToken);
        outState.putInt("photoPickLimit", photoPickLimit);
        outState.putBoolean("photoAllowVideo", photoAllowVideo);
        super.onSaveInstanceState(outState);
    }

    @Override public void onBackPressed() {
        if (customVideoView != null) { hideCustomVideoView(); return; }
        if (!pageReady) { super.onBackPressed(); return; }
        webView.evaluateJavascript("typeof window.onNativeBack==='function' ? !!window.onNativeBack() : false", value -> {
            if (!"true".equals(value)) new AlertDialog.Builder(this).setMessage("退出偶像活动手账？已保存的数据会保留。")
                .setNegativeButton("继续使用", null).setPositiveButton("退出", (dialog, which) -> finish()).show();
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
