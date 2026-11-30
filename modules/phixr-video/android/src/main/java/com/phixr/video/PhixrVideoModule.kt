package com.phixr.video

import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID

/**
 * Cuts a video to the part that was chosen. Android can only cut exactly by re-encoding the
 * start, so it's done at a high bitrate here and the compressor brings it down afterwards.
 */
@OptIn(UnstableApi::class)
class PhixrVideoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PhixrVideo")

    AsyncFunction("trim") { source: String, startMs: Double, endMs: Double, promise: Promise ->
      // Transformer has to be made and started on a thread with a looper.
      Handler(Looper.getMainLooper()).post {
        try {
          trim(source, startMs.toLong(), endMs.toLong(), promise)
        } catch (e: Exception) {
          promise.reject(CodedException("ERR_TRIM", "This video can't be trimmed.", e))
        }
      }
    }
  }

  private fun trim(source: String, startMs: Long, endMs: Long, promise: Promise) {
    val context = requireNotNull(appContext.reactContext) { "No context" }
    val out = File(context.cacheDir, "trim-${UUID.randomUUID()}.mp4")
    val item = MediaItem.Builder()
      .setUri(Uri.parse(source))
      .setClippingConfiguration(
        MediaItem.ClippingConfiguration.Builder().setStartPositionMs(startMs).setEndPositionMs(endMs).build()
      )
      .build()
    val transformer = Transformer.Builder(context)
      .setVideoMimeType(MimeTypes.VIDEO_H264)
      .setEncoderFactory(
        DefaultEncoderFactory.Builder(context)
          .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(12_000_000).build())
          .build()
      )
      // Unchanged stretches are copied rather than encoded again, where the phone can.
      .experimentalSetTrimOptimizationEnabled(true)
      .addListener(object : Transformer.Listener {
        override fun onCompleted(composition: Composition, result: ExportResult) {
          promise.resolve(Uri.fromFile(out).toString())
        }

        override fun onError(composition: Composition, result: ExportResult, e: ExportException) {
          out.delete()
          promise.reject(CodedException("ERR_TRIM", "This video can't be trimmed.", e))
        }
      })
      .build()
    // HDR (from newer phones) becomes ordinary colour, or it plays washed out.
    val composition = Composition.Builder(EditedMediaItemSequence.Builder(EditedMediaItem.Builder(item).build()).build())
      .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
      .build()
    transformer.start(composition, out.absolutePath)
  }
}
