package com.vibe.nativeapp

import android.content.Context
import android.util.Log
import android.widget.Toast
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

internal data class OptionItem(val text: String, val weight: Int = 1) {
 fun toJson(): JSONObject = JSONObject().put("text", text).put("weight", weight)
 companion object {
  fun fromJson(o: JSONObject): OptionItem {
   val text = (o.optString("text").ifEmpty { o.optString("name") }).trim()
   return OptionItem(text, o.optInt("weight", 1).coerceIn(1, 99))
  }
 }
}

internal data class DialogSpec(
 val kind: String, // "addItem" | "promptInput" | "promptConfirm"
 val dataKey: String = "",
 val title: String = "",
 val body: String = "",
 val placeholder: String = "",
 val maxLength: Int = 24,
 val nonEmpty: Boolean = false,
 val confirmText: String = "保存",
 val cancelText: String = "取消",
 val input: Boolean = true,
 val initial: String = "",
 val successMessage: String = ""
)

internal fun shortNodeId(id: String): String =
 if (id.contains("-ds-2eba-")) id.substringAfterLast("-ds-2eba-") else id

private fun boxJson(b: androidx.compose.ui.geometry.Rect): JSONObject =
 JSONObject().put("x", b.left.toDouble()).put("y", b.top.toDouble()).put("width", b.width.toDouble()).put("height", b.height.toDouble())

// 页面运行期状态：列表数据、输入框数据、转盘结果、弹窗，以及可选的本地持久化。
internal class FeatureRuntime(context: Context, document: JSONObject) {
 private val appContext = context.applicationContext
 private val prefs = appContext.getSharedPreferences("vibe_feature_state", Context.MODE_PRIVATE)
 private val doc: JSONObject = document
 private val storeKey: String = document.optJSONObject("appState")?.optString("storeKey").orEmpty().ifEmpty { "default" }
 val remember: Boolean get() = doc.optJSONObject("features")?.optJSONObject("rules")?.optBoolean("remember", true) ?: true
 val probability: String get() = doc.optJSONObject("features")?.optJSONObject("rules")?.optString("probability", "equal") ?: "equal"

 val lists = mutableStateMapOf<String, List<OptionItem>>()
 val values = mutableStateMapOf<String, String>()
 val spinTokens = mutableStateMapOf<String, Long>()
 val spinTargets = mutableStateMapOf<String, Int>()
 val spinning = mutableStateMapOf<String, Boolean>()
 var result by mutableStateOf("")
  private set
 var dialog by mutableStateOf<DialogSpec?>(null)
  private set
 // 交互状态：vars 保存开关/模式/数值等轻量状态，overrides 保存节点属性/文本的局部补丁。
 // 两者都是 snapshot state，RenderNode 读取后会按节点粒度自动重组。
 val vars = mutableStateMapOf<String, String>()
 val overrides = mutableStateMapOf<String, JSONObject>()
 private var pendingInput: String? = null
 private var activeMenu: String? = null
 private var activeScrim: String? = null
 private val allNodeKeys = HashSet<String>()
 private val menuNodeKeys = HashSet<String>()
 private val scrimNodeKeys = HashSet<String>()

 init {
  indexDocument(document)
  loadInitial(document)
  logEvent("INIT")
 }

 private fun indexDocument(document: JSONObject) {
  val pages = document.optJSONArray("pages") ?: return
  for (i in 0 until pages.length()) {
   val root = pages.optJSONObject(i)?.optJSONObject("root") ?: continue
   indexNode(root)
  }
 }

 private fun indexNode(node: JSONObject) {
  val key = shortNodeId(node.optString("id"))
  allNodeKeys.add(key)
  val action = node.optJSONObject("action")
  if (action != null) {
   when (action.optString("type")) {
    "openMenu" -> action.optString("menu").takeIf { it.isNotEmpty() }?.let { menuNodeKeys.add(shortNodeId(it)) }
    "closeMenu" -> scrimNodeKeys.add(key)
   }
   if (action.has("scrim")) scrimNodeKeys.add(shortNodeId(action.optString("scrim")))
  }
  val children = node.optJSONArray("children") ?: return
  for (i in 0 until children.length()) children.optJSONObject(i)?.let { indexNode(it) }
 }

 private fun loadInitial(document: JSONObject) {
  val state = document.optJSONObject("appState") ?: JSONObject()
  val saved = if (remember) runCatching { prefs.getString("state_$storeKey", null) }.getOrNull() else null
  val source = if (!saved.isNullOrEmpty()) runCatching { JSONObject(saved) }.getOrNull() ?: state else state
  val hasSaved = !saved.isNullOrEmpty()
  val docVars = document.optJSONObject("vars")
  if (docVars != null) for (key in docVars.keys()) vars[key] = docVars.optString(key, "")
  val listsJson = source.optJSONObject("lists") ?: JSONObject()
  for (key in listsJson.keys()) {
   val arr = listsJson.optJSONArray(key) ?: continue
   val items = ArrayList<OptionItem>()
   for (i in 0 until arr.length()) {
    val obj = arr.optJSONObject(i) ?: continue
    val item = OptionItem.fromJson(obj)
    if (item.text.isNotEmpty()) items.add(item)
   }
   lists[key] = items
  }
  val valuesJson = source.optJSONObject("values") ?: JSONObject()
  for (key in valuesJson.keys()) values[key] = valuesJson.optString(key, "")
  result = source.optString("result", "")
  if (result.isEmpty()) result = lists["options"]?.firstOrNull()?.text.orEmpty()
  if (hasSaved) {
   val savedVars = source.optJSONObject("vars")
   if (savedVars != null) for (key in savedVars.keys()) vars[key] = savedVars.optString(key, "")
   val savedOverrides = source.optJSONObject("overrides")
   if (savedOverrides != null) for (key in savedOverrides.keys()) {
    val k = shortNodeId(key)
    if (k in menuNodeKeys || k in scrimNodeKeys || k !in allNodeKeys) continue
    val o = savedOverrides.optJSONObject(key) ?: continue
    overrides[k] = JSONObject(o.toString())
   }
  }
 }

 fun value(key: String, fallback: String = ""): String = values[key] ?: fallback
 fun setValue(key: String, value: String) { values[key] = value }
 fun clearValue(key: String) {
  values[key] = ""
  logEvent("CLEAR_INPUT", JSONObject().put("key", key))
 }

 fun displayText(key: String, fallback: String): String {
  if (key == "result") return result.ifEmpty { fallback }
  return values[key]?.takeIf { it.isNotEmpty() } ?: fallback
 }

