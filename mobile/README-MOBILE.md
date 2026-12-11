# Dhan 12PM Radar — Mobile (Android APK + Ad Unlock)

## What this is
A Capacitor Android app wrapping the SAME cloud signal engine as the Chrome
extension. The phone polls your cloud server (`/api/state`) — all scanning
happens server-side, so the app stays light. No Dhan token is entered in the
app; the token lives on PC 1 / cloud server env as before. The app only needs
the Cloud URL + Desk Passcode.

## Ad unlock model (earning)
- Signals are locked (blurred) until the user watches a rewarded video ad.
- Default: one rewarded ad unlocks live signals for **30 minutes**
  (Settings in-app: "Ad unlock minutes").
- Set unlock minutes to **0** = a fresh ad is required on every manual Scan.
- Do NOT force a video ad on every few-second background poll: that is
  (a) unusable UX and (b) against Google Play's disruptive-ads policy.
  The unlock-session model is the compliant way to gate with rewarded ads.

### Turning on REAL ad revenue (required before earning anything)
1. Create a Google AdMob account (admob.google.com) and verify.
2. Create an Android app in AdMob -> get your **App ID**
   (ca-app-pub-XXXX~YYYY) and a **Rewarded ad unit ID**.
3. Replace the TEST ids (ca-app-pub-3940256099942544...) in:
   - `capacitor.config.json` -> plugins.AdMob.androidAppId
   - `android/app/src/main/AndroidManifest.xml` -> APPLICATION_ID meta-data
   - `www/adgate.js` -> AD_CONFIG.rewardUnitId
4. Add your `app-ads.txt` on your website root (AdMob will show the path).
5. Rebuild: `npm run sync` then build. Until step 3 is done, ads shown are
   Google's test ads and earn ₹0 — the flow still works for testing.

## Build the APK (this Windows machine)
Prereqs present: Android SDK (~/AppData/Local/Android/Sdk), Java.
```bash
cd mobile
npm install
export ANDROID_HOME="$HOME/AppData/Local/Android/Sdk"
export JAVA_HOME="C:/Program Files/Java/jdk-26.0.1"   # or your JDK 17/21 path
npx cap sync android
cd android && ./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```
Release (Play Store) needs a signed AAB:
`./gradlew bundleRelease` with your keystore configured in
`android/app/build.gradle` (signingConfigs) — keep the keystore secret,
never commit it.

## iOS note
Same `www` UI works in Capacitor for iOS, but: App Store requires Apple IAP
for subscriptions, and background polling does not run on iOS — real push
(APNs) from the cloud server is required for alerts when the app is closed.
APK/Android first is the recommended order. See ../MOBILE_PLAN.md for the
legal checklist (SEBI etc.) — ads do not change the signal-compliance side.

## Files
- `www/index.html` — mobile UI (index, F&O, commodity, stocks, signals)
- `www/app.js` — cloud polling + rendering (reads /api/state)
- `www/adgate.js` — rewarded-ad gate (AdMob plugin -> test-ad fallback)
- `capacitor.config.json` — app id + AdMob app id (replace with yours)
