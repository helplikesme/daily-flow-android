# Daily Flow — Android App (Capacitor + GitHub Cloud Build)

यह प्रोजेक्ट बिना भारी Android Studio के, **Capacitor + GitHub Actions** से `.apk` बनाने के लिए तैयार किया गया है।

## GitHub से `.apk` कैसे बनाएँ? (सिर्फ़ 3 स्टेप्स)

1. GitHub पर एक नया **Repository** बनाएँ (जैसे `daily-flow-android`)।
2. इस फ़ोल्डर में टर्मिनल खोलकर ये कमांड चलाएँ:
   ```bash
   git init
   git add .
   git commit -m "Initial Daily Flow Android App"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/daily-flow-android.git
   git push -u origin main
   ```
3. अपने GitHub रिपॉजिटरी के **Actions** टैब में जाएँ → **Build Android APK** पर क्लिक करें → लगभग 2 मिनट में नीचे **Artifacts** में **`daily-flow-debug-apk`** डाउनलोड करने के लिए तैयार मिल जाएगा!

---

## अगर बाद में HTML में कोई बदलाव करें:
1. `www/index.html` अपडेट करें।
2. `npx cap sync android` चलाएँ (या सीधे GitHub पर push कर दें — Workflow खुद `cap sync` चला देगा)।