 fun openAddDialog(action: JSONObject) {
  pendingPrompt = null
  val validation = action.optJSONObject("validation") ?: JSONObject()
  dialog = DialogSpec(
   kind = "addItem",
   dataKey = action.optString("target", "options"),
   title = action.optString("title", "添加"),
   placeholder = action.optString("placeholder", "请输入"),
   maxLength = validation.optInt("maxLength", 12).coerceIn(1, 100),
   nonEmpty = validation.optBoolean("nonEmpty", true),
   confirmText = "保存",
   cancelText = "取消",
   input = true,
   successMessage = action.optString("message", "已添加")
  )
  logEvent("DIALOG_OPEN", JSONObject().put("key", dialog?.dataKey.orEmpty()))
 }

 fun closeDialog() {
  if (dialog != null) logEvent("DIALOG_CLOSE")
  dialog = null
  pendingPrompt = null
 }

 fun submitDialog(raw: String): String? {
  val spec = dialog ?: return null
  if (spec.kind == "addItem") {
   val text = raw.trim()
   if (spec.nonEmpty && text.isEmpty()) {
    logEvent("ADD_REJECT", JSONObject().put("reason", "blank"))
    return "内容不能为空，请填写后再保存"
   }
   if (text.length > spec.maxLength) return "最多 ${spec.maxLength} 个字"
   val error = addItem(spec.dataKey, text, spec.successMessage)
   if (error != null) return error
   dialog = null
   return null
  }
  val text = if (spec.input) raw.trim() else ""
  if (spec.kind == "promptInput" && spec.nonEmpty && text.isEmpty()) return "内容不能为空，请填写后再保存"
  if (spec.input && text.length > spec.maxLength) return "最多 ${spec.maxLength} 个字"
  val pending = pendingPrompt
  pendingPrompt = null
  dialog = null
  if (pending != null) applyPrompt(pending, text)
  return null
 }

 // ---------------------------------------------------------------------------
 // 通用交互动作：patch / toggle / cycle / adjust / prompt / openMenu / filter
 // ---------------------------------------------------------------------------

 private var pendingPrompt: JSONObject? = null

 private fun toast(message: String) {
  if (message.isNotEmpty()) Toast.makeText(appContext, resolve(message), Toast.LENGTH_SHORT).show()
 }

 /** 解析模板：{text} 为弹窗输入，{varName} 为交互变量。 */
 fun resolve(input: String): String {
  if (input.isEmpty()) return input
  var s = input
  val text = pendingInput
  if (text != null && s.contains("{text}")) s = s.replace("{text}", text)
  if (s.indexOf('{') >= 0) {
   for ((k, v) in HashMap(vars)) s = s.replace("{$k}", v)
  }
  return s
 }

 /** 供 RenderNode 在组合期间调用：读取 vars 会订阅其变化。 */
 fun applyVars(input: String): String {
  if (input.indexOf('{') < 0) return input
  var s = input
  for ((k, v) in HashMap(vars)) s = s.replace("{$k}", v)
  return s
 }

 private fun normalizeKey(raw: String): String {
  var key = raw
  if (key.startsWith("{") && key.endsWith("}")) {
   val name = key.substring(1, key.length - 1)
   key = vars[name] ?: key
  }
  return shortNodeId(key)
 }

 /** 补丁写入时只替换 {text}（弹窗输入）；{varName} 保留给渲染时 resolve，避免把动态模板冻结成静态文案。 */
 private fun resolveInputOnly(input: String): String {
  val text = pendingInput
  return if (text != null && input.contains("{text}")) input.replace("{text}", text) else input
 }

 private fun resolveValue(value: Any?): Any? = if (value is String) resolveInputOnly(value) else value

 fun applyPatch(patchMap: JSONObject?) {
  if (patchMap == null) return
  for (rawKey in patchMap.keys()) {
   val key = normalizeKey(rawKey)
   val entry = patchMap.optJSONObject(rawKey) ?: continue
   val cur = overrides[key]?.let { JSONObject(it.toString()) } ?: JSONObject()
   val propsOut = cur.optJSONObject("props") ?: JSONObject()
   val propsIn = entry.optJSONObject("props")
   if (propsIn != null) for (k in propsIn.keys()) {
    propsOut.put(k, resolveValue(propsIn.get(k)))
   }
   if (entry.has("text")) cur.put("text", resolveInputOnly(entry.optString("text")))
   cur.put("props", propsOut)
   overrides[key] = cur
  }
 }

 private fun doToggle(action: JSONObject) {
  val key = action.optString("key")
  if (key.isEmpty()) return
  val current = vars[key] ?: action.optString("initial", "off")
  val next = if (current == "on") "off" else "on"
  vars[key] = next
  val state = action.optJSONObject("states")?.optJSONObject(next) ?: return
  applyPatch(state.optJSONObject("patch"))
  val msg = state.optString("message", "")
  if (msg.isNotEmpty()) toast(msg)
  persistState()
 }

 private fun doCycle(action: JSONObject) {
  val steps = action.optJSONArray("steps") ?: return
  if (steps.length() == 0) return
  val key = action.optString("key")
  val current = vars[key]
  var index = -1
  for (i in 0 until steps.length()) {
   if (steps.optJSONObject(i)?.optString("value") == current) { index = i; break }
  }
  val next = ((index + 1) % steps.length()).let { steps.optJSONObject(it) } ?: return
  if (key.isNotEmpty()) vars[key] = next.optString("value")
  applyPatch(next.optJSONObject("patch"))
  val msg = next.optString("message", "")
  if (msg.isNotEmpty()) toast(msg)
  persistState()
 }

 private fun doAdjust(action: JSONObject) {
  val key = action.optString("key")
  val target = action.optString("target")
  val initial = action.optInt("initial", 0)
  val current = vars[key]?.toIntOrNull() ?: initial
  val delta = action.optInt("delta", 0)
  val next = current + delta
  val prefix = action.optString("prefix", "")
  val suffix = action.optString("suffix", "")
  fun write(value: Int) {
   if (target.isEmpty()) return
   val pm = JSONObject()
   pm.put(target, JSONObject().put("text", prefix + value + suffix))
   applyPatch(pm)
  }
  if (action.has("min") && next < action.optInt("min")) {
   write(current)
   toast(action.optString("minMessage", "已到最小值"))
   return
  }
  if (action.has("max") && next > action.optInt("max")) {
   write(current)
   toast(action.optString("maxMessage", "已到最大值"))
   return
  }
  if (key.isNotEmpty()) vars[key] = next.toString()
  write(next)
  val msg = action.optString("message", "")
  if (msg.isNotEmpty()) toast(msg.replace("{value}", next.toString()))
  persistState()
 }

