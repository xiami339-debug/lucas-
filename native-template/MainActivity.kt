package com.vibe.nativeapp

import android.os.Bundle
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.LinearGradient as AndroidLinearGradient
import android.graphics.Paint
import android.graphics.Path as AndroidPath
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.RadialGradient as AndroidRadialGradient
import android.graphics.Shader
import android.graphics.SweepGradient as AndroidSweepGradient
import android.util.Base64
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.StrokeCap as GStrokeCap
import androidx.compose.ui.graphics.StrokeJoin as GStrokeJoin
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import kotlinx.coroutines.*
import org.json.JSONObject
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.ConcurrentHashMap

internal fun color(s: String, fallback: Color = Color.Transparent): Color = try { Color(android.graphics.Color.parseColor(s)) } catch (_: Exception) { fallback }
internal fun JSONObject.num(k: String, fallback: Double = 0.0): Float = optDouble(k, fallback).toFloat()
internal val boxes = ConcurrentHashMap<String, JSONObject>()

class MainActivity : ComponentActivity() {
 override fun onCreate(savedInstanceState: Bundle?) {
  super.onCreate(savedInstanceState)
  WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = true
  WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = true
  val initial = assets.open("document.json").bufferedReader().use { JSONObject(it.readText()) }
  val bridge = try { JSONObject(assets.open("bridge.json").bufferedReader().use { it.readText() }) } catch (_: Exception) { JSONObject() }
  val startPage = intent?.getStringExtra("startPage").orEmpty()
  setContent { MaterialTheme { NativeApp(initial, bridge, startPage) } }
 }
}

private fun exchange(url: String, body: String? = null): String {
 val c = URI(url).toURL().openConnection() as HttpURLConnection
 c.connectTimeout = 1800; c.readTimeout = 1800
 try {
  if (body != null) { c.requestMethod = "POST"; c.doOutput = true; c.setRequestProperty("Content-Type", "application/json"); c.outputStream.use { it.write(body.toByteArray()) } }
  return c.inputStream.bufferedReader().use { it.readText() }
 } finally { c.disconnect() }
}

