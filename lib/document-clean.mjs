// 文档清洗：导入与导出前统一执行，保证页面数据干净、可导出。
//
// 规则（全部确定性、可回滚，不改动视觉属性/节点 ID）：
// 1. 同名且结构相同的重复页面（重复导入 Figma / 多版本画板）只保留一张规范页，其余移除；跳转目标重映射到规范页。
// 2. 移除占位/空页面（Frame/Page/未命名 等，且没有任何动作、也没有被其它页面引用）。
// 3. 页面重命名：去掉「Editable 02 - 」这类导入前缀，重名时追加序号。
// 4. 修复 activePage / entryPage 指向已移除或不存在页面的情况，回落到被引用最多的入口页。
// 5. 清理 navigate 动作里指向已移除页面的目标；同步清理功能清单里引用被移除页面的绑定/控件。
//
// 性能：不改动时直接返回原文档，不深拷贝；需要改动时只做节点浅拷贝（props 里的 base64 图片共享引用，不复制）。

const PREFIX_RE = /^(?:editable|frame|page|画板|页面|screen)\s*\d*\s*[-–—_:：]\s*/i;
const PLACEHOLDER_RE = /^(?:frame|page|画板|页面|未命名|untitled|container|group|screen)(?:\s*[-_#]?\s*\d+)?$/i;
const MAX_PAGES = 60;

export function cleanPageName(name) {
  const raw = String(name ?? '').trim().replace(/\s+/g, ' ');
  const stripped = raw.replace(PREFIX_RE, '').trim();
  return stripped || raw;
}

function isPlaceholderName(name) {
  return PLACEHOLDER_RE.test(String(name ?? '').trim());
}

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  if (Array.isArray(node.children)) for (const child of node.children) walk(child, fn);
}

function cloneNode(node) {
  if (!node || typeof node !== 'object') return node;
  const copy = { ...node };
  if (node.action && typeof node.action === 'object') copy.action = { ...node.action };
  if (Array.isArray(node.children)) copy.children = node.children.map(cloneNode);
  return copy;
}

function clonePage(page) {
  return { ...page, root: cloneNode(page.root) };
}

function pageStats(page) {
  let nodes = 0, actions = 0, meaningful = false;
  const types = {};
  walk(page.root, node => {
    nodes += 1;
    types[node.type || 'Unknown'] = (types[node.type || 'Unknown'] || 0) + 1;
    if (node.action && typeof node.action === 'object') actions += 1;
    if (node !== page.root) {
      if (String(node.text ?? '').trim()) meaningful = true;
      if (node.action && typeof node.action === 'object') meaningful = true;
      if (node.type === 'Image' && (node.props?.src || node.props?.cutId || node.cutId)) meaningful = true;
      if (['Input', 'List', 'Wheel', 'Button'].includes(node.type)) meaningful = true;
    }
  });
  return { nodes, actions, types, meaningful };
}

function shapeSimilarity(a, b) {
  if (!a.nodes || !b.nodes) return 0;
  const keys = new Set([...Object.keys(a.types), ...Object.keys(b.types)]);
  let overlap = 0, total = 0;
  for (const key of keys) {
    overlap += Math.min(a.types[key] || 0, b.types[key] || 0);
    total += Math.max(a.types[key] || 0, b.types[key] || 0);
  }
  const dist = total ? overlap / total : 1;
  const countRatio = Math.min(a.nodes, b.nodes) / Math.max(a.nodes, b.nodes);
  return Math.min(dist, countRatio);
}

function incomingCounts(pages) {
  const counts = new Map();
  for (const page of pages) {
    walk(page.root, node => {
      const action = node.action;
      if (action && typeof action === 'object' && action.type === 'navigate' && typeof action.target === 'string') {
        counts.set(action.target, (counts.get(action.target) || 0) + 1);
      }
    });
  }
  return counts;
}

function idsOf(pages) {
  const map = new Map();
  for (const page of pages) {
    const ids = new Set();
    walk(page.root, node => { if (node.id) ids.add(node.id); });
    map.set(page.id, ids);
  }
  return map;
}

/**
 * 清洗项目文档。返回 { document, changed, report }。
 * 不改动传入对象；changed=false 时 document 与传入引用相同。
 */
export function cleanDocument(input, { preservePages = false } = {}) {
  const emptyReport = {
    beforePages: 0, afterPages: 0,
    duplicatesRemoved: [], placeholdersRemoved: [], renamed: [],
    activePageChanged: null, entryPageChanged: null,
    targetsRemapped: 0, brokenNavigateRemoved: 0,
    featuresBindingsDropped: 0, featuresControlsDropped: 0,
    keptPageIds: [],
  };
  if (!input || typeof input !== 'object' || !Array.isArray(input.pages) || !input.pages.length) {
    return { document: input, changed: false, report: emptyReport };
  }

  const pages = input.pages.filter(page => page && typeof page === 'object');
  const duplicateCandidates = [];
  const duplicates = new Map(); // 被移除的重复页 -> 规范页
  const duplicateGroups = [];
  let placeholderRemoved = [];
  let renamed = [];
  let featuresBindingsDropped = 0, featuresControlsDropped = 0;

  // ---------- 1. 同名重复页面 ----------
  const byName = new Map();
  for (const page of pages) {
    const base = cleanPageName(page.name).toLowerCase();
    if (!base || isPlaceholderName(page.name)) continue;
    if (!byName.has(base)) byName.set(base, []);
    byName.get(base).push(page);
  }
  const incoming = incomingCounts(pages);
  const activePage = typeof input.activePage === 'string' ? input.activePage : '';
  const bindingPageIds = new Set();
  for (const entry of [...(input.features?.plan?.controls || []), ...(input.features?.plan?.bindings || [])]) {
    if (entry && typeof entry.pageId === 'string') bindingPageIds.add(entry.pageId);
  }
  const pageIndex = new Map(pages.map((page, index) => [page.id, index]));

  for (const [base, group] of byName) {
    if (preservePages || group.length < 2) continue;
    const scored = group.map(page => {
      const stats = pageStats(page);
      // 交互动作最重要（其余重复页的跳转目标之后会重映射到规范页），其次功能绑定、当前页、被引用次数。
      let score = stats.actions * 1000 + (incoming.get(page.id) || 0) * 10;
      if (bindingPageIds.has(page.id)) score += 100;
      if (page.id === activePage) score += 20;
      return { page, stats, score, index: pageIndex.get(page.id) ?? 0 };
    });
    // 规范页：跳转引用最多、动作最多，其次当前页/有功能绑定，最后以先出现的为准。
    let canonical = scored[0];
    for (const item of scored.slice(1)) {
      if (item.score > canonical.score) canonical = item;
    }
    const removed = [];
    for (const item of scored) {
      if (item.page.id === canonical.page.id) continue;
      // 结构相似（类型分布与节点数接近）才视为重复版本，避免误删同名的不同页面。
      if (shapeSimilarity(canonical.stats, item.stats) < 0.95) {
        duplicates.set(item.page.id, null); // 标记为同名但不同内容：保留并通过重命名消歧
        duplicateCandidates.push(item.page);
        continue;
      }
      duplicates.set(item.page.id, canonical.page.id);
      removed.push({ id: item.page.id, name: item.page.name });
    }
    if (removed.length) {
      duplicateGroups.push({ baseName: base, keptId: canonical.page.id, keptName: canonical.page.name, removed });
    }
  }
  // 同名但内容不同的页面不能被移除，从 duplicates 里清掉 null 标记
  for (const [id, target] of [...duplicates]) if (target === null) duplicates.delete(id);
  const removedIds = new Set([...duplicates.keys()]);

  // ---------- 2. 占位页 / 空页面 ----------
  const remaining = pages.filter(page => !removedIds.has(page.id));
  const statsCache = new Map();
  const statsOf = page => {
    if (!statsCache.has(page.id)) statsCache.set(page.id, pageStats(page));
    return statsCache.get(page.id);
  };
  for (const page of remaining) {
    if (preservePages || remaining.length - placeholderRemoved.length <= 1) break;
    const referenced = (incoming.get(page.id) || 0) > 0;
    const placeholder = isPlaceholderName(page.name) && (statsOf(page).actions === 0) && !referenced;
    const empty = !statsOf(page).meaningful && !referenced;
    if (placeholder || empty) {
      removedIds.add(page.id);
      placeholderRemoved.push({ id: page.id, name: page.name, reason: placeholder ? 'placeholder' : 'empty' });
    }
  }

  const keptRaw = pages.filter(page => !removedIds.has(page.id));
  if (!keptRaw.length) {
    // 防御：极端情况下至少保留一页
    keptRaw.push(pages[0]);
    removedIds.delete(pages[0].id);
  }
  if (keptRaw.length > MAX_PAGES) throw new Error('清洗后页面数量超过上限。');

  // ---------- 3. 统一命名 ----------
  const usedNames = new Set();
  const namePlan = new Map();
  for (const page of keptRaw) {
    const desiredBase = (cleanPageName(page.name) || String(page.name || '页面').trim() || '页面').slice(0, 60);
    let candidate = desiredBase;
    let seq = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      const suffix = ' ' + seq++;
      candidate = desiredBase.slice(0, 60 - suffix.length) + suffix;
    }
    usedNames.add(candidate.toLowerCase());
    namePlan.set(page.id, candidate);
    if (candidate !== page.name) renamed.push({ id: page.id, from: page.name, to: candidate });
  }

  // ---------- 4. 修正 activePage / entryPage ----------
  const finalIds = new Set(keptRaw.map(page => page.id));
  const remapId = id => {
    if (typeof id !== 'string') return id;
    let cur = id, guard = 0;
    while (!finalIds.has(cur) && duplicates.has(cur) && guard++ < 8) cur = duplicates.get(cur);
    return finalIds.has(cur) ? cur : null;
  };
  let nextActive = input.activePage;
  let activeChanged = null;
  if (!finalIds.has(nextActive)) {
    const keptIncoming = (() => {
      const counts = new Map();
      for (const page of keptRaw) {
        walk(page.root, node => {
          const action = node.action;
          if (action && typeof action === 'object' && action.type === 'navigate') {
            const target = remapId(action.target);
            if (target) counts.set(target, (counts.get(target) || 0) + 1);
          }
        });
      }
      return counts;
    })();
    const fallback = remapId(nextActive)
      || [...keptRaw].sort((a, b) => (keptIncoming.get(b.id) || 0) - (keptIncoming.get(a.id) || 0) || (pageIndex.get(a.id) ?? 0) - (pageIndex.get(b.id) ?? 0))[0]?.id
      || keptRaw[0].id;
    activeChanged = { from: nextActive || '', to: fallback };
    nextActive = fallback;
  }
  let nextEntry = input.entryPage;
  let entryChanged = null;
  if (typeof nextEntry === 'string' && nextEntry && !finalIds.has(nextEntry)) {
    const mapped = remapId(nextEntry);
    if (mapped) {
      entryChanged = { from: nextEntry, to: mapped };
      nextEntry = mapped;
    } else {
      entryChanged = { from: nextEntry, to: nextActive };
      nextEntry = nextActive;
    }
  }

  // ---------- 5. 跳转重映射 & 功能清单清理 ----------
  const needsNodeRewrite = duplicates.size > 0 || placeholderRemoved.length > 0;
  let targetsRemapped = 0, brokenNavigateRemoved = 0;
  const keptIdsByPage = idsOf(keptRaw);
  const keptPages = keptRaw.map(page => {
    const renamedName = namePlan.get(page.id);
    const mustClone = needsNodeRewrite || renamedName !== page.name;
    const copy = mustClone ? clonePage(page) : page;
    if (mustClone) copy.name = renamedName;
    if (needsNodeRewrite) {
      walk(copy.root, node => {
        const action = node.action;
        if (!action || typeof action !== 'object' || action.type !== 'navigate') return;
        if (typeof action.target !== 'string') return;
        if (finalIds.has(action.target)) return;
        const mapped = remapId(action.target);
        if (mapped) { node.action = { ...action, target: mapped }; targetsRemapped += 1; }
        else if (node.action) { delete node.action; brokenNavigateRemoved += 1; }
      });
    }
    return copy;
  });

  // 按最终页面顺序重算，映射目标引用（上面读的 finalIds 始终是最终页面集合）
  let features = input.features;
  let featuresChanged = false;
  if (features && typeof features === 'object' && features.plan && typeof features.plan === 'object') {
    const plan = features.plan;
    const planPageId = entry => {
      if (!entry || typeof entry !== 'object' || !entry.pageId) return { keep: true };
      if (finalIds.has(entry.pageId)) return { keep: true };
      const canonical = remapId(entry.pageId);
      if (canonical && keptIdsByPage.get(canonical)?.has(entry.nodeId)) return { keep: true, pageId: canonical };
      return { keep: false };
    };
    let nextPlan = null;
    for (const [key, counter] of [['controls', 'featuresControlsDropped'], ['bindings', 'featuresBindingsDropped']]) {
      if (!Array.isArray(plan[key])) continue;
      let dropped = 0, changed = false;
      const keptEntries = [];
      for (const entry of plan[key]) {
        const decision = planPageId(entry);
        if (!decision.keep) { dropped += 1; changed = true; continue; }
        if (decision.pageId && decision.pageId !== entry.pageId) {
          keptEntries.push({ ...entry, pageId: decision.pageId });
          changed = true;
        } else keptEntries.push(entry);
      }
      if (changed) {
        nextPlan ||= { ...plan };
        nextPlan[key] = keptEntries;
        if (counter === 'featuresControlsDropped') featuresControlsDropped += dropped;
        else featuresBindingsDropped += dropped;
        featuresChanged = true;
      }
    }
    if (nextPlan) features = { ...features, plan: nextPlan };
  }

  const anyChange = duplicateGroups.length > 0 || placeholderRemoved.length > 0 || renamed.length > 0
    || activeChanged !== null || entryChanged !== null || featuresChanged
    || targetsRemapped > 0 || brokenNavigateRemoved > 0;

  const report = {
    beforePages: pages.length,
    afterPages: keptPages.length,
    duplicatesRemoved: duplicateGroups,
    placeholdersRemoved: placeholderRemoved,
    renamed,
    activePageChanged: activeChanged,
    entryPageChanged: entryChanged,
    targetsRemapped,
    brokenNavigateRemoved,
    featuresBindingsDropped,
    featuresControlsDropped,
    keptPageIds: keptPages.map(page => page.id),
  };

  if (!anyChange) return { document: input, changed: false, report };

  const document = { ...input, pages: keptPages, activePage: nextActive };
  if (typeof nextEntry === 'string' && nextEntry) document.entryPage = nextEntry;
  if (features !== input.features) document.features = features;
  return { document, changed: true, report };
}

/** 清洗结果的一句话摘要，用于日志/提示。 */
export function describeCleanReport(report) {
  if (!report) return '';
  const bits = [];
  if (report.duplicatesRemoved?.length) bits.push('合并重复页面 ' + report.duplicatesRemoved.reduce((n, g) => n + g.removed.length, 0) + ' 张');
  if (report.placeholdersRemoved?.length) bits.push('移除占位/空页面 ' + report.placeholdersRemoved.length + ' 张');
  if (report.renamed?.length) bits.push('规范页面名称 ' + report.renamed.length + ' 个');
  if (report.activePageChanged) bits.push('修正默认页');
  if (report.targetsRemapped) bits.push('重映射跳转 ' + report.targetsRemapped + ' 个');
  if (report.brokenNavigateRemoved) bits.push('清理失效跳转 ' + report.brokenNavigateRemoved + ' 个');
  if (report.featuresBindingsDropped || report.featuresControlsDropped) bits.push('清理失效功能绑定 ' + (report.featuresBindingsDropped + report.featuresControlsDropped) + ' 条');
  return bits.length ? bits.join('，') + '（' + report.beforePages + ' → ' + report.afterPages + ' 页）' : '';
}
