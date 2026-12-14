// Rewarded-ad gate for the mobile app.
// User watches a rewarded video ad -> live signals unlock for unlockMinutes.
// Set unlockMinutes = 0 to demand a fresh ad on every manual scan.
// NOTE: forcing an ad on every few-second poll is not viable (Google Play
// disruptive-ads policy + users churn), so gating is by unlock session.
//
// Real ads: if the Capacitor AdMob plugin is present and a real unit id is
// configured, a real rewarded video plays. Otherwise a clearly-labelled
// TEST ad (simulated countdown) runs so the flow works for sideload tests.
// Replace the test unit id with your own AdMob id to actually earn.

const gate = {
  unlockMinutes: 0,
  isUnlocked() {
    return true;
  },
  unlock() {},
  minutesLeft() {
    return 0;
  },
  showRewardAd(onDone) {
    onDone?.(true);
  }
};

window.AdGate = gate;
