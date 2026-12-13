(function () {
  const Core = window.DailyFlowCore;
  const {
    toYMD, safeJsonParse, escapeHtml, isValidSyncUrl,
    sanitizeCsvCell, escapeIcsText, normalizeTask,
    isOverdue, isDueToday, isArchivedDone,
    buildSetupCode, parseSetupCode, processRecurringList, computeTeamStats,
    parseVoiceCommand, reorderTasks, nudgeTaskInStatus
  } = Core;

  const STORAGE_KEY = 'daily_flow_tasks_v1';
  const DELETED_KEY = 'daily_flow_deleted_v1';
  const SETTINGS_KEY = 'daily_flow_settings_v1';

  const DEFAULT_SETTINGS = {
    syncUrl: '',
    syncToken: '',
    managerPin: '',
    autoSync: true,
    theme: 'dark',
    employeeName: '',
    role: 'manager',
    biometricLock: false,
    screenSecure: false
  };

  let tasks = safeJsonParse(localStorage.getItem(STORAGE_KEY), []).map(normalizeTask);
  let deletedIds = safeJsonParse(localStorage.getItem(DELETED_KEY), []);
  if (!Array.isArray(deletedIds)) deletedIds = [];
  let settings = { ...DEFAULT_SETTINGS, ...safeJsonParse(localStorage.getItem(SETTINGS_KEY), {}) };

  let activeTab = 'board';
  let activeCol = 'todo';
  let activeFilter = 'ALL';
  let calCursor = new Date();
  let selectedDate = toYMD(new Date());
  let voiceLang = 'en-IN';
  let qrStream = null;
  let qrTimer = null;

  function nativeBridge() {
    return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.DailyFlowNative;
  }

  async function saveSecretNative(key, value) {
    const nb = nativeBridge();
    if (!nb) return;
    try {
      await nb.saveSecret({ key, value: String(value || '') });
    } catch (e) {}
  }

  async function getSecretNative(key) {
    const nb = nativeBridge();
    if (!nb) return null;
    try {
      const res = await nb.getSecret({ key });
      return res && typeof res.value === 'string' ? res.value : '';
    } catch (e) {
      return null;
    }
  }

  async function syncSecretsWithKeystore() {
    const nb = nativeBridge();
    if (!nb) return;

    // Migrate any plaintext secrets out of localStorage into Jetpack EncryptedSharedPreferences
    const secretKeys = ['syncUrl', 'syncToken', 'managerPin'];
    for (const k of secretKeys) {
      if (settings[k]) {
        await saveSecretNative(k, settings[k]);
      } else {
        const stored = await getSecretNative(k);
        if (stored) settings[k] = stored;
      }
    }
    persistPublicSettings();
  }

  function persistPublicSettings() {
    const nb = nativeBridge();
    const toStore = nb
      ? { ...settings, syncUrl: '', syncToken: '', managerPin: '' }
      : settings;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(toStore));
    } catch (e) {}
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
      localStorage.setItem(DELETED_KEY, JSON.stringify(deletedIds));
      persistPublicSettings();
      saveSecretNative('syncUrl', settings.syncUrl);
      saveSecretNative('syncToken', settings.syncToken);
      saveSecretNative('managerPin', settings.managerPin);
    } catch (e) {
      toast('Storage error: ' + e.message);
    }
    updateSyncBadge();
    updateDrawerProfile();
  }

  if (!localStorage.getItem('daily_flow_initialized')) {
    localStorage.setItem('daily_flow_initialized', '1');
  }

  function uid() { return 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6); }
  function nowStamp() { const d = new Date(); return `${toYMD(d)} ${d.toTimeString().slice(0, 5)}`; }
  function hashInt(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return Math.abs(h) % 2147483000 || 1;
  }

  function toast(msg) {
    document.querySelectorAll('.toast').forEach(e => e.remove());
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function updateDrawerProfile() {
    document.getElementById('drawerUserLabel').textContent = settings.employeeName || 'Daily Flow Pro';
    document.getElementById('drawerRoleLabel').textContent =
      settings.role === 'manager' ? 'Manager Mode (All Team)' : 'Employee Mode';
    const bioBtn = document.getElementById('drawerBiometric');
    if (bioBtn) bioBtn.textContent = settings.biometricLock ? '🔐 Biometric Lock: ON' : '🔓 Biometric Lock: OFF';
    const secBtn = document.getElementById('drawerScreenSecure');
    if (secBtn) secBtn.textContent = settings.screenSecure ? '🛡️ Screen Privacy Lock: ON' : '🛡️ Screen Privacy Lock: OFF';
  }

  // Biometric App Lock Flow
  async function verifyBiometricLockOnBoot() {
    const overlay = document.getElementById('lockOverlay');
    if (!settings.biometricLock) {
      overlay.classList.add('hidden');
      return;
    }
    const nb = nativeBridge();
    if (!nb) {
      overlay.classList.add('hidden');
      return;
    }
    overlay.classList.remove('hidden');
    try {
      await nb.authenticateBiometric({
        title: 'Unlock Daily Flow Pro',
        subtitle: 'Use fingerprint, face, or device PIN'
      });
      overlay.classList.add('hidden');
    } catch (e) {
      toast('Authentication required to unlock');
    }
  }
  document.getElementById('unlockAppBtn').addEventListener('click', verifyBiometricLockOnBoot);

  document.getElementById('drawerBiometric').addEventListener('click', async () => {
    const nb = nativeBridge();
    if (!nb) {
      toast('Biometric lock works inside the Android app.');
      return;
    }
    try {
      const avail = await nb.isBiometricAvailable();
      if (!avail.available) {
        toast('Please set up Fingerprint or Screen PIN in Android Settings first.');
        return;
      }
      await nb.authenticateBiometric({
        title: settings.biometricLock ? 'Disable App Lock' : 'Enable App Lock',
        subtitle: 'Confirm your identity'
      });
      settings.biometricLock = !settings.biometricLock;
      saveState();
      toast(settings.biometricLock ? '🔐 Biometric App Lock enabled!' : '🔓 Biometric App Lock disabled');
    } catch (e) {
      toast('Cancelled: ' + (e.message || e));
    }
  });

  document.getElementById('drawerScreenSecure').addEventListener('click', async () => {
    const nb = nativeBridge();
    const next = !settings.screenSecure;
    if (nb) {
      try {
        await nb.setScreenSecure({ enabled: next });
      } catch (e) {}
    }
    settings.screenSecure = next;
    saveState();
    toast(next ? '🛡️ Screenshots & app-switcher preview blocked!' : 'Screen privacy lock disabled');
  });

  // Feature 8: Recurring / Daily Repeat Tasks Rollover
  function processRecurringTasks() {
    const spawned = processRecurringList(tasks, uid, new Date());
    if (spawned.length > 0) {
      spawned.reverse().forEach(clone => {
        tasks.unshift(clone);
        scheduleTaskNotification(clone);
      });
      saveState();
    }
  }

  // Feature 7: Native Offline Local Notifications (@capacitor/local-notifications)
  async function requestNativeNotifyPermission() {
    const LN = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
    if (LN) {
      try {
        const perm = await LN.requestPermissions();
        if (LN.createChannel) {
          await LN.createChannel({ id: 'daily_flow_reminders', name: 'Task Reminders', importance: 4, sound: 'default' });
        }
        toast(perm.display === 'granted' ? 'Native offline alerts enabled!' : 'Notification permission denied');
        return perm.display === 'granted';
      } catch (e) { toast('Notification setup error'); }
    } else if ('Notification' in window) {
      const p = await Notification.requestPermission();
      toast(p === 'granted' ? 'Browser alerts enabled!' : 'Notifications blocked');
      return p === 'granted';
    }
    return false;
  }

  async function scheduleTaskNotification(task) {
    if (!task.dueDate || !task.dueTime || task.status === 'done') return;
    const fireAt = new Date(`${task.dueDate}T${task.dueTime}:00`);
    if (isNaN(fireAt.getTime()) || fireAt.getTime() <= Date.now()) return;

    const LN = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
    if (LN) {
      try {
        await LN.schedule({
          notifications: [{
            id: hashInt(task.id),
            title: `⏰ ${task.title}`,
            body: task.desc || `Priority: ${task.priority}`,
            schedule: { at: fireAt, allowWhileIdle: true },
            channelId: 'daily_flow_reminders'
          }]
        });
      } catch (e) {}
    }
  }

  async function cancelTaskNotification(taskId) {
    const LN = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
    if (LN) {
      try { await LN.cancel({ notifications: [{ id: hashInt(taskId) }] }); } catch (e) {}
    }
  }

  function renderStats() {
    const done = tasks.filter(t => t.status === 'done').length;
    const pending = tasks.length - done;
    const today = tasks.filter(t => isDueToday(t)).length;
    const overdue = tasks.filter(t => isOverdue(t)).length;

    document.getElementById('statPending').textContent = pending;
    document.getElementById('statDone').textContent = done;
    document.getElementById('statToday').textContent = today;
    document.getElementById('statOverdue').textContent = overdue;

    const alertCount = today + overdue;
    const badge = document.getElementById('alertNavBadge');
    badge.textContent = alertCount;
    badge.classList.toggle('hidden', alertCount === 0);
  }

  function renderBoard() {
    const q = document.getElementById('searchInput').value.trim().toLowerCase();
    const myName = (settings.employeeName || '').trim().toLowerCase();
    const counts = { todo: 0, inprogress: 0, done: 0 };
    tasks.forEach(t => {
      if (t.status === 'done' && isArchivedDone(t)) return;
      if (counts[t.status] !== undefined) counts[t.status]++;
    });
    document.getElementById('count-todo').textContent = counts.todo;
    document.getElementById('count-inprogress').textContent = counts.inprogress;
    document.getElementById('count-done').textContent = counts.done;

    const list = tasks.filter(t => {
      if (t.status !== activeCol) return false;
      if (t.status === 'done' && isArchivedDone(t)) return false;
      if (q && !(t.title.toLowerCase().includes(q) || (t.desc || '').toLowerCase().includes(q) || (t.tag || '').toLowerCase().includes(q) || (t.employee || '').toLowerCase().includes(q) || (t.assignedTo || '').toLowerCase().includes(q))) return false;
      if (activeFilter === 'TODAY' && !isDueToday(t)) return false;
      if (activeFilter === 'OVERDUE' && !isOverdue(t)) return false;
      if (activeFilter === 'HIGH' && t.priority !== 'High') return false;
      if (activeFilter === 'MINE' && myName && !(String(t.assignedTo || '').toLowerCase() === myName || String(t.employee || '').toLowerCase() === myName)) return false;
      return true;
    });

    const container = document.getElementById('boardTaskList');
    container.innerHTML = '';
    if (list.length === 0) {
      container.innerHTML = '<div style="text-align:center; padding:36px 12px; color:var(--muted); font-size:13px;">No tasks here. Tap <b>+</b> or <b>🎤</b> to add one!</div>';
      return;
    }
    list.forEach(t => container.appendChild(createTaskCard(t)));
  }

  function createTaskCard(t) {
    const card = document.createElement('div');
    const overdue = isOverdue(t);
    const today = isDueToday(t);
    card.className = `task-card ${overdue ? 'overdue' : today ? 'due-today' : ''}`;
    card.dataset.id = t.id;

    const nextCol = t.status === 'todo' ? 'inprogress' : t.status === 'inprogress' ? 'done' : null;
    const prevCol = t.status === 'done' ? 'inprogress' : t.status === 'inprogress' ? 'todo' : null;

    const assignBadge = t.assignedTo ? `<span class="pill-tag">📌 ${escapeHtml(t.assignedTo)}</span>` : (t.employee ? `<span class="pill-tag">👤 ${escapeHtml(t.employee)}</span>` : '');
    const repeatBadge = t.repeat && t.repeat !== 'none' ? `<span class="pill-tag">🔁 ${escapeHtml(t.repeat)}</span>` : '';

    card.innerHTML = `
      <div class="card-row">
        <div class="drag-handle" title="Drag to column tab">⋮⋮</div>
        <div class="card-body">
          <div class="card-top">
            <div style="display:flex; gap:4px; align-items:center; flex-wrap:wrap;">
              <span class="prio prio-${escapeHtml(t.priority)}">${escapeHtml(t.priority)}</span>
              ${assignBadge}
              ${repeatBadge}
            </div>
            <span style="font-size:11px; color:var(--muted);">${t.tag ? '#' + escapeHtml(t.tag) : ''} ${t.syncStatus === 'synced' ? '☁️' : '⏳'}</span>
          </div>
          <div class="card-title">${escapeHtml(t.title)}</div>
          ${t.desc ? `<div class="card-desc">${escapeHtml(t.desc)}</div>` : ''}
          ${t.completionNote ? `<div class="card-note">✓ ${escapeHtml(t.completionNote)}${t.completedAt ? ' (' + escapeHtml(t.completedAt) + ')' : ''}</div>` : ''}
          <div class="card-footer">
            <span>${t.dueDate ? `📅 ${escapeHtml(t.dueDate)}${t.dueTime ? ' ' + escapeHtml(t.dueTime) : ''}` : 'No date'}</span>
            <div class="mini-actions">
              <button type="button" class="mini-btn" data-act="up" title="Move Up">▲</button>
              <button type="button" class="mini-btn" data-act="down" title="Move Down">▼</button>
              ${prevCol ? `<button type="button" class="mini-btn" data-act="prev">◀</button>` : ''}
              ${nextCol ? `<button type="button" class="mini-btn" data-act="next">${nextCol === 'done' ? '✓ Done' : '▶ Doing'}</button>` : ''}
              <button type="button" class="mini-btn" data-act="edit">Edit</button>
            </div>
          </div>
        </div>
      </div>
    `;

    card.querySelector('[data-act="up"]').addEventListener('click', () => nudgeTask(t.id, -1));
    card.querySelector('[data-act="down"]').addEventListener('click', () => nudgeTask(t.id, 1));
    const prevBtn = card.querySelector('[data-act="prev"]');
    if (prevBtn) prevBtn.addEventListener('click', () => moveTask(t.id, prevCol));
    const nextBtn = card.querySelector('[data-act="next"]');
    if (nextBtn) nextBtn.addEventListener('click', () => moveTask(t.id, nextCol));
    card.querySelector('[data-act="edit"]').addEventListener('click', () => openEditTask(t.id));

    attachTouchDragAndSwipe(card, t);
    return card;
  }

  function nudgeTask(id, direction) {
    const updated = nudgeTaskInStatus(tasks, id, direction, new Date());
    if (updated === tasks) return;
    tasks = updated;
    saveState();
    renderAll();
    maybeAutoSync();
  }

  function attachTouchDragAndSwipe(card, task) {
    const handle = card.querySelector('.drag-handle');
    let ghost = null, startX = 0, startY = 0, dragging = false;

    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      dragging = true;
      handle.setPointerCapture(e.pointerId);
      const rect = card.getBoundingClientRect();
      ghost = card.cloneNode(true);
      ghost.classList.add('dragging-ghost');
      ghost.style.left = rect.left + 'px';
      ghost.style.top = (e.clientY - 30) + 'px';
      document.body.appendChild(ghost);
      card.style.opacity = '0.35';
    });

    handle.addEventListener('pointermove', e => {
      if (!dragging || !ghost) return;
      ghost.style.top = (e.clientY - 30) + 'px';
      ghost.style.left = Math.max(8, e.clientX - ghost.offsetWidth / 2) + 'px';
      let overTab = false;
      document.querySelectorAll('.col-tab').forEach(tab => {
        const r = tab.getBoundingClientRect();
        const over = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        tab.classList.toggle('drop-hover', over);
        if (over) overTab = true;
      });
      document.querySelectorAll('#boardTaskList .task-card').forEach(c => {
        c.classList.remove('drop-above', 'drop-below');
        if (overTab || c === card) return;
        const r = c.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom) {
          c.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-above' : 'drop-below');
        }
      });
    });

    const endDrag = e => {
      if (!dragging) return;
      dragging = false;
      card.style.opacity = '1';
      if (e && handle.hasPointerCapture && handle.hasPointerCapture(e.pointerId)) {
        try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
      }
      let targetCol = null;
      document.querySelectorAll('.col-tab').forEach(tab => {
        if (tab.classList.contains('drop-hover')) targetCol = tab.dataset.col;
        tab.classList.remove('drop-hover');
      });
      let reorderTargetId = null;
      let insertAfter = false;
      document.querySelectorAll('#boardTaskList .task-card').forEach(c => {
        if (c.classList.contains('drop-above')) {
          reorderTargetId = c.dataset.id;
          insertAfter = false;
        } else if (c.classList.contains('drop-below')) {
          reorderTargetId = c.dataset.id;
          insertAfter = true;
        }
        c.classList.remove('drop-above', 'drop-below');
      });
      document.querySelectorAll('.dragging-ghost').forEach(g => g.remove());
      ghost = null;
      if (targetCol && targetCol !== task.status) {
        moveTask(task.id, targetCol);
      } else if (reorderTargetId && reorderTargetId !== task.id) {
        tasks = reorderTasks(tasks, task.id, reorderTargetId, insertAfter);
        saveState();
        renderAll();
        maybeAutoSync();
      }
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);

    const canRight = task.status !== 'done';
    const canLeft = task.status !== 'todo';
    let horizLocked = false;

    const resetSwipeStyle = () => {
      card.style.transition = 'transform 0.16s ease, box-shadow 0.16s ease';
      card.style.transform = '';
      card.style.boxShadow = '';
      startX = 0; startY = 0; horizLocked = false;
    };

    card.addEventListener('touchstart', e => {
      if (e.target.closest('.drag-handle') || e.target.closest('button')) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      horizLocked = false;
      card.style.transition = 'none';
    }, { passive: true });

    card.addEventListener('touchmove', e => {
      if (!startX) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!horizLocked) {
        if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(dx)) {
          startX = 0;
          return;
        }
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          if ((dx > 0 && !canRight) || (dx < 0 && !canLeft)) {
            startX = 0;
            return;
          }
          horizLocked = true;
        }
      }

      if (horizLocked) {
        e.preventDefault();
        const clamped = Math.max(-110, Math.min(110, dx));
        card.style.transform = `translateX(${clamped}px)`;
        card.style.boxShadow = clamped > 25
          ? 'inset 4px 0 0 #10b981'
          : clamped < -25
          ? 'inset -4px 0 0 #f59e0b'
          : '';
      }
    }, { passive: false });

    card.addEventListener('touchend', e => {
      if (!startX) return;
      const dx = e.changedTouches[0].clientX - startX;
      const wasLocked = horizLocked;
      resetSwipeStyle();
      if (wasLocked && Math.abs(dx) > 42) {
        if (dx > 0 && canRight) {
          const next = task.status === 'todo' ? 'inprogress' : 'done';
          moveTask(task.id, next);
        } else if (dx < 0 && canLeft) {
          const prev = task.status === 'done' ? 'inprogress' : 'todo';
          moveTask(task.id, prev);
        }
      }
    });

    card.addEventListener('touchcancel', resetSwipeStyle);
  }

  function renderCalendar() {
    const y = calCursor.getFullYear(), m = calCursor.getMonth();
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    document.getElementById('calMonthLabel').textContent = `${months[m]} ${y}`;

    const grid = document.getElementById('calGrid');
    grid.innerHTML = '';
    ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach(w => {
      const d = document.createElement('div'); d.className = 'cal-w'; d.textContent = w; grid.appendChild(d);
    });

    const first = new Date(y, m, 1).getDay();
    const days = new Date(y, m + 1, 0).getDate();
    const todayStr = toYMD(new Date());

    for (let i = 0; i < first; i++) {
      const empty = document.createElement('div'); empty.className = 'cal-d empty'; grid.appendChild(empty);
    }

    for (let day = 1; day <= days; day++) {
      const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayTasks = tasks.filter(t => t.dueDate === dateStr);
      const cell = document.createElement('div');
      cell.className = `cal-d ${dateStr === todayStr ? 'today' : ''} ${dateStr === selectedDate ? 'selected' : ''}`;
      cell.onclick = () => { selectedDate = dateStr; renderCalendar(); };
      const dotsHtml = dayTasks.slice(0, 3).map(t => `<span class="cal-dot ${t.status === 'done' ? 'done' : t.priority === 'High' ? 'high' : ''}"></span>`).join('');
      cell.innerHTML = `<span>${day}</span><div class="cal-dots">${dotsHtml}</div>`;
      grid.appendChild(cell);
    }

    document.getElementById('selectedDayLabel').textContent = `Agenda • ${selectedDate}`;
    const agenda = document.getElementById('selectedDayTasks');
    const dayTasks = tasks.filter(t => t.dueDate === selectedDate);
    agenda.innerHTML = dayTasks.length ? '' : `<div style="text-align:center; padding:24px; color:var(--muted); font-size:13px;">No tasks on ${escapeHtml(selectedDate)}</div>`;
    dayTasks.forEach(t => agenda.appendChild(createTaskCard(t)));
  }

  function renderAlerts() {
    const urgent = tasks.filter(t => isOverdue(t) || isDueToday(t));
    const box = document.getElementById('alertsList');
    box.innerHTML = urgent.length ? '' : '<div style="text-align:center; padding:36px 12px; color:var(--muted); font-size:13px;">🎉 All caught up!</div>';
    urgent.forEach(t => box.appendChild(createTaskCard(t)));
  }

  function renderHistory() {
    const archived = tasks.filter(t => isArchivedDone(t));
    const box = document.getElementById('historyList');
    box.innerHTML = archived.length ? '' : '<div style="text-align:center; padding:36px 12px; color:var(--muted); font-size:13px;">No archived tasks yet.</div>';
    archived.forEach(t => box.appendChild(createTaskCard(t)));
  }

  function renderTeamReport() {
    const stats = computeTeamStats(tasks, new Date());
    const box = document.getElementById('teamList');
    const names = Object.keys(stats).sort();
    box.innerHTML = names.length ? '' : '<div style="text-align:center; padding:36px; color:var(--muted);">No team data yet.</div>';
    names.forEach(name => {
      const s = stats[name];
      const card = document.createElement('div');
      card.className = 'team-card';
      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong>👤 ${escapeHtml(name)}</strong>
          <span style="font-size:11px; color:var(--muted);">${s.total} total tasks</span>
        </div>
        <div class="team-grid">
          <div class="team-metric"><small>Pending</small><strong style="color:var(--progress);">${s.pending}</strong></div>
          <div class="team-metric"><small>Done Today</small><strong style="color:var(--done);">${s.doneToday}</strong></div>
          <div class="team-metric"><small>Overdue</small><strong style="color:var(--high);">${s.overdue}</strong></div>
          <div class="team-metric"><small>Total</small><strong>${s.total}</strong></div>
        </div>
      `;
      box.appendChild(card);
    });
  }

  function renderAll() {
    renderStats();
    if (activeTab === 'board') renderBoard();
    if (activeTab === 'calendar') renderCalendar();
    if (activeTab === 'alerts') renderAlerts();
    if (activeTab === 'history') renderHistory();
    if (activeTab === 'team') renderTeamReport();
  }

  function moveTask(id, status) {
    const t = tasks.find(x => x.id === id);
    if (!t || t.status === status) return;
    if (status === 'done') {
      document.getElementById('completeTaskId').value = t.id;
      document.getElementById('completeTaskLabel').textContent = t.title;
      document.getElementById('completeNoteInput').value = t.completionNote || '';
      openSheet('completeModal');
      return;
    }
    t.status = status;
    t.completedDate = '';
    t.completedAt = '';
    t.updatedAt = new Date().toISOString();
    t.syncStatus = 'pending';
    scheduleTaskNotification(t);
    saveState();
    renderAll();
    toast(`Moved to ${status === 'inprogress' ? 'Doing' : 'To Do'}`);
    maybeAutoSync();
  }

  function finalizeDone(withNote) {
    const id = document.getElementById('completeTaskId').value;
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    t.status = 'done';
    t.completedDate = toYMD(new Date());
    t.completedAt = nowStamp();
    t.completionNote = withNote ? document.getElementById('completeNoteInput').value.trim() : (t.completionNote || '');
    t.updatedAt = new Date().toISOString();
    t.syncStatus = 'pending';
    cancelTaskNotification(t.id);
    saveState();
    closeSheet('completeModal');
    renderAll();
    toast('✅ Task completed!');
    maybeAutoSync();
  }
  document.getElementById('saveCompleteNoteBtn').onclick = () => finalizeDone(true);
  document.getElementById('skipCompleteNoteBtn').onclick = () => finalizeDone(false);

  function openNewTask(defaultDate = '') {
    document.getElementById('taskModalTitle').textContent = 'New Task';
    document.getElementById('taskForm').reset();
    document.getElementById('taskId').value = '';
    document.getElementById('taskStatus').value = activeTab === 'board' ? activeCol : 'todo';
    document.getElementById('taskDueDate').value = defaultDate || toYMD(new Date());
    document.getElementById('taskRepeat').value = 'none';
    document.getElementById('deleteFromModalBtn').classList.add('hidden');
    openSheet('taskModal');
  }

  function openEditTask(id) {
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    document.getElementById('taskModalTitle').textContent = 'Edit Task';
    document.getElementById('taskId').value = t.id;
    document.getElementById('taskTitle').value = t.title;
    document.getElementById('taskDesc').value = t.desc || '';
    document.getElementById('taskStatus').value = t.status;
    document.getElementById('taskPriority').value = t.priority;
    document.getElementById('taskDueDate').value = t.dueDate || '';
    document.getElementById('taskDueTime').value = t.dueTime || '';
    document.getElementById('taskRepeat').value = t.repeat || 'none';
    document.getElementById('taskAssignedTo').value = t.assignedTo || '';
    document.getElementById('taskTag').value = t.tag || '';
    document.getElementById('taskCompletionNote').value = t.completionNote || '';
    document.getElementById('deleteFromModalBtn').classList.remove('hidden');
    openSheet('taskModal');
  }

  document.getElementById('deleteFromModalBtn').onclick = () => {
    const id = document.getElementById('taskId').value;
    if (!id || !confirm('Delete this task?')) return;
    const t = tasks.find(x => x.id === id);
    deletedIds.push(t && t.gcalEventId ? { id, gcalEventId: t.gcalEventId } : { id });
    tasks = tasks.filter(x => x.id !== id);
    cancelTaskNotification(id);
    saveState();
    closeSheet('taskModal');
    renderAll();
    toast('Task deleted');
    maybeAutoSync();
  };

  document.getElementById('taskForm').addEventListener('submit', e => {
    e.preventDefault();
    const id = document.getElementById('taskId').value;
    const status = document.getElementById('taskStatus').value;
    const data = {
      title: document.getElementById('taskTitle').value.trim(),
      desc: document.getElementById('taskDesc').value.trim(),
      status,
      priority: document.getElementById('taskPriority').value,
      dueDate: document.getElementById('taskDueDate').value,
      dueTime: document.getElementById('taskDueTime').value,
      repeat: document.getElementById('taskRepeat').value,
      assignedTo: document.getElementById('taskAssignedTo').value.trim(),
      tag: document.getElementById('taskTag').value.trim(),
      completionNote: document.getElementById('taskCompletionNote').value.trim(),
      completedDate: status === 'done' ? toYMD(new Date()) : '',
      completedAt: status === 'done' ? nowStamp() : '',
      updatedAt: new Date().toISOString(),
      syncStatus: 'pending'
    };
    if (!data.title) return;
    let savedTask;
    if (id) {
      const idx = tasks.findIndex(x => x.id === id);
      if (idx !== -1) {
        tasks[idx] = normalizeTask({ ...tasks[idx], ...data });
        savedTask = tasks[idx];
      }
      toast('Task updated');
    } else {
      const minOrder = tasks.reduce((m, x) => Math.min(m, Number(x.sortOrder) || 0), 0);
      savedTask = normalizeTask({ id: uid(), gcalEventId: '', employee: settings.employeeName || 'Owner', sortOrder: minOrder - 100, ...data });
      tasks.unshift(savedTask);
      toast('Task added');
    }
    if (savedTask.status === 'done') cancelTaskNotification(savedTask.id);
    else scheduleTaskNotification(savedTask);
    saveState();
    closeSheet('taskModal');
    renderAll();
    maybeAutoSync();
  });

  function openSheet(id) { document.getElementById(id).classList.add('open'); }
  function closeSheet(id) { document.getElementById(id).classList.remove('open'); }
  document.querySelectorAll('[data-close-sheet]').forEach(btn => {
    btn.addEventListener('click', () => closeSheet(btn.dataset.closeSheet));
  });

  // Feature 9 (Fixed!): Native Android Voice Input + Voice Commands (Add OR Complete!)
  async function captureSpeech(promptMsg) {
    const nb = nativeBridge();
    if (nb) {
      const res = await nb.startVoiceInput({
        lang: voiceLang,
        prompt: promptMsg || (voiceLang === 'hi-IN' ? 'बोलें: नया टास्क या "हो गया <टास्क>"' : 'Speak task or say "Done <task>"')
      });
      return res && res.text ? res.text.trim() : '';
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      throw new Error('Voice input not supported on this browser');
    }
    return new Promise((resolve, reject) => {
      const rec = new SR();
      rec.lang = voiceLang;
      rec.interimResults = false;
      toast(`🎤 Listening (${voiceLang === 'hi-IN' ? 'Hindi' : 'English'})...`);
      rec.onresult = ev => resolve(ev.results[0][0].transcript.trim());
      rec.onerror = err => reject(new Error(err.error));
      rec.start();
    });
  }

  document.getElementById('voiceLangBtn').onclick = () => {
    voiceLang = voiceLang === 'en-IN' ? 'hi-IN' : 'en-IN';
    document.getElementById('voiceLangBtn').textContent = `EN/हिं: ${voiceLang === 'hi-IN' ? 'हिं' : 'EN'}`;
  };

  document.getElementById('modalMicBtn').onclick = async () => {
    try {
      const txt = await captureSpeech('Speak Task Title');
      if (txt) {
        document.getElementById('taskTitle').value = txt;
        toast('🎤 ' + txt);
      }
    } catch (err) {
      toast('Mic: ' + err.message);
    }
  };

  document.getElementById('quickMicBtn').onclick = async () => {
    try {
      const txt = await captureSpeech();
      if (!txt) return;
      const cmd = parseVoiceCommand(txt, tasks);
      if (cmd.action === 'complete') {
        moveTask(cmd.taskId, 'done');
        toast(`🎤 Completing: "${cmd.matchedTitle}"`);
      } else if (cmd.action === 'complete_not_found') {
        toast(`No pending task matched "${cmd.query}"`);
      } else {
        openNewTask();
        document.getElementById('taskTitle').value = cmd.title;
        toast('🎤 Captured: ' + cmd.title);
      }
    } catch (err) {
      toast('Mic: ' + err.message);
    }
  };

  // Feature 6: 1-Tap WhatsApp EOD Report
  document.getElementById('drawerWhatsappReport').onclick = () => {
    toggleDrawer(false);
    const today = toYMD(new Date());
    const doneToday = tasks.filter(t => t.status === 'done' && !isArchivedDone(t));
    const doing = tasks.filter(t => t.status === 'inprogress');
    const todo = tasks.filter(t => t.status === 'todo');
    const emp = settings.employeeName || 'Daily Flow Pro';

    const lines = [
      `📋 *Daily Work Report — ${emp}*`,
      `📅 Date: ${today}`,
      '',
      `✅ *Completed Today (${doneToday.length}):*`,
      ...(doneToday.length ? doneToday.map(t => `• ${t.title}${t.completionNote ? ' (' + t.completionNote + ')' : ''}`) : ['• None']),
      '',
      `⏳ *In Progress (${doing.length}):*`,
      ...(doing.length ? doing.map(t => `• ${t.title}`) : ['• None']),
      '',
      `📌 *Pending To Do (${todo.length}):*`,
      ...(todo.length ? todo.slice(0, 10).map(t => `• ${t.title}`) : ['• None'])
    ];
    const msg = lines.join('\n');
    if (navigator.clipboard) navigator.clipboard.writeText(msg).catch(() => {});
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
    toast('Report ready for WhatsApp & copied!');
  };

  // Feature 2: QR Onboarding
  function applySetupCode(raw) {
    try {
      const parsed = parseSetupCode(raw);
      settings.syncUrl = parsed.syncUrl;
      settings.syncToken = parsed.syncToken;
      settings.role = 'employee';
      settings.managerPin = '';
      saveState();
      toast('✅ Team Sheet Connected!');
      return true;
    } catch (e) {
      toast('❌ ' + e.message);
      return false;
    }
  }

  document.getElementById('drawerShareQr').onclick = () => {
    toggleDrawer(false);
    if (!isValidSyncUrl(settings.syncUrl)) {
      toast('First set a valid https://script.google.com/... URL in Sync Setup');
      return;
    }
    const code = buildSetupCode(settings.syncUrl, settings.syncToken);
    document.getElementById('shareCodeBox').value = code;
    const canvas = document.getElementById('shareQrCanvas');
    if (window.qrcode) {
      const qr = window.qrcode(0, 'M');
      qr.addData(code);
      qr.make();
      const size = 200;
      const count = qr.getModuleCount();
      const cell = size / count;
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#0f172a';
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.isDark(r, c)) ctx.fillRect(Math.floor(c * cell), Math.floor(r * cell), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
    openSheet('shareQrModal');
  };

  document.getElementById('copyShareCodeBtn').onclick = () => {
    const val = document.getElementById('shareCodeBox').value;
    if (navigator.clipboard) navigator.clipboard.writeText(val);
    toast('Setup Code copied!');
  };

  function stopQrScanner() {
    if (qrTimer) { clearInterval(qrTimer); qrTimer = null; }
    if (qrStream) { qrStream.getTracks().forEach(tr => tr.stop()); qrStream = null; }
    document.getElementById('qrVideo').classList.add('hidden');
  }

  document.getElementById('drawerScanQr').onclick = () => { toggleDrawer(false); openSheet('scanQrModal'); };
  document.getElementById('openJoinFromSettingsBtn').onclick = () => { closeSheet('settingsModal'); openSheet('scanQrModal'); };
  document.getElementById('closeScanModalBtn').onclick = () => { stopQrScanner(); closeSheet('scanQrModal'); };

  document.getElementById('startCameraQrBtn').onclick = async () => {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) {
      toast('Camera QR unavailable here — paste the DFSYNC1 code below.');
      return;
    }
    try {
      qrStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const vid = document.getElementById('qrVideo');
      vid.srcObject = qrStream;
      vid.classList.remove('hidden');
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      qrTimer = setInterval(async () => {
        try {
          const codes = await detector.detect(vid);
          if (codes.length && applySetupCode(codes[0].rawValue)) {
            stopQrScanner();
            closeSheet('scanQrModal');
            syncWithGoogle(false);
          }
        } catch (e) {}
      }, 450);
    } catch (err) {
      toast('Camera permission denied — paste code below.');
    }
  };

  document.getElementById('applySetupCodeBtn').onclick = () => {
    if (applySetupCode(document.getElementById('pasteSetupCode').value)) {
      stopQrScanner();
      closeSheet('scanQrModal');
      syncWithGoogle(false);
    }
  };

  // Drawer & Navigation
  function toggleDrawer(open) {
    document.querySelectorAll('.dragging-ghost').forEach(g => g.remove());
    if (open) {
      renderStats();
      updateDrawerProfile();
    }
    document.getElementById('drawer').classList.toggle('open', open);
    document.getElementById('drawerBackdrop').classList.toggle('open', open);
  }
  document.getElementById('menuBtn').addEventListener('click', e => {
    e.stopPropagation();
    toggleDrawer(true);
  });
  document.querySelector('.app-title').addEventListener('click', () => toggleDrawer(true));
  document.getElementById('drawerBackdrop').addEventListener('click', () => toggleDrawer(false));

  // Allow closing bottom sheets by tapping backdrop
  document.querySelectorAll('.sheet-backdrop').forEach(bd => {
    bd.addEventListener('click', e => {
      if (e.target === bd) {
        if (bd.id === 'scanQrModal') stopQrScanner();
        bd.classList.remove('open');
      }
    });
  });

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
    document.getElementById('boardView').classList.toggle('hidden', tabName !== 'board');
    document.getElementById('calendarView').classList.toggle('hidden', tabName !== 'calendar');
    document.getElementById('alertsView').classList.toggle('hidden', tabName !== 'alerts');
    document.getElementById('historyView').classList.toggle('hidden', tabName !== 'history');
    document.getElementById('teamView').classList.toggle('hidden', tabName !== 'team');
    renderAll();
  }

  document.querySelectorAll('.nav-item').forEach(btn => { btn.onclick = () => switchTab(btn.dataset.tab); });
  document.getElementById('drawerHistory').onclick = () => { toggleDrawer(false); switchTab('history'); };
  document.getElementById('drawerTeamReport').onclick = () => { toggleDrawer(false); switchTab('team'); };
  document.getElementById('backToBoardFromHistory').onclick = () => switchTab('board');
  document.getElementById('backToBoardFromTeam').onclick = () => switchTab('board');

  document.querySelectorAll('.col-tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.col-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      activeCol = tab.dataset.col;
      renderBoard();
    };
  });

  document.querySelectorAll('.chip').forEach(ch => {
    ch.onclick = () => {
      document.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
      ch.classList.add('active');
      activeFilter = ch.dataset.filter;
      renderBoard();
    };
  });

  document.getElementById('searchToggleBtn').onclick = () => {
    const sb = document.getElementById('searchBar');
    sb.classList.toggle('open');
    if (sb.classList.contains('open')) document.getElementById('searchInput').focus();
  };
  document.getElementById('clearSearchBtn').onclick = () => {
    document.getElementById('searchInput').value = '';
    document.getElementById('searchBar').classList.remove('open');
    renderBoard();
  };
  document.getElementById('searchInput').oninput = renderBoard;

  document.getElementById('calPrevBtn').onclick = () => { calCursor.setMonth(calCursor.getMonth() - 1); renderCalendar(); };
  document.getElementById('calNextBtn').onclick = () => { calCursor.setMonth(calCursor.getMonth() + 1); renderCalendar(); };
  document.getElementById('calTodayBtn').onclick = () => { calCursor = new Date(); selectedDate = toYMD(new Date()); renderCalendar(); };
  document.getElementById('addOnDateBtn').onclick = () => openNewTask(selectedDate);
  document.getElementById('fabBtn').onclick = () => openNewTask();

  document.getElementById('drawerTheme').onclick = () => {
    settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
    document.body.classList.toggle('light', settings.theme === 'light');
    saveState(); toggleDrawer(false);
  };

  function toggleManagerPinVisibility() {
    const roleVal = document.getElementById('roleSelect').value;
    document.getElementById('managerPinRow').classList.toggle('hidden', roleVal !== 'manager');
  }
  document.getElementById('roleSelect').addEventListener('change', toggleManagerPinVisibility);

  document.getElementById('drawerSyncSetup').onclick = () => {
    toggleDrawer(false);
    document.getElementById('employeeNameInput').value = settings.employeeName || '';
    document.getElementById('roleSelect').value = settings.role || 'manager';
    document.getElementById('managerPinInput').value = settings.managerPin || '';
    document.getElementById('syncUrl').value = settings.syncUrl || '';
    document.getElementById('syncToken').value = settings.syncToken || '';
    document.getElementById('autoSync').checked = !!settings.autoSync;
    toggleManagerPinVisibility();
    openSheet('settingsModal');
  };

  document.getElementById('toggleTokenBtn').onclick = () => {
    const inp = document.getElementById('syncToken');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };
  document.getElementById('togglePinBtn').onclick = () => {
    const inp = document.getElementById('managerPinInput');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };

  document.getElementById('saveSettingsBtn').onclick = () => {
    const nextUrl = document.getElementById('syncUrl').value.trim();
    if (nextUrl && !isValidSyncUrl(nextUrl)) {
      toast('❌ Sync URL must start with https://script.google.com/');
      return;
    }
    settings.employeeName = document.getElementById('employeeNameInput').value.trim();
    settings.role = document.getElementById('roleSelect').value;
    settings.managerPin = document.getElementById('managerPinInput').value.trim();
    settings.syncUrl = nextUrl;
    settings.syncToken = document.getElementById('syncToken').value.trim();
    settings.autoSync = document.getElementById('autoSync').checked;
    saveState();
    closeSheet('settingsModal');
    renderAll();
    toast('Settings saved securely');
  };

  document.getElementById('syncChip').style.cursor = 'pointer';
  document.getElementById('syncChip').onclick = () => syncWithGoogle(false);
  document.getElementById('drawerSyncNow').onclick = () => { toggleDrawer(false); syncWithGoogle(false); };
  document.getElementById('topSyncBtn').onclick = () => syncWithGoogle(false);
  document.getElementById('drawerNotify').onclick = () => { toggleDrawer(false); requestNativeNotifyPermission(); };

  function updateSyncBadge() {
    const dot = document.getElementById('syncDot');
    const txt = document.getElementById('syncText');
    const pending = tasks.filter(t => t.syncStatus !== 'synced').length + deletedIds.length;
    if (!navigator.onLine) { dot.className = 'dot offline'; txt.textContent = `Offline (${pending})`; }
    else if (!settings.syncUrl) { dot.className = 'dot offline'; txt.textContent = 'Local'; }
    else if (pending > 0) { dot.className = 'dot pending'; txt.textContent = `Sync (${pending})`; }
    else { dot.className = 'dot'; txt.textContent = 'Synced'; }
  }
  let autoSyncTimer = null;
  let isSyncing = false;
  let syncQueued = false;

  function maybeAutoSync() {
    if (!settings.autoSync || !navigator.onLine || !settings.syncUrl) return;
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => syncWithGoogle(true), 1500);
  }

  async function syncWithGoogle(silent) {
    if (!settings.syncUrl) {
      if (!silent) {
        document.getElementById('drawerSyncSetup').click();
        toast('Add Apps Script URL in Sync Setup');
      }
      return;
    }
    if (!isValidSyncUrl(settings.syncUrl)) {
      if (!silent) toast('❌ Blocked untrusted or non-HTTPS Sync URL');
      return;
    }
    if (!navigator.onLine) {
      if (!silent) toast('Offline — changes saved locally');
      return;
    }
    if (isSyncing) {
      syncQueued = true;
      return;
    }

    isSyncing = true;
    syncQueued = false;
    document.getElementById('syncText').textContent = 'Syncing...';
    if (!silent) toast('Syncing...');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(settings.syncUrl, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          token: settings.syncToken || '',
          employee: settings.employeeName || '',
          role: settings.role || 'manager',
          managerPin: settings.managerPin || '',
          tasks,
          deletedIds
        })
      });
      clearTimeout(timer);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Sync failed');
      if (Array.isArray(data.tasks)) {
        tasks = data.tasks
          .map(t => normalizeTask({ ...t, syncStatus: 'synced' }))
          .sort((a, b) => (a.sortOrder || 999999) - (b.sortOrder || 999999));
        tasks.forEach(t => { if (t.status !== 'done') scheduleTaskNotification(t); });
      } else {
        tasks = tasks.map(t => ({ ...t, syncStatus: 'synced' }));
      }
      deletedIds = [];
      saveState();
      processRecurringTasks();
      renderAll();
      if (!silent || data.calendarNotice) {
        toast(data.calendarNotice ? '✅ ' + data.calendarNotice : '✅ Synced with Sheets & Calendar!');
      }
    } catch (err) {
      clearTimeout(timer);
      updateSyncBadge();
      if (!silent) {
        toast('❌ Sync: ' + (err.name === 'AbortError' ? 'Timeout (25s) — check internet or Apps Script' : err.message));
      }
    } finally {
      isSyncing = false;
      if (syncQueued) {
        syncQueued = false;
        syncWithGoogle(true);
      }
    }
  }

  window.addEventListener('online', () => { updateSyncBadge(); maybeAutoSync(); });
  window.addEventListener('offline', updateSyncBadge);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && settings.autoSync && navigator.onLine && settings.syncUrl) {
      syncWithGoogle(true);
    }
  });
  setInterval(() => {
    if (!document.hidden && settings.autoSync && navigator.onLine && settings.syncUrl) {
      syncWithGoogle(true);
    }
  }, 25000);

  function downloadFile(name, content, mime) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  document.getElementById('exportCsvBtn').onclick = () => {
    const h = ['ID', 'Title', 'Description', 'Status', 'Priority', 'DueDate', 'DueTime', 'Tag', 'Employee', 'AssignedTo', 'CompletedAt', 'CompletionNote', 'Repeat', 'UpdatedAt'];
    const rows = tasks.map(t => h.map(k => sanitizeCsvCell(t[k[0].toLowerCase() + k.slice(1)] || '')).join(','));
    downloadFile('daily-tasks.csv', [h.join(','), ...rows].join('\n'), 'text/csv');
  };

  document.getElementById('exportIcsBtn').onclick = () => {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DailyFlowPro//EN'];
    tasks.filter(t => t.dueDate).forEach(t => {
      const dt = t.dueDate.replace(/-/g, '') + 'T' + (t.dueTime ? t.dueTime.replace(':', '') + '00' : '090000');
      lines.push('BEGIN:VEVENT', `UID:${escapeIcsText(t.id)}`, `DTSTART:${dt}`, `SUMMARY:${escapeIcsText(t.title)}`, `DESCRIPTION:${escapeIcsText(t.desc || '')}`, 'END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    downloadFile('daily-tasks.ics', lines.join('\r\n'), 'text/calendar');
  };

  document.getElementById('exportJsonBtn').onclick = () => {
    const safeBackup = { tasks, settings: { ...settings, syncToken: '', managerPin: '' }, exportedAt: new Date().toISOString() };
    downloadFile('daily-flow-backup.json', JSON.stringify(safeBackup, null, 2), 'application/json');
  };

  document.getElementById('importJsonBtn').onclick = () => document.getElementById('importJsonInput').click();
  document.getElementById('importJsonInput').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const parsed = safeJsonParse(await file.text(), null);
      if (!parsed || !Array.isArray(parsed.tasks)) throw new Error('Invalid backup file');
      const restored = parsed.tasks.map(t => normalizeTask({ ...t, syncStatus: 'pending' }));
      tasks = restored;
      saveState();
      renderAll();
      toggleDrawer(false);
      toast(`✅ Restored ${restored.length} task(s)!`);
    } catch (err) { toast('❌ Restore failed: ' + err.message); }
    e.target.value = '';
  };

  const welcomeEl = document.getElementById('welcomeGuide');
  if (!localStorage.getItem('daily_flow_welcome_dismissed')) welcomeEl.classList.remove('hidden');
  document.getElementById('dismissWelcomeBtn').onclick = () => {
    localStorage.setItem('daily_flow_welcome_dismissed', '1');
    welcomeEl.classList.add('hidden');
  };

  document.getElementById('drawerHealthCheck').onclick = async () => {
    toggleDrawer(false);
    const nb = nativeBridge();
    const checks = [];
    checks.push(window.DailyFlowCore ? '✅ Core Security' : '❌ Core');
    if (nb) {
      try {
        const diag = await nb.getSecurityDiagnostics();
        checks.push(diag.encryptedStorage ? '✅ Jetpack EncryptedPrefs' : '⚠️ Plain Storage');
        checks.push(diag.rootDetected ? '⚠️ Root Indicators' : '✅ Clean Device');
        checks.push(diag.screenSecure ? '✅ Screen Lock ON' : 'ℹ️ Screen Lock OFF');
      } catch (e) { checks.push('⚠️ Native Diag Error'); }
    } else {
      checks.push('ℹ️ Web Mode');
    }
    checks.push(!settings.syncUrl || isValidSyncUrl(settings.syncUrl) ? '✅ HTTPS Sync URL' : '❌ Invalid URL');
    toast(checks.join(' • '));
  };

  // Init
  (async function boot() {
    document.body.classList.toggle('light', settings.theme === 'light');
    processRecurringTasks();
    updateDrawerProfile();
    updateSyncBadge();
    renderAll();
    await syncSecretsWithKeystore();
    await verifyBiometricLockOnBoot();
    updateSyncBadge();
    renderAll();
  })();
})();
