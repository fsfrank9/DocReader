package io.github.fsfrank9.leaf

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * The Android side of 纸间: documents other apps hand over (Open with, Share), the system
 * file picker, reading and saving those documents, and installing updates.
 *
 * A document is named by a "path" of the form `content://…#name.ext`: the system's address
 * for it, plus its name so the reader can tell the format. A document the app may keep using
 * (it holds lasting read and write access) is opened in place and saved back to the original.
 * Anything else is handed over as a copy, which the reader keeps in its own library.
 */
@TauriPlugin
class LeafPlugin(private val activity: Activity) : Plugin(activity) {
  private val pending = mutableListOf<Pair<Uri, Int>>()

  override fun load(webView: WebView) {
    File(activity.cacheDir, "opened").deleteRecursively()
    collect(activity.intent)
    // Don't hand the same documents over again if the page reloads.
    activity.intent = Intent(Intent.ACTION_MAIN)
  }

  override fun onNewIntent(intent: Intent) {
    collect(intent)
  }

  private fun collect(intent: Intent?) {
    if (intent == null) return
    val uris = mutableListOf<Uri>()
    when (intent.action) {
      Intent.ACTION_VIEW, Intent.ACTION_EDIT -> intent.data?.let(uris::add)
      Intent.ACTION_SEND -> stream(intent)?.let(uris::add)
      Intent.ACTION_SEND_MULTIPLE -> streams(intent).let(uris::addAll)
      else -> return
    }
    if (uris.isEmpty()) intent.clipData?.let { clip -> (0 until clip.itemCount).mapNotNullTo(uris) { clip.getItemAt(it).uri } }
    synchronized(pending) { uris.distinct().forEach { pending.add(it to intent.flags) } }
  }

  @Suppress("DEPRECATION")
  private fun stream(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    else intent.getParcelableExtra(Intent.EXTRA_STREAM)

  @Suppress("DEPRECATION")
  private fun streams(intent: Intent): List<Uri> =
    (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
    else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)) ?: emptyList()

  /** Documents other apps handed over since the last call. */
  @Command
  fun takeOpened(invoke: Invoke) {
    val taken = synchronized(pending) { pending.toList().also { pending.clear() } }
    background(invoke) { entries(taken) }
  }

  /** The system file picker; documents stay where they are when the provider allows it. */
  @Command
  fun pickDocuments(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType("*/*")
      .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      .addFlags(READ_WRITE or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    startActivityForResult(invoke, intent, "documentsPicked")
  }

  @ActivityCallback
  fun documentsPicked(invoke: Invoke, result: ActivityResult) {
    val data = result.data
    if (result.resultCode != Activity.RESULT_OK || data == null) {
      invoke.resolve(JSObject().put("files", JSONArray()))
      return
    }
    val uris = mutableListOf<Uri>()
    data.clipData?.let { clip -> (0 until clip.itemCount).mapNotNullTo(uris) { clip.getItemAt(it).uri } }
    if (uris.isEmpty()) data.data?.let(uris::add)
    background(invoke) { entries(uris.map { it to data.flags }) }
  }

  /** Asks where to save a new document or a copy; resolves with its path, or null. */
  @Command
  fun chooseSaveLocation(invoke: Invoke) {
    val name = invoke.getArgs().getString("name", null) ?: "文档.md"
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType(mimeOf(name))
      .putExtra(Intent.EXTRA_TITLE, name)
    startActivityForResult(invoke, intent, "saveLocationChosen")
  }

  @ActivityCallback
  fun saveLocationChosen(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      invoke.resolve(JSObject().put("path", JSONObject.NULL))
      return
    }
    keep(uri, result.data!!.flags)
    background(invoke) { JSObject().put("path", pathOf(uri, describe(uri, null).getString("name"))) }
  }

  @Command
  fun stat(invoke: Invoke) {
    val (uri, name) = split(invoke.getArgs().getString("path"))
    background(invoke) { describe(uri, name) }
  }

  /** Copies a document into the cache, for the Rust side to read in one piece. */
  @Command
  fun readToCache(invoke: Invoke) {
    val (uri, name) = split(invoke.getArgs().getString("path"))
    background(invoke) { JSObject().put("file", copyToCache(uri, name ?: "document").absolutePath) }
  }

