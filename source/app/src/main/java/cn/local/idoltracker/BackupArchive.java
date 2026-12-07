package cn.local.idoltracker;

import android.util.AtomicFile;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * 基于内容哈希的离线媒体存储与流式 ZIP 备份管理器。
 * 保持 10 GB 备份上限与临时暂存区隔离语义。
 */
final class BackupArchive {
    static final long MAX_BACKUP_BYTES = 10L * 1024 * 1024 * 1024;
    static final long MAX_VIDEO_BYTES = 512L * 1024 * 1024;
    static final long MAX_IMAGE_BYTES = 550_000L;
    static final int MAX_IMAGE_DATA_LENGTH = 700_000;
    static final int MAX_VIDEO_DATA_LENGTH = 15_000_000;
    static final int MAX_ATTACHMENTS_PER_ITEM = 20;
    static final String PHOTO_ORIGIN = "https://idol.local/photos/";

    interface ProgressListener {
        void onProgress(int done, int total, long bytes);
    }

    static final class ExternalizeResult {
        final String json;
        final boolean changed;

        ExternalizeResult(String json, boolean changed) {
            this.json = json;
            this.changed = changed;
        }
    }

    static final String IMAGE_DATA_URL_REGEX = "data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}";
    static final String VIDEO_DATA_URL_REGEX = "data:video/(?:mp4|webm|quicktime|x-matroska|3gpp);base64,[A-Za-z0-9+/]+={0,2}";

    private static final int MAX_METADATA_BYTES = 50 * 1024 * 1024;
    private static final String VIDEO_NAME_REGEX = "[0-9a-f]{64}\\.(?:mp4|webm|mov|mkv|3gp|m4v)";
    private static final String MEDIA_NAME_REGEX = "[0-9a-f]{64}\\.(?:jpg|png|webp|mp4|webm|mov|mkv|3gp|m4v)";

    private final File mediaDir;
    private final File stagingDir;

    BackupArchive(File filesDir) throws IOException {
        mediaDir = new File(filesDir, "photos");
        stagingDir = new File(filesDir, "photo-import-staging");
        if (!mediaDir.isDirectory() && !mediaDir.mkdirs()) throw new IOException("无法创建照片目录");
        if (!stagingDir.isDirectory() && !stagingDir.mkdirs()) throw new IOException("无法创建备份暂存目录");
    }

    static long checkedTotal(long total, long added) throws IOException {
        if (added < 0 || total < 0 || total > MAX_BACKUP_BYTES - added) {
            throw new IOException("备份超过 10 GB 限制");
        }
        return total + added;
    }

    static boolean isPhotoUrl(String url) {
        return url != null
            && url.startsWith(PHOTO_ORIGIN)
            && url.substring(PHOTO_ORIGIN.length()).matches(MEDIA_NAME_REGEX);
    }

    static boolean isVideoUrl(String url) {
        return url != null
            && url.startsWith(PHOTO_ORIGIN)
            && url.substring(PHOTO_ORIGIN.length()).matches(VIDEO_NAME_REGEX);
    }

    static boolean isSupportedVideoExtension(String ext) {
        return "mp4".equals(ext)
            || "mov".equals(ext)
            || "webm".equals(ext)
            || "mkv".equals(ext)
            || "3gp".equals(ext)
            || "m4v".equals(ext);
    }

    static String normalizeVideoExtension(String ext) {
        if (ext == null) return "mp4";
        String lower = ext.trim().toLowerCase(Locale.US);
        if (lower.startsWith(".")) lower = lower.substring(1);
        if (isSupportedVideoExtension(lower)) return lower;
        if ("quicktime".equals(lower)) return "mov";
        if ("x-matroska".equals(lower)) return "mkv";
        if ("3gpp".equals(lower)) return "3gp";
        return "mp4";
    }