 private fun openPrompt(action: JSONObject) {
  val mode = action.optString("mode", "input")
  val isInput = mode != "confirm"
  var initial = action.optString("initial", "")
  val initialVar = action.optString("initialVar", "")
  if (initialVar.isNotEmpty()) initial = vars[initialVar] ?: initial
  pendingPrompt = action
  dialog = DialogSpec(
   kind = if (isInput) "promptInput" else "promptConfirm",
   title = resolve(action.optString("title", "")),
   body = resolve(action.optString("message", "")),
   placeholder = action.optString("placeholder", "请输入"),
   maxLength = action.optInt("maxLength", 24).coerceIn(1, 100),
   nonEmpty = isInput,
   confirmText = action.optString("confirmText", if (isInput) "保存" else "确定"),
   cancelText = action.optString("cancelText", "取消"),
   input = isInput,
   initial = initial
  )
  logEvent("DIALOG_OPEN", JSONObject().put("key", action.optString("title")))
 }

 private fun applyPrompt(action: JSONObject, text: String) {
  pendingInput = text
  val setVars = action.optJSONObject("setVars")
  if (setVars != null) for (k in setVars.keys()) vars[k] = resolve(setVars.optString(k, ""))
  applyPatch(action.optJSONObject("patch"))
  val msg = action.optString("toast", "")
  if (msg.isNotEmpty()) toast(msg)
  pendingInput = null
  persistState()
 }

 private fun hideMenu() {
  val menu = activeMenu
  val scrim = activeScrim
  activeMenu = null
  activeScrim = null
  if (menu == null && scrim == null) return
  val pm = JSONObject()
  if (menu != null) pm.put(menu, JSONObject().put("props", JSONObject().put("visible", false)))
  if (scrim != null) pm.put(scrim, JSONObject().put("props", JSONObject().put("visible", false)))
  applyPatch(pm)
 }

 private fun effectiveProps(node: JSONObject): JSONObject {
  val base = node.optJSONObject("props") ?: JSONObject()
  val ov = overrides[shortNodeId(node.optString("id"))]?.optJSONObject("props") ?: return base
  val out = JSONObject(base.toString())
  for (k in ov.keys()) out.put(k, ov.get(k))
  return out
 }

 /** 在页面根坐标下查找节点，返回 [x, y, width, height]（所有绝对定位 x/y 逐级累加）。 */
 private fun findRect(node: JSONObject, targetKey: String, ox: Float, oy: Float): FloatArray? {
  val p = effectiveProps(node)
  val x = ox + p.optDouble("x", 0.0).toFloat()
  val y = oy + p.optDouble("y", 0.0).toFloat()
  if (shortNodeId(node.optString("id")) == targetKey) {
   return floatArrayOf(x, y, p.optDouble("width", 0.0).toFloat(), p.optDouble("height", 0.0).toFloat())
  }
  val children = node.optJSONArray("children") ?: return null
  for (i in 0 until children.length()) {
   val c = children.optJSONObject(i) ?: continue
   val hit = findRect(c, targetKey, x, y)
   if (hit != null) return hit
  }
  return null
 }

 private fun openMenu(action: JSONObject, pageRoot: JSONObject) {
  val menu = shortNodeId(action.optString("menu"))
  val anchor = shortNodeId(action.optString("anchor"))
  if (menu.isEmpty() || anchor.isEmpty()) return
  val rect = findRect(pageRoot, anchor, 0f, 0f) ?: return
  val menuW = action.optDouble("width", 126.0).toFloat()
  val offsetY = action.optDouble("offsetY", 70.0).toFloat()
  val marginX = action.optDouble("marginX", 26.0).toFloat()
  val pageW = effectiveProps(pageRoot).optDouble("width", 393.0).toFloat().let { if (it > 0f) it else 393f }
  var x = rect[0] + rect[2] - menuW - marginX
  if (x < 4f) x = 4f
  if (x + menuW > pageW - 4f) x = pageW - 4f - menuW
  var y = rect[1] + offsetY
  // 靠近页面底部时向上弹出，避免菜单被裁掉
  val menuH = action.optDouble("height", 84.0).toFloat()
  val pageH = effectiveProps(pageRoot).optDouble("height", 0.0).toFloat()
  if (pageH > 0f && y + menuH > pageH - 4f) y = rect[1] - menuH - 8f
  val scrim = shortNodeId(action.optString("scrim"))
  val pm = JSONObject()
  pm.put(menu, JSONObject().put("props", JSONObject().put("x", x.toDouble()).put("y", y.toDouble()).put("visible", true)))
  if (scrim.isNotEmpty()) pm.put(scrim, JSONObject().put("props", JSONObject().put("visible", true)))
  applyPatch(pm)
  val v = action.optJSONObject("vars")
  if (v != null) for (k in v.keys()) vars[k] = v.optString(k, "")
  // 菜单文案以节点当前文本为准（改名后菜单/确认弹窗显示新名字）
  val labelFrom = shortNodeId(action.optString("labelFrom"))
  if (labelFrom.isNotEmpty()) {
   val nameNode = findNode(pageRoot, labelFrom)
   if (nameNode != null) {
    val ovText = overrides[labelFrom]?.takeIf { it.has("text") }?.optString("text")
    vars["menu_label"] = ovText ?: nameNode.optString("text")
   }
  }
  activeMenu = menu
  activeScrim = scrim.takeIf { it.isNotEmpty() }
 }

 private fun doFilter(action: JSONObject) {
  val inputKey = action.optString("inputKey")
  val query = (if (inputKey.isNotEmpty()) values[inputKey] else "").orEmpty().trim().lowercase()
  val tokens = query.split(Regex("\\s+")).filter { it.isNotEmpty() }
  val items = action.optJSONObject("items") ?: return
  val pm = JSONObject()
  var shown = 0
  for (key in items.keys()) {
   val keywords = items.optString(key, "").lowercase()
   val match = tokens.isEmpty() || tokens.all { keywords.contains(it) }
   if (match) shown++
   pm.put(key, JSONObject().put("props", JSONObject().put("visible", match)))
  }
  val emptyKey = shortNodeId(action.optString("empty"))
  if (emptyKey.isNotEmpty()) pm.put(emptyKey, JSONObject().put("props", JSONObject().put("visible", shown == 0)))
  applyPatch(pm)
  when {
   tokens.isEmpty() -> toast("已显示全部品牌")
   shown == 0 -> toast("未找到匹配的品牌")
   else -> toast("找到 $shown 个相关品牌")
  }
  persistState()
 }

