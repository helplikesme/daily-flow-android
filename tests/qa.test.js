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
  const nudgedUp = Core.nudgeTaskInStatus(nudgedDown, '1', -1, now);
  assert.deepEqual(nudgedUp.map(x => x.id), ['1', '2', '3']);
  const dragged = Core.reorderTasks(ord, '1', '3', true);
  assert.deepEqual(dragged.map(x => x.id), ['2', '3', '1']);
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
