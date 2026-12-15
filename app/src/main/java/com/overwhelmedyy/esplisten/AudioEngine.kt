package com.overwhelmedyy.esplisten

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

/**
 * 全局唯一的播放器。Activity 和通知栏服务都通过它控制播放，
 * 所以关掉界面（或锁屏）后音频照样继续。
 * 所有对 MediaPlayer 的操作都放到主线程执行。
 */
object AudioEngine {
    private lateinit var app: Context
    private val main = Handler(Looper.getMainLooper())

    private var mp: MediaPlayer? = null
    @Volatile private var prepared = false
    @Volatile var currentName: String? = null
        private set
    @Volatile var speed = 1f
        private set

    /** 播放状态变化 / 出错时通知界面（参数："state" / "completed" / "next:<文件名>" / "error:..."） */
    var listener: ((String) -> Unit)? = null

    /** 播放模式："stop" 播完停止 / "one" 单集循环 / "list" 列表循环 */
    @Volatile var mode = "stop"
        private set
    /** 列表循环用的播放顺序（文件名），由界面按剧集顺序传进来 */
    @Volatile private var queue: List<String> = emptyList()
    /** 文件名 → Uri，由 MainActivity 提供 */
    var resolver: ((String) -> Uri?)? = null

    fun setMode(m: String) = ui {
        mode = if (m in listOf("stop", "one", "list")) m else "stop"
        try { mp?.isLooping = mode == "one" } catch (_: Exception) {}
    }

    fun setQueue(names: List<String>) { queue = names }

    /** 列表循环：播下一集（最后一集之后回到第一集） */
    private fun playNext(): Boolean {
        val q = queue
        if (q.isEmpty()) return false
        val i = q.indexOf(currentName)
        val next = q[if (i < 0) 0 else (i + 1) % q.size]
        val uri = resolver?.invoke(next) ?: return false
        load(uri, next, 0)
        notifyChange("next:$next")
        return true
    }

    private var focusRequest: AudioFocusRequest? = null
    private var resumeOnFocusGain = false

    fun init(ctx: Context) {
        if (!::app.isInitialized) app = ctx.applicationContext
    }

    private fun ui(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
    }

    /** autoplay = false：打开 app 时恢复上次的集数和位置，只准备好、不自动播放 */
    fun load(uri: Uri, name: String, startMs: Int, autoplay: Boolean = true) = ui {
        track(); closeSeg()
        releasePlayer()
        currentName = name
        saveSession(name, startMs)
        val p = MediaPlayer()
        mp = p
        try {
            p.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            p.setWakeMode(app, PowerManager.PARTIAL_WAKE_LOCK)
            p.setOnPreparedListener {
                prepared = true
                if (autoplay) {
                    if (startMs > 0) seekTo(startMs)
                    play()
                } else {
                    if (startMs > 0) try { p.seekTo(startMs.toLong(), MediaPlayer.SEEK_CLOSEST) } catch (_: Exception) {}
                    main.post { listener?.invoke("state") }      // 不弹通知栏，等真正播放时再出现
                }
            }
            p.isLooping = mode == "one"
            p.setOnCompletionListener {
                track(); closeSeg()
                saveSession(name, 0)
                notifyChange("completed")
                if (mode == "list") playNext()
            }
            p.setOnErrorListener { _, what, extra ->
                prepared = false
                notifyChange("error:播放器错误 $what/$extra")
                true
            }
            p.setDataSource(app, uri)
            p.prepareAsync()
        } catch (e: Exception) {
            prepared = false
            notifyChange("error:" + (e.message ?: "无法打开音频"))
        }
    }

    fun play() = ui {
        val p = mp ?: return@ui
        if (!prepared) return@ui
        if (!requestFocus()) return@ui
        try {
            p.start()
            applySpeed()
        } catch (_: IllegalStateException) {}
        main.removeCallbacks(sessionTicker); main.postDelayed(sessionTicker, 5000)
        main.removeCallbacks(tracker); track(); main.postDelayed(tracker, 1000)
        notifyChange("state")
    }

    fun pause() = ui {
        val p = mp ?: return@ui
        track()
        if (prepared && p.isPlaying) p.pause()
        closeSeg()
        saveSession()
        notifyChange("state")
    }

    // ---- 记住上次播放的集数和位置（app 被关掉、进程被杀后再打开也能恢复） ----
    private val prefs by lazy { app.getSharedPreferences("session", Context.MODE_PRIVATE) }
    private val sessionTicker = object : Runnable {
        override fun run() {
            if (isPlaying()) { saveSession(); main.postDelayed(this, 5000) }
        }
    }
    fun saveSession(name: String? = currentName, pos: Int? = null) {
        if (!::app.isInitialized || name == null) return
        val p = pos ?: (if (prepared) position() else return)
        prefs.edit().putString("name", name).putInt("pos", p).apply()
    }
    fun lastSession(): String = JSONObject().apply {
        if (::app.isInitialized) {
            put("name", prefs.getString("name", "") ?: "")
            put("pos", prefs.getInt("pos", 0))
        }
    }.toString()