 private fun findNode(node: JSONObject, idKey: String): JSONObject? {
  if (shortNodeId(node.optString("id")) == idKey) return node
  val children = node.optJSONArray("children") ?: return null
  for (i in 0 until children.length()) {
   val hit = findNode(children.optJSONObject(i) ?: continue, idKey)
   if (hit != null) return hit
  }
  return null
 }

 /**
  * 统一动作入口。navigate/back 由调用方注入（切换页面、维护返回栈）。
  */
 fun perform(action: JSONObject, pageRoot: JSONObject, pageId: String, navigate: (String, String) -> Unit, back: (String) -> Unit) {
  val type = action.optString("type")
  if (type != "openMenu" && type != "closeMenu") hideMenu()
  when (type) {
   "toast" -> toast(action.optString("message", ""))
   "navigate" -> navigate(action.optString("target", pageId), action.optString("parameter", ""))
   "back" -> back(action.optString("fallback", ""))
   "patch" -> {
    applyPatch(action.optJSONObject("patch"))
    val msg = action.optString("message", "")
    if (msg.isNotEmpty()) toast(msg)
    persistState()
   }
   "toggle" -> doToggle(action)
   "cycle" -> doCycle(action)
   "adjust" -> doAdjust(action)
   "prompt" -> openPrompt(action)
   "openMenu" -> openMenu(action, pageRoot)
   "closeMenu" -> hideMenu()
   "filter" -> doFilter(action)
   // ---- 兼容旧版动作 ----
   "count" -> { /* legacy: no-op */ }
   "addItemDialog" -> openAddDialog(action)
   "appendItem" -> {
    val source = findNode(pageRoot, shortNodeId(action.optString("sourceNodeId")))
    val key = source?.optJSONObject("props")?.optString("valueKey").orEmpty()
    if (key.isNotEmpty()) addItem(action.optString("target", "options"), value(key, ""), action.optString("message", "已添加"))
   }
   "removeItem" -> {
    val dataKey = action.optString("target", "options")
    val list = lists[dataKey].orEmpty()
    val index = when (action.optString("itemFrom", "self")) { "first" -> 0; "last" -> list.lastIndex; else -> 0 }
    if (index >= 0) removeAt(dataKey, index)
   }
   "clearInput" -> {
    val targetNode = findNode(pageRoot, shortNodeId(action.optString("target")))
    val key = targetNode?.optJSONObject("props")?.optString("valueKey").orEmpty()
    if (key.isNotEmpty()) clearValue(key)
   }
   "saveData" -> {
    persistState()
    toast(action.optString("message", "已保存"))
    val target = action.optString("target")
    if (target.isNotEmpty() && target != pageId) navigate(target, "")
   }
   "spinWheel" -> {
    val wheel = findNode(pageRoot, shortNodeId(action.optString("target")))
    if (wheel != null) beginSpin(wheel)
   }
   else -> toast(action.optString("message", "已点击"))
  }
 }

 fun addItem(dataKey: String, raw: String, toastMessage: String = "已添加"): String? {
  val text = raw.trim()
  if (text.isEmpty()) {
   logEvent("ADD_REJECT", JSONObject().put("reason", "blank"))
   Toast.makeText(appContext, "内容不能为空", Toast.LENGTH_SHORT).show()
   return "内容不能为空"
  }
  val current = lists[dataKey].orEmpty()
  lists[dataKey] = current + OptionItem(text, 1)
  persistState()
  Toast.makeText(appContext, "$toastMessage「$text」", Toast.LENGTH_SHORT).show()
  logEvent("ADD_OK", JSONObject().put("key", dataKey).put("text", text).put("count", current.size + 1))
  return null
 }

 fun removeAt(dataKey: String, index: Int, toast: Boolean = true) {
  val current = lists[dataKey].orEmpty()
  if (index !in current.indices) return
  val removed = current[index]
  lists[dataKey] = current.filterIndexed { i, _ -> i != index }
  if (result == removed.text) result = lists[dataKey]?.firstOrNull()?.text.orEmpty()
  persistState()
  if (toast) Toast.makeText(appContext, "已删除「${removed.text}」", Toast.LENGTH_SHORT).show()
  logEvent("DELETE_OK", JSONObject().put("key", dataKey).put("index", index).put("text", removed.text).put("count", lists[dataKey]?.size ?: 0))
 }

 fun bumpWeight(dataKey: String, index: Int, delta: Int) {
  val current = lists[dataKey].orEmpty()
  if (index !in current.indices) return
  val item = current[index]
  val next = OptionItem(item.text, (item.weight + delta).coerceIn(1, 99))
  lists[dataKey] = current.toMutableList().also { it[index] = next }
  persistState()
  logEvent("WEIGHT_OK", JSONObject().put("key", dataKey).put("index", index).put("weight", next.weight))
 }

 fun beginSpin(wheelNode: JSONObject): Boolean {
  val wheelId = wheelNode.optString("id")
  val props = wheelNode.optJSONObject("props") ?: JSONObject()
  val dataKey = props.optString("dataKey", "options")
  val items = lists[dataKey].orEmpty()
  val minItems = props.optInt("minItems", 2).coerceIn(2, 12)
  if (items.size < minItems) {
   val message = "至少需要 ${maxOf(2, minItems)} 个选项才能转动"
   Toast.makeText(appContext, message, Toast.LENGTH_SHORT).show()
   logEvent("SPIN_REJECT", JSONObject().put("reason", "min_items").put("count", items.size))
   return false
  }
  val index = when (probability) {
   "weighted" -> {
    val total = items.sumOf { it.weight.coerceAtLeast(1) }
    var roll = Random.nextInt(total)
    var picked = 0
    for (i in items.indices) {
     roll -= items[i].weight.coerceAtLeast(1)
     if (roll < 0) { picked = i; break }
    }
    picked
   }
   else -> Random.nextInt(items.size)
  }
  spinTargets[wheelId] = index
  spinTokens[wheelId] = (spinTokens[wheelId] ?: 0L) + 1L
  logEvent("SPIN_START", JSONObject().put("wheel", wheelId).put("count", items.size).put("probability", probability))
  return true
 }

