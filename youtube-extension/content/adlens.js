(() => {
  if (window.__ADLENS_LOADED__) return;
  window.__ADLENS_LOADED__ = true;

  const defaults = { enabled: true, visual: true, sound: false, decisionAssist: true, navigationGuard: true };
  const nativeSelectors = [
    'ytd-ad-slot-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-display-ad-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-video-renderer',
    'ytd-action-companion-ad-renderer'
  ];
  const bannerSelectors = [
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    '#masthead-ad',
    '#player-ads'
  ];
  const skipSelectors = [
    '.ytp-ad-skip-button-modern',
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '[id*="skip-button"] button'
  ];
  const closeSelectors = [
    '.ytp-ad-overlay-close-button',
    '.ytp-ad-overlay-close-container button',
    '[aria-label*="Close ad"]',
    '[aria-label*="광고 닫기"]'
  ];

  let settings = { ...defaults };
  let scanQueued = false;
  let previousSignature = '';
  let audioContext;
  let guardTarget;
  let currentDecision;

  const ui = createGlobalUi();

  chrome.storage.local.get(defaults, (stored) => {
    settings = stored;
    applyEnabledState();
    scan();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    Object.entries(changes).forEach(([key, change]) => { settings[key] = change.newValue; });
    applyEnabledState();
    scan();
  });

  let observer = new MutationObserver(queueScan);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-disabled'] });
  setInterval(scan, 1500);
  document.addEventListener('yt-navigate-finish', scan);
  document.addEventListener('click', guardNavigation, true);

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      scan();
    });
  }

  function scan() {
    observer?.disconnect();
    try {
      scanPage();
    } finally {
      observer?.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-disabled'] });
    }
  }

  function scanPage() {
    clearMarks();
    if (!settings.enabled) return updateIndicator(null);

    const detections = [];
    const player = document.querySelector('#movie_player');
    if (player?.classList.contains('ad-showing')) {
      const skip = firstVisible(skipSelectors, player);
      const close = firstVisible(closeSelectors, player);
      const type = close ? 'A' : skip ? 'B' : 'C';
      const label = type === 'A' ? '즉시 종료 가능' : type === 'B' ? '건너뛰기 가능' : '현재 종료할 수 없는 광고';
      mark(player, type, label);
      if (close) markAction(close, '광고 닫기');
      if (skip) markAction(skip, '광고 건너뛰기');
      detections.push({ type, label, target: player, action: close || skip || null });
    }

    queryVisible(nativeSelectors).forEach((element) => {
      mark(element, 'D', '피드·Native 광고');
      detections.push({ type: 'D', label: '피드·Native 광고', target: element, action: null });
    });

    queryVisible(bannerSelectors).forEach((element) => {
      if (!hasMeaningfulSize(element)) return;
      mark(element, 'E', 'Banner 광고');
      const close = firstVisible(closeSelectors, element) || findTextButton(element, ['닫기', 'close']);
      if (close) markAction(close, '배너 닫기');
      detections.push({ type: 'E', label: 'Banner 광고', target: element, action: close || null });
    });

    document.querySelectorAll('.ytp-ad-player-overlay, .ytp-ad-overlay-container').forEach((element) => {
      if (!isVisible(element) || element.closest('#movie_player.ad-showing')) return;
      mark(element, 'F', 'Popup·전환 광고');
      detections.push({ type: 'F', label: 'Popup·전환 광고', target: element, action: null });
    });

    updateIndicator(detections);
    const signature = detections.map((item) => item.type).sort().join('');
    updateDecisionPanel(detections, signature);
    if (signature && signature !== previousSignature) playBeep();
    previousSignature = signature;
  }

  function mark(element, type, label) {
    if (!settings.visual || element.dataset.adlensType) return;
    element.dataset.adlensType = type;
    element.classList.add('adlens-target');
    const badge = document.createElement('div');
    badge.className = 'adlens-badge';
    badge.dataset.adlensUi = 'true';
    badge.textContent = `${type}형 · 광고입니다 · ${label}`;
    element.appendChild(badge);
  }

  function markAction(element, label) {
    if (!settings.visual) return;
    element.classList.add('adlens-action');
    element.dataset.adlensAction = label;
  }

  function clearMarks() {
    document.querySelectorAll('[data-adlens-ui="true"]').forEach((element) => element.remove());
    document.querySelectorAll('.adlens-target').forEach((element) => {
      element.classList.remove('adlens-target');
      delete element.dataset.adlensType;
    });
    document.querySelectorAll('.adlens-action').forEach((element) => {
      element.classList.remove('adlens-action');
      delete element.dataset.adlensAction;
    });
  }

  function createGlobalUi() {
    const indicator = document.createElement('div');
    indicator.id = 'adlens-indicator';
    indicator.dataset.adlensUi = 'persistent';
    indicator.innerHTML = '<span>A</span><p><strong>AdLens 작동 중</strong><small>광고를 확인하고 있습니다</small></p><button type="button" aria-label="표시 숨기기">×</button>';
    indicator.querySelector('button').addEventListener('click', () => { indicator.hidden = true; });
    indicator.addEventListener('click', (event) => {
      if (event.target.closest('button') || !currentDecision) return;
      ui.decision.hidden = false;
    });
    document.documentElement.appendChild(indicator);

    const dialog = document.createElement('div');
    dialog.id = 'adlens-navigation-guard';
    dialog.dataset.adlensUi = 'persistent';
    dialog.hidden = true;
    dialog.innerHTML = '<div role="dialog" aria-modal="true" aria-labelledby="adlens-guard-title"><span>외부 이동 주의</span><strong id="adlens-guard-title">광고 링크가 다른 화면을 열려고 합니다</strong><p id="adlens-guard-url"></p><div><button data-choice="cancel" type="button">현재 화면 유지</button><button data-choice="continue" type="button">계속 이동</button></div></div>';
    dialog.addEventListener('click', handleGuardChoice);
    document.documentElement.appendChild(dialog);

    const decision = document.createElement('aside');
    decision.id = 'adlens-decision-panel';
    decision.dataset.adlensUi = 'persistent';
    decision.hidden = true;
    decision.innerHTML = `
      <header>
        <div><span>AI 광고 의사결정 보조</span><strong id="adlens-decision-title">광고를 분석했습니다</strong></div>
        <button data-decision="close" type="button" aria-label="설명 닫기">×</button>
      </header>
      <section>
        <label>이 광고의 목적</label>
        <p id="adlens-purpose"></p>
        <div class="adlens-next"><label>누르면 어떻게 되나요?</label><p id="adlens-next-action"></p></div>
        <div class="adlens-caution"><span>!</span><p id="adlens-caution-text"></p></div>
        <div class="adlens-details" id="adlens-details" hidden>
          <dl>
            <div><dt>광고 유형</dt><dd id="adlens-detail-type"></dd></div>
            <div><dt>예상 이동</dt><dd id="adlens-detail-destination"></dd></div>
            <div><dt>비용 관련 문구</dt><dd id="adlens-detail-cost"></dd></div>
            <div><dt>개인정보</dt><dd id="adlens-detail-privacy"></dd></div>
          </dl>
          <p class="adlens-uncertain">확인할 수 없는 내용은 추측하지 않고 ‘확인되지 않음’으로 표시합니다.</p>
        </div>
        <div class="adlens-choices">
          <button data-decision="continue" type="button">계속 보기</button>
          <button data-decision="secondary" type="button">넘기기</button>
        </div>
        <div class="adlens-tools">
          <button data-decision="details" type="button">자세히 확인</button>
          <button data-decision="speak" type="button">음성으로 듣기</button>
          <button data-decision="family" type="button">가족에게 도움 요청</button>
        </div>
      </section>`;
    decision.addEventListener('click', handleDecisionAction);
    document.documentElement.appendChild(decision);
    return { indicator, dialog, decision };
  }

  function updateIndicator(detections) {
    if (!settings.enabled) {
      ui.indicator.hidden = true;
      ui.decision.hidden = true;
      return;
    }
    ui.indicator.hidden = false;
    const title = ui.indicator.querySelector('strong');
    const detail = ui.indicator.querySelector('small');
    if (!detections?.length) {
      ui.indicator.classList.remove('detected');
      title.textContent = 'AdLens 작동 중';
      detail.textContent = '광고를 확인하고 있습니다';
      return;
    }
    ui.indicator.classList.add('detected');
    title.textContent = `광고 ${detections.length}건 감지`;
    detail.textContent = [...new Set(detections.map((item) => `${item.type}형`))].join(' · ');
  }

  function updateDecisionPanel(detections, signature) {
    if (!detections.length) {
      currentDecision = null;
      ui.decision.hidden = true;
      return;
    }

    currentDecision = buildDecision(detections[0]);
    const panel = ui.decision;
    panel.querySelector('#adlens-decision-title').textContent = `${currentDecision.type}형 광고를 분석했습니다`;
    panel.querySelector('#adlens-purpose').textContent = currentDecision.purpose;
    panel.querySelector('#adlens-next-action').textContent = currentDecision.nextAction;
    panel.querySelector('#adlens-caution-text').textContent = currentDecision.caution;
    panel.querySelector('#adlens-detail-type').textContent = currentDecision.typeLabel;
    panel.querySelector('#adlens-detail-destination').textContent = currentDecision.destination;
    panel.querySelector('#adlens-detail-cost').textContent = currentDecision.cost;
    panel.querySelector('#adlens-detail-privacy').textContent = currentDecision.privacy;
    panel.querySelector('[data-decision="continue"]').textContent = currentDecision.continueLabel;
    const secondary = panel.querySelector('[data-decision="secondary"]');
    secondary.textContent = currentDecision.secondaryLabel;
    secondary.disabled = currentDecision.type === 'C';
    if (settings.decisionAssist && signature !== previousSignature) panel.hidden = false;
  }

  function buildDecision(detection) {
    const text = (detection.target.innerText || detection.target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    const lower = text.toLowerCase();
    const destination = findDestination(detection.target);
    let purpose;
    if (containsAny(lower, ['설치', 'install', '앱스토어', 'app store'])) purpose = '앱을 설치하도록 권하는 광고입니다.';
    else if (containsAny(lower, ['구매', '쇼핑', '구입', 'buy', 'shop'])) purpose = '상품을 확인하거나 구매하도록 권하는 광고입니다.';
    else if (containsAny(lower, ['가입', '신청', 'register', 'sign up'])) purpose = '회원가입이나 서비스 신청을 권하는 광고입니다.';
    else if (containsAny(lower, ['상담', '전화', '문의'])) purpose = '전화 또는 상담 신청을 권하는 광고입니다.';
    else if (detection.type === 'D') purpose = '일반 콘텐츠처럼 구성된 상품 또는 브랜드 홍보입니다.';
    else if (detection.type === 'E') purpose = '화면 일부에서 상품이나 서비스를 알리는 배너 광고입니다.';
    else purpose = '상품이나 서비스를 알리고 관심을 유도하는 영상 광고입니다.';

    let nextAction = destination === '확인되지 않음'
      ? '광고를 누르면 상품·서비스 화면으로 이동할 수 있습니다. 이동 위치는 확인되지 않았습니다.'
      : `광고를 누르면 ${destination}로 이동합니다. 현재 화면에서 바로 결제되지는 않습니다.`;
    if (detection.type === 'A') nextAction = '닫기 버튼을 누르면 광고가 종료되고 원래 영상으로 돌아갑니다.';
    if (detection.type === 'B') nextAction = '건너뛰기 버튼을 누르면 광고가 종료되고 원래 영상으로 돌아갑니다.';
    if (detection.type === 'C') nextAction = '현재는 건너뛸 수 없습니다. 광고가 끝나면 원래 영상으로 돌아갑니다.';

    const price = text.match(/(?:월\s*)?\d{1,3}(?:,\d{3})+\s*원|무료|free|인앱\s*구매/i)?.[0];
    const privacyFound = containsAny(lower, ['개인정보', '전화번호', '이메일', '카드', '주소 입력']);
    const pressured = containsAny(lower, ['오늘만', '마감', '마지막', '한정', '지금 바로']);
    const caution = pressured
      ? '결정을 서두르게 하는 표현이 있습니다. 가격과 조건을 천천히 확인하세요.'
      : price ? '표시된 가격이나 무료 조건의 적용 범위를 한 번 더 확인하세요.'
        : '가격과 계약 조건은 확인되지 않았습니다. 이동한 화면에서 다시 확인하세요.';

    const labels = {
      A: ['즉시 종료 가능한 광고', '계속 보기', '광고 닫기'],
      B: ['건너뛰기 가능한 광고', '계속 보기', '광고 건너뛰기'],
      C: ['현재 종료할 수 없는 광고', '광고 계속 보기', '현재 넘길 수 없음'],
      D: ['피드·Native 광고', '광고 내용 보기', '광고 영역 넘기기'],
      E: ['배너 광고', '현재 화면 유지', detection.action ? '배너 닫기' : '배너 지나가기'],
      F: ['Popup·전환 광고', '광고 정보 확인', '현재 화면 유지']
    }[detection.type];

    return {
      ...detection,
      purpose,
      nextAction,
      caution,
      typeLabel: labels[0],
      continueLabel: labels[1],
      secondaryLabel: labels[2],
      destination,
      cost: price || '확인되지 않음',
      privacy: privacyFound ? '개인정보 입력 관련 문구가 발견됨' : '현재 화면에서 확인되지 않음'
    };
  }

  function handleDecisionAction(event) {
    const action = event.target.dataset.decision;
    if (!action || !currentDecision) return;
    if (action === 'close' || action === 'continue') {
      ui.decision.hidden = true;
      return;
    }
    if (action === 'details') {
      const details = ui.decision.querySelector('#adlens-details');
      details.hidden = !details.hidden;
      event.target.textContent = details.hidden ? '자세히 확인' : '간단히 보기';
      return;
    }
    if (action === 'speak') return speakDecision();
    if (action === 'family') return copyFamilySummary();
    if (action === 'secondary') performSupportedAction();
  }

  function performSupportedAction() {
    if (!currentDecision || currentDecision.type === 'C') return;
    if (currentDecision.action && isVisible(currentDecision.action)) {
      currentDecision.action.click();
    } else if (currentDecision.type === 'D' || currentDecision.type === 'E') {
      const height = currentDecision.target.getBoundingClientRect().height;
      window.scrollBy({ top: Math.max(height, 220), behavior: 'smooth' });
    }
    ui.decision.hidden = true;
  }

  function speakDecision() {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(`${currentDecision.purpose} ${currentDecision.nextAction} 확인할 점. ${currentDecision.caution}`);
    utterance.lang = 'ko-KR';
    utterance.rate = 0.88;
    speechSynthesis.speak(utterance);
  }

  async function copyFamilySummary() {
    const summary = `광고 도움 요청\n목적: ${currentDecision.purpose}\n예상 행동: ${currentDecision.nextAction}\n확인할 점: ${currentDecision.caution}`;
    try {
      await navigator.clipboard.writeText(summary);
      ui.decision.querySelector('[data-decision="family"]').textContent = '복사됨 · 가족에게 보내세요';
    } catch (_) {
      ui.decision.querySelector('[data-decision="family"]').textContent = '복사할 수 없습니다';
    }
  }

  function findDestination(target) {
    const link = [...target.querySelectorAll('a[href]')].find((item) => item.href && !item.href.startsWith('javascript:'));
    if (!link) return '확인되지 않음';
    try {
      const url = new URL(link.href, location.href);
      if (url.hostname === location.hostname) return 'YouTube 내부 광고 페이지';
      return url.hostname;
    } catch (_) {
      return '확인되지 않음';
    }
  }

  function containsAny(text, words) {
    return words.some((word) => text.includes(word));
  }

  function guardNavigation(event) {
    if (!settings.enabled || !settings.navigationGuard || event.defaultPrevented) return;
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest('a[href]');
    if (!link || !link.closest('.adlens-target')) return;
    const destination = new URL(link.href, location.href);
    if (destination.hostname === location.hostname) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    guardTarget = link.href;
    ui.dialog.querySelector('#adlens-guard-url').textContent = destination.hostname;
    ui.dialog.hidden = false;
  }

  function handleGuardChoice(event) {
    const choice = event.target.dataset.choice;
    if (!choice) return;
    ui.dialog.hidden = true;
    if (choice === 'continue' && guardTarget) window.open(guardTarget, '_blank', 'noopener');
    guardTarget = null;
  }

  function queryVisible(selectors) {
    return [...document.querySelectorAll(selectors.join(','))].filter(isVisible);
  }

  function firstVisible(selectors, root = document) {
    return selectors.map((selector) => [...root.querySelectorAll(selector)].find(isVisible)).find(Boolean);
  }

  function findTextButton(root, words) {
    return [...root.querySelectorAll('button')].find((button) => {
      const text = `${button.textContent} ${button.getAttribute('aria-label') || ''}`.toLowerCase();
      return isVisible(button) && words.some((word) => text.includes(word));
    });
  }

  function isVisible(element) {
    if (!(element instanceof HTMLElement)) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
  }

  function hasMeaningfulSize(element) {
    const rect = element.getBoundingClientRect();
    return rect.width >= 120 && rect.height >= 30;
  }

  function applyEnabledState() {
    document.documentElement.classList.toggle('adlens-disabled', !settings.enabled);
    if (!settings.enabled) clearMarks();
  }

  function playBeep() {
    if (!settings.sound) return;
    try {
      audioContext ||= new AudioContext();
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.frequency.value = 660;
      gain.gain.setValueAtTime(0.06, audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.15);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start();
      oscillator.stop(audioContext.currentTime + 0.15);
    } catch (_) {
      // Browsers can block audio until the user has interacted with the page.
    }
  }
})();
