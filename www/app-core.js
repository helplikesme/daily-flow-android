(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DailyFlowCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const VALID_STATUSES = new Set(['todo', 'inprogress', 'done']);
  const VALID_PRIORITIES = new Set(['High', 'Medium', 'Low']);
  const VALID_REPEATS = new Set(['none', 'daily', 'weekdays', 'weekly']);

  function toYMD(d) {
    const dt = d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function safeJsonParse(raw, fallback) {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (e) {
      return fallback;
    }
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function isValidSyncUrl(urlStr) {
    const raw = String(urlStr || '').trim();
    if (!raw) return false;
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      return host === 'script.google.com' || host.endsWith('.googleusercontent.com');
    } catch (e) {
      return false;
    }
  }

  function sanitizeCsvCell(val) {
    let str = String(val ?? '');
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    return `"${str.replace(/"/g, '""')}"`;
  }

  function escapeIcsText(val) {
    return String(val ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');
  }

  function normalizeTask(t) {
    const src = t && typeof t === 'object' ? t : {};
    const status = VALID_STATUSES.has(src.status) ? src.status : 'todo';
    const priority = VALID_PRIORITIES.has(src.priority) ? src.priority : 'Medium';
    const repeat = VALID_REPEATS.has(src.repeat) ? src.repeat : 'none';
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src.dueDate || '')) ? String(src.dueDate) : '';
    const dueTime = /^\d{2}:\d{2}$/.test(String(src.dueTime || '')) ? String(src.dueTime) : '';
    return {
      id: String(src.id || ('t_' + Date.now().toString(36))),
      title: String(src.title || 'Untitled Task').slice(0, 300),
      desc: String(src.desc || '').slice(0, 2000),
      status,
      priority,
      dueDate,
      dueTime,
      tag: String(src.tag || '').slice(0, 60),
      repeat,
      employee: String(src.employee || '').slice(0, 80),
      assignedTo: String(src.assignedTo || '').slice(0, 80),
      completedAt: String(src.completedAt || '').slice(0, 32),
      completedDate: String(src.completedDate || '').slice(0, 10),
      completionNote: String(src.completionNote || '').slice(0, 500),
      repeatSpawnedDate: String(src.repeatSpawnedDate || '').slice(0, 10),
      updatedAt: String(src.updatedAt || new Date().toISOString()),
      syncStatus: src.syncStatus === 'synced' ? 'synced' : 'pending',
      gcalEventId: String(src.gcalEventId || ''),
      sortOrder: Number.isFinite(Number(src.sortOrder)) ? Number(src.sortOrder) : 0
    };
  }

  function isOverdue(t, now) {
    if (!t || !t.dueDate || t.status === 'done') return false;
    const ref = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const today = toYMD(ref);
    if (t.dueDate < today) return true;
    if (t.dueDate === today && t.dueTime) {
      return t.dueTime < ref.toTimeString().slice(0, 5);
    }
    return false;
  }

  function isDueToday(t, now) {
    const ref = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    return Boolean(t && t.dueDate === toYMD(ref) && t.status !== 'done');
  }

  function isArchivedDone(t, now) {
    if (!t || t.status !== 'done') return false;
    const ref = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const doneDay = t.completedDate || (t.completedAt ? t.completedAt.slice(0, 10) : '') || (t.updatedAt ? t.updatedAt.slice(0, 10) : '');
    return Boolean(doneDay && doneDay < toYMD(ref));
  }

  function buildSetupCode(syncUrl, syncToken) {
    const cleanUrl = String(syncUrl || '').trim();
    if (!isValidSyncUrl(cleanUrl)) {
      throw new Error('Sync URL must be a valid https://script.google.com/... Web App URL');
    }
    const payload = { syncUrl: cleanUrl, syncToken: String(syncToken || '').trim() };
    const json = JSON.stringify(payload);
    const b64 = typeof Buffer !== 'undefined'
      ? Buffer.from(json, 'utf8').toString('base64')
      : btoa(unescape(encodeURIComponent(json)));
    return 'DFSYNC1:' + b64;
  }

  function parseSetupCode(raw) {
    const code = String(raw || '').trim();
    if (!code.startsWith('DFSYNC1:')) {
      throw new Error('Invalid Setup Code prefix');
    }
    const b64 = code.slice(8);
    const jsonStr = typeof Buffer !== 'undefined'
      ? Buffer.from(b64, 'base64').toString('utf8')
      : decodeURIComponent(escape(atob(b64)));
    const parsed = JSON.parse(jsonStr);
    if (!isValidSyncUrl(parsed.syncUrl)) {
      throw new Error('Setup Code contains an untrusted or non-HTTPS Sync URL');
    }
    return {
      syncUrl: String(parsed.syncUrl).trim(),
      syncToken: String(parsed.syncToken || '').trim()
    };
  }

  function processRecurringList(tasks, uidFn, now = new Date()) {
    const today = toYMD(now);
    const dayOfWeek = now.getDay();
    const spawned = [];

    tasks.forEach(t => {
      if (!t.repeat || t.repeat === 'none' || t.status !== 'done') return;
      const doneDay = t.completedDate || (t.completedAt ? t.completedAt.slice(0, 10) : '') || (t.updatedAt ? t.updatedAt.slice(0, 10) : '');
      if (!doneDay || doneDay >= today || t.repeatSpawnedDate === today) return;

      let shouldSpawn = false;
      if (t.repeat === 'daily') shouldSpawn = true;
      else if (t.repeat === 'weekdays' && dayOfWeek >= 1 && dayOfWeek <= 5) shouldSpawn = true;
      else if (t.repeat === 'weekly') {
        const diffDays = Math.round((new Date(today) - new Date(doneDay)) / 86400000);
        if (diffDays >= 7) shouldSpawn = true;
      }

      if (shouldSpawn) {
        t.repeatSpawnedDate = today;
        spawned.push({
          ...t,
          id: uidFn(),
          status: 'todo',
          dueDate: today,
          completedAt: '',
          completedDate: '',
          completionNote: '',
          repeatSpawnedDate: '',
          gcalEventId: '',
          updatedAt: now.toISOString(),
          syncStatus: 'pending'
        });
      }
    });

    return spawned;
  }

  function computeTeamStats(tasks, now = new Date()) {
    const today = toYMD(now);
    const stats = {};
    tasks.forEach(t => {
      const person = String(t.assignedTo || t.employee || 'Unassigned').trim() || 'Unassigned';
      if (!stats[person]) stats[person] = { total: 0, pending: 0, doneToday: 0, overdue: 0 };
      stats[person].total++;
      if (t.status === 'done') {
        const d = t.completedDate || String(t.completedAt || '').slice(0, 10) || String(t.updatedAt || '').slice(0, 10);
        if (d === today) stats[person].doneToday++;
      } else {
        stats[person].pending++;
        if (isOverdue(t, now)) stats[person].overdue++;
      }
    });
    return stats;
  }

  function parseVoiceCommand(rawText, tasks) {
    const text = String(rawText || '').trim();
    if (!text) return { action: 'none', title: '' };

    const lower = text.toLowerCase();
    const prefixes = [
      'mark done ',
      'complete ',
      'finish ',
      'done ',
      'completed ',
      'ho gaya ',
      'pura ho gaya ',
      'kar diya ',
      'पूरा हो गया ',
      'हो गया ',
      'कर दिया '
    ];

    let isCompleteIntent = false;
    let query = lower;

    for (const p of prefixes) {
      if (lower.startsWith(p)) {
        isCompleteIntent = true;
        query = lower.slice(p.length).trim();
        break;
      }
    }

    if (!isCompleteIntent) {
      const suffixes = [' ho gaya', ' done', ' complete', ' completed', ' हो गया', ' पूरा'];
      for (const s of suffixes) {
        if (lower.endsWith(s)) {
          isCompleteIntent = true;
          query = lower.slice(0, lower.length - s.length).trim();
          break;
        }
      }
    }

    if (isCompleteIntent && query && Array.isArray(tasks)) {
      const active = tasks.filter(t => t && t.status !== 'done');
      let best = active.find(t => String(t.title || '').toLowerCase().includes(query));
      if (!best) {
        const words = query.split(/\s+/).filter(w => w.length >= 2);
        let bestScore = 0;
        active.forEach(t => {
          const titleLower = String(t.title || '').toLowerCase();
          const score = words.reduce((acc, w) => acc + (titleLower.includes(w) ? 1 : 0), 0);
          if (score > bestScore) {
            bestScore = score;
            best = t;
          }
        });
      }
      if (best) {
        return { action: 'complete', taskId: best.id, matchedTitle: best.title, query };
      }
      return { action: 'complete_not_found', query };
    }

    return { action: 'add', title: text };
  }

  function applyOrderStamp(list, changedIds) {
    const nowIso = new Date().toISOString();
    return list.map((t, i) => {
      const nextOrder = (i + 1) * 100;
      if (t.sortOrder !== nextOrder || (changedIds && changedIds.has(t.id))) {
        return { ...t, sortOrder: nextOrder, updatedAt: nowIso, syncStatus: 'pending' };
      }
      return t;
    });
  }

  function reorderTasks(list, draggedId, targetId, insertAfter = false) {
    if (!Array.isArray(list) || !draggedId || !targetId || draggedId === targetId) return list;
    const fromIdx = list.findIndex(t => t && t.id === draggedId);
    const toIdxInitial = list.findIndex(t => t && t.id === targetId);
    if (fromIdx === -1 || toIdxInitial === -1) return list;

    const copy = list.slice();
    const [moved] = copy.splice(fromIdx, 1);
    let toIdx = copy.findIndex(t => t && t.id === targetId);
    if (insertAfter) toIdx += 1;
    copy.splice(toIdx, 0, moved);
    return applyOrderStamp(copy, new Set([draggedId]));
  }

  function nudgeTaskInStatus(list, taskId, direction, now) {
    if (!Array.isArray(list) || !taskId || (direction !== -1 && direction !== 1)) return list;
    const idx = list.findIndex(t => t && t.id === taskId);
    if (idx === -1) return list;
    const status = list[idx].status;
    const sameColIndices = [];
    list.forEach((t, i) => {
      if (!t || t.status !== status) return;
      if (status === 'done' && isArchivedDone(t, now)) return;
      sameColIndices.push(i);
    });
    const pos = sameColIndices.indexOf(idx);
    const swapPos = pos + direction;
    if (pos === -1 || swapPos < 0 || swapPos >= sameColIndices.length) return list;
    const swapIdx = sameColIndices[swapPos];
    const copy = list.slice();
    const tmp = copy[idx];
    copy[idx] = copy[swapIdx];
    copy[swapIdx] = tmp;
    return applyOrderStamp(copy, new Set([copy[idx].id, copy[swapIdx].id]));
  }

  return {
    toYMD,
    safeJsonParse,
    escapeHtml,
    isValidSyncUrl,
    sanitizeCsvCell,
    escapeIcsText,
    normalizeTask,
    isOverdue,
    isDueToday,
    isArchivedDone,
    buildSetupCode,
    parseSetupCode,
    processRecurringList,
    computeTeamStats,
    parseVoiceCommand,
    reorderTasks,
    nudgeTaskInStatus
  };
});
