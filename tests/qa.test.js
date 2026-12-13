const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Core = require('../www/app-core.js');

const ROOT = path.resolve(__dirname, '..');
const WWW_HTML = fs.readFileSync(path.join(ROOT, 'www', 'index.html'), 'utf8');
const WWW_APP_JS = fs.readFileSync(path.join(ROOT, 'www', 'app.js'), 'utf8');
const MANIFEST = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
const BUILD_GRADLE = fs.readFileSync(path.join(ROOT, 'android', 'app', 'build.gradle'), 'utf8');
const PROGUARD = fs.readFileSync(path.join(ROOT, 'android', 'app', 'proguard-rules.pro'), 'utf8');
const NET_CFG = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'xml', 'network_security_config.xml'), 'utf8');
const MAIN_ACT = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'dailyflow', 'app', 'MainActivity.java'), 'utf8');
const NATIVE_PLUGIN = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'dailyflow', 'app', 'DailyFlowNativePlugin.java'), 'utf8');
const CAP_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));

test('Step 1: Jetpack Security EncryptedSharedPreferences & MasterKey bridge exist', () => {
  assert.match(BUILD_GRADLE, /androidx\.security:security-crypto:1\.1\.0/);
  assert.match(NATIVE_PLUGIN, /EncryptedSharedPreferences/);
  assert.match(NATIVE_PLUGIN, /MasterKey\.KeyScheme\.AES256_GCM/);
  assert.match(WWW_APP_JS, /syncSecretsWithKeystore/);
});

test('Step 3: Release build enables R8/ProGuard minification and resource shrinking', () => {
  assert.match(BUILD_GRADLE, /minifyEnabled\s+true/);
  assert.match(BUILD_GRADLE, /shrinkResources\s+true/);
  assert.match(PROGUARD, /DailyFlowNativePlugin|com\.dailyflow\.app/);
});

