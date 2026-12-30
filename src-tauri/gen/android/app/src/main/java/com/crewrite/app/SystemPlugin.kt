package com.crewrite.app

import android.app.Activity
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.concurrent.thread

private const val STORE = "AndroidKeyStore"
private const val KEY = "secrets"
private const val CIPHER = "AES/GCM/NoPadding"
private const val IV_LENGTH = 12
private const val TAG_BITS = 128

@InvokeArg
class RequestArgs {
  lateinit var method: String
  lateinit var url: String
  lateinit var headers: Array<Array<String>>
  /** In base64, as in the answer. */
  var body: String? = null
  /** Milliseconds without a single byte before the other side counts as gone. */
  var patience = 0
}

@InvokeArg
class SecretArgs {
  lateinit var name: String
  /** In base64. Without one, the secret is forgotten. */
  var secret: String? = null
}

/** What the backend needs the system for. See `src/android.rs`. */
@TauriPlugin
class SystemPlugin(private val activity: Activity) : Plugin(activity) {
  private val kept = activity.applicationContext.getSharedPreferences("secrets", Context.MODE_PRIVATE)

  /** A request to a server. The answer has `status`, or is `{ offline: true }`. */
  @Command
  fun send(invoke: Invoke) {
    val args = invoke.parseArgs(RequestArgs::class.java)
    thread {
      try {
        invoke.resolve(answer(args))
      } catch (e: Exception) {
        when (e) {
          is UnknownHostException, is ConnectException, is SocketTimeoutException, is SocketException ->
            invoke.resolve(JSObject().apply { put("offline", true) })
          else -> invoke.reject(e.message ?: e.javaClass.simpleName)
        }
      }
    }
  }

  private fun answer(args: RequestArgs): JSObject {
    val connection = URL(args.url).openConnection() as HttpURLConnection
    try {
      connection.requestMethod = args.method
      connection.connectTimeout = args.patience
      connection.readTimeout = args.patience
      connection.useCaches = false
      for ((name, value) in args.headers) connection.setRequestProperty(name, value)
      args.body?.let { body ->
        connection.doOutput = true
        connection.outputStream.use { it.write(Base64.decode(body, Base64.NO_WRAP)) }
      }
      val status = connection.responseCode
      val stream = if (status >= 400) connection.errorStream else connection.inputStream
      val body = stream?.use { it.readBytes() } ?: ByteArray(0)
      return JSObject().apply {
        put("status", status)
        put("contentType", connection.contentType?.substringBefore(';')?.trim() ?: "")
        put("body", Base64.encodeToString(body, Base64.NO_WRAP))
      }
    } finally {
      connection.disconnect()
    }
  }

  /** The secret of that name, as `{ secret }` in base64, or `{}`. */
  @Command
  fun readSecret(invoke: Invoke) {
    val name = invoke.parseArgs(SecretArgs::class.java).name
    val secret = kept.getString(name, null)?.let { text ->
      try {
        val bytes = Base64.decode(text, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, bytes, 0, IV_LENGTH))
        cipher.doFinal(bytes, IV_LENGTH, bytes.size - IV_LENGTH)
      } catch (e: GeneralSecurityException) {
        null // its key is gone, so it is as good as none
      }
    }
    invoke.resolve(JSObject().apply { secret?.let { put("secret", Base64.encodeToString(it, Base64.NO_WRAP)) } })
  }

  @Command
  fun writeSecret(invoke: Invoke) {
    val args = invoke.parseArgs(SecretArgs::class.java)
    val text = args.secret?.let {
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.ENCRYPT_MODE, key())
      Base64.encodeToString(cipher.iv + cipher.doFinal(Base64.decode(it, Base64.NO_WRAP)), Base64.NO_WRAP)
    }
    if (kept.edit().putString(args.name, text).commit()) invoke.resolve() else invoke.reject("the phone couldn't save it")
  }

  /** The key that secrets are locked with. It never leaves the phone's own safe. */
  private fun key(): SecretKey {
    val store = KeyStore.getInstance(STORE).apply { load(null) }
    (store.getKey(KEY, null) as? SecretKey)?.let { return it }
    val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    val spec = KeyGenParameterSpec.Builder(KEY, purposes)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
      init(spec)
      generateKey()
    }
  }
}
