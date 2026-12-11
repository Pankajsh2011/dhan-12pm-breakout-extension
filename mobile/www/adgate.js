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

const AD_CONFIG = {
  rewardUnitId: 'ca-app-pub-3940256099942544/5224354917' // Google TEST rewarded id
};

const gate = {
  unlockMinutes: 30,
  storageKey: 'radarUnlockUntil',

  isUnlocked() {
    if (this.unlockMinutes <= 0) return false;
    const until = Number(localStorage.getItem(this.storageKey) || 0);
    return Date.now() < until;
  },
  unlock() {
    const mins = Math.max(this.unlockMinutes, 1);
    localStorage.setItem(this.storageKey, String(Date.now() + mins * 60 * 1000));
  },
  minutesLeft() {
    const until = Number(localStorage.getItem(this.storageKey) || 0);
    return Math.max(0, Math.floor((until - Date.now()) / 60000));
  },

  async showRewardAd(onDone) {
    try {
      const AdMob = window.Capacitor?.Plugins?.AdMob;
      if (AdMob && AD_CONFIG.rewardUnitId) {
        await AdMob.initialize({});
        await AdMob.prepareRewardVideoAd({ adId: AD_CONFIG.rewardUnitId });
        const reward = await AdMob.showRewardVideoAd();
        if (reward) { onDone?.(true); return; }
      }
    } catch (e) {
      console.warn('AdMob unavailable, falling back to test ad:', e);
    }
    this.showTestAd(onDone);
  },

  showTestAd(onDone) {
    const overlay = document.getElementById('adOverlay');
    const countEl = document.getElementById('adCountdown');
    const barEl = document.getElementById('adProgress');
    const closeBtn = document.getElementById('adClose');
    if (!overlay) { onDone?.(true); return; }
    overlay.classList.remove('hidden');
    closeBtn.disabled = true;
    let remain = 5;
    const render = () => {
      if (countEl) countEl.textContent = remain > 0 ? `Advertisement • reward in ${remain}s` : '✅ Reward earned!';
      if (barEl) barEl.style.width = `${(5 - remain) * 20}%`;
      closeBtn.disabled = remain > 0;
    };
    render();
    const tick = setInterval(() => {
      remain--;
      render();
      if (remain < 0) {
        clearInterval(tick);
        overlay.classList.add('hidden');
        onDone?.(true);
      }
    }, 1000);
    closeBtn.onclick = () => {
      clearInterval(tick);
      overlay.classList.add('hidden');
      onDone?.(true);
    };
  }
};

window.AdGate = gate;