@Composable private fun NativeApp(initial: JSONObject, bridge: JSONObject, startPage: String = "") {
 var doc by remember { mutableStateOf(initial) }
 val pagesAtStart = initial.optJSONArray("pages")
 val startId = if (startPage.isNotEmpty() && pagesAtStart != null && (0 until pagesAtStart.length()).any { pagesAtStart.getJSONObject(it).optString("id") == startPage }) startPage else initial.optString("activePage")
 var page by remember { mutableStateOf(startId) }
 var parameter by remember { mutableStateOf("") }
 val pageHistory = remember { mutableStateListOf<Pair<String, String>>() }
 var revision by remember { mutableStateOf(-1) }
 var assetsPage by remember { mutableStateOf("") }
 var selection by remember { mutableStateOf("") }
 // 真正完成重组并绘制到屏幕上的页面与版本：截图服务只认这个回报，避免刚改完 page 状态但画面还没画出来就被截图。
 var renderedPage by remember { mutableStateOf("") }
 var renderedRevision by remember { mutableStateOf(-1) }
 var counter by remember { mutableStateOf(0) }
 val context = LocalContext.current
 // 功能补齐运行期状态：功能清单/数据初值变化时重建；普通外观修改不丢列表数据。
 // 功能补齐运行期状态：只有规则/初始数据真正变化时才重建；验收记录、清单备注等文档改动不影响运行期。
 val featureSig = runtimeSignature(doc)
 val runtime = remember(featureSig) { FeatureRuntime(context, doc) }
 val endpoint = bridge.optString("url")
 LaunchedEffect(endpoint) {
  if (endpoint.isNotEmpty()) while (isActive) {
   try {
    val envelope = withContext(Dispatchers.IO) { JSONObject(exchange(endpoint + "&revision=" + revision + "&page=" + java.net.URLEncoder.encode(page, "UTF-8") + "&assetsPage=" + java.net.URLEncoder.encode(assetsPage, "UTF-8") + "&selection=" + selection)) }
    if (!envelope.optBoolean("unchanged", false)) {
     val next = envelope.getJSONObject("document")
     val target = next.optString("activePage")
     if (page != target) {
      boxes.clear()
      pageHistory.clear()
      parameter = ""
     }
     page = target
     doc = next; revision = envelope.optInt("revision"); assetsPage = target; selection = envelope.optString("selection")
    }
    val report = JSONObject().put("revision", revision).put("page", page)
     .put("renderedRevision", renderedRevision).put("renderedPage", renderedPage)
     .put("canGoBack", pageHistory.isNotEmpty()).put("nodes", JSONArray(boxes.values.toList()))
     .put("state", runtime.snapshot())
    withContext(Dispatchers.IO) { exchange(endpoint + "&report=1", report.toString()) }
   } catch (_: Exception) { /* The last valid document remains usable offline. */ }
   delay(450)
  }
 }
 val pages = doc.getJSONArray("pages")
 val goBack: (String) -> Unit = { fallback ->
  if (pageHistory.isNotEmpty()) {
   val previous = pageHistory.removeAt(pageHistory.lastIndex)
   page = previous.first
   parameter = previous.second
   boxes.clear()
  } else if (fallback.isNotEmpty() && fallback != page && (0 until pages.length()).any { pages.getJSONObject(it).optString("id") == fallback }) {
   page = fallback
   parameter = ""
   boxes.clear()
  }
 }
 BackHandler(enabled = pageHistory.isNotEmpty()) { goBack("") }
 val current = (0 until pages.length()).map { pages.getJSONObject(it) }.find { it.optString("id") == page } ?: pages.getJSONObject(0)
 val pageRoot = current.getJSONObject("root")
 val onNodeAction: (JSONObject) -> Unit = { node ->
  val action = node.optJSONObject("action") ?: JSONObject()
  runtime.perform(action, pageRoot, page,
   navigate = { target, parameterValue ->
    if (target.isNotEmpty() && target != page && (0 until pages.length()).any { pages.getJSONObject(it).optString("id") == target }) {
     pageHistory.add(page to parameter)
     page = target
     parameter = parameterValue
     boxes.clear()
    }
   },
   back = { fallback -> goBack(fallback) })
 }
 LaunchedEffect(current.optString("id"), revision) {
  // 等这一页完成组合并真正绘制一帧后再标记为「已渲染」。
  withFrameNanos { }
  renderedPage = current.optString("id")
  renderedRevision = revision
 }
 val tokens = doc.optJSONObject("tokens") ?: JSONObject()
 Box(Modifier.fillMaxSize()) {
  Surface(Modifier.fillMaxSize(), color = color(tokens.optString("background", "#F5F4F8"))) {
   Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
    key(current.optString("id")) {
    val sourceRoot = current.getJSONObject("root")
    val figma = current.optJSONObject("figmaSource")
    val designWidth = figma?.num("logicalWidth", 393.0) ?: 0f
    val root = remember(sourceRoot, designWidth) {
     if (designWidth > 0) removeDesignStatusBar(sourceRoot) else sourceRoot
    }
    // 底栏（pinned:"bottom"）从滚动内容中拆出来，固定在视口底部；滚动区增加等高留白，避免内容被底栏遮挡。
    val split = remember(root) { splitPinnedRoot(root) }
    val deviceDensity = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
     // 画板按屏幕宽度等比铺满；画板高度可能包含整页可滚动内容，不能为了塞进一屏而整体缩小，
     // 否则不同高度的页面会出现不同宽度的左右留白。超出一屏的内容由外层 verticalScroll 滚动查看。
     val pageWidth = maxWidth
     val pageHeight = maxHeight
     val scale = if (designWidth > 0 && pageWidth.value > 0f) pageWidth.value / designWidth else 1f
     val scaledDensity = Density(deviceDensity.density * scale, deviceDensity.fontScale)
     Box(
      Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
      contentAlignment = Alignment.TopCenter
     ) {
      CompositionLocalProvider(LocalDensity provides scaledDensity) {
       val contentModifier = (if (designWidth > 0) Modifier.width(designWidth.dp) else Modifier.fillMaxWidth())
        .then(if (split.bottomPad > 0f) Modifier.padding(bottom = split.bottomPad.dp) else Modifier)
        .clipToBounds()
       Box(contentModifier) {
        RenderNode(split.content, counter, parameter, runtime, onNodeAction)
       }
      }
     }
     if (split.pinned.isNotEmpty()) {
      Box(Modifier.fillMaxSize()) {
       CompositionLocalProvider(LocalDensity provides scaledDensity) {
        for (pinned in split.pinned) key(pinned.optString("id")) {
         val pp = pinned.optJSONObject("props") ?: JSONObject()
         val bottomGap = (split.designHeight - (pp.num("y") + pp.num("height"))).coerceAtLeast(0f)
         Box(Modifier.align(Alignment.BottomCenter).width(pageWidth)) {
          Box(Modifier.align(Alignment.BottomStart).padding(start = pp.num("x").dp, bottom = bottomGap.dp)) {
           RenderNode(pinned, counter, parameter, runtime, onNodeAction)
          }
         }
        }
       }
      }
     }
    }
   }
  }
 }
 FeatureDialog(runtime)
 }
}

