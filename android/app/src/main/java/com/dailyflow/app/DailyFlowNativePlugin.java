package com.dailyflow.app;

import android.app.Activity;
import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.os.Debug;
import android.speech.RecognizerIntent;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.ArrayList;
import java.util.concurrent.Executor;

@CapacitorPlugin(name = "DailyFlowNative")
public class DailyFlowNativePlugin extends Plugin {

    private static final String PREFS_NAME = "daily_flow_secure_prefs";
    private static final String KEY_SCREEN_SECURE = "_internal_screen_secure";

    private static synchronized SharedPreferences openEncryptedPrefs(Context ctx) throws Exception {
        Context appCtx = ctx.getApplicationContext();
        MasterKey masterKey = new MasterKey.Builder(appCtx)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build();
        return EncryptedSharedPreferences.create(
                appCtx,
                PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        );
    }

    private SharedPreferences getEncryptedPrefs() throws Exception {
        return openEncryptedPrefs(getContext());
    }

    public static void applySavedScreenSecure(Activity activity) {
        try {
            SharedPreferences prefs = openEncryptedPrefs(activity);
            boolean enabled = prefs.getBoolean(KEY_SCREEN_SECURE, false);
            if (enabled) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void saveSecret(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value", "");
        if (key == null || key.isEmpty()) {
            call.reject("Key is required");
            return;
        }
        try {
            SharedPreferences prefs = getEncryptedPrefs();
            prefs.edit().putString(key, value).apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Encrypted storage write failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getSecret(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Key is required");
            return;
        }
        try {
            SharedPreferences prefs = getEncryptedPrefs();
            String val = prefs.getString(key, "");
            JSObject ret = new JSObject();
            ret.put("value", val);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Encrypted storage read failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void removeSecret(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Key is required");
            return;
        }
        try {
            SharedPreferences prefs = getEncryptedPrefs();
            prefs.edit().remove(key).apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Encrypted storage delete failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void setScreenSecure(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        try {
            SharedPreferences prefs = getEncryptedPrefs();
            prefs.edit().putBoolean(KEY_SCREEN_SECURE, enabled).apply();
        } catch (Exception ignored) {
        }
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                if (enabled) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                }
                JSObject ret = new JSObject();
                ret.put("enabled", enabled);
                call.resolve(ret);
            });
        } else {
            call.reject("Activity unavailable");
        }
    }

    @PluginMethod
    public void isBiometricAvailable(PluginCall call) {
        Context ctx = getContext();
        BiometricManager bm = BiometricManager.from(ctx);
        int authenticators = BiometricManager.Authenticators.BIOMETRIC_WEAK
                | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        int can = bm.canAuthenticate(authenticators);
        JSObject ret = new JSObject();
        ret.put("available", can == BiometricManager.BIOMETRIC_SUCCESS);
        ret.put("status", can);
        call.resolve(ret);
    }

    @PluginMethod
    public void authenticateBiometric(PluginCall call) {
        FragmentActivity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }
        String title = call.getString("title", "Unlock Daily Flow Pro");
        String subtitle = call.getString("subtitle", "Verify fingerprint, face, or device PIN");

        int authenticators = BiometricManager.Authenticators.BIOMETRIC_WEAK
                | BiometricManager.Authenticators.DEVICE_CREDENTIAL;

        BiometricManager bm = BiometricManager.from(activity);
        if (bm.canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("No biometric or device PIN lock is configured on this phone");
            return;
        }

        activity.runOnUiThread(() -> {
            Executor executor = ContextCompat.getMainExecutor(activity);
            BiometricPrompt prompt = new BiometricPrompt(activity, executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                            super.onAuthenticationSucceeded(result);
                            JSObject ret = new JSObject();
                            ret.put("authenticated", true);
                            call.resolve(ret);
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            super.onAuthenticationError(errorCode, errString);
                            call.reject(errString.toString());
                        }

                        @Override
                        public void onAuthenticationFailed() {
                            super.onAuthenticationFailed();
                        }
                    });

            BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setAllowedAuthenticators(authenticators)
                    .build();
            prompt.authenticate(promptInfo);
        });
    }

    @PluginMethod
    public void startVoiceInput(PluginCall call) {
        String lang = call.getString("lang", "en-IN");
        String promptText = call.getString("prompt", "Speak task title or say 'Done <task>'");

        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, promptText);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);

        try {
            startActivityForResult(call, intent, "handleVoiceResult");
        } catch (Exception e) {
            call.reject("Voice recognizer unavailable on this device: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void handleVoiceResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            String spoken = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
            JSObject ret = new JSObject();
            ret.put("text", spoken);
            call.resolve(ret);
        } else {
            call.reject("Voice input cancelled");
        }
    }

    @PluginMethod
    public void getSecurityDiagnostics(PluginCall call) {
        Context ctx = getContext();
        boolean encryptedOk = false;
        boolean screenSecure = false;
        try {
            SharedPreferences prefs = getEncryptedPrefs();
            encryptedOk = prefs != null;
            screenSecure = prefs.getBoolean(KEY_SCREEN_SECURE, false);
        } catch (Exception ignored) {
        }

        boolean isDebuggable = (ctx.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        boolean debuggerConnected = Debug.isDebuggerConnected();
        boolean rooted = checkRootIndicators();
        boolean exactAlarmAllowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            exactAlarmAllowed = am != null && am.canScheduleExactAlarms();
        }

        JSObject ret = new JSObject();
        ret.put("encryptedStorage", encryptedOk);
        ret.put("screenSecure", screenSecure);
        ret.put("isDebugBuild", isDebuggable);
        ret.put("debuggerAttached", debuggerConnected);
        ret.put("rootDetected", rooted);
        ret.put("exactAlarmAllowed", exactAlarmAllowed);
        call.resolve(ret);
    }

    private boolean checkRootIndicators() {
        String[] paths = {
                "/system/app/Superuser.apk",
                "/sbin/su",
                "/system/bin/su",
                "/system/xbin/su",
                "/data/local/xbin/su",
                "/data/local/bin/su"
        };
        for (String p : paths) {
            if (new File(p).exists()) return true;
        }
        String tags = Build.TAGS;
        return tags != null && tags.contains("test-keys");
    }
}