test('Step 4: Network Security Config blocks cleartext HTTP traffic at OS level', () => {
  assert.match(MANIFEST, /android:allowBackup="false"/);
  assert.match(MANIFEST, /android:usesCleartextTraffic="false"/);
  assert.match(MANIFEST, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.match(NET_CFG, /cleartextTrafficPermitted="false"/);
});

test('Step 5: Strict CSP removes unsafe-inline from script-src and uses external app.js', () => {
  assert.match(WWW_HTML, /http-equiv="Content-Security-Policy"/);
  assert.match(WWW_HTML, /script-src 'self'/);
  assert.doesNotMatch(WWW_HTML, /script-src[^;]*'unsafe-inline'/);
  assert.match(WWW_HTML, /<script src="app\.js"><\/script>/);
  assert.doesNotMatch(WWW_HTML, /<script>[\s\S]*<\/script>/);
  assert.doesNotMatch(WWW_APP_JS, /\beval\s*\(/);
});

test('Step 6: MainActivity hardens WebView file access and supports FLAG_SECURE', () => {
  assert.match(MAIN_ACT, /setAllowFileAccess\(false\)/);
  assert.match(MAIN_ACT, /setAllowFileAccessFromFileURLs\(false\)/);
  assert.match(MAIN_ACT, /setAllowUniversalAccessFromFileURLs\(false\)/);
  assert.match(NATIVE_PLUGIN, /FLAG_SECURE/);
});

test('Step 7: Jetpack BiometricPrompt app lock is integrated', () => {
  assert.match(BUILD_GRADLE, /androidx\.biometric:biometric:1\.1\.0/);
  assert.match(NATIVE_PLUGIN, /BiometricPrompt/);
  assert.match(WWW_HTML, /id="lockOverlay"/);
});

test('Step 8: Native Android RecognizerIntent voice input & Android 14 alarm safety', () => {
  assert.match(NATIVE_PLUGIN, /RecognizerIntent\.ACTION_RECOGNIZE_SPEECH/);
  assert.match(MANIFEST, /SCHEDULE_EXACT_ALARM"[^>]*android:maxSdkVersion="32"/);
  const sampleTasks = [
    { id: '1', title: 'Send Client Invoice', status: 'todo' },
    { id: '2', title: 'Morning Standup', status: 'done' }
  ];
  const doneCmd = Core.parseVoiceCommand('Done client invoice', sampleTasks);
  assert.equal(doneCmd.action, 'complete');
  assert.equal(doneCmd.taskId, '1');

  const hindiDoneCmd = Core.parseVoiceCommand('हो गया client invoice', sampleTasks);
  assert.equal(hindiDoneCmd.action, 'complete');
  assert.equal(hindiDoneCmd.taskId, '1');

  const addCmd = Core.parseVoiceCommand('Call supplier at 5pm', sampleTasks);
  assert.equal(addCmd.action, 'add');
  assert.equal(addCmd.title, 'Call supplier at 5pm');
});

test('Security: escapeHtml, isValidSyncUrl, CSV & ICS sanitization and Setup Code checks', () => {
  assert.equal(Core.escapeHtml('<img src=x onerror="alert(1)">\'&'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;');
  assert.equal(Core.isValidSyncUrl('https://script.google.com/macros/s/abc123/exec'), true);
  assert.equal(Core.isValidSyncUrl('http://script.google.com/macros/s/abc/exec'), false);
  assert.equal(Core.isValidSyncUrl('https://evil.example.com/steal'), false);
  assert.equal(Core.sanitizeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
  assert.equal(Core.escapeIcsText('Call, Meet; Sync\nLine2'), 'Call\\, Meet\\; Sync\\nLine2');

  const validUrl = 'https://script.google.com/macros/s/AKfycb123/exec';
  const code = Core.buildSetupCode(validUrl, 'secret-99');
  const parsed = Core.parseSetupCode(code);
  assert.equal(parsed.syncUrl, validUrl);
  assert.equal(parsed.syncToken, 'secret-99');
  const forged = 'DFSYNC1:' + Buffer.from(JSON.stringify({ syncUrl: 'https://attacker.tld/steal', syncToken: 'x' })).toString('base64');
  assert.throws(() => Core.parseSetupCode(forged), /untrusted or non-HTTPS/i);
});

test('Reliability & Functional: safeJsonParse, normalizeTask, auto-archive, recurring & team stats', () => {
  assert.deepEqual(Core.safeJsonParse('{bad-json', []), []);
  const clean = Core.normalizeTask({ status: 'bad', priority: 'URGENT', dueDate: 'x', dueTime: '99', repeat: 'x' });
  assert.equal(clean.status, 'todo');
  assert.equal(clean.priority, 'Medium');
  assert.equal(clean.repeat, 'none');

  const now = new Date('2026-12-02T10:00:00');
  assert.equal(Core.isArchivedDone({ status: 'done', completedDate: '2026-12-01' }, now), true);
  assert.equal(Core.isArchivedDone({ status: 'done', completedDate: '2026-12-02' }, now), false);

  // Regression guard: Array.prototype.filter passes array index (0, 1, ...) as 2nd arg
  const filterTestList = [
    { id: 'a', status: 'todo', dueDate: Core.toYMD(new Date()) },
    { id: 'b', status: 'done', completedDate: '2020-01-01' }
  ];
  assert.doesNotThrow(() => filterTestList.filter(Core.isDueToday));
  assert.doesNotThrow(() => filterTestList.filter(Core.isOverdue));
  assert.doesNotThrow(() => filterTestList.filter(Core.isArchivedDone));
  assert.equal(filterTestList.filter(Core.isDueToday).length, 1);
  assert.equal(filterTestList.filter(Core.isArchivedDone).length, 1);

  const list = [{ id: 't1', title: 'Daily', status: 'done', completedDate: '2026-12-01', repeat: 'daily' }];
  let seq = 0;
  const spawned = Core.processRecurringList(list, () => 'new_' + (++seq), now);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].dueDate, '2026-12-02');

  const ord = [
    { id: '1', status: 'todo' },
    { id: '2', status: 'done', completedDate: '2026-12-02' },
    { id: '3', status: 'todo' }
  ];
  const nudgedDown = Core.nudgeTaskInStatus(ord, '1', 1, now);
  assert.deepEqual(nudgedDown.map(x => x.id), ['3', '2', '1']);
  assert.equal(nudgedDown[0].sortOrder, 100);
  assert.equal(nudgedDown[2].sortOrder, 300);
  assert.equal(nudgedDown[0].syncStatus, 'pending');
  assert.equal(nudgedDown[2].syncStatus, 'pending');
  const nudgedUp = Core.nudgeTaskInStatus(nudgedDown, '1', -1, now);
  assert.deepEqual(nudgedUp.map(x => x.id), ['1', '2', '3']);
  const dragged = Core.reorderTasks(ord, '1', '3', true);
  assert.deepEqual(dragged.map(x => x.id), ['2', '3', '1']);
  assert.equal(dragged[2].sortOrder, 300);
  assert.equal(dragged[2].syncStatus, 'pending');
});

test('Sync & Clean Start: No sample seed tasks and Code.gs prevents deleted task resurrection', () => {
  const vm = require('node:vm');
  assert.doesNotMatch(WWW_APP_JS, /Morning Standup & Top 3 Priorities/);

  const desktopPath = 'F:\\Antigravity\\Projects\\daily-dashboard\\index.html';
  const codeGsPath = 'F:\\Antigravity\\Projects\\daily-dashboard\\google-sync\\Code.gs';
  if (!fs.existsSync(desktopPath) || !fs.existsSync(codeGsPath)) return;

  const desktopHtml = fs.readFileSync(desktopPath, 'utf8');
  assert.doesNotMatch(desktopHtml, /Morning Plan & Top 3 Priorities/);

  const codeGs = fs.readFileSync(codeGsPath, 'utf8');
  // Mock Google Apps Script environment in vm to test Code.gs doPost end-to-end
  const sheetsData = {
    Tasks: [
      ['ID', 'Title', 'Description', 'Status', 'Priority', 'DueDate', 'DueTime', 'Tag', 'UpdatedAt', 'GCalEventId', 'Employee', 'AssignedTo', 'CompletedAt', 'CompletionNote', 'Repeat', 'SortOrder'],
      ['t1', 'Task One', '', 'todo', 'High', '', '', '', '2026-12-01T10:00:00.000Z', '', 'Manager', '', '', '', 'none', 100],
      ['t2', 'Task Two', '', 'todo', 'Medium', '', '', '', '2026-12-01T10:00:00.000Z', '', 'Rahul', 'Rahul', '', '', 'none', 200]
    ]
  };
  function makeSheet(name) {
    return {
      getLastRow: () => sheetsData[name].length,
      getLastColumn: () => (sheetsData[name][0] || []).length,
      getRange: (r, c, nr, nc) => ({
        getValues: () => sheetsData[name].slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)),
        setValues: vals => {
          for (let i = 0; i < vals.length; i++) sheetsData[name][r - 1 + i] = vals[i];
          return { setFontWeight: () => {} };
        },
        setFontWeight: () => {},
        clearContent: () => { sheetsData[name] = sheetsData[name].slice(0, r - 1); }
      }),
      appendRow: row => sheetsData[name].push(row),
      clearContents: () => { sheetsData[name] = []; },
      setFrozenRows: () => {}
    };
  }
  const sandbox = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: n => (sheetsData[n] ? makeSheet(n) : null),
        insertSheet: n => { sheetsData[n] = []; return makeSheet(n); }
      }),
      getUi: () => ({ createMenu: () => ({ addItem: () => ({ addItem: () => ({ addToUi: () => {} }) }) }) })
    },
    CalendarApp: {
      getDefaultCalendar: () => ({ getEventById: () => null, createAllDayEvent: () => ({ getId: () => 'ev1', setColor: () => {} }), createEvent: () => ({ getId: () => 'ev1', setColor: () => {} }) }),
      EventColor: { GREEN: 1, RED: 2, YELLOW: 3, BLUE: 4 }
    },
    Utilities: { formatDate: () => '2026-12-05' },
    Session: { getScriptTimeZone: () => 'UTC' },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: s => ({ setMimeType: () => s })
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(codeGs, sandbox);

  // 1) Manager deletes t1 -> t1 removed from Tasks and recorded in Deleted Tombstones
  const res1 = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        token: 'my-daily-secret-123',
        employee: 'Manager',
        role: 'manager',
        managerPin: 'admin-1234',
        tasks: [],
        deletedIds: ['t1']
      })
    }
  }));
  assert.equal(res1.ok, true);
  assert.deepEqual(res1.tasks.map(t => t.id), ['t2']);

  // 2) Employee still has stale t1 (even with pending!) and t2 (synced, deleted from sheet directly later), plus new t3 (pending)
  // First simulate t2 also deleted directly from Sheet by Manager:
  sheetsData.Tasks = sheetsData.Tasks.filter(r => r[0] !== 't2');

  const res2 = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        token: 'my-daily-secret-123',
        employee: 'Rahul',
        role: 'employee',
        tasks: [
          { id: 't1', title: 'Task One', status: 'todo', updatedAt: '2026-12-01T10:00:00.000Z', syncStatus: 'pending' },
          { id: 't2', title: 'Task Two', status: 'todo', updatedAt: '2026-12-01T10:00:00.000Z', syncStatus: 'synced' },
          { id: 't3', title: 'New Offline Task', status: 'todo', updatedAt: '2026-12-05T00:10:00.000Z', syncStatus: 'pending' }
        ],
        deletedIds: []
      })
    }
  }));
  assert.equal(res2.ok, true);
  // t1 (tombstoned) & t2 (deleted from Sheet) MUST NOT resurrect; only new t3 is in Sheet & returned!
  assert.deepEqual(res2.tasks.map(t => t.id), ['t3']);

  // 3) SortOrder persistence: t3 & t4 with explicit sortOrder must come back sorted by sortOrder
  const res3 = JSON.parse(sandbox.doPost({
    postData: {
      contents: JSON.stringify({
        token: 'my-daily-secret-123',
        employee: 'Rahul',
        role: 'employee',
        tasks: [
          { id: 't3', title: 'New Offline Task', status: 'todo', updatedAt: '2026-12-05T00:15:00.000Z', sortOrder: 200, syncStatus: 'pending' },
          { id: 't4', title: 'Top Priority Task', status: 'todo', updatedAt: '2026-12-05T00:15:00.000Z', sortOrder: 100, syncStatus: 'pending' }
        ],
        deletedIds: []
      })
    }
  }));
  assert.equal(res3.ok, true);
  assert.deepEqual(res3.tasks.map(t => t.id), ['t4', 't3']);
  assert.deepEqual(res3.tasks.map(t => t.sortOrder), [100, 200]);
});

test('Packaging: Capacitor config & branded assets exist for Daily Flow Pro', () => {
  assert.equal(CAP_CONFIG.appName, 'Daily Flow Pro');
  assert.equal(CAP_CONFIG.appId, 'com.dailyflow.app');
  assert.ok(fs.existsSync(path.join(ROOT, 'www', 'qrcode.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'www', 'app-core.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'www', 'app.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'mipmap-xxxhdpi', 'ic_launcher.png')));
  assert.ok(fs.existsSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'drawable', 'splash.png')));
});