/** 底栏拆分结果：content 为去掉 pinned 子节点的页面根，pinned 为固定在底部的节点列表。 */
private class PinnedSplit(val content: JSONObject, val pinned: List<JSONObject>, val bottomPad: Float, val designHeight: Float)

private fun splitPinnedRoot(root: JSONObject): PinnedSplit {
 val props = root.optJSONObject("props") ?: JSONObject()
 val designHeight = props.num("height", 0.0)
 val children = root.optJSONArray("children") ?: return PinnedSplit(root, emptyList(), 0f, designHeight)
 val pinned = ArrayList<JSONObject>()
 val rest = JSONArray()
 var pad = 0f
 for (i in 0 until children.length()) {
  val c = children.optJSONObject(i) ?: continue
  val cp = c.optJSONObject("props") ?: JSONObject()
  if (cp.optString("pinned") == "bottom") {
   pinned.add(c)
   if (designHeight > 0f) pad = maxOf(pad, designHeight - cp.num("y", 0.0))
  } else {
   rest.put(c)
  }
 }
 if (pinned.isEmpty()) return PinnedSplit(root, pinned, 0f, designHeight)
 val copy = JSONObject(root.toString())
 copy.put("children", rest)
 return PinnedSplit(copy, pinned, pad, designHeight)
}

private fun runtimeSignature(doc: JSONObject): String {
 val rules = doc.optJSONObject("features")?.optJSONObject("rules") ?: JSONObject()
 val state = doc.optJSONObject("appState") ?: JSONObject()
 val sb = StringBuilder()
 sb.append(rules.optBoolean("remember", true)).append('|').append(rules.optString("probability", "equal")).append('|').append(state.optString("storeKey", "")).append('|')
 val lists = state.optJSONObject("lists") ?: JSONObject()
 for (key in lists.keys().asSequence().toList().sorted()) {
  sb.append(key).append('=')
  val arr = lists.optJSONArray(key)
  if (arr != null) for (i in 0 until arr.length()) {
   val o = arr.optJSONObject(i) ?: continue
   sb.append(o.optString("text")).append(':').append(o.optInt("weight", 1)).append(',')
  }
  sb.append(';')
 }
 sb.append('|')
 val values = state.optJSONObject("values") ?: JSONObject()
 for (key in values.keys().asSequence().toList().sorted()) sb.append(key).append('=').append(values.optString(key, "")).append(';')
 sb.append('|').append(state.optString("result", ""))
 return sb.toString()
}

private fun findNativeNode(root: JSONObject, id: String): JSONObject? {
 if (id.isEmpty()) return null
 if (shortNodeId(root.optString("id")) == shortNodeId(id)) return root
 val children = root.optJSONArray("children") ?: return null
 for (i in 0 until children.length()) {
  val hit = findNativeNode(children.optJSONObject(i) ?: continue, id)
  if (hit != null) return hit
 }
 return null
}

private fun removeDesignStatusBar(source: JSONObject): JSONObject {
 val props = source.optJSONObject("props") ?: return source
 if (props.optString("layout") != "absolute") return source
 val children = source.optJSONArray("children") ?: return source
 val layers = (0 until children.length()).map { children.getJSONObject(it) }
 val statusBar = layers.firstOrNull { layer ->
  val position = layer.optJSONObject("props")
  val name = layer.optString("name").trim()
  position != null && kotlin.math.abs(position.num("y")) < 1 &&
   position.num("height") in 1f..64f &&
   (name == "状态栏" || name.equals("Status Bar", ignoreCase = true))
 } ?: return source
 val inset = statusBar.getJSONObject("props").num("height")
 val root = JSONObject(source.toString())
 root.getJSONObject("props").put("height", (props.num("height") - inset).toDouble())
 val content = JSONArray()
 for (layer in layers) {
  if (layer === statusBar) continue
  val copy = JSONObject(layer.toString())
  copy.optJSONObject("props")?.let { it.put("y", (it.num("y") - inset).toDouble()) }
  content.put(copy)
 }
 return root.put("children", content)
}