    static String webViewMediaMime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        // WebView 内置解码器将 .mov/.m4v 视作 ISO BMFF video/mp4 容器播放更稳定
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v") || lower.endsWith(".mov")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".3gp")) return "video/3gpp";
        return "image/jpeg";
    }

    static String galleryVideoMime(String ext) {
        if ("webm".equals(ext)) return "video/webm";
        if ("mov".equals(ext)) return "video/quicktime";
        if ("mkv".equals(ext)) return "video/x-matroska";
        if ("3gp".equals(ext)) return "video/3gpp";
        return "video/mp4";
    }

    static String toHexDigest(byte[] hash) {
        StringBuilder value = new StringBuilder(hash.length * 2);
        for (byte b : hash) value.append(String.format(Locale.US, "%02x", b & 255));
        return value.toString();
    }

    static void copyStream(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[65536];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
    }

    private static long copyBounded(InputStream input, OutputStream output, long total) throws IOException {
        byte[] buffer = new byte[65536];
        int count;
        while ((count = input.read(buffer)) != -1) {
            total = checkedTotal(total, count);
            output.write(buffer, 0, count);
        }
        return total;
    }

    File resolveMediaFile(String url) throws IOException {
        if (!isPhotoUrl(url)) throw new IOException("照片地址无效");
        String name = url.substring(PHOTO_ORIGIN.length());
        File file = new File(mediaDir, name);
        return file.isFile() ? file : new File(stagingDir, name);
    }

    InputStream open(String url) throws IOException {
        return new FileInputStream(resolveMediaFile(url));
    }

    String saveVideo(InputStream source, String extension) throws Exception {
        if (source == null) throw new IOException("无法读取所选视频");
        String safeExt = normalizeVideoExtension(extension);
        File temp = File.createTempFile("video-", ".tmp", mediaDir);
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        long total = 0;
        try (InputStream in = source) {
            try (FileOutputStream out = new FileOutputStream(temp)) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    total += count;
                    if (total > MAX_VIDEO_BYTES) throw new IOException("单个视频不能超过 512 MB");
                    hash.update(buffer, 0, count);
                    out.write(buffer, 0, count);
                }
                out.flush();
            }
            if (total == 0) throw new IOException("视频文件为空");
            String name = toHexDigest(hash.digest()) + "." + safeExt;
            File target = new File(mediaDir, name);
            if (!target.isFile()) {
                if (!temp.renameTo(target)) throw new IOException("无法保存视频文件");
            } else {
                temp.delete();
            }
            return PHOTO_ORIGIN + name;
        } catch (Exception error) {
            temp.delete();
            throw error;
        }
    }

    String savePhoto(String data) throws Exception {
        if (isPhotoUrl(data)) {
            if (!resolveMediaFile(data).isFile()) throw new IOException("备份缺少照片或视频文件");
            return data;
        }
        if (data == null) throw new IOException("媒体数据无效");
        if (data.matches(VIDEO_DATA_URL_REGEX)) {
            if (data.length() > MAX_VIDEO_DATA_LENGTH) throw new IOException("内联视频数据过大");
            String subType = data.substring("data:video/".length(), data.indexOf(';'));
            byte[] bytes = Base64.decode(data.substring(data.indexOf(',') + 1), Base64.DEFAULT);
            return saveVideo(new ByteArrayInputStream(bytes), subType);
        }
        if (data.length() > MAX_IMAGE_DATA_LENGTH || !data.matches(IMAGE_DATA_URL_REGEX)) {
            throw new IOException("照片数据无效");
        }
        String extension = data.startsWith("data:image/png;") ? "png"
            : data.startsWith("data:image/webp;") ? "webp" : "jpg";
        byte[] bytes = Base64.decode(data.substring(data.indexOf(',') + 1), Base64.DEFAULT);
        String name = toHexDigest(MessageDigest.getInstance("SHA-256").digest(bytes)) + "." + extension;
        File file = new File(mediaDir, name);
        if (!file.isFile()) {
            AtomicFile atomic = new AtomicFile(file);
            FileOutputStream out = null;
            try {
                out = atomic.startWrite();
                out.write(bytes);
                atomic.finishWrite(out);
            } catch (IOException error) {
                atomic.failWrite(out);
                throw error;
            }
        }
        return PHOTO_ORIGIN + name;
    }

    private void externalizeAttachments(Object value, boolean[] changed) throws Exception {
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            for (int i = 0; i < array.length(); i++) externalizeAttachments(array.get(i), changed);
        } else if (value instanceof JSONObject) {
            JSONObject object = (JSONObject) value;
            ArrayList<String> keys = new ArrayList<>();
            object.keys().forEachRemaining(keys::add);
            for (String key : keys) {
                Object child = object.get(key);
                if ("attachments".equals(key)) {
                    if (!(child instanceof JSONArray) || ((JSONArray) child).length() > MAX_ATTACHMENTS_PER_ITEM) {
                        throw new IOException("照片列表无效");
                    }
                    JSONArray array = (JSONArray) child;
                    for (int i = 0; i < array.length(); i++) {
                        JSONObject photo = array.getJSONObject(i);
                        String rawData = photo.getString("data");
                        String saved = savePhoto(rawData);
                        if (!saved.equals(rawData)) {
                            photo.put("data", saved);
                            changed[0] = true;
                        }
                    }
                } else {
                    externalizeAttachments(child, changed);
                }
            }
        }
    }

    ExternalizeResult externalizeWithStatus(String json) throws Exception {
        Object value = json.trim().startsWith("[") ? new JSONArray(json) : new JSONObject(json);
        boolean[] changed = {false};
        externalizeAttachments(value, changed);
        return new ExternalizeResult(changed[0] ? value.toString() : json, changed[0]);
    }

    String externalize(String json) throws Exception {
        return externalizeWithStatus(json).json;
    }

    private static void collectMediaUrls(Object value, Set<String> urls) throws Exception {
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            for (int i = 0; i < array.length(); i++) collectMediaUrls(array.get(i), urls);
        } else if (value instanceof JSONObject) {
            JSONObject object = (JSONObject) value;
            Iterator<String> keys = object.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                Object child = object.get(key);
                if ("attachments".equals(key)) {
                    if (!(child instanceof JSONArray)) throw new IOException("照片列表无效");
                    JSONArray array = (JSONArray) child;
                    for (int i = 0; i < array.length(); i++) {
                        String data = array.getJSONObject(i).getString("data");
                        if (!isPhotoUrl(data)) throw new IOException("照片引用无效");
                        urls.add(data);
                    }
                } else {
                    collectMediaUrls(child, urls);
                }
            }
        }
    }

    static Set<String> collectMediaUrls(String json) throws Exception {
        Set<String> urls = new LinkedHashSet<>();
        collectMediaUrls(new JSONObject(json), urls);
        return urls;
    }

    synchronized JSONObject inspectStorage(Set<String> protectedUrls, File thumbDir) throws Exception {
        Set<String> safeProtected = protectedUrls == null ? new HashSet<>() : protectedUrls;
        int mediaCount = 0;
        int imageCount = 0;
        int videoCount = 0;
        long mediaBytes = 0L;
        int unusedCount = 0;
        long unusedBytes = 0L;
        long thumbBytes = 0L;

        File[] mediaFiles = mediaDir.listFiles();
        if (mediaFiles != null) {
            for (File file : mediaFiles) {
                if (!file.isFile()) continue;
                long len = Math.max(0L, file.length());
                String name = file.getName();
                if (name.matches(MEDIA_NAME_REGEX)) {
                    mediaCount++;
                    if (name.matches(VIDEO_NAME_REGEX)) videoCount++;
                    else imageCount++;
                    mediaBytes += len;
                    if (!safeProtected.contains(PHOTO_ORIGIN + name)) {
                        unusedCount++;
                        unusedBytes += len;
                    }
                } else if (name.endsWith(".tmp")) {
                    unusedCount++;
                    unusedBytes += len;
                }
            }
        }

        File[] stagingFiles = stagingDir.listFiles();
        if (stagingFiles != null) {
            for (File file : stagingFiles) {
                if (!file.isFile()) continue;
                long len = Math.max(0L, file.length());
                String name = file.getName();
                if (!safeProtected.contains(PHOTO_ORIGIN + name)) {
                    unusedCount++;
                    unusedBytes += len;
                }
            }
        }

        if (thumbDir != null && thumbDir.isDirectory()) {
            File[] thumbs = thumbDir.listFiles();
            if (thumbs != null) {
                for (File thumb : thumbs) {
                    if (!thumb.isFile()) continue;
                    long len = Math.max(0L, thumb.length());
                    thumbBytes += len;
                    String name = thumb.getName();
                    boolean orphan = true;
                    if (name.endsWith(".jpg")) {
                        String videoName = name.substring(0, name.length() - 4);
                        if (new File(mediaDir, videoName).isFile() || new File(stagingDir, videoName).isFile()) {
                            orphan = false;
                        }
                    }
                    if (orphan) {
                        unusedCount++;
                        unusedBytes += len;
                    }
                }
            }
        }

        JSONObject report = new JSONObject();
        report.put("mediaCount", mediaCount);
        report.put("imageCount", imageCount);
        report.put("videoCount", videoCount);
        report.put("mediaBytes", mediaBytes);
        report.put("thumbBytes", thumbBytes);
        report.put("totalBytes", mediaBytes + thumbBytes);
        report.put("unusedCount", unusedCount);
        report.put("unusedBytes", unusedBytes);
        return report;
    }

    synchronized JSONObject pruneUnreferencedMedia(Set<String> protectedUrls, File thumbDir, long minAgeMs) throws Exception {
        Set<String> safeProtected = protectedUrls == null ? new HashSet<>() : protectedUrls;
        long cutoff = minAgeMs <= 0L ? Long.MAX_VALUE : (System.currentTimeMillis() - minAgeMs);
        int deletedCount = 0;
        long freedBytes = 0L;

        File[] mediaFiles = mediaDir.listFiles();
        if (mediaFiles != null) {
            for (File file : mediaFiles) {
                if (!file.isFile() || file.lastModified() > cutoff) continue;
                String name = file.getName();
                boolean isMedia = name.matches(MEDIA_NAME_REGEX);
                boolean shouldDelete = isMedia
                    ? !safeProtected.contains(PHOTO_ORIGIN + name)
                    : name.endsWith(".tmp");
                if (shouldDelete) {
                    long len = Math.max(0L, file.length());
                    if (file.delete()) {
                        deletedCount++;
                        freedBytes += len;
                    }
                }
            }
        }

        File[] stagingFiles = stagingDir.listFiles();
        if (stagingFiles != null) {
            for (File file : stagingFiles) {
                if (!file.isFile() || file.lastModified() > cutoff) continue;
                String name = file.getName();
                if (!safeProtected.contains(PHOTO_ORIGIN + name)) {
                    long len = Math.max(0L, file.length());
                    if (file.delete()) {
                        deletedCount++;
                        freedBytes += len;
                    }
                }
            }
        }

        if (thumbDir != null && thumbDir.isDirectory()) {
            File[] thumbs = thumbDir.listFiles();
            if (thumbs != null) {
                for (File thumb : thumbs) {
                    if (!thumb.isFile() || thumb.lastModified() > cutoff) continue;
                    String name = thumb.getName();
                    boolean orphan = true;
                    if (name.endsWith(".jpg")) {
                        String videoName = name.substring(0, name.length() - 4);
                        if (new File(mediaDir, videoName).isFile() || new File(stagingDir, videoName).isFile()) {
                            orphan = false;
                        }
                    }
                    if (orphan) {
                        long len = Math.max(0L, thumb.length());
                        if (thumb.delete()) {
                            deletedCount++;
                            freedBytes += len;
                        }
                    }
                }
            }
        }

        JSONObject result = new JSONObject();
        result.put("deletedCount", deletedCount);
        result.put("freedBytes", freedBytes);
        return result;
    }

    void commitStaged(String json) throws Exception {
        for (String url : collectMediaUrls(json)) {
            File source = resolveMediaFile(url);
            if (!source.isFile()) throw new IOException("备份缺少照片文件");
            if (source.getParentFile().equals(stagingDir)) {
                File target = new File(mediaDir, source.getName());
                if (!target.isFile() && !source.renameTo(target)) throw new IOException("无法保存备份照片");
            }
        }
    }

    void exportArchive(String json, OutputStream output) throws Exception {
        exportArchive(json, output, null);
    }

    void exportArchive(String json, OutputStream output, ProgressListener listener) throws Exception {
        Set<String> urls = collectMediaUrls(json);
        byte[] metadata = json.getBytes(StandardCharsets.UTF_8);
        long expected = metadata.length;
        for (String url : urls) expected = checkedTotal(expected, resolveMediaFile(url).length());

        int totalItems = urls.size();
        int doneItems = 0;
        long bytesWritten = metadata.length;
        if (listener != null) listener.onProgress(0, totalItems, bytesWritten);

        CountingOutputStream counted = new CountingOutputStream(output);
        try (ZipOutputStream zip = new ZipOutputStream(counted)) {
            zip.putNextEntry(new ZipEntry("state.json"));
            zip.write(metadata);
            zip.closeEntry();
            for (String url : urls) {
                File mediaFile = resolveMediaFile(url);
                zip.putNextEntry(new ZipEntry("photos/" + url.substring(PHOTO_ORIGIN.length())));
                try (InputStream input = open(url)) {
                    copyBounded(input, zip, 0);
                }
                zip.closeEntry();
                doneItems++;
                bytesWritten += Math.max(0L, mediaFile.length());
                if (listener != null) listener.onProgress(doneItems, totalItems, bytesWritten);
            }
        }
    }

    private static final class CountingOutputStream extends FilterOutputStream {
        private long count;

        CountingOutputStream(OutputStream output) {
            super(output);
        }

        @Override public void close() throws IOException {
            flush();
        }

        @Override public void write(int value) throws IOException {
            count = checkedTotal(count, 1);
            out.write(value);
        }

        @Override public void write(byte[] bytes, int offset, int length) throws IOException {
            count = checkedTotal(count, length);
            out.write(bytes, offset, length);
        }
    }

    private static String readMetadataJson(InputStream input) throws IOException {
        try (InputStream stream = input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = stream.read(buffer)) != -1) {
                if (output.size() > MAX_METADATA_BYTES - count) throw new IOException("文字记录过大，请分批导入");
                output.write(buffer, 0, count);
            }
            return output.toString("UTF-8");
        }
    }

    private void clearStaging() throws IOException {
        File[] files = stagingDir.listFiles();
        if (files == null) return;
        String parent = stagingDir.getCanonicalPath();
        for (File file : files) {
            if (file.isFile() && file.getCanonicalFile().getParentFile().getPath().equals(parent) && !file.delete()) {
                throw new IOException("无法清理上次导入的临时照片");
            }
        }
    }

    synchronized String importBackup(InputStream source, File cacheDir) throws Exception {
        return importBackup(source, cacheDir, null);
    }

    synchronized String importBackup(InputStream source, File cacheDir, ProgressListener listener) throws Exception {
        clearStaging();
        try (BufferedInputStream input = new BufferedInputStream(source)) {
            input.mark(4);
            int first = input.read();
            int second = input.read();
            input.reset();
            if (first != 'P' || second != 'K') return externalize(readMetadataJson(input));

            File archive = File.createTempFile("idol-backup-", ".zip", cacheDir);
            try {
                try (OutputStream file = new FileOutputStream(archive)) {
                    copyBounded(input, file, 0);
                }
                try (ZipFile zip = new ZipFile(archive)) {
                    ZipEntry stateEntry = zip.getEntry("state.json");
                    if (stateEntry == null) throw new IOException("备份缺少记录文件");
                    String json = readMetadataJson(zip.getInputStream(stateEntry));
                    JSONObject parsed = new JSONObject(json);
                    if (!"idol-tracker-backup".equals(parsed.optString("format"))) {
                        throw new IOException("不是本软件的完整备份");
                    }

                    Set<String> refs = collectMediaUrls(json);
                    int totalItems = refs.size();
                    int doneItems = 0;
                    long total = stateEntry.getSize() < 0 ? json.getBytes(StandardCharsets.UTF_8).length : stateEntry.getSize();
                    if (listener != null) listener.onProgress(0, totalItems, total);

                    HashSet<String> seen = new HashSet<>();
                    Enumeration<? extends ZipEntry> entries = zip.entries();
                    while (entries.hasMoreElements()) {
                        ZipEntry entry = entries.nextElement();
                        String name = entry.getName();
                        if (!seen.add(name) || !(name.equals("state.json") || name.matches("photos/" + MEDIA_NAME_REGEX))) {
                            throw new IOException("备份包含无效或重复文件");
                        }
                    }

                    ArrayList<File> created = new ArrayList<>();
                    try {
                        for (String url : refs) {
                            String name = url.substring(PHOTO_ORIGIN.length());
                            ZipEntry entry = zip.getEntry("photos/" + name);
                            if (entry == null) throw new IOException("备份缺少媒体文件：" + name);
                            boolean video = isVideoUrl(url);
                            long entryLimit = video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
                            if (entry.getSize() > entryLimit) throw new IOException(video ? "备份视频过大" : "备份照片过大");

                            File temp = File.createTempFile("photo-", ".tmp", stagingDir);
                            created.add(temp);
                            MessageDigest hash = MessageDigest.getInstance("SHA-256");
                            long entryBytes = 0;
                            try (InputStream mediaStream = zip.getInputStream(entry); OutputStream out = new FileOutputStream(temp)) {
                                byte[] buffer = new byte[65536];
                                int count;
                                while ((count = mediaStream.read(buffer)) != -1) {
                                    total = checkedTotal(total, count);
                                    entryBytes += count;
                                    if (entryBytes > entryLimit) throw new IOException(video ? "备份视频过大" : "备份照片过大");
                                    hash.update(buffer, 0, count);
                                    out.write(buffer, 0, count);
                                }
                            }
                            if (!name.startsWith(toHexDigest(hash.digest()) + ".")) throw new IOException("照片校验失败");
                            File target = new File(stagingDir, name);
                            if (target.isFile() || new File(mediaDir, name).isFile()) {
                                temp.delete();
                            } else if (!temp.renameTo(target)) {
                                throw new IOException("无法暂存备份照片");
                            } else {
                                created.remove(temp);
                                created.add(target);
                            }
                            doneItems++;
                            if (listener != null) listener.onProgress(doneItems, totalItems, total);
                        }
                        return json;
                    } catch (Exception error) {
                        for (File file : created) file.delete();
                        throw error;
                    }
                }
            } finally {
                archive.delete();
            }
        }
    }
}