  /** Replaces a document with the contents of a cache file the Rust side wrote. */
  @Command
  fun writeFromCache(invoke: Invoke) {
    val args = invoke.getArgs()
    val (uri, name) = split(args.getString("path"))
    val source = File(args.getString("source"))
    background(invoke) {
      try {
        // "wt" truncates first; some providers only know "w", which replaces the whole file too.
        val resolver = activity.contentResolver
        var output = try {
          resolver.openOutputStream(uri, "wt")
        } catch (e: java.io.FileNotFoundException) {
          null // also how some providers say they don't know "wt"
        } catch (e: IllegalArgumentException) {
          null
        } catch (e: UnsupportedOperationException) {
          null
        }
        if (output == null) output = resolver.openOutputStream(uri, "w")
        if (output == null) throw LeafException("没有权限保存到「${name ?: "这份文档"}」，请用「另存为…」")
        output.use { out -> source.inputStream().use { it.copyTo(out) } }
      } catch (e: java.io.FileNotFoundException) {
        throw LeafException(missing(name))
      } catch (e: SecurityException) {
        throw LeafException("没有权限保存到「${name ?: "这份文档"}」，请用「另存为…」")
      } finally {
        source.delete()
      }
      describe(uri, name)
    }
  }

  /** The newest release for Android, if it is newer than this one; else null. */
  @Command
  fun checkUpdate(invoke: Invoke) {
    val endpoint = invoke.getArgs().getString("endpoint")
    background(invoke) {
      val release = release(endpoint)
      val result = JSObject()
      if (release == null) result.put("update", JSONObject.NULL)
      else result.put("update", JSObject().put("version", release.version).put("notes", release.notes ?: JSONObject.NULL))
      result
    }
  }