// 设计规范包的渐变（linear / radial / angular）：按节点实际尺寸生成 Shader，角度 0° 向右、90° 向下。
private class DesignGradientBrush(
 private val stops: List<Pair<Float, Color>>,
 private val kind: String,
 private val angle: Float
) : ShaderBrush() {
 override fun createShader(size: Size): Shader {
  val colors = stops.map { it.second.toArgb() }.toIntArray()
  val positions = FloatArray(stops.size) { stops[it].first.coerceIn(0f, 1f) }
  for (i in 1 until positions.size) if (positions[i] <= positions[i - 1]) positions[i] = minOf(1f, positions[i - 1] + 0.0001f)
  val w = maxOf(1f, size.width); val h = maxOf(1f, size.height)
  return when (kind) {
   "radial" -> AndroidRadialGradient(w / 2f, h / 2f, maxOf(w, h) / 2f, colors, positions, Shader.TileMode.CLAMP)
   "angular" -> AndroidSweepGradient(w / 2f, h / 2f, colors, positions)
   else -> {
    val radians = Math.toRadians(angle.toDouble())
    val dx = kotlin.math.cos(radians).toFloat(); val dy = kotlin.math.sin(radians).toFloat()
    val half = kotlin.math.abs(w / 2f * dx) + kotlin.math.abs(h / 2f * dy)
    val cx = w / 2f; val cy = h / 2f
    AndroidLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half, colors, positions, Shader.TileMode.CLAMP)
   }
  }
 }
}

// 柔化投影：用多层递增的圆角矩形/椭圆叠加近似模糊，硬件加速下也能画出阴影。
private fun DrawScope.drawDesignShadow(shadow: JSONObject, oval: Boolean, cornerPx: Float) {
 val base = color(shadow.optString("color", "#40000000"))
 if (base.alpha <= 0f) return
 val dx = shadow.optDouble("x", 0.0).toFloat().dp.toPx()
 val dy = shadow.optDouble("y", 0.0).toFloat().dp.toPx()
 val blurPx = shadow.optDouble("blur", 0.0).toFloat().dp.toPx().coerceAtLeast(0f)
 val spreadPx = shadow.optDouble("spread", 0.0).toFloat().dp.toPx()
 val steps = if (blurPx <= 0.01f) 1 else 9
 val perStep = if (steps == 1) base.alpha else (1.0 - Math.pow((1.0 - base.alpha.toDouble()).coerceIn(0.0, 1.0), 1.0 / steps)).toFloat()
 for (step in steps downTo 1) {
  val grow = spreadPx + blurPx * step / steps
  val layer = base.copy(alpha = perStep.coerceIn(0f, 1f))
  val w = size.width + grow * 2f; val h = size.height + grow * 2f
  if (w <= 0f || h <= 0f) continue
  if (oval) drawOval(color = layer, topLeft = Offset(dx - grow, dy - grow), size = Size(w, h))
  else drawRoundRect(color = layer, topLeft = Offset(dx - grow, dy - grow), size = Size(w, h), cornerRadius = CornerRadius((cornerPx + grow).coerceAtLeast(0f), (cornerPx + grow).coerceAtLeast(0f)))
 }
}

