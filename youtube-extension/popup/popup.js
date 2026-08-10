const defaults = { enabled: true, visual: true, sound: false, decisionAssist: true, navigationGuard: true };
const keys = Object.keys(defaults);

chrome.storage.local.get(defaults, (settings) => {
  keys.forEach((key) => {
    document.querySelector(`#${key}`).checked = settings[key];
  });
  updateStatus(settings.enabled);
});

keys.forEach((key) => {
  document.querySelector(`#${key}`).addEventListener('change', (event) => {
    chrome.storage.local.set({ [key]: event.target.checked });
    if (key === 'enabled') updateStatus(event.target.checked);
  });
});

function updateStatus(enabled) {
  document.querySelector('#statusTitle').textContent = enabled ? 'YouTube에서 작동 중' : '광고 감지 꺼짐';
  document.querySelector('#statusDetail').textContent = enabled
    ? '광고가 감지되면 페이지 위에 표시됩니다.'
    : '위의 광고 감지를 켜면 다시 시작됩니다.';
  document.querySelector('.dot').style.background = enabled ? '#16815d' : '#98a2b3';
}
