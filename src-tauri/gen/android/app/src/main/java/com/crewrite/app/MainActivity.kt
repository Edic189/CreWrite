package com.crewrite.app

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

private const val LOOK = "look"
private const val BACKGROUND = "background"
private const val IS_DARK = "isDark"

/**
 * The page is drawn on all of the screen, also under the bars of the system. It is told how
 * high these are, and it tells what colours it has. See `src/ui/androidWindow.ts`.
 */
class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  /** The heights of the bars above and below, in the pixels of the page. */
  @Volatile private var bars = "0 0"

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    val look = getSharedPreferences(LOOK, MODE_PRIVATE)
    show(look.getInt(BACKGROUND, getColor(R.color.background)), look.getBoolean(IS_DARK, true))

    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      // The page ends where the keyboard starts, which covers the bar below.
      view.setPadding(system.left, 0, system.right, keyboard)
      val density = resources.displayMetrics.density
      val inPage = { pixels: Int -> (pixels / density).roundToInt() }
      bars = "${inPage(system.top)} ${if (keyboard > 0) 0 else inPage(system.bottom)}"
      webView?.evaluateJavascript("window.onAndroidBars?.('$bars')", null)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.setBackgroundColor(Color.TRANSPARENT) // the window's own is there from the start
    webView.addJavascriptInterface(Page(), "AndroidWindow")
  }

  /** The colour behind the page, and what the icons in the bars have to be seen on. */
  private fun show(background: Int, isDark: Boolean) {
    window.decorView.setBackgroundColor(background)
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = !isDark
      isAppearanceLightNavigationBars = !isDark
    }
  }

  /** What the page can call. */
  inner class Page {
    @JavascriptInterface fun bars() = bars

    /** Go away, but stay ready: what is still being sent gets there. */
    @JavascriptInterface
    fun leave() {
      runOnUiThread { moveTaskToBack(true) }
    }

    @JavascriptInterface
    fun setLook(red: Int, green: Int, blue: Int, isDark: Boolean) {
      val background = Color.rgb(red, green, blue)
      // The next start looks like this at once.
      getSharedPreferences(LOOK, MODE_PRIVATE).edit().putInt(BACKGROUND, background).putBoolean(IS_DARK, isDark).apply()
      runOnUiThread { show(background, isDark) }
    }
  }
}