@Composable internal fun RenderNode(node: JSONObject, counter: Int, parameter: String, runtime: FeatureRuntime? = null, onAction: (JSONObject) -> Unit) {
 val id = node.getString("id")
 // 运行期补丁（改名、开关、筛选等）按节点短 id 存在 runtime.overrides；读取即订阅，变化时只重组该节点。
 val ov = runtime?.overrides?.get(shortNodeId(id))
 val baseProps = node.optJSONObject("props") ?: JSONObject()
 val ovProps = ov?.optJSONObject("props")
 val p = if (ovProps != null && ovProps.length() > 0) {
  JSONObject(baseProps.toString()).apply { for (k in ovProps.keys()) put(k, ovProps.get(k)) }
 } else baseProps
 if (!p.optBoolean("visible", true)) return
 val type = node.getString("type")
 val radius = p.num("radius").dp
 val ellipse = p.optBoolean("ellipse", false)
 val shape = if (ellipse) CircleShape else RoundedCornerShape(radius)
 val width = p.num("width", -1.0)
 val requestedHeight = p.num("height", -1.0)
 val nodeText = if (ov != null && ov.has("text")) ov.optString("text") else node.optString("text")
 val rawText = if (p.has("textKey") && runtime != null) runtime.displayText(p.optString("textKey"), nodeText) else nodeText
 val replacedText = rawText.replace("{count}", counter.toString()).replace("{参数}", parameter)
 val text = runtime?.applyVars(replacedText) ?: replacedText
 val explicitLines = text.count { it == '\n' } + 1
 val fontSizeValue = p.num("fontSize", 16.0)
 val lineHeightSp = if (p.has("lineHeight") && p.num("lineHeight", 0.0) > 0f) p.num("lineHeight", 0.0).coerceIn(0f, 400f) else fontSizeValue * 1.45f
 val minimumTextHeight = with(LocalDensity.current) { lineHeightSp.sp.toDp().value } * explicitLines + p.num("paddingY")*2
 val height = if (requestedHeight > 0 && type in listOf("Text", "Button")) maxOf(requestedHeight, minimumTextHeight) else requestedHeight
 var m: Modifier = Modifier.onGloballyPositioned { coords ->
  val b = coords.boundsInWindow()
  boxes[id] = JSONObject().put("id", id).put("x", b.left).put("y", b.top).put("width", b.width).put("height", b.height)
 }
 m = if (width > 0) m.width(width.dp) else if (type != "Text" || p.optString("align") in listOf("center", "end")) m.fillMaxWidth() else m
 if (height > 0) m = m.height(height.dp)
 val opacity = p.num("opacity", 100.0).coerceIn(0f, 100f) / 100f
 if (opacity < 1f) m = m.alpha(opacity)
 val rotation = p.num("rotation", 0.0).coerceIn(-360f, 360f)
 if (rotation != 0f) m = m.graphicsLayer { rotationZ = rotation }
 val blurRadius = p.num("blur", 0.0).coerceIn(0f, 60f)
 if (blurRadius > 0f) m = m.blur(blurRadius.dp, BlurredEdgeTreatment.Unbounded)
 val strokeWidth = p.num("strokeWidth")
 if (strokeWidth > 0f && type != "Image") {
  val strokeColor = color(p.optString("strokeColor", "#CCCCCC"))
  val strokeAlpha = p.num("strokeOpacity", 100.0).coerceIn(0f, 100f) / 100f
  val strokeAlign = p.optString("strokeAlign", "center")
  val strokeJoin = when (p.optString("strokeJoin", "miter")) { "round" -> GStrokeJoin.Round; "bevel" -> GStrokeJoin.Bevel; else -> GStrokeJoin.Miter }
  val strokeCap = when (p.optString("strokeCap", "butt")) { "round" -> GStrokeCap.Round; "square" -> GStrokeCap.Square; else -> GStrokeCap.Butt }
  val miterDeg = p.num("strokeMiter", 30.0).coerceIn(1f, 180f)
  val miterRatio = (1.0 / kotlin.math.sin(Math.toRadians(miterDeg / 2.0))).toFloat().coerceIn(1f, 100f)
  val dashed = p.optString("strokeStyle") == "dashed"
  val cornerRadius = radius
  m = m.drawWithContent {
   drawContent()
   val sw = strokeWidth.dp.toPx()
   val inset = when (strokeAlign) { "inside" -> sw / 2f; "outside" -> -sw / 2f; else -> 0f }
   val effect = if (dashed) PathEffect.dashPathEffect(floatArrayOf(sw * 2.5f, sw * 1.8f), 0f) else null
   if (ellipse) {
    drawOval(
     color = strokeColor.copy(alpha = strokeAlpha),
     topLeft = Offset(inset, inset),
     size = Size(size.width - inset * 2f, size.height - inset * 2f),
     style = Stroke(width = sw, cap = strokeCap, join = strokeJoin, miter = miterRatio, pathEffect = effect)
    )
   } else {
    val rr = (cornerRadius.toPx() + if (strokeAlign == "outside") sw / 2f else 0f).coerceAtLeast(0f)
    drawRoundRect(
     color = strokeColor.copy(alpha = strokeAlpha),
     topLeft = Offset(inset, inset),
     size = Size(size.width - inset * 2f, size.height - inset * 2f),
     cornerRadius = CornerRadius(rr, rr),
     style = Stroke(width = sw, cap = strokeCap, join = strokeJoin, miter = miterRatio, pathEffect = effect)
    )
   }
  }
 }
 val shadows = p.optJSONArray("shadows")
 if (shadows != null && shadows.length() > 0) {
  val cornerPx = radius
  m = m.drawBehind {
   for (i in 0 until shadows.length()) {
    val shadow = shadows.optJSONObject(i) ?: continue
    drawDesignShadow(shadow, ellipse, cornerPx.toPx())
   }
  }
 }
 if (ellipse || radius.value > 0 || type == "Image") m = m.clip(shape)
 val gradient = p.optJSONObject("gradient")
 if (gradient != null) {
  val stops = ArrayList<Pair<Float, Color>>()
  val list = gradient.optJSONArray("stops")
  if (list != null) for (i in 0 until list.length()) {
   val stop = list.optJSONObject(i) ?: continue
   stops.add((stop.optDouble("position", 0.0).toFloat().coerceIn(0f, 100f) / 100f) to color(stop.optString("color", "#000000")))
  }
  if (stops.size >= 2) m = m.background(DesignGradientBrush(stops, gradient.optString("type", "linear"), gradient.optDouble("angle", 90.0).toFloat()))
 } else if (p.optString("background").isNotEmpty()) m = m.background(color(p.optString("background")))
 if (p.num("borderWidth") > 0) m = m.border(p.num("borderWidth").dp, color(p.optString("borderColor", "#DDDDDD")), shape)
 if (type != "Button" && node.has("action")) m = m.clickable { onAction(node) }
 m = m.padding(horizontal = p.num("paddingX").dp, vertical = p.num("paddingY").dp)
 val children = node.optJSONArray("children") ?: JSONArray()
 val gap = p.num("gap").dp
 val align = when(p.optString("align")) { "center" -> Alignment.CenterHorizontally; "end" -> Alignment.End; else -> Alignment.Start }
 val ink = color(p.optString("color", "#242035"), Color.Black)
 val size = fontSizeValue.sp
 val weight = FontWeight(p.optInt("fontWeight", 400).coerceIn(100,900))
 val family = when (p.optString("fontFamily")) { "serif" -> FontFamily.Serif; "monospace" -> FontFamily.Monospace; "cursive" -> FontFamily.Cursive; else -> FontFamily.SansSerif }
 val letterSpacing = p.num("letterSpacing", 0.0).coerceIn(-20f, 40f).sp
 when(type) {
  "Text" -> {
   val textAlign = when(p.optString("align")){"center"->TextAlign.Center;"end"->TextAlign.End;else->TextAlign.Start}
   // 单行文字（Figma 中本来就是一行的文案）永远不折行：按自然宽度测量，允许在自身文本框外继续绘制，
   // 避免 Android 字体略宽或被父级 Row/Column 挤压时把「动态壁纸」这类标签挤成两行、或被裁掉。
   val singleLine = !text.contains('\n') && (p.optBoolean("singleLine", false) || looksSingleLine(text, fontSizeValue, width))
   // 多行但每行本来放得下（Figma 自动宽度或每行自然宽度 ≤ 文本框）：只按文字里的 \n 断行，
   // 不再让 Compose 因字体度量略宽而二次折行（否则「开始\n转动」会被挤成三行压到下方内容上）。
   val noWrap = singleLine || p.optBoolean("noWrap", false)
   // 文本被运行期补丁改写后，原先的分段样式（spans）不再适用
   val spans = if (ov != null && ov.has("text")) null else p.optJSONArray("spans")
   val content: AnnotatedString = if (spans != null && spans.length() > 0) buildAnnotatedString {
    for (i in 0 until spans.length()) {
     val s = spans.optJSONObject(i) ?: continue
     val style = SpanStyle(
      color = if (s.has("color")) color(s.optString("color")) else Color.Unspecified,
      fontSize = if (s.has("fontSize")) s.optDouble("fontSize").toFloat().sp else TextUnit.Unspecified,
      fontWeight = if (s.has("fontWeight")) FontWeight(s.optInt("fontWeight").coerceIn(100, 900)) else null,
      letterSpacing = if (s.has("letterSpacing")) s.optDouble("letterSpacing").toFloat().sp else TextUnit.Unspecified
     )
     withStyle(style) { append(s.optString("text")) }
    }
   } else AnnotatedString(text)
   val textModifier = run {
    var tm = m
    // 固定高度文本框（按钮/标签/输入值等）：按 valign 在框内垂直对齐；旧数据没有 valign 时保持居中兼容。
    if (requestedHeight > 0) {
     val vAlign = when (p.optString("valign")) { "top" -> Alignment.Top; "bottom" -> Alignment.Bottom; else -> Alignment.CenterVertically }
     tm = tm.wrapContentHeight(vAlign, unbounded = true)
    }
    if (singleLine) tm = tm.wrapContentWidth(
     align = when(p.optString("align")){"center"->Alignment.CenterHorizontally;"end"->Alignment.End;else->Alignment.Start},
     unbounded = true
    )
    tm
   }
   // Figma 的行高是把多余行距上下均分（半行距），Compose 默认按字体升降部比例分配，会让文字整体偏下 1~2dp。
   val textStyle = TextStyle(lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None))
   Text(content, modifier=textModifier, style=textStyle, color=ink, fontSize=size, fontWeight=weight, fontFamily=family, letterSpacing=letterSpacing, lineHeight=lineHeightSp.sp,
    textAlign=textAlign, maxLines=if(noWrap) explicitLines else Int.MAX_VALUE, softWrap=!noWrap, overflow=TextOverflow.Visible)
  }
  "Input" -> {
   val valueKey = p.optString("valueKey")
   val initial = p.optString("initialValue", "")
   val value = runtime?.value(valueKey, initial) ?: initial
   val textAlign = when(p.optString("align")){"center"->TextAlign.Center;"end"->TextAlign.End;else->TextAlign.Start}
   FeatureInputNode(
    modifier = m, value = value, placeholder = p.optString("placeholder", ""),
    clearable = p.optBoolean("clearable", false), ink = ink, fontSize = fontSizeValue,
    fontWeight = weight, fontFamily = family, letterSpacing = letterSpacing,
    textAlign = textAlign, valign = p.optString("valign", "center"),
    maxLength = p.optInt("maxLength", 100),
    onValueChange = { runtime?.setValue(valueKey, it) },
    onClear = { runtime?.clearValue(valueKey) }
   )
  }
  "List" -> { FeatureListNode(node, p, runtime, m) }
  "Wheel" -> { FeatureWheelNode(node, p, runtime, m) }
  "Button" -> {
   // Compact designer-specified buttons must not inherit Material Button's
   // additional 16dp vertical content padding, which clips CJK glyphs.
   val buttonModifier = if (!p.has("background") && gradient == null) m.background(color("#6946D8"),shape) else m
   Box(buttonModifier.defaultMinSize(minHeight=if(height>0) 0.dp else 48.dp)
    .clickable(role=Role.Button) { onAction(node) }.padding(horizontal=8.dp),contentAlignment=Alignment.Center) {
    Text(text,color=ink,fontSize=size,fontWeight=weight,fontFamily=family,letterSpacing=letterSpacing,lineHeight=lineHeightSp.sp,maxLines=if(text.contains('\n')) Int.MAX_VALUE else 1,textAlign=TextAlign.Center,overflow=TextOverflow.Ellipsis)
   }
  }
  "Row" -> Row(m, horizontalArrangement=Arrangement.spacedBy(gap), verticalAlignment=when(p.optString("align")){"center"->Alignment.CenterVertically;"end"->Alignment.Bottom;else->Alignment.Top}) { for(i in 0 until children.length()) key(children.getJSONObject(i).getString("id")) { RenderNode(children.getJSONObject(i),counter,parameter,runtime,onAction) } }
  "Spacer" -> Spacer(m.height(if(height>0) height.dp else 16.dp))
  "Image" -> {
   val src = p.optString("src")
   val imgContext = LocalContext.current
   val bitmap = remember(src) {
    try {
     val bytes = if (src.startsWith("asset:")) imgContext.assets.open(src.removePrefix("asset:")).use { it.readBytes() }
      else Base64.decode(src.substringAfter(","), Base64.DEFAULT)
     BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
    } catch (_: Exception) { null }
   }
   val imageScale = if(p.optString("fit")=="fit") ContentScale.Fit else ContentScale.Crop
   val imageHeight = if(height>0) height.dp else 160.dp
   if(bitmap!=null) {
    // 图标自身颜色：fillColor + fillOpacity（0 = 保留原色，100 = 完全替换图标自身的线条/填充颜色）。
    // 兼容旧数据：只设置了「描边颜色」时，按图标颜色处理（旧版把改图标颜色叫成了描边）。
    val fillColor = color(p.optString("fillColor", "#FFFFFF"), Color.White)
    val fillOpacity = p.num("fillOpacity", 0.0).coerceIn(0f, 100f) / 100f
    val sw = p.num("strokeWidth").coerceIn(0f, 40f)
    val legacyStroke = !p.has("fillOpacity") && p.has("strokeColor")
    val tintColor = if (legacyStroke) color(p.optString("strokeColor", "#FFFFFF"), Color.White) else fillColor
    val tintAlpha = if (legacyStroke) p.num("strokeOpacity", 100.0).coerceIn(0f, 100f) / 100f else fillOpacity
    val fitMode = p.optString("fit") == "fit"
    Box(m.height(imageHeight), contentAlignment=Alignment.Center) {
     Canvas(Modifier.fillMaxSize()) {
      val bmp = bitmap.asAndroidBitmap()
      val boxW = this.size.width; val boxH = this.size.height
      if (bmp.width > 0 && bmp.height > 0 && boxW > 0f && boxH > 0f) {
       val fitScale = if (fitMode) minOf(boxW / bmp.width, boxH / bmp.height) else maxOf(boxW / bmp.width, boxH / bmp.height)
       val left = (boxW - bmp.width * fitScale) / 2f
       val top = (boxH - bmp.height * fitScale) / 2f
       val flipX = p.optBoolean("flipX", false)
       val strokePx = if (sw > 0f) sw.dp.toPx() / fitScale else 0f
       drawIntoCanvas { canvas ->
        val nc = canvas.nativeCanvas
        nc.save()
        if (flipX) {
         nc.translate(left + bmp.width * fitScale, top)
         nc.scale(-fitScale, fitScale)
        } else {
         nc.translate(left, top)
         nc.scale(fitScale, fitScale)
        }
        val bodyPaint = if (tintAlpha > 0f) glyphTintPaint(tintColor, tintAlpha) else Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        // 线条加粗：把图标自身的形状向外膨胀（每个像素向外扩 strokePx/2），线条变粗、空心保持空心。
        // 改的是图标内部的线条形状，不是给图标外面加边框。
        if (strokePx > 0f) {
         val radius = kotlin.math.min(strokePx / 2f, 24f)
         val steps = kotlin.math.ceil(radius).toInt()
         for (dy in -steps..steps) for (dx in -steps..steps) {
          if (dx == 0 && dy == 0) continue
          if (dx * dx + dy * dy > radius * radius + 0.5f) continue
          nc.drawBitmap(bmp, dx.toFloat(), dy.toFloat(), bodyPaint)
         }
        }
        // 画图标本体；有图标颜色时只替换图标自身不透明像素的颜色（相当于改 SVG 内部的 fill / stroke 颜色），
        // 透明区域保持透明，不会在图标外面多出一圈描边。
        nc.drawBitmap(bmp, 0f, 0f, bodyPaint)
        nc.restore()
       }
      }
     }
    }
   } else Box(m.height(imageHeight).background(color(p.optString("background","#E9E3FA"))),contentAlignment=Alignment.Center) { Text(if(text.isNotEmpty())text else "点选并导入图片",color=ink,fontSize=size) }
  }
  else -> if(p.optString("layout")=="absolute") Box(m) {
   for(i in 0 until children.length()) key(children.getJSONObject(i).getString("id")) {
    val child=children.getJSONObject(i)
    val cp=child.optJSONObject("props") ?: JSONObject()
    // 子节点定位同样要读取运行期补丁（例如菜单被移动到被点击卡片下方）
    val cov=runtime?.overrides?.get(shortNodeId(child.optString("id")))?.optJSONObject("props")
    val cx=if(cov!=null && cov.has("x")) cov.num("x") else cp.num("x")
    val cy=if(cov!=null && cov.has("y")) cov.num("y") else cp.num("y")
    Box(Modifier.offset(cx.dp,cy.dp)) { RenderNode(child,counter,parameter,runtime,onAction) }
   }
  } else Column(m,verticalArrangement=Arrangement.spacedBy(gap),horizontalAlignment=align) { for(i in 0 until children.length()) key(children.getJSONObject(i).getString("id")) { RenderNode(children.getJSONObject(i),counter,parameter,runtime,onAction) } }
 }
}


// 估算单行自然宽度：中文/全角按 1em、英文数字按 0.58em 计。旧数据没有 singleLine 标记时用它兜底判断，
// 只有文本框宽度容得下一行自然宽度时才按单行处理，多行段落仍然正常换行。
private fun looksSingleLine(text: String, fontSize: Float, width: Float): Boolean {
 if (text.contains('\n') || width <= 0f) return false
 var em = 0f
 for (ch in text) em += if (ch.code < 128) 0.58f else 1f
 return width >= em * fontSize * 0.82f
}

private fun glyphTintPaint(tint: Color, alpha: Float): Paint {
 val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
 paint.colorFilter = PorterDuffColorFilter(tint.copy(alpha = (tint.alpha * alpha).coerceIn(0f, 1f)).toArgb(), PorterDuff.Mode.SRC_IN)
 return paint
}