 fun finishSpin(wheelNode: JSONObject, index: Int) {
  val wheelId = wheelNode.optString("id")
  val props = wheelNode.optJSONObject("props") ?: JSONObject()
  val dataKey = props.optString("dataKey", "options")
  val items = lists[dataKey].orEmpty()
  val text = items.getOrNull(index)?.text.orEmpty()
  result = text
  spinning[wheelId] = false
  persistState()
  logEvent("SPIN_RESULT", JSONObject().put("wheel", wheelId).put("index", index).put("text", text).put("count", items.size))
 }

 fun persistState() {
  val snapshot = snapshot()
  if (remember) runCatching { prefs.edit().putString("state_$storeKey", storageJson().toString()).apply() }
  logEvent("STATE_SAVE", snapshot)
 }

 fun finish() { /* reserved */ }

 private fun storageJson(): JSONObject {
  val listsJson = JSONObject()
  for ((key, items) in lists) listsJson.put(key, JSONArray(items.map { it.toJson() }))
  val valuesJson = JSONObject()
  for ((key, value) in values) valuesJson.put(key, value)
  val varsJson = JSONObject()
  for ((key, value) in vars) varsJson.put(key, value)
  val overridesJson = JSONObject()
  for ((key, value) in overrides) overridesJson.put(key, JSONObject(value.toString()))
  return JSONObject().put("lists", listsJson).put("values", valuesJson).put("result", result)
   .put("vars", varsJson).put("overrides", overridesJson)
 }

 fun snapshot(): JSONObject {
  val listsJson = JSONObject()
  for ((key, items) in lists) listsJson.put(key, JSONArray(items.map { it.toJson() }))
  val valuesJson = JSONObject()
  for ((key, value) in values) valuesJson.put(key, value)
  val varsJson = JSONObject()
  for ((key, value) in vars) varsJson.put(key, value)
  return JSONObject()
   .put("lists", listsJson)
   .put("values", valuesJson)
   .put("vars", varsJson)
   .put("result", result)
   .put("dialogOpen", dialog != null)
   .put("spinning", JSONArray(spinning.filterValues { it }.keys.toList()))
   .put("probability", probability)
   .put("remember", remember)
 }

 fun logEvent(event: String, extra: JSONObject = JSONObject()) {
  try {
   val payload = JSONObject(extra.toString())
   payload.put("event", event)
   payload.put("state", snapshot())
   Log.d("VibeFeature", "EVENT " + payload.toString())
  } catch (_: Exception) { }
 }
}

private fun featureBox(key: String, bounds: androidx.compose.ui.geometry.Rect) {
 val record = boxJson(bounds)
 record.put("id", key)
 boxes[key] = record
}