    // ---- 收听记录（学习统计用）：播放时每秒看一次位置，连续播放的一段记成一条，
    //      存在 SharedPreferences 里；锁屏、后台也照样记录，界面打开时再取走 ----
    private val logPrefs by lazy { app.getSharedPreferences("listenlog", Context.MODE_PRIVATE) }
    private var segName: String? = null
    private var segA = 0
    private var segB = 0
    private var segT = 0L
    private var segMs = 0L
    private var segSp = 1f
    private var lastTick = 0L
    private val tracker = object : Runnable {
        override fun run() {
            track()
            if (isPlaying()) main.postDelayed(this, 1000)
        }
    }

    @Synchronized private fun track() {
        if (!::app.isInitialized) return
        val now = SystemClock.elapsedRealtime()
        val name = currentName
        if (!isPlaying() || name == null) { closeSeg(); lastTick = 0; return }
        val pos = position()
        val dt = now - lastTick
        if (segName == name && lastTick > 0 && dt in 1..5000 && pos >= segB - 50 &&
            pos - segB <= dt * speed * 1.5 + 800 && segSp == speed) {
            segB = maxOf(segB, pos); segMs += dt
        } else {
            closeSeg()
            segName = name; segA = pos; segB = pos; segT = System.currentTimeMillis(); segMs = 0; segSp = speed
        }
        lastTick = now
    }

    @Synchronized private fun closeSeg() {
        val n = segName ?: return
        segName = null
        if (segMs < 1000 || segB <= segA) return
        val arr = try { JSONArray(logPrefs.getString("log", "[]")) } catch (_: Exception) { JSONArray() }
        arr.put(JSONObject().put("n", n).put("a", segA).put("b", segB).put("t", segT).put("ms", segMs).put("sp", segSp.toDouble()))
        val keep = if (arr.length() > 4000) JSONArray().also { k -> for (i in arr.length() - 4000 until arr.length()) k.put(arr.get(i)) } else arr
        logPrefs.edit().putString("log", keep.toString()).apply()
    }

    /** 取走所有已记录的收听片段（正在播放的那段先截断记下，接着继续记） */
    @Synchronized fun drainListen(): String {
        if (!::app.isInitialized) return "[]"
        val open = segName
        if (open != null && segMs >= 1000) {
            val b = segB; val sp = segSp
            closeSeg()
            segName = open; segA = b; segB = b; segT = System.currentTimeMillis(); segMs = 0; segSp = sp
        }
        val s = logPrefs.getString("log", "[]") ?: "[]"
        logPrefs.edit().putString("log", "[]").apply()
        return s
    }

    fun toggle() = ui { if (isPlaying()) pause() else play() }

    fun seekTo(ms: Int) = ui {
        val p = mp ?: return@ui
        if (!prepared) return@ui
        val target = ms.coerceIn(0, maxOf(0, p.duration - 300))
        track(); closeSeg()
        p.seekTo(target.toLong(), MediaPlayer.SEEK_CLOSEST)
        notifyChange("state")
    }

    fun seekBy(deltaMs: Int) = ui {
        val p = mp ?: return@ui
        if (!prepared) return@ui
        seekTo(p.currentPosition + deltaMs)
    }

    fun setSpeed(x: Float) = ui {
        track(); closeSeg()
        speed = x.coerceIn(0.5f, 2f)
        // 注意：MediaPlayer 暂停时设置倍速会自动开始播放，所以暂停时只记下来，播放时再生效
        if (isPlaying()) applySpeed()
    }

    private fun applySpeed() {
        val p = mp ?: return
        try {
            p.playbackParams = (p.playbackParams ?: PlaybackParams()).setSpeed(speed).setPitch(1f)
        } catch (_: Exception) {}
    }

    fun isPlaying(): Boolean = try { prepared && mp?.isPlaying == true } catch (_: Exception) { false }

    fun position(): Int = try { if (prepared) mp?.currentPosition ?: 0 else 0 } catch (_: Exception) { 0 }

    fun duration(): Int = try { if (prepared) mp?.duration ?: 0 else 0 } catch (_: Exception) { 0 }

    fun stateJson(): String = JSONObject().apply {
        put("pos", position())
        put("dur", duration())
        put("playing", isPlaying())
        put("speed", speed.toDouble())
        put("name", currentName ?: "")
    }.toString()

    private fun notifyChange(ev: String) {
        main.post {
            listener?.invoke(ev)
            if (::app.isInitialized && currentName != null) PlaybackService.refresh(app)
        }
    }

    // ---- 音频焦点：来电、其他 App 播放时自动暂停 ----
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> { resumeOnFocusGain = false; pause() }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                if (isPlaying()) { resumeOnFocusGain = true; pause() }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                if (resumeOnFocusGain) { resumeOnFocusGain = false; play() }
            }
        }
    }

    private fun requestFocus(): Boolean {
        val am = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val req = focusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setOnAudioFocusChangeListener(focusListener, main)
            .build().also { focusRequest = it }
        return am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun releasePlayer() {
        prepared = false
        mp?.let {
            try { it.stop() } catch (_: Exception) {}
            it.release()
        }
        mp = null
    }
}