  /**
   * Downloads the newest release and hands it to the system installer, which asks before it
   * installs and refuses anything not signed with this app's own key.
   */
  @Command
  fun installUpdate(invoke: Invoke) {
    val endpoint = invoke.getArgs().getString("endpoint")
    background(invoke) {
      if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
        activity.runOnUiThread {
          try {
            activity.startActivity(
              Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
            )
          } catch (_: ActivityNotFoundException) {}
        }
        throw LeafException("第一次更新需要你允许纸间安装应用：在刚打开的设置里打开「允许来自此来源的应用」，再回纸间点一次更新。")
      }
      val release = release(endpoint) ?: throw LeafException("已经是最新版本。")
      val folder = File(activity.cacheDir, "update").apply { deleteRecursively(); mkdirs() }
      val apk = File(folder, "leaf-${release.versionCode}.apk")
      download(release.url, apk)
      if (release.sha256 != null && !sha256(apk).equals(release.sha256, ignoreCase = true)) {
        apk.delete()
        throw LeafException("下载的安装包不完整，请再试一次。")
      }
      val archive = activity.packageManager.getPackageArchiveInfo(apk.path, 0)
      if (archive == null || archive.packageName != activity.packageName || codeOf(archive) <= installedCode()) {
        apk.delete()
        throw LeafException("下载的安装包不对，已停止安装。")
      }
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
      val install = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.runOnUiThread { activity.startActivity(install) }
      JSObject().put("version", release.version)
    }
  }

  // --- documents ---

  private fun entries(items: List<Pair<Uri, Int>>): JSObject {
    val files = JSONArray()
    for ((uri, flags) in items) {
      try {
        val info = describe(uri, null)
        val name = info.getString("name")
        if (keep(uri, flags)) {
          files.put(info.put("path", pathOf(uri, name)))
        } else {
          // No lasting access: hand over a copy while the permission still holds.
          files.put(info.put("copy", copyToCache(uri, name).absolutePath))
        }
      } catch (e: Exception) {
        files.put(JSObject().put("error", e.message ?: "打不开这份文档"))
      }
    }
    return JSObject().put("files", files)
  }

  /** Keeps read and write access across restarts; true when the provider allows both. */
  private fun keep(uri: Uri, flags: Int): Boolean {
    if (uri.scheme != "content" || flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION == 0) return false
    if (flags and READ_WRITE != READ_WRITE) return false
    return try {
      activity.contentResolver.takePersistableUriPermission(uri, READ_WRITE)
      true
    } catch (_: SecurityException) {
      false
    }
  }

  private fun describe(uri: Uri, fallbackName: String?): JSObject {
    var name = fallbackName
    var size = 0L
    var modified = 0L
    try {
      val cursor = activity.contentResolver.query(uri, null, null, null, null) ?: throw LeafException(missing(fallbackName))
      cursor.use {
        if (!it.moveToFirst()) throw LeafException(missing(fallbackName))
        val column = { label: String -> it.getColumnIndex(label).takeIf { index -> index >= 0 && !it.isNull(index) } }
        column(OpenableColumns.DISPLAY_NAME)?.let { index -> name = it.getString(index) }
        column(OpenableColumns.SIZE)?.let { index -> size = it.getLong(index) }
        column(DocumentsContract.Document.COLUMN_LAST_MODIFIED)?.let { index -> modified = it.getLong(index) }
      }
    } catch (e: SecurityException) {
      throw LeafException("纸间已经没有权限打开「${fallbackName ?: "这份文档"}」，请重新打开一次")
    } catch (e: IllegalArgumentException) {
      throw LeafException(missing(fallbackName))
    }
    return JSObject()
      .put("name", name ?: uri.lastPathSegment?.substringAfterLast('/') ?: "文档")
      .put("size", size)
      .put("modified", modified)
  }

  private fun missing(name: String?) = "找不到文件：${name ?: "这份文档"}，可能已被移动或删除"

  private fun copyToCache(uri: Uri, name: String): File {
    val folder = File(activity.cacheDir, "opened/${System.nanoTime()}").apply { mkdirs() }
    val file = File(folder, name.replace('/', '_').ifBlank { "document" })
    try {
      val input = activity.contentResolver.openInputStream(uri) ?: throw LeafException(missing(name))
      input.use { source -> file.outputStream().use { source.copyTo(it) } }
    } catch (e: SecurityException) {
      throw LeafException("纸间已经没有权限打开「$name」，请重新打开一次")
    } catch (e: java.io.FileNotFoundException) {
      throw LeafException(missing(name))
    }
    return file
  }

  private fun pathOf(uri: Uri, name: String) = "$uri#$name"

  private fun split(path: String): Pair<Uri, String?> {
    val hash = path.indexOf('#')
    return if (hash < 0) Uri.parse(path) to null else Uri.parse(path.substring(0, hash)) to path.substring(hash + 1)
  }

  private fun mimeOf(name: String): String {
    val ext = name.substringAfterLast('.', "").lowercase()
    return when (ext) {
      "md", "markdown", "mdown" -> "text/markdown"
      "txt", "text", "log" -> "text/plain"
      else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }
  }

  // --- updates ---

  private class Release(val version: String, val versionCode: Long, val url: String, val sha256: String?, val notes: String?)

  private fun release(endpoint: String): Release? {
    val manifest = JSONObject(fetch(endpoint))
    val android = manifest.optJSONObject("platforms")?.optJSONObject("android-aarch64") ?: return null
    val code = android.optLong("versionCode", 0)
    if (code <= installedCode()) return null
    return Release(
      android.optString("version", manifest.optString("version")),
      code,
      android.getString("url"),
      android.optString("sha256").ifBlank { null },
      manifest.optString("notes").ifBlank { null },
    )
  }

  private fun installedCode(): Long = codeOf(activity.packageManager.getPackageInfo(activity.packageName, 0))

  @Suppress("DEPRECATION")
  private fun codeOf(info: android.content.pm.PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

  private fun open(url: String): HttpURLConnection {
    try {
      val connection = URL(url).openConnection() as HttpURLConnection
      connection.connectTimeout = 15000
      connection.readTimeout = 30000
      connection.instanceFollowRedirects = true
      if (connection.responseCode !in 200..299) throw LeafException("连不上 GitHub，请检查网络后再试。")
      return connection
    } catch (e: java.io.IOException) {
      throw LeafException("连不上 GitHub，请检查网络后再试。")
    }
  }

  private fun fetch(url: String): String = open(url).inputStream.bufferedReader().use { it.readText() }

  private fun download(url: String, target: File) {
    try {
      open(url).inputStream.use { input -> target.outputStream().use { input.copyTo(it) } }
    } catch (e: java.io.IOException) {
      target.delete()
      throw LeafException("下载更新时断开了，请再试一次。")
    }
  }

  private fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(1 shl 16)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  // --- plumbing ---

  private class LeafException(message: String) : Exception(message)

  /** Runs file and network work off the main thread and answers with its result or message. */
  private fun background(invoke: Invoke, work: () -> JSObject) {
    thread(name = "leaf-io") {
      try {
        invoke.resolve(work())
      } catch (e: LeafException) {
        invoke.reject(e.message)
      } catch (e: Exception) {
        invoke.reject(e.message ?: e.toString())
      }
    }
  }

  companion object {
    private const val READ_WRITE = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
  }
}