// 弹窗直接画在主窗口的最上层，不用独立 Dialog 窗口：独立窗口的 boundsInWindow 是相对窗口而不是屏幕，
// 还会被系统居中/输入法平移，验收点按拿到的坐标会和实际画面不一致。
@Composable
internal fun FeatureDialog(runtime: FeatureRuntime?) {
 val rt = runtime ?: return
 val spec = rt.dialog ?: return
 var text by remember(spec) { mutableStateOf(spec.initial) }
 var error by remember(spec) { mutableStateOf("") }
 DisposableEffect(spec) { onDispose { boxes.remove("__dialog_input"); boxes.remove("__dialog_confirm"); boxes.remove("__dialog_cancel") } }
 val scrimInteraction = remember { MutableInteractionSource() }
 val cardInteraction = remember { MutableInteractionSource() }
 Box(
  Modifier.fillMaxSize().imePadding().background(Color(0x66000000))
   .clickable(interactionSource = scrimInteraction, indication = null) { rt.closeDialog() },
  contentAlignment = Alignment.Center
 ) {
  Column(
   Modifier.padding(horizontal = 28.dp).fillMaxWidth()
    .clickable(interactionSource = cardInteraction, indication = null) {}
    .background(Color(0xFFF7F2F6), RoundedCornerShape(28.dp)).padding(horizontal = 24.dp, vertical = 22.dp)
  ) {
   Text(spec.title, color = Color(0xFF2C1004), fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
   if (spec.body.isNotEmpty()) {
    Spacer(Modifier.height(8.dp))
    Text(spec.body, color = Color(0xFF7C6F5E), fontSize = 14.sp)
   }
   if (spec.input) {
    Spacer(Modifier.height(14.dp))
    Box(
     Modifier.fillMaxWidth().height(46.dp)
      .border(1.dp, if (error.isEmpty()) Color(0xFFE5E0D8) else Color(0xFFE5484D), RoundedCornerShape(10.dp))
      .background(Color(0xFFFFFCF8), RoundedCornerShape(10.dp))
      .padding(horizontal = 12.dp)
      .onGloballyPositioned { c -> featureBox("__dialog_input", c.boundsInWindow()) },
     contentAlignment = Alignment.CenterStart
    ) {
     BasicTextField(
      value = text,
      onValueChange = { text = it.take(spec.maxLength); if (error.isNotEmpty()) error = "" },
      singleLine = true,
      textStyle = TextStyle(color = Color(0xFF2C1004), fontSize = 16.sp, fontWeight = FontWeight.Medium),
      cursorBrush = SolidColor(Color(0xFFFF5B20)),
      modifier = Modifier.fillMaxWidth(),
      decorationBox = { inner ->
       Box(contentAlignment = Alignment.CenterStart) {
        if (text.isEmpty()) Text(spec.placeholder, color = Color(0xFFB6AA9A), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        inner()
       }
      }
     )
    }
   }
   if (error.isNotEmpty()) {
    Text(error, color = Color(0xFFE5484D), fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
   }
   Spacer(Modifier.height(10.dp))
   Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
    TextButton(
     onClick = { rt.closeDialog() },
     modifier = Modifier.onGloballyPositioned { c -> featureBox("__dialog_cancel", c.boundsInWindow()) }
    ) { Text(spec.cancelText, color = Color(0xFF7C6F5E)) }
    TextButton(
     onClick = { val err = rt.submitDialog(text); if (err != null) error = err },
     modifier = Modifier.onGloballyPositioned { c -> featureBox("__dialog_confirm", c.boundsInWindow()) }
    ) { Text(spec.confirmText, color = Color(0xFFFF5B20), fontWeight = FontWeight.SemiBold) }
   }
  }
 }
}

@Composable
internal fun FeatureInputNode(
 modifier: Modifier,
 value: String,
 placeholder: String,
 clearable: Boolean,
 ink: Color,
 fontSize: Float,
 fontWeight: FontWeight,
 fontFamily: FontFamily,
 letterSpacing: TextUnit,
 textAlign: TextAlign,
 valign: String,
 maxLength: Int,
 onValueChange: (String) -> Unit,
 onClear: () -> Unit
) {
 val contentAlignment = when (valign) {
  "top" -> Alignment.TopStart
  "bottom" -> Alignment.BottomStart
  else -> Alignment.CenterStart
 }
 Box(modifier, contentAlignment = contentAlignment) {
  BasicTextField(
   value = value,
   onValueChange = { next -> onValueChange(next.take(maxLength.coerceAtLeast(1))) },
   singleLine = true,
   textStyle = TextStyle(color = ink, fontSize = fontSize.sp, fontWeight = fontWeight, fontFamily = fontFamily, letterSpacing = letterSpacing, textAlign = textAlign),
   cursorBrush = SolidColor(ink),
   modifier = Modifier.fillMaxWidth(),
   decorationBox = { inner ->
    Box(contentAlignment = if (textAlign == TextAlign.Center) Alignment.Center else Alignment.CenterStart) {
     if (value.isEmpty() && placeholder.isNotEmpty()) {
      Text(placeholder, color = ink.copy(alpha = 0.35f), fontSize = fontSize.sp, fontWeight = fontWeight, fontFamily = fontFamily, maxLines = 1, overflow = TextOverflow.Ellipsis)
     }
     inner()
    }
   }
  )
  if (clearable && value.isNotEmpty()) {
   Box(
    Modifier.align(Alignment.CenterEnd).size(24.dp).clickable { onClear() },
    contentAlignment = Alignment.Center
   ) {
    Text("✕", color = ink.copy(alpha = 0.45f), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
   }
  }
 }
}

@Composable
internal fun FeatureListNode(node: JSONObject, p: JSONObject, runtime: FeatureRuntime?, modifier: Modifier) {
 val id = node.optString("id")
 val dataKey = p.optString("dataKey", "options")
 val items = runtime?.lists?.get(dataKey).orEmpty()
 val itemHeight = p.optDouble("itemHeight", 48.0).toFloat()
 val itemGap = p.optDouble("itemGap", 8.0).toFloat()
 val itemRadius = p.optDouble("itemRadius", 10.0).toFloat()
 val itemPaddingX = p.optDouble("itemPaddingX", 8.0).toFloat()
 val itemTextColor = color(p.optString("itemTextColor", "#2C1004"))
 val itemFontSize = p.optDouble("itemFontSize", 15.0).toFloat()
 val itemFontWeight = p.optInt("itemFontWeight", 500).coerceIn(100, 900)
 val itemBg = color(p.optString("itemBg", "#FFFFFF"))
 val deletable = p.optBoolean("deletable", false)
 val deleteColor = color(p.optString("deleteColor", "#FF5B7F"))
 val deleteSize = p.optDouble("deleteSize", 22.0).toFloat()
 val emptyText = p.optString("emptyText", "暂无内容")
 val weighted = runtime?.probability == "weighted"
 val density = LocalDensity.current

 // 列表项减少后清掉旧的合成点击区域，避免验收/自动化点到废弃位置。
 LaunchedEffect(items.size) {
  var i = items.size
  while (i < items.size + 20 && (boxes.containsKey("$id#delete-$i") || boxes.containsKey("$id#item-$i"))) {
   boxes.remove("$id#delete-$i")
   boxes.remove("$id#item-$i")
   i++
  }
 }

 Column(modifier.then(if (p.optDouble("height", -1.0) > 0) Modifier.verticalScroll(rememberScrollState()) else Modifier)) {
  if (items.isEmpty()) {
   Text(emptyText, color = Color(0xFF9A8F82), fontSize = 14.sp, modifier = Modifier.padding(12.dp))
  }
  for (index in items.indices) {
   val item = items[index]
   if (index > 0) Spacer(Modifier.height(itemGap.dp))
   Row(
    Modifier.fillMaxWidth().height(itemHeight.dp)
     .onGloballyPositioned { c -> featureBox("$id#item-$index", c.boundsInWindow()) }
     .background(itemBg, RoundedCornerShape(itemRadius.dp))
     .padding(horizontal = itemPaddingX.dp),
    verticalAlignment = Alignment.CenterVertically
   ) {
    Box(
     Modifier.weight(1f).height((itemHeight - 10f).coerceAtLeast(28f).dp)
      .border(1.dp, Color(0xFFE5E0D8), RoundedCornerShape(10.dp))
      .background(Color.White, RoundedCornerShape(10.dp))
      .padding(horizontal = 10.dp),
     contentAlignment = Alignment.CenterStart
    ) {
     Text(item.text, color = itemTextColor, fontSize = itemFontSize.sp, fontWeight = FontWeight(itemFontWeight), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    if (weighted && runtime != null) {
     Spacer(Modifier.width(6.dp))
     Row(
      Modifier.height(34.dp).background(Color(0xFFFFF1DF), RoundedCornerShape(17.dp)).padding(horizontal = 4.dp),
      verticalAlignment = Alignment.CenterVertically
     ) {
      Box(Modifier.size(26.dp).clickable { runtime.bumpWeight(dataKey, index, -1) }, contentAlignment = Alignment.Center) {
       Canvas(Modifier.size(18.dp)) { drawCircle(Color(0xFFFF8A1F), radius = size.minDimension / 2f); drawRoundRect(Color.White, topLeft = Offset(size.width * 0.25f, size.height * 0.44f), size = Size(size.width * 0.5f, size.height * 0.12f), cornerRadius = CornerRadius(2f, 2f)) }
      }
      Box(Modifier.width(34.dp).height(26.dp).background(Color.White, RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
       Text(item.weight.toString(), color = itemTextColor, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
      }
      Box(Modifier.size(26.dp).clickable { runtime.bumpWeight(dataKey, index, 1) }, contentAlignment = Alignment.Center) {
       Canvas(Modifier.size(18.dp)) {
        drawCircle(Color(0xFFFF8A1F), radius = size.minDimension / 2f)
        drawRoundRect(Color.White, topLeft = Offset(size.width * 0.25f, size.height * 0.44f), size = Size(size.width * 0.5f, size.height * 0.12f), cornerRadius = CornerRadius(2f, 2f))
        drawRoundRect(Color.White, topLeft = Offset(size.width * 0.44f, size.height * 0.25f), size = Size(size.width * 0.12f, size.height * 0.5f), cornerRadius = CornerRadius(2f, 2f))
       }
      }
     }
    }
    if (deletable && runtime != null) {
     Spacer(Modifier.width(4.dp))
     Box(
      Modifier.size(deleteSize.dp).clickable { runtime.removeAt(dataKey, index) }
       .onGloballyPositioned { c -> featureBox("$id#delete-$index", c.boundsInWindow()) },
      contentAlignment = Alignment.Center
     ) {
      Canvas(Modifier.size(deleteSize.dp)) {
       val w = size.width; val h = size.height
       val col = deleteColor
       drawRoundRect(col, topLeft = Offset(w * 0.24f, h * 0.22f), size = Size(w * 0.52f, h * 0.10f), cornerRadius = CornerRadius(w * 0.04f, w * 0.04f))
       drawRoundRect(col, topLeft = Offset(w * 0.40f, h * 0.12f), size = Size(w * 0.20f, h * 0.09f), cornerRadius = CornerRadius(w * 0.03f, w * 0.03f))
       drawRoundRect(col, topLeft = Offset(w * 0.30f, h * 0.30f), size = Size(w * 0.40f, h * 0.55f), cornerRadius = CornerRadius(w * 0.08f, w * 0.08f))
       drawRoundRect(Color.White, topLeft = Offset(w * 0.42f, h * 0.40f), size = Size(w * 0.045f, h * 0.34f), cornerRadius = CornerRadius(2f, 2f))
       drawRoundRect(Color.White, topLeft = Offset(w * 0.535f, h * 0.40f), size = Size(w * 0.045f, h * 0.34f), cornerRadius = CornerRadius(2f, 2f))
      }
     }
    }
   }
  }
 }
}

private data class WheelLayer(val node: JSONObject, val x: Float, val y: Float, val w: Float, val h: Float, val angleKey: Float)

@Composable
internal fun FeatureWheelNode(node: JSONObject, p: JSONObject, runtime: FeatureRuntime?, modifier: Modifier) {
 val id = node.optString("id")
 val dataKey = p.optString("dataKey", "options")
 val items = runtime?.lists?.get(dataKey).orEmpty()
 val paletteRaw = p.optJSONArray("colors")
 val palette = ArrayList<Color>()
 if (paletteRaw != null) for (i in 0 until paletteRaw.length()) palette.add(color(paletteRaw.optString(i, "#F5A9B8"), Color(0xFFF5A9B8)))
 if (palette.isEmpty()) {
  palette.addAll(listOf(Color(0xFFF5A9B8), Color(0xFF9ED0F0), Color(0xFFFFD28E), Color(0xFFBBA7F2), Color(0xFF9FE0C8), Color(0xFFF7B7A3), Color(0xFFB7D6F2), Color(0xFFF4C2E0)))
 }
 val textColor = color(p.optString("textColor", "#3C2014"), Color(0xFF3C2014))
 val textSize = p.optDouble("textSize", 14.0).toFloat()
 val minItems = p.optInt("minItems", 2).coerceIn(2, 12)
 val duration = p.optInt("spinDuration", 2600).coerceIn(600, 6000)
 val boxW = p.optDouble("width", 0.0).toFloat().let { if (it > 0f) it else 340f }
 val boxH = p.optDouble("height", 0.0).toFloat().let { if (it > 0f) it else boxW }
 // 转盘转成原生 Wheel 时会保留原 Figma 图层（圆盘切图 + 食物切图 + 选项文案）。
 // 有切图图层时优先用它们做外观；选项列表增删后仍沿用圆盘/食物切图，选项文字按当前列表重画。
 val layers = ArrayList<WheelLayer>()
 val childArr = node.optJSONArray("children")
 if (childArr != null) for (i in 0 until childArr.length()) {
  val c = childArr.optJSONObject(i) ?: continue
  val cp = c.optJSONObject("props") ?: JSONObject()
  if (!cp.optBoolean("visible", true)) continue
  val x = cp.optDouble("x", 0.0).toFloat()
  val y = cp.optDouble("y", 0.0).toFloat()
  val w = cp.optDouble("width", 0.0).toFloat().let { if (it > 0f) it else boxW }
  val hRaw = cp.optDouble("height", 0.0).toFloat()
  val h = if (hRaw > 0f) hRaw else maxOf(8f, cp.optDouble("fontSize", 14.0).toFloat() * 1.4f)
  val dx = x + w / 2f - boxW / 2f
  val dy = y + h / 2f - boxH / 2f
  val deg = ((Math.toDegrees(kotlin.math.atan2(dy.toDouble(), dx.toDouble())).toFloat() + 90f) % 360f + 360f) % 360f
  layers.add(WheelLayer(c, x, y, w, h, deg))
 }
 val disc = layers.firstOrNull { it.node.optString("type") == "Image" && it.w >= boxW * 0.9f && it.h >= boxH * 0.9f }
 val foodLayers = layers.filter { it.node.optString("type") == "Image" && it !== disc }.sortedBy { it.angleKey }
 val textLayers = layers.filter { it.node.optString("type") == "Text" && it.node.optString("text").isNotEmpty() }.sortedBy { it.angleKey }
 val hasArt = layers.isNotEmpty()
 val artTexts = textLayers.map { it.node.optString("text").trim() }
 // 列表与切图上的选项一致时整张切图直接显示（与设计稿一致，文字随盘转动）；
 // 列表被增删改后隐藏切图上的旧文字，按当前扇区动态绘制选项文字。
 val staticArt = hasArt && items.isNotEmpty() && artTexts.isNotEmpty() && items.size == artTexts.size && items.map { it.text.trim() }.toSet() == artTexts.toSet()
 val tokens = runtime?.spinTokens?.get(id) ?: 0L
 val targetIndex = runtime?.spinTargets?.get(id) ?: 0
 var angle by remember(id) { mutableStateOf(0f) }
 val currentItems by rememberUpdatedState(items)
 val currentTarget by rememberUpdatedState(targetIndex)
 val currentStatic by rememberUpdatedState(staticArt)
 val currentArtTexts by rememberUpdatedState(artTexts)

 LaunchedEffect(tokens) {
  if (tokens == 0L || runtime == null) return@LaunchedEffect
  val list = currentItems
  val n = list.size
  if (n < minItems) return@LaunchedEffect
  runtime.spinning[id] = true
  val sweep = 360f / n
  // 切图上的扇区以「选项文字在盘面上的实际方位」为准（正中指针指向该扇区中心），
  // 因此按目标选项文字在切图上的序号算角度；没有切图或列表已改时用扇区中心公式。
  val artIdx = if (currentStatic) currentArtTexts.indexOf(list.getOrNull(currentTarget)?.text?.trim() ?: "") else -1
  val desired = if (artIdx >= 0) (-(artIdx * sweep) % 360f + 360f) % 360f
   else (-(currentTarget + 0.5f) * sweep % 360f + 360f) % 360f
  val current = ((angle % 360f) + 360f) % 360f
  val delta = ((desired - current) % 360f + 360f) % 360f + 360f * 5f
  val start = angle
  animate(initialValue = 0f, targetValue = 1f, animationSpec = tween(durationMillis = duration, easing = FastOutSlowInEasing)) { value, _ ->
   angle = start + delta * value
  }
  runtime.finishSpin(node, currentTarget)
 }

 Box(modifier, contentAlignment = Alignment.Center) {
  val density = LocalDensity.current
  if (hasArt) {
   Box(Modifier.fillMaxSize().graphicsLayer { rotationZ = angle }) {
    if (disc != null) {
     Box(Modifier.offset(disc.x.dp, disc.y.dp)) { RenderNode(disc.node, 0, "", null) {} }
    }
    if (staticArt) {
     for (l in layers) {
      if (l === disc) continue
      Box(Modifier.offset(l.x.dp, l.y.dp)) { RenderNode(l.node, 0, "", null) {} }
     }
    } else {
     val n = maxOf(1, items.size)
     val sweep = 360f / n
     val radius = minOf(boxW, boxH) / 2f
     if (items.isNotEmpty() && foodLayers.isNotEmpty()) {
      for (i in items.indices) {
       val f = foodLayers[i % foodLayers.size]
       val rad = Math.toRadians((-90f + (i + 0.5f) * sweep).toDouble())
       val fx = boxW / 2f + (cos(rad) * radius * 0.58f).toFloat() - f.w / 2f
       val fy = boxH / 2f + (sin(rad) * radius * 0.58f).toFloat() - f.h / 2f
       key("food-$i") { Box(Modifier.offset(fx.dp, fy.dp)) { RenderNode(f.node, 0, "", null) {} } }
      }
     }
     if (items.isNotEmpty()) {
      Canvas(Modifier.fillMaxSize()) {
       val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
        this.color = textColor.toArgb()
        this.textAlign = android.graphics.Paint.Align.CENTER
        this.isFakeBoldText = true
        this.textSize = textSize * density.density
       }
       val cx = size.width / 2f
       val cy = size.height / 2f
       val radius = minOf(size.width, size.height) / 2f
       for (i in items.indices) {
        val rad = Math.toRadians((-90f + (i + 0.5f) * sweep).toDouble())
        val x = cx + (cos(rad) * radius * 0.52f).toFloat()
        val y = cy + (sin(rad) * radius * 0.52f).toFloat() + paint.textSize * 0.34f
        drawContext.canvas.nativeCanvas.drawText(items[i].text.take(4), x, y, paint)
       }
      }
     }
    }
   }
   if (items.isEmpty()) {
    Text("暂无选项", color = textColor.copy(alpha = 0.7f), fontSize = 14.sp)
   }
   return@Box
  }
  // 没有切图图层的 Wheel（例如 AI 直接生成的原生转盘）：按选项动态绘制扇区。
  Canvas(Modifier.fillMaxSize()) {
   val cx = size.width / 2f
   val cy = size.height / 2f
   val radius = minOf(size.width, size.height) / 2f
   val n = maxOf(1, items.size)
   val sweep = 360f / n
   // 外圈金色底座
   drawCircle(Color(0xFFF3B23F), radius = radius, center = Offset(cx, cy))
   drawCircle(Color(0xFFFFD77A), radius = radius * 0.965f, center = Offset(cx, cy))
   rotate(angle, pivot = Offset(cx, cy)) {
    val sectorRadius = radius * 0.92f
    if (items.isEmpty()) {
     drawCircle(Color(0xFFFFF3D6), radius = sectorRadius, center = Offset(cx, cy))
    } else {
     for (i in items.indices) {
      val startAngle = -90f + i * sweep
      drawArc(
       color = palette[i % palette.size],
       startAngle = startAngle,
       sweepAngle = sweep,
       useCenter = true,
       topLeft = Offset(cx - sectorRadius, cy - sectorRadius),
       size = Size(sectorRadius * 2f, sectorRadius * 2f)
      )
     }
    }
    // 分隔线
    if (items.size > 1) {
     for (i in items.indices) {
      val deg = -90f + i * sweep
      val rad = Math.toRadians(deg.toDouble())
      val x = cx + (cos(rad) * sectorRadius).toFloat()
      val y = cy + (sin(rad) * sectorRadius).toFloat()
      drawLine(Color.White.copy(alpha = 0.85f), Offset(cx, cy), Offset(x, y), strokeWidth = 3f)
     }
    }
    // 选项文字：沿半径排布在扇区中部，随转盘一起旋转
    if (items.isNotEmpty()) {
     val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
      this.color = textColor.toArgb()
      this.textAlign = android.graphics.Paint.Align.CENTER
      this.isFakeBoldText = true
      this.textSize = textSize * density.density
     }
     for (i in items.indices) {
      val centerDeg = -90f + (i + 0.5f) * sweep
      val rad = Math.toRadians(centerDeg.toDouble())
      val labelRadius = sectorRadius * 0.66f
      val x = cx + (cos(rad) * labelRadius).toFloat()
      val y = cy + (sin(rad) * labelRadius).toFloat() + paint.textSize * 0.34f
      val label = items[i].text.take(4)
      drawContext.canvas.nativeCanvas.drawText(label, x, y, paint)
     }
    }
   }
   // 中心装饰圆环（中心按钮由页面其它节点叠在上面）
   drawCircle(Color(0xFFFFF7E8).copy(alpha = 0.9f), radius = radius * 0.16f, center = Offset(cx, cy))
   drawCircle(Color(0xFFE59A2B), radius = radius * 0.16f, center = Offset(cx, cy), style = androidx.compose.ui.graphics.drawscope.Stroke(width = 4f))
  }
  // 转盘为空时的占位提示
  if (items.isEmpty()) {
   Text("暂无选项", color = textColor.copy(alpha = 0.7f), fontSize = 14.sp)
  }
 }
}
