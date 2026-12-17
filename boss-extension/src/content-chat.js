// ===== 聊天页 content script：发图片简历 + 发招呼语 + 发附件简历 =====
(function () {
  if (window.__bossExtChat) return;
  window.__bossExtChat = true;

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const INPUT_SELS = ['div#chat-input', '#chat-input', 'div.chat-input', '.chat-input[contenteditable]', '[contenteditable="true"]', 'textarea.input-area', 'textarea[placeholder]', 'textarea'];
  const SEND_SELS = ['button.btn-send', '.btn-send', 'button[class*="send"]'];
  const IMG_SELS = ['.btn-sendimg input[type=file]', '.toolbar input[type=file]', 'input[type=file]'];
  const POSITION_SELS = ['.job-name', '[class*="job-name"]', '.job-title', '[class*="job-title"]', '[class*="position-name"]'];
  const RECEIVED_MESSAGE_SEL = '.item-friend, .message-friend';
  const AUTO_REPLY_CONTROL_ID = 'boss-ext-auto-reply-control';
  const automatedTexts = [];
  const activeConversationNodeIds = new WeakMap();
  let activeConversationNodeSequence = 0;
  let observedConversationId = '';
  let conversationChangedAt = Date.now();

  function findVisible(selList) {
    for (const sel of selList) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (el && (el.offsetParent !== null || getComputedStyle(el).display !== 'none')) return el;
      }
    }
    return null;
  }

  async function waitVisible(selList, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const el = findVisible(selList);
      if (el) return el;
      await sleep(250);
    }
    return null;
  }

  function dataURLtoFile(dataUrl, name) {
    if (!dataUrl || !dataUrl.includes(',')) return null;
    const parts = dataUrl.split(',');
    const mime = parts[0].match(/:(.*?);/)[1];
    const bin = atob(parts[1]);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], name || 'resume.png', { type: mime });
  }

  async function sendImage(image) {
    if (!image) return true;
    const input = findVisible(IMG_SELS) || document.querySelector('input[type=file]');
    if (!input) return false;
    const file = dataURLtoFile(image, 'resume.png');
    if (!file) return false;
    const dt = new DataTransfer();
    dt.items.add(file);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'files').set;
    setter.call(input, dt.files);
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(2500);
    return true;
  }

  function inputText(el) {
    return (el.isContentEditable || el.getAttribute('contenteditable') === 'true') ? (el.textContent || '') : (el.value || '');
  }

  function currentPositionName(meta = currentConversationMeta()) {
    if (meta.selectedContact) return meta.positionName || '';
    const position = findVisible(POSITION_SELS);
    return (position && position.textContent ? position.textContent : '').replace(/\s+/g, ' ').trim().slice(0, 120);
  }

  function readStableNodeId(node, names) {
    if (!node) return '';
    for (const name of names) {
      const value = node.getAttribute(name) || (node.dataset && node.dataset[name.replace(/^data-/, '').replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())]);
      if (value) return String(value).trim();
    }
    return '';
  }

  function readPageIdentity(node) {
    if (!node || typeof node.dispatchEvent !== 'function') return {};
    // Read synchronously each time, including before sending; never cache a reused list node.
    if (typeof node.removeAttribute === 'function') node.removeAttribute('data-boss-ext-chat-identity');
    try {
      node.dispatchEvent(new Event('boss-ext-read-chat-identity', { bubbles: true }));
      return JSON.parse(node.getAttribute('data-boss-ext-chat-identity') || '{}');
    } catch (_) {
      return {};
    } finally {
      if (typeof node.removeAttribute === 'function') node.removeAttribute('data-boss-ext-chat-identity');
    }
  }

  function currentConversationMeta() {
    const pageUrl = new URL(location.href);
    const params = pageUrl.searchParams;
    const selectedContact = document.querySelector('.user-list-content .friend-content.selected');
    const activeUser = selectedContact || document.querySelector('.user-list-content li.active, .user-item.active, [class*="user-list"] li.active');
    const pageIdentity = selectedContact ? readPageIdentity(selectedContact) : {};
    const activeLink = activeUser && activeUser.querySelector ? activeUser.querySelector('a[href]') : null;
    let activeParams = new URLSearchParams();
    try { if (activeLink && activeLink.href) activeParams = new URL(activeLink.href, location.href).searchParams; } catch (_) {}
    const pickParam = names => {
      for (const name of names) {
        const value = activeParams.get(name) || params.get(name);
        if (value) return value;
      }
      return '';
    };
    const conversationId = selectedContact ? '' : (readStableNodeId(activeUser, ['data-conversation-id', 'data-chat-id', 'data-lid'])
      || pickParam(['lid', 'conversationId', 'chatId', 'encryptUid']));
    const securityId = readStableNodeId(activeUser, ['data-security-id']) || pickParam(['securityId']);
    const recruiterId = selectedContact ? pageIdentity.recruiterId || '' : (readStableNodeId(activeUser, ['data-boss-id', 'data-uid', 'data-id'])
      || pickParam(['bossId', 'uid', 'encryptBossId']));
    const jobId = selectedContact ? pageIdentity.jobId || '' : (readStableNodeId(activeUser, ['data-job-id', 'data-jid'])
      || pickParam(['jobId', 'jobid', 'jid', 'encryptJobId']));
    const fingerprint = AutoReplyPolicy.buildConversationFingerprint({ conversationId, recruiterId, jobId, pathname: location.pathname });
    if (!fingerprint.stable && activeUser) {
      if (!activeConversationNodeIds.has(activeUser)) activeConversationNodeIds.set(activeUser, ++activeConversationNodeSequence);
      fingerprint.id += `|node-${activeConversationNodeIds.get(activeUser)}`;
    }
    if (observedConversationId !== fingerprint.id) {
      observedConversationId = fingerprint.id;
      conversationChangedAt = Date.now();
    }
    return { ...fingerprint, conversationId, recruiterId, securityId, jobId,
      encryptBossId: typeof pageIdentity.encryptBossId === 'string' ? pageIdentity.encryptBossId : '',
      selectedContact: Boolean(selectedContact),
      companyName: typeof pageIdentity.companyName === 'string' ? pageIdentity.companyName : '',
      positionName: typeof pageIdentity.positionName === 'string' ? pageIdentity.positionName : '',
      hrName: typeof pageIdentity.hrName === 'string' ? pageIdentity.hrName : '',
    };
  }

  function currentConversationId() {
    return currentConversationMeta().id;
  }

  function currentJobContext(meta = currentConversationMeta()) {
    const company = meta.selectedContact ? null : activeConversationNode()?.querySelector(SELECTORS.chat.userCompany);
    const detail = findVisible(['.job-detail', '[class*="job-detail"]', '[class*="job-desc"]', '[class*="job-content"]']);
    return {
      companyName: (meta.selectedContact ? meta.companyName : company?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      contextIdentity: meta.selectedContact && meta.stable && meta.companyName && meta.positionName ? meta.id : '',
      jobDescription: (detail && detail.textContent ? detail.textContent : '').replace(/\s+/g, ' ').trim().slice(0, 1200),
    };
  }

  function normalizeIdentityText(value) {
    return String(value || '').replace(/[\s·•|｜—_()（）\-]+/g, '').toLowerCase();
  }

  function normalizeExpectedTarget(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
      jobId: String(source.jobId || source.id || '').trim(),
      recruiterId: String(source.recruiterId || source.encryptBossId || '').trim(),
      hrName: String(source.hrName || '').trim().slice(0, 80),
      companyName: String(source.companyName || source.company || '').trim().slice(0, 120),
      jobName: String(source.jobName || source.name || '').trim().slice(0, 120),
    };
  }

  function activeConversationNode() {
    return document.querySelector('.user-list-content .friend-content.selected') || document.querySelector('.user-list-content li.active, .user-list-content li.selected, .user-item.active, .user-item.selected, [class*="user-list"] li.active, [class*="user-list"] li.selected');
  }

  function conversationIdentitySnapshot() {
    const meta = currentConversationMeta();
    const active = activeConversationNode();
    const hr = active?.querySelector(SELECTORS.chat.userName);
    return {
      conversationId: meta.conversationId || '',
      recruiterId: meta.recruiterId || '',
      encryptBossId: meta.encryptBossId || '',
      securityId: meta.securityId || '',
      jobId: meta.jobId || '',
      activeText: (active?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      hrName: (meta.selectedContact ? meta.hrName : hr?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      companyName: currentJobContext(meta).companyName,
      jobName: currentPositionName(meta),
      url: location.href,
    };
  }

  function evaluateTargetMatch(expectedValue, actualValue) {
    const expected = normalizeExpectedTarget(expectedValue);
    const actual = actualValue || conversationIdentitySnapshot();
    const isNumericId = value => /^\d+$/.test(value);
    const actualEncryptBossId = String(actual.encryptBossId || '').trim();
    const expectedRecruiterId = expected.recruiterId;
    const comparableRecruiterId = expectedRecruiterId
      ? (actualEncryptBossId
        ? actualEncryptBossId
        : (actual.recruiterId && isNumericId(expectedRecruiterId) === isNumericId(actual.recruiterId) ? actual.recruiterId : ''))
      : '';
    const recruiterMatch = Boolean(expectedRecruiterId && comparableRecruiterId === expectedRecruiterId);
    const recruiterComparable = Boolean(expectedRecruiterId && comparableRecruiterId);
    const textIdentity = () => {
      const haystack = normalizeIdentityText([actual.activeText, actual.hrName, actual.companyName, actual.jobName].join(' '));
      const checks = {
        hrName: Boolean(normalizeIdentityText(expected.hrName).length >= 2 && haystack.includes(normalizeIdentityText(expected.hrName))),
        companyName: Boolean(normalizeIdentityText(expected.companyName).length >= 2 && haystack.includes(normalizeIdentityText(expected.companyName))),
        jobName: Boolean(normalizeIdentityText(expected.jobName).length >= 2 && haystack.includes(normalizeIdentityText(expected.jobName))),
      };
      return { checks, matched: Object.values(checks).filter(Boolean).length };
    };
    if (expected.jobId && actual.jobId && expected.jobId !== actual.jobId) {
      // BOSS 会话按招聘者聚合：同一 HR 同时挂多个岗位时，会话 source 的 encryptJobId 可能仍是另一个岗位。
      // 招聘者身份一致已足以确认是同一位 HR 的会话，不能因此把刚建立的会话误判为冲突。
      if (recruiterMatch) {
        return { verified: true, conflict: false, method: 'recruiter-id', jobIdMismatch: true, expected, actual };
      }
      // 有些岗位来源不带 encryptBossId，无法直接比对招聘者时，用“同一招聘者姓名+同一公司”兜底；
      // 若页面明确给出了另一个招聘者 ID，则仍保持冲突，不覆盖明确的招聘者不一致。
      if (!recruiterComparable) {
        const text = textIdentity();
        if (text.checks.hrName && text.checks.companyName) {
          return {
            verified: true, conflict: false, method: 'identity-text-pair', jobIdMismatch: true,
            expected, actual, matchedTextFields: text.matched,
          };
        }
      }
      return { verified: false, conflict: true, method: 'job-id-conflict', expected, actual };
    }
    if (expectedRecruiterId && comparableRecruiterId && expectedRecruiterId !== comparableRecruiterId) {
      return { verified: false, conflict: true, method: 'recruiter-id-conflict', expected, actual };
    }
    if (expected.jobId && actual.jobId === expected.jobId) {
      return { verified: true, conflict: false, method: 'job-id', expected, actual };
    }
    if (recruiterMatch) {
      return { verified: true, conflict: false, method: 'recruiter-id', expected, actual };
    }
    const text = textIdentity();
    return {
      verified: text.matched >= 2,
      conflict: false,
      method: text.matched >= 2 ? 'identity-text-pair' : 'identity-insufficient',
      expected,
      actual,
      matchedTextFields: text.matched,
    };
  }

  function conversationItemScore(item, expectedValue) {
    const expected = normalizeExpectedTarget(expectedValue);
    const clickNode = item.querySelector?.('.friend-content') || item;
    const identity = readPageIdentity(clickNode);
    const itemJobId = identity.jobId || readStableNodeId(item, ['data-job-id', 'data-jid']);
    const pageRecruiterId = String(identity.encryptBossId || '').trim();
    const itemRecruiterId = pageRecruiterId || readStableNodeId(item, ['data-boss-id', 'data-uid', 'data-id']);
    const itemRecruiterIdMatch = Boolean(expected.recruiterId && itemRecruiterId && expected.recruiterId === itemRecruiterId);
    if (expected.recruiterId && pageRecruiterId && expected.recruiterId !== pageRecruiterId) return -1;
    let score = 0;
    if (expected.jobId && itemJobId === expected.jobId) score += 100;
    if (itemRecruiterIdMatch) score += 80;
    const text = normalizeIdentityText(item.textContent || '');
    for (const value of [expected.hrName, expected.companyName, expected.jobName]) {
      const token = normalizeIdentityText(value);
      if (token.length >= 2 && text.includes(token)) score += 10;
    }
    return score;
  }

  let deliveryTargetCancelVersion = 0;
  async function selectAndVerifyTarget(expectedValue) {
    const version = deliveryTargetCancelVersion;
    const cancelled = () => version !== deliveryTargetCancelVersion;
    const expected = normalizeExpectedTarget(expectedValue);
    let current = evaluateTargetMatch(expected);
    if (current.verified) return { success: true, evidence: current };
    // 聊天页可能仍选中上一次会话；冲突只表示当前项不能发送，仍应在列表中寻找刚建立的目标会话。

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !cancelled()) {
      const ranked = [...document.querySelectorAll(SELECTORS.chat.userList)]
        .map(item => ({ item, score: conversationItemScore(item, expected) }))
        .filter(candidate => candidate.score >= 20)
        .sort((a, b) => b.score - a.score);
      for (const candidate of ranked.slice(0, 3)) {
        if (cancelled()) break;
        const clickTarget = candidate.item.querySelector?.('.friend-content') || candidate.item;
        clickTarget.click();
        for (let elapsed = 0; elapsed < 800 && !cancelled(); elapsed += 100) await sleep(100);
        if (cancelled()) break;
        current = evaluateTargetMatch(expected);
        if (current.verified) return { success: true, evidence: current };
        if (current.conflict) continue;
      }
      if (!cancelled()) await sleep(300);
    }
    const finalEvidence = evaluateTargetMatch(expected);
    const reasonTag = finalEvidence?.method || 'unmatched';
    return {
      success: false,
      cancelled: cancelled(),
      error: cancelled() ? '目标会话核对已停止' : `未能确认刚建立联系的目标会话（${reasonTag}），已停止发送`,
      evidence: finalEvidence,
    };
  }

  function normalizedMessageText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function findSentTextEvidence(text, beforeNodes) {
    const expected = normalizedMessageText(text);
    if (!expected) return null;
    return [...document.querySelectorAll(SELECTORS.chat.messageSent)].find(node => {
      if (beforeNodes && beforeNodes.has(node)) return false;
      const actual = normalizedMessageText(node.textContent || '');
      return actual === expected || actual.includes(expected);
    }) || null;
  }

  function rememberAutomatedText(text) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalized) return;
    automatedTexts.push({ text: normalized, expiresAt: Date.now() + 15000 });
  }

  function consumeAutomatedText(text) {
    const now = Date.now();
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    for (let i = automatedTexts.length - 1; i >= 0; i--) {
      if (automatedTexts[i].expiresAt <= now) automatedTexts.splice(i, 1);
    }
    const index = automatedTexts.findIndex(item => normalized === item.text || normalized.includes(item.text));
    if (index < 0) return false;
    automatedTexts.splice(index, 1);
    return true;
  }

  function pressEnter(el) {
    const opt = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opt));
    el.dispatchEvent(new KeyboardEvent('keypress', opt));
    el.dispatchEvent(new KeyboardEvent('keyup', opt));
  }

  async function sendText(text, options) {
    if (options && options.automated && typeof AutoReplyPolicy !== 'undefined' && typeof AutoReplyPolicy.isPhoneExchangeRequest === 'function' && AutoReplyPolicy.isPhoneExchangeRequest(text)) {
      return { ok: false, err: '已拦截交换手机号要求，未自动发送', attempted: false, blocked: true, guarded: true, reasonCode: 'phone_exchange_forbidden' };
    }
    if (options?.expectedTarget) {
      const target = await selectAndVerifyTarget(options.expectedTarget);
      if (!target.success) return { ok: false, err: target.error, attempted: false, target: target.evidence };
    }
    const input = await waitVisible(INPUT_SELS, 10000);
    if (!input) return { ok: false, err: '未找到输入框', attempted: false };
    const guarded = options && typeof options.guard === 'function';
    if (guarded && !(await options.guard())) return { ok: false, err: '发送前状态已变化，未自动发送', guarded: true };
    if (options && options.automated && inputText(input).trim()) return { ok: false, err: '输入框已有内容，未覆盖用户草稿', guarded: true };
    input.focus();
    await sleep(300);
    if (guarded && !(await options.guard())) return { ok: false, err: '发送前状态已变化，未自动发送', guarded: true };
    if (options && options.automated && inputText(input).trim()) return { ok: false, err: '检测到用户正在输入，未自动发送', guarded: true };
    const editable = input.isContentEditable || input.getAttribute('contenteditable') === 'true';
    if (editable) {
      input.textContent = text;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } else {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await sleep(700);
    const insertedText = inputText(input).trim();
    if (!insertedText) return { ok: false, err: '文字未填入输入框' };
    if (insertedText !== String(text || '').trim()) {
      return { ok: false, err: `文字未完整填入输入框（原文${String(text || '').trim().length}字，实际${insertedText.length}字）` };
    }
    if (guarded && !(await options.guard())) return { ok: false, err: '发送前状态已变化，回复已保留为草稿', guarded: true };

    const beforeNodes = new Set(document.querySelectorAll(SELECTORS.chat.messageSent));
    if (options && options.automated) rememberAutomatedText(text);
    const btn = findVisible(SEND_SELS);
    if (btn && !btn.classList.contains('disabled') && !btn.disabled) btn.click();
    else pressEnter(input);

    for (let i = 0; i < 28; i++) {
      await sleep(300);
      const sentNode = findSentTextEvidence(text, beforeNodes);
      if (sentNode) {
        return {
          ok: true,
          attempted: true,
          evidence: { verified: true, method: 'new-sent-message-text', textLength: normalizedMessageText(text).length },
        };
      }
    }
    return {
      ok: false,
      err: inputText(input).trim() ? '发送后输入框仍有文字，未确认送达' : '输入框已清空，但未验证到本人发送的对应文字',
      attempted: true,
      evidence: { verified: false, method: 'sent-message-text-missing' },
    };
  }

  async function placeDraft(text, expectedConversation = currentConversationId(), guard = null) {
    const input = await waitVisible(INPUT_SELS, 10000);
    if (!input) return { ok: false, err: '未找到输入框' };
    if (guard && !(await guard())) return { ok: false, err: '素材或消息已变化，未写入草稿' };
    if (currentConversationId() !== expectedConversation) return { ok: false, err: '会话已切换，未写入草稿' };
    if (inputText(input).trim()) return { ok: false, err: '输入框已有内容，未覆盖用户草稿' };
    input.focus();
    const editable = input.isContentEditable || input.getAttribute('contenteditable') === 'true';
    if (editable) {
      input.textContent = text;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } else {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { ok: Boolean(inputText(input).trim()) };
  }

  async function sendResume(preferredName = '') {
    const btn = [...document.querySelectorAll(SELECTORS.chat.toolbarBtns)]
      .find(el => (el.textContent || '').trim() === '发简历' && isResumeDialogVisible(el) && !isExchangeContactButton(el, null));
    if (!btn) return { ok: false, err: '未找到发简历按钮', attempted: false };
    if (btn.classList?.contains?.('unable')) return { ok: false, skipped: true, skippedReason: 'awaiting_hr_reply', attempted: false, err: '对方未回复，待回复后自动发送简历' };
    const beforeNodes = new Set(document.querySelectorAll(SELECTORS.chat.messageSent));
    btn.click();
    await sleep(1500);
    const targetName = String(preferredName || '').trim();
    let matchedPanel = null;
    if (targetName) {
      let match = { option: null, listVisible: false, panel: null };
      for (let attempt = 0; attempt < 5; attempt += 1) {
        match = findMatchingResumeOption(targetName);
        if (match.option) break;
        await sleep(250);
      }
      if (match.option) {
        matchedPanel = match.panel;
        const clickTarget = [...(match.option.querySelectorAll?.('span, div, p, a, label') || [])]
          .find(el => String(el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(targetName.toLowerCase()) && String(el.textContent || '').trim() !== '预览')
          || match.option;
        clickTarget.click();
        await sleep(300);
      } else if (match.listVisible) {
        return { ok: false, err: `未在附件简历列表中找到指定简历：${targetName}`, attempted: false, evidence: { verified: false, method: 'preferred-resume-missing' } };
      }
    }
    let confirmBtn = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const visiblePanels = findVisibleResumePanels();
      const candidatePanels = matchedPanel
        ? [matchedPanel, ...visiblePanels.filter(panel => panel !== matchedPanel)]
        : visiblePanels;
      confirmBtn = findResumeConfirmButton(candidatePanels);
      if (confirmBtn) break;
      if (findSentResumeCard(beforeNodes, targetName)) {
        return { ok: true, attempted: true, evidence: { verified: true, method: 'new-resume-message-card', resumeName: targetName || undefined } };
      }
      await sleep(250);
    }
    if (!confirmBtn) {
      return {
        ok: false,
        err: '未在简历发送弹窗中找到确认按钮，已取消以避免误发交换手机号等请求',
        attempted: false,
        evidence: { verified: false, method: 'resume-confirm-unavailable' },
      };
    }
    if (typeof globalThis === 'object') globalThis.__bossExtAutomatedResumeUntil = Date.now() + 12000;
    confirmBtn.click();
    await sleep(1000);
    for (let index = 0; index < 24; index += 1) {
      await sleep(250);
      const sentNode = findSentResumeCard(beforeNodes, targetName);
      if (sentNode) return { ok: true, attempted: true, evidence: { verified: true, method: 'new-resume-message-card', resumeName: targetName || undefined } };
    }
    return { ok: false, err: '已点击发送简历，但未验证到本人消息中的简历卡片', attempted: true, evidence: { verified: false, method: 'resume-card-missing' } };
  }

  const EXCHANGE_CONTACT_CLASS_RE = /exchange|operate-phone|panel-phone|phone-dialog|wechat-dialog|contact-exchange/i;
  const EXCHANGE_CONTACT_TEXT_RE = /(?:交换|互换|请求交换|同意交换|发起交换|申请交换)(?:一?下|个|咱俩|咱们|您的|你的)?\s*(?:电话|手机|手机号|手机号码|微信|联系方式)|(?<!更)换(?:一?下|个)?(?:您的|你的)?\s*(?:电话|手机|手机号|手机号码|微信|联系方式)|(?:对方)?(?:请求|想要|想和您|想与您).{0,8}(?:交换|互换|换).{0,6}(?:电话|手机|微信|联系方式)|(?:电话|手机|微信)交换/i;
  const EXCHANGE_ACTION_BTN_RE = /换电话|换手机|换微信|交换(?:电话|手机|手机号|微信|联系方式)|电话号码|手机号/i;

  function isResumeDialogVisible(el) {
    if (!el) return false;
    let cur = el;
    while (cur) {
      if (cur.hidden === true || cur.getAttribute?.('aria-hidden') === 'true') return false;
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(cur) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) return false;
      if (cur === el && 'offsetParent' in el && el.offsetParent === null && style?.position !== 'fixed') return false;
      cur = cur.parentElement;
    }
    return true;
  }

  function isControlDisabled(el) {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (el.getAttribute?.('aria-disabled') === 'true') return true;
    const disabledAttr = el.getAttribute?.('disabled');
    if (disabledAttr !== null && disabledAttr !== undefined) return true;
    return Boolean(el.classList?.contains?.('disabled') || el.classList?.contains?.('unable'));
  }

  function isExchangeContactPanel(el) {
    if (!el) return false;
    let cur = el;
    while (cur) {
      const marker = `${String(cur.className || '')} ${String(cur.id || '')}`;
      if (EXCHANGE_CONTACT_CLASS_RE.test(marker)) return true;
      cur = cur.parentElement;
    }
    const text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    return Boolean(text && EXCHANGE_CONTACT_TEXT_RE.test(text));
  }

  function isExchangeContactButton(btn, panel) {
    if (!btn) return true;
    const btnText = String(btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (EXCHANGE_ACTION_BTN_RE.test(btnText)) return true;
    let cur = btn;
    while (cur) {
      const marker = `${String(cur.className || '')} ${String(cur.id || '')}`;
      if (EXCHANGE_CONTACT_CLASS_RE.test(marker)) return true;
      if (cur !== btn && cur !== panel && /(?:popover|tooltip|dialog|modal|exchange)/i.test(marker)) {
        const text = String(cur.textContent || '').replace(/\s+/g, ' ').trim();
        if (text && EXCHANGE_CONTACT_TEXT_RE.test(text)) return true;
      }
      if (panel && cur === panel) break;
      cur = cur.parentElement;
    }
    return false;
  }

  function hasResumePanelEvidence(el) {
    if (el.querySelector?.('.resume-item, [class*="resume-item"], [class*="attachment-item"]')) return true;
    const items = [...(el.querySelectorAll?.('.resume-item, [class*="resume-item"], [class*="attachment-item"], li, [role="option"]') || [])];
    if (items.some(item => /\.(pdf|docx?|doc)\b/i.test(item.textContent || ''))) return true;
    const text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    return /\.(pdf|docx?|doc)\b/i.test(text) || /(?:选择|发送|确认发送).{0,6}简历|附件简历|在线简历/.test(text);
  }

  function findVisibleResumePanels() {
    const specificSelector = '.panel-resume, [class*="panel-resume"], [class*="resume-dialog"], [class*="resume-panel"]';
    const genericSelector = '.dialog-wrap, .dialog-container, [role="dialog"], [class*="dialog"]';
    const seen = new Set();
    const panels = [];
    for (const el of (document.querySelectorAll?.(specificSelector) || [])) {
      if (seen.has(el) || !isResumeDialogVisible(el) || isExchangeContactPanel(el)) continue;
      seen.add(el);
      panels.push(el);
    }
    for (const el of (document.querySelectorAll?.(genericSelector) || [])) {
      if (seen.has(el) || !isResumeDialogVisible(el) || isExchangeContactPanel(el) || !hasResumePanelEvidence(el)) continue;
      seen.add(el);
      panels.push(el);
    }
    return panels;
  }

  function findResumeConfirmButton(panels) {
    for (const panel of (panels || [])) {
      if (!isResumeDialogVisible(panel) || isExchangeContactPanel(panel)) continue;
      const sureButtons = [...(panel.querySelectorAll?.('.btn-sure-v2') || [])];
      const sureBtn = sureButtons.find(el => isResumeDialogVisible(el) && !isControlDisabled(el) && !isExchangeContactButton(el, panel));
      if (sureBtn) return sureBtn;
      const fallbackButtons = [...(panel.querySelectorAll?.('button, a') || [])];
      const fallback = fallbackButtons.find(el => isResumeDialogVisible(el) && !isControlDisabled(el) && /^(确定|发送)$/.test((el.textContent || '').trim()) && !isExchangeContactButton(el, panel));
      if (fallback) return fallback;
    }
    return null;
  }

  function findSentResumeCard(beforeNodes, targetName) {
    const lowerTarget = String(targetName || '').trim().toLowerCase();
    return [...(document.querySelectorAll?.(SELECTORS.chat.messageSent) || [])].find(node => {
      if (beforeNodes && beforeNodes.has(node)) return false;
      const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
      if (text && EXCHANGE_CONTACT_TEXT_RE.test(text)) return false;
      return /简历|附件/.test(text)
        || /\.(pdf|docx?|doc)\b/i.test(text)
        || Boolean(lowerTarget && text.toLowerCase().includes(lowerTarget))
        || Boolean(node.querySelector?.('img, [class*="resume"], [class*="file"], [class*="attachment"]'));
    }) || null;
  }

  function findMatchingResumeOption(preferredName) {
    const target = String(preferredName || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!target) return { option: null, listVisible: false, panel: null };
    const scopes = findVisibleResumePanels();
    let listVisible = false;
    let best = null;
    let bestPanel = null;
    let bestLen = Infinity;
    for (const scope of scopes) {
      const items = [...(scope.querySelectorAll?.('.resume-item, [class*="resume-item"], [class*="attachment-item"], li, [role="option"]') || [])];
      const visibleItems = items.filter(isResumeDialogVisible);
      if (visibleItems.some(el => /\.(pdf|docx?|doc)\b/i.test(el.textContent || ''))) listVisible = true;
      const matched = [];
      for (const el of visibleItems) {
        const text = String(el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (text.includes(target)) matched.push({ el, text });
      }
      for (const candidate of matched) {
        // Skip outer containers that hold multiple matching entries.
        if (matched.some(other => other.el !== candidate.el && candidate.el.contains?.(other.el))) continue;
        if (candidate.text.length < bestLen) {
          best = candidate.el;
          bestPanel = scope;
          bestLen = candidate.text.length;
        }
      }
      if (best) break;
    }
    return { option: best, listVisible, panel: bestPanel };
  }

  async function sendMultipleImages(imageResumes) {
    if (!imageResumes || !imageResumes.length) return { ok: true, attempted: false, verifiedCount: 0, requestedCount: 0 };
    const input = findVisible(IMG_SELS) || document.querySelector('input[type=file]');
    if (!input) return { ok: false, attempted: false, verifiedCount: 0, requestedCount: imageResumes.length, err: '未找到图片发送入口' };
    let verifiedCount = 0;
    for (const resume of imageResumes) {
      if (!resume || !resume.data) continue;
      try {
        const beforeNodes = new Set(document.querySelectorAll(SELECTORS.chat.messageSent));
        const file = dataURLtoFile(resume.data, resume.path || 'resume.png');
        if (!file) continue;
        const dt = new DataTransfer();
        dt.items.add(file);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'files').set;
        setter.call(input, dt.files);
        input.dispatchEvent(new Event('change', { bubbles: true }));
        for (let index = 0; index < 24; index += 1) {
          await sleep(250);
          const imageNode = [...document.querySelectorAll(SELECTORS.chat.messageSent)]
            .find(node => !beforeNodes.has(node) && node.querySelector('img'));
          if (imageNode) { verifiedCount++; break; }
        }
      } catch (e) { /* skip */ }
    }
    return {
      ok: verifiedCount === imageResumes.length,
      attempted: true,
      verifiedCount,
      requestedCount: imageResumes.length,
      err: verifiedCount === imageResumes.length ? '' : `图片简历仅确认 ${verifiedCount}/${imageResumes.length} 张`,
      evidence: { verified: verifiedCount === imageResumes.length, method: 'new-sent-image-message', verifiedCount, requestedCount: imageResumes.length },
    };
  }

  function findPdfInput() {
    const explicit = findVisible([SELECTORS.chat.attachmentUpload]);
    if (explicit) return explicit;
    return [...document.querySelectorAll('input[type=file]')].find(input => {
      const accept = String(input.accept || input.getAttribute('accept') || '').toLowerCase();
      if (accept.includes('image/') && !accept.includes('pdf')) return false;
      const context = (input.closest('.toolbar, [class*="tool"], [class*="upload"]')?.textContent || '').replace(/\s+/g, ' ');
      return accept.includes('pdf') || /文件|附件/.test(context);
    }) || null;
  }

  function findFilenameEvidence(filename, selector) {
    const normalized = String(filename || '').trim();
    if (!normalized) return null;
    return [...document.querySelectorAll(selector)].find(node => (node.textContent || '').includes(normalized)) || null;
  }

  async function sendPdfAttachment(msg) {
    const meta = ResumeAttachment.normalizeMetadata(msg?.metadata);
    const file = dataURLtoFile(msg?.dataUrl, meta.filename);
    if (!file) return { success: false, error: 'PDF 数据无法构造为浏览器文件', evidence: { verified: false } };
    const validation = ResumeAttachment.validateDownloadedPdf(meta, {
      bytes: new Uint8Array(await file.arrayBuffer()),
      mimeType: file.type,
      byteSize: file.size,
      sha256: msg?.sha256 || '',
    });
    if (!validation.ok) return { success: false, error: validation.errors.join('；'), evidence: { verified: false } };
    if (currentConversationId() !== meta.conversationId) {
      return { success: false, error: '当前聊天会话与发送授权不一致', evidence: { verified: false } };
    }
    const input = findPdfInput();
    if (!input) return { success: false, error: '未找到可验证的 PDF 附件入口', evidence: { verified: false } };
    const beforeSent = document.querySelectorAll(SELECTORS.chat.messageSent).length;
    const dt = new DataTransfer();
    dt.items.add(file);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'files').set;
    setter.call(input, dt.files);
    input.dispatchEvent(new Event('change', { bubbles: true }));

    let preview = null;
    for (let index = 0; index < 30; index += 1) {
      await sleep(250);
      preview = findFilenameEvidence(meta.filename, SELECTORS.chat.attachmentPreview);
      const sentCard = findFilenameEvidence(meta.filename, SELECTORS.chat.messageSent);
      if (sentCard) return { success: true, evidence: { verified: true, method: 'attachment-card-visible', filename: meta.filename } };
      if (preview) break;
    }
    if (!preview) return { success: false, error: 'PDF 已选择但附件预览未出现', evidence: { verified: false, method: 'preview-missing' } };
    if (isExchangeContactPanel(preview)) {
      return { success: false, error: '已拦截疑似交换联系方式弹窗，未点击发送', evidence: { verified: false, method: 'exchange-dialog-blocked' } };
    }
    const sendButton = [...(preview.querySelectorAll?.('button') || [])]
      .find(button => isResumeDialogVisible(button) && !isControlDisabled(button) && /发送|确定/.test(button.textContent || '') && !isExchangeContactButton(button, preview));
    if (!sendButton) return { success: false, error: '附件预览出现但未找到发送确认按钮', evidence: { verified: false, method: 'send-control-missing' } };
    sendButton.click();
    for (let index = 0; index < 40; index += 1) {
      await sleep(250);
      const sentCard = findFilenameEvidence(meta.filename, SELECTORS.chat.messageSent);
      const afterSent = document.querySelectorAll(SELECTORS.chat.messageSent).length;
      if (sentCard && afterSent >= beforeSent) {
        return { success: true, evidence: { verified: true, method: 'attachment-card-visible', filename: meta.filename } };
      }
    }
    return { success: false, error: '已点击发送，但未验证到本人消息中的附件卡', evidence: { verified: false, method: 'attachment-card-missing' } };
  }

  async function sendAll(msg) {
    const evidence = {
      greeting: { requested: Boolean(msg.greeting), verified: false, method: 'message-not-checked' },
      resume: { requested: Boolean(msg.useAutoSendResume), verified: false, method: 'not-requested' },
      images: { requested: Boolean(msg.useAutoSendImageResume && msg.imageResumes && msg.imageResumes.length), verifiedCount: 0 },
    };
    const targetResult = await selectAndVerifyTarget(msg.expectedTarget);
    if (!targetResult.success) {
      return { success: false, error: targetResult.error, attempted: false, evidence: { ...evidence, target: targetResult.evidence } };
    }
    evidence.target = targetResult.evidence;

    // 先发送并验证招呼语，再处理附件；后续步骤失败时不会丢失文字发送证据。
    if (msg.greeting) {
      const tr = await sendText(msg.greeting, { automated: true, expectedTarget: msg.expectedTarget });
      evidence.greeting = tr.evidence || { requested: true, verified: false, method: 'message-not-confirmed' };
      if (!tr.ok) {
        return {
          success: false,
          attempted: tr.attempted === true,
          error: tr.err,
          pageText: (document.body ? document.body.innerText : '').slice(0, 200),
          pageTitle: document.title.slice(0, 80),
          evidence,
        };
      }
    }

    if (msg.useAutoSendResume) {
      const resumeResult = await sendResume(msg.defaultResumeName || '');
      evidence.resume = {
        requested: true,
        verified: Boolean(resumeResult && resumeResult.ok),
        method: resumeResult?.evidence?.method || 'resume-not-confirmed',
        error: resumeResult && resumeResult.err ? resumeResult.err : '',
      };
      if (!resumeResult.ok) return { success: false, attempted: resumeResult.attempted === true, error: resumeResult.err, evidence };
    }

    if (msg.useAutoSendImageResume && msg.imageResumes && msg.imageResumes.length) {
      const imageResult = await sendMultipleImages(msg.imageResumes);
      evidence.images = { requested: true, verifiedCount: imageResult.verifiedCount, requestedCount: imageResult.requestedCount, verified: imageResult.ok };
      if (!imageResult.ok) return { success: false, attempted: imageResult.attempted === true, error: imageResult.err, evidence };
    }

    return { success: true, evidence };
  }

  // Only this page's observed send receipt can recover an interrupted attempt.
  // A reload loses this proof; matching old text or a growing message count is not proof.
  const greetingAttempts = new Map();

  async function prepareGreetingEvidence(msg) {
    const target = await selectAndVerifyTarget(msg.expectedTarget);
    if (!target.success) return { success: false, error: target.error };
    const token = crypto.randomUUID();
    greetingAttempts.set(token, { target: JSON.stringify(msg.expectedTarget), result: null });
    return { success: true, baseline: { token } };
  }

  async function verifyGreetingPresent(msg) {
    const target = await selectAndVerifyTarget(msg.expectedTarget);
    if (!target.success) return { success: false, error: target.error, evidence: { verified: false } };
    const attempt = greetingAttempts.get(msg.baseline?.token);
    if (attempt?.target === JSON.stringify(msg.expectedTarget) && attempt.result?.success && attempt.greeting === msg.greeting) {
      return attempt.result;
    }
    return { success: false, error: '无法核实本次发送回执，旧同文消息不作为成功证据', evidence: { verified: false } };
  }

  async function sendGreetingStep(msg) {
    const attempt = greetingAttempts.get(msg.baseline?.token);
    if (!attempt || attempt.target !== JSON.stringify(msg.expectedTarget)) {
      return { success: false, attempted: false, error: '本次发送凭据已失效，未发送', evidence: { verified: false } };
    }
    if (attempt.promise) return attempt.promise;
    attempt.greeting = msg.greeting;
    attempt.promise = (async () => {
      const target = await selectAndVerifyTarget(msg.expectedTarget);
      if (!target.success) {
        attempt.result = { success: false, attempted: false, error: target.error, evidence: { verified: false, target: target.evidence } };
        return attempt.result;
      }
      const replyStatus = inspectConversationReplyStatus();
      if (replyStatus.hasHrReply) {
        attempt.result = {
          success: true,
          skipped: true,
          skippedReason: 'already_replied',
          attempted: false,
          evidence: { verified: true, skipped: true, method: 'hr-already-replied', baseline: msg.baseline },
        };
        return attempt.result;
      }
      const result = await sendText(msg.greeting, { automated: true, expectedTarget: msg.expectedTarget });
      attempt.result = {
        success: result.ok, attempted: result.attempted === true, error: result.err || '',
        ...(!result.ok ? { pageText: (document.body ? document.body.innerText : '').slice(0, 200), pageTitle: document.title.slice(0, 80) } : {}),
        evidence: { ...(result.evidence || { verified: false }), baseline: msg.baseline },
      };
      return attempt.result;
    })();
    return attempt.promise;
  }

  async function sendResumeStep(msg) {
    const target = await selectAndVerifyTarget(msg.expectedTarget);
    if (!target.success) return { success: false, attempted: false, error: target.error, evidence: { verified: false, target: target.evidence } };
    const result = await sendResume(msg.defaultResumeName || '');
    if (result.skippedReason === 'awaiting_hr_reply') {
      return {
        success: true,
        skipped: true,
        skippedReason: 'awaiting_hr_reply',
        attempted: false,
        error: result.err || '',
        evidence: { verified: true, skipped: true, awaitingHrReply: true, method: 'awaiting-hr-reply', target: target.evidence },
      };
    }
    return { success: result.ok, attempted: result.attempted === true, error: result.err || '', evidence: { ...(result.evidence || { verified: false }), target: target.evidence } };
  }

  async function sendImagesStep(msg) {
    const target = await selectAndVerifyTarget(msg.expectedTarget);
    if (!target.success) return { success: false, attempted: false, error: target.error, evidence: { verified: false, target: target.evidence } };
    const result = await sendMultipleImages(msg.imageResumes || []);
    return { success: result.ok, attempted: result.attempted === true, error: result.err || '', evidence: { ...(result.evidence || { verified: false }), target: target.evidence } };
  }

  function isRealHrReplyText(text) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalized) return false;
    if (typeof FeedbackEvents !== 'undefined' && typeof FeedbackEvents.isFeedbackCandidate === 'function') {
      return FeedbackEvents.isFeedbackCandidate(normalized);
    }
    return !/竞争者\s*PK[\s\S]{0,80}查看详细分析/i.test(normalized);
  }

  function parseChatTimestampMs(rawText, nowMs = Date.now()) {
    const text = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!text) return 0;
    if (/刚刚/.test(text)) return nowMs;
    const mins = text.match(/(\d+)\s*分钟前/);
    if (mins) return nowMs - Number(mins[1]) * 60 * 1000;
    const hours = text.match(/(\d+)\s*小时前/);
    if (hours) return nowMs - Number(hours[1]) * 3600 * 1000;
    const days = text.match(/(\d+)\s*天前/);
    if (days) return nowMs - Number(days[1]) * 86400 * 1000;
    const fullDate = text.match(/(\d{4})[年\-\/\.](\d{1,2})[月\-\/\.](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/);
    if (fullDate) {
      const dt = new Date(Number(fullDate[1]), Number(fullDate[2]) - 1, Number(fullDate[3]), Number(fullDate[4] || 0), Number(fullDate[5] || 0));
      return Number.isFinite(dt.getTime()) ? dt.getTime() : 0;
    }
    const shortDate = text.match(/(\d{1,2})[月\-\/](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/);
    if (shortDate) {
      const now = new Date(nowMs);
      let dt = new Date(now.getFullYear(), Number(shortDate[1]) - 1, Number(shortDate[2]), Number(shortDate[3] || 0), Number(shortDate[4] || 0));
      if (dt.getTime() > nowMs + 86400 * 1000) dt = new Date(now.getFullYear() - 1, Number(shortDate[1]) - 1, Number(shortDate[2]), Number(shortDate[3] || 0), Number(shortDate[4] || 0));
      return Number.isFinite(dt.getTime()) ? dt.getTime() : 0;
    }
    const relDay = text.match(/(今天|昨天|前天)\s*(\d{1,2}):(\d{2})/);
    if (relDay) {
      const offset = relDay[1] === '昨天' ? 1 : relDay[1] === '前天' ? 2 : 0;
      const dt = new Date(nowMs);
      dt.setDate(dt.getDate() - offset);
      dt.setHours(Number(relDay[2]), Number(relDay[3]), 0, 0);
      return Number.isFinite(dt.getTime()) ? dt.getTime() : 0;
    }
    const hhmm = text.match(/(?:^|\s)(\d{1,2}):(\d{2})(?:\s|$)/);
    if (hhmm) {
      const dt = new Date(nowMs);
      dt.setHours(Number(hhmm[1]), Number(hhmm[2]), 0, 0);
      if (dt.getTime() > nowMs + 5 * 60 * 1000) dt.setDate(dt.getDate() - 1);
      return Number.isFinite(dt.getTime()) ? dt.getTime() : 0;
    }
    return 0;
  }

  function findMessageTimeMs(node, nowMs = Date.now()) {
    if (!node) return 0;
    const inline = node.querySelector?.('.time, .message-time, [class*="time"]');
    const inlineMs = inline ? parseChatTimestampMs(inline.textContent || '', nowMs) : 0;
    if (inlineMs) return inlineMs;
    let cursor = node.previousElementSibling;
    for (let steps = 0; cursor && steps < 5; steps++, cursor = cursor.previousElementSibling) {
      const cls = String(cursor.className || '');
      if (/(?:^|\s)(?:message-time|item-time|time)(?:\s|$)|time/.test(cls)) {
        const ms = parseChatTimestampMs(cursor.textContent || '', nowMs);
        if (ms) return ms;
      }
    }
    return 0;
  }

  function isRejectionReplyText(text) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalized) return false;
    if (typeof FeedbackEvents !== 'undefined' && typeof FeedbackEvents.classify === 'function' && FeedbackEvents.classify(normalized) === 'rejection') {
      return true;
    }
    return /不合适|很遗憾|暂不考虑|无法继续|不予通过|已招满|停止招聘|招到人|感谢关注.{0,12}(不|暂)/.test(normalized);
  }

  function hasOwnResumeCard() {
    const sentNodes = [...document.querySelectorAll(SELECTORS.chat.messageSent)];
    return sentNodes.some(node => {
      const text = String(node.textContent || '');
      return /\.(pdf|docx?|doc)\b/i.test(text)
        || /已发送.{0,6}简历|附件简历|简历已发送/.test(text)
        || Boolean(node.querySelector?.('[class*="resume"], [class*="file-card"], [class*="attachment"]'));
    });
  }

  function inspectConversationReplyStatus(nowMs = Date.now()) {
    const scope = document.querySelector('.chat-message, .message-content, .chat-im') || document;
    const receivedNodes = [...scope.querySelectorAll(RECEIVED_MESSAGE_SEL)];
    const realReplies = receivedNodes.map(node => String(node.textContent || '').replace(/\s+/g, ' ').trim()).filter(isRealHrReplyText);
    const hasHrReply = realReplies.length > 0;
    const hasRejectionReply = realReplies.some(isRejectionReplyText);
    const sentNodes = [...scope.querySelectorAll(SELECTORS.chat.messageSent)];
    const hasOwnMessage = sentNodes.length > 0;
    let lastOwnSentAt = 0;
    if (sentNodes.length) {
      lastOwnSentAt = findMessageTimeMs(sentNodes[sentNodes.length - 1], nowMs);
    }
    const resumeBtn = [...document.querySelectorAll(SELECTORS.chat.toolbarBtns)].find(el => (el.textContent || '').trim() === '发简历');
    const resumeBtnDisabled = Boolean(resumeBtn && resumeBtn.classList.contains('unable'));
    const meta = currentConversationMeta();
    const ctx = currentJobContext(meta);
    const jobName = currentPositionName(meta);
    const active = activeConversationNode();
    const hrNode = active?.querySelector?.(SELECTORS.chat.userName);
    const hrName = (meta.selectedContact ? meta.hrName : hrNode?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const companyName = ctx.companyName || '';
    const conversationKey = meta.stable
      ? meta.id
      : [normalizeIdentityText(companyName), normalizeIdentityText(jobName), normalizeIdentityText(hrName)].join('|');
    return {
      hasHrReply,
      hasRejectionReply,
      latestHrReplyText: realReplies[realReplies.length - 1] || '',
      hasOwnMessage,
      hasOwnResumeCard: hasOwnResumeCard(),
      resumeBtnDisabled,
      lastOwnSentAt,
      receivedCount: receivedNodes.length,
      sentCount: sentNodes.length,
      conversationKey,
      companyName,
      jobName,
      hrName,
      jobDescription: ctx.jobDescription || '',
      jobId: meta.jobId || '',
      recruiterId: meta.recruiterId || '',
    };
  }

  async function scanChatListItems(maxItems = 200) {
    const container = document.querySelector('.user-list-content, [class*="user-list"]');
    if (container && container.scrollHeight > container.clientHeight) {
      let lastCount = -1;
      for (let i = 0; i < 6; i++) {
        const currentCount = document.querySelectorAll(SELECTORS.chat.userList).length;
        if (currentCount >= maxItems || currentCount === lastCount) break;
        lastCount = currentCount;
        container.scrollTop = container.scrollHeight;
        await sleep(350);
      }
      container.scrollTop = 0;
      await sleep(150);
    }
    const nodes = [...document.querySelectorAll(SELECTORS.chat.userList)].slice(0, maxItems);
    return nodes.map((item, index) => {
      const hr = item.querySelector?.(SELECTORS.chat.userName);
      const company = item.querySelector?.(SELECTORS.chat.userCompany);
      const preview = (item.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      return {
        index,
        hrName: (hr?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        companyName: (company?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        preview,
      };
    });
  }

  async function selectAndInspectChatItem(index) {
    const version = deliveryTargetCancelVersion;
    const cancelled = () => version !== deliveryTargetCancelVersion;
    const nodes = [...document.querySelectorAll(SELECTORS.chat.userList)];
    const item = nodes[index];
    if (!item) return { success: false, error: '沟通列表项已变化或不存在' };
    item.scrollIntoView?.({ block: 'center' });
    const clickTarget = item.querySelector?.('.friend-content') || item;
    clickTarget.click();
    for (let elapsed = 0; elapsed < 800 && !cancelled(); elapsed += 100) await sleep(100);
    if (cancelled()) return { success: false, cancelled: true, error: '沟通列表扫描已停止' };
    return { success: true, ...inspectConversationReplyStatus() };
  }

  function feedbackContext() {
    const url = new URL(location.href);
    const sourceJobId = url.searchParams.get('jobId') || url.searchParams.get('jobid') || url.searchParams.get('jid') || '';
    const company = document.querySelector(SELECTORS.chat.userCompany);
    const hr = document.querySelector(SELECTORS.chat.userName);
    return {
      sourceJobId,
      jobName: currentPositionName(),
      companyName: FeedbackEvents.normalizeSummary(company && company.textContent),
      hrName: FeedbackEvents.normalizeSummary(hr && hr.textContent),
    };
  }

  function createFeedbackEvent(text) {
    const summary = FeedbackEvents.normalizeSummary(text);
    if (!FeedbackEvents.isFeedbackCandidate(summary)) return null;
    return {
      conversationId: currentConversationId(),
      ...feedbackContext(),
      summary,
      eventType: FeedbackEvents.classify(summary),
      occurredAt: new Date().toISOString(),
      source: 'chat_page'
    };
  }

  function reportFeedback(text) {
    const event = createFeedbackEvent(text);
    if (event) chrome.runtime.sendMessage({ type: 'CHAT_FEEDBACK_EVENT', event }).catch(() => {});
  }

  function setupFeedbackObserver() {
    const chatList = document.querySelector('.chat-message .im-list') || document.querySelector('[class*="chat-list"]') || document.querySelector('[class*="message-list"]');
    if (!chatList) return;
    new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains('item-friend')) reportFeedback(node.textContent || '');
        }
      }
    }).observe(chatList, { childList: true, subtree: true });
  }

  // ── AI 自动回复（MutationObserver 监听新消息）──
  let autoReplyObserver = null;
  let manualTakeoverObserver = null;
  let autoReplyContainerObserver = null;
  let activeChatList = null;
  let autoReplyQueue = Promise.resolve();
  let conversationSwitchListenerInstalled = false;
  let currentAutoReplyMode = AutoReplyPolicy.MODES.OFF;
  let setupAutoReplyTimer = null;
  const pendingIncomingBatches = new Map();
  const recentIncomingKeys = new Map();
  const latestMessageKeyByConversation = new Map();
  const generatingConversations = new Set();
  const processedIncomingNodes = new WeakSet();
  const processedOutgoingNodes = new WeakSet();

  async function readAutoReplyControl(action, conversationId = currentConversationId()) {
    return chrome.runtime.sendMessage({
      type: 'AI_REPLY_CONTROL',
      action: action || 'status',
      conversationId,
    });
  }

  async function refreshAutoReplyControl() {
    const conversationId = currentConversationId();
    if (chatAssistantPanel) {
      document.getElementById(AUTO_REPLY_CONTROL_ID)?.remove();
      await chatAssistantPanel.update();
      return;
    }
    let button = document.getElementById(AUTO_REPLY_CONTROL_ID);
    if (!button) {
      button = document.createElement('button');
      button.id = AUTO_REPLY_CONTROL_ID;
      button.type = 'button';
      button.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;padding:7px 12px;border:1px solid #b7c6e8;border-radius:16px;background:#fff;color:#2458a6;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.12);cursor:pointer;';
      button.addEventListener('click', async () => {
        button.disabled = true;
        const nextAction = button.dataset.paused === 'true' ? 'resume' : 'pause';
        await readAutoReplyControl(nextAction).catch(() => null);
        await refreshAutoReplyControl();
        button.disabled = false;
      });
      document.body.appendChild(button);
    }
    const status = await readAutoReplyControl('status', conversationId).catch(() => null);
    if (currentConversationId() !== conversationId) return;
    const paused = Boolean(status && status.ok && status.paused);
    button.dataset.paused = String(paused);
    const generating = generatingConversations.has(currentConversationId());
    const modeLabel = currentAutoReplyMode === AutoReplyPolicy.MODES.DRAFT ? 'AI 草稿' : 'AI 回复';
    button.textContent = paused
      ? '已人工接管（点击恢复）'
      : (generating ? 'AI 正在生成…' : `${modeLabel}：运行中（点击暂停）`);
    button.title = paused && status.reason ? status.reason : '仅控制当前招聘会话';
  }

  function setupManualTakeoverObserver(chatList) {
    if (manualTakeoverObserver) manualTakeoverObserver.disconnect();
    manualTakeoverObserver = new MutationObserver(async mutations => {
      for (const mutation of mutations) {
        for (const added of mutation.addedNodes) {
          if (added.nodeType !== Node.ELEMENT_NODE) continue;
          const candidates = [];
          if (added.matches && added.matches(SELECTORS.chat.messageSent)) candidates.push(added);
          if (added.querySelectorAll) candidates.push(...added.querySelectorAll(SELECTORS.chat.messageSent));
          const closest = added.closest && added.closest(SELECTORS.chat.messageSent);
          if (closest) candidates.push(closest);
          for (const node of candidates) {
            if (processedOutgoingNodes.has(node)) continue;
            const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
            if (!text) continue;
            processedOutgoingNodes.add(node);
            if (consumeAutomatedText(text)) continue;
            const autoResumeActive = typeof globalThis === 'object' && Date.now() < (Number(globalThis.__bossExtAutomatedResumeUntil) || 0);
            if (autoResumeActive && (/简历|附件/.test(text) || node.querySelector?.('[class*="resume"], [class*="file"]'))) continue;
            const meta = currentConversationMeta();
            if (Date.now() - conversationChangedAt < 1000) continue;
            latestMessageKeyByConversation.delete(meta.id);
            await readAutoReplyControl('pause', meta.id).catch(() => null);
            await refreshAutoReplyControl();
          }
        }
      }
    });
    manualTakeoverObserver.observe(chatList, { childList: true, subtree: true });
  }

  function disconnectAutoReply() {
    if (autoReplyObserver) autoReplyObserver.disconnect();
    if (manualTakeoverObserver) manualTakeoverObserver.disconnect();
    autoReplyObserver = null;
    manualTakeoverObserver = null;
    activeChatList = null;
    for (const batch of pendingIncomingBatches.values()) clearTimeout(batch.timer);
    pendingIncomingBatches.clear();
    const control = document.getElementById(AUTO_REPLY_CONTROL_ID);
    if (control) control.remove();
  }

  function incomingMessageId(node) {
    return readStableNodeId(node, ['data-message-id', 'data-msg-id', 'data-id', 'data-key']);
  }

  function queueIncomingPayload(text, meta, externalMessageId) {
    const normalizedText = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalizedText || !meta || !meta.id) return false;
    const key = externalMessageId && String(externalMessageId).startsWith('rt|')
      ? String(externalMessageId)
      : AutoReplyPolicy.messageKey(meta.id, normalizedText, externalMessageId);
    const now = Date.now();
    for (const [oldKey, at] of recentIncomingKeys) if (now - at > 120000) recentIncomingKeys.delete(oldKey);
    if (recentIncomingKeys.has(key)) return false;
    recentIncomingKeys.set(key, now);
    latestMessageKeyByConversation.set(meta.id, key);
    const context = { ...currentJobContext(), positionName: currentPositionName(), conversationUrl: location.href };
    if (meta.stable) chrome.runtime.sendMessage({ type: 'CHAT_ASSISTANT', action: 'context', conversationId: meta.id, ...context, hrMessage: normalizedText, messageKey: key }).catch(() => {});
    const existing = pendingIncomingBatches.get(meta.id) || { texts: [], keys: [], meta, context, timer: null };
    existing.texts.push(normalizedText);
    existing.keys.push(key);
    existing.meta = meta;
    existing.context = context;
    if (existing.timer) clearTimeout(existing.timer);
    existing.timer = setTimeout(() => {
      pendingIncomingBatches.delete(meta.id);
      const merged = [...new Set(existing.texts)].join('\n');
      const latestKey = existing.keys[existing.keys.length - 1];
      autoReplyQueue = autoReplyQueue.then(() => handleIncomingMessage({ text: merged, meta: existing.meta, context: existing.context, messageKey: latestKey })).catch(() => {});
    }, 2500);
    pendingIncomingBatches.set(meta.id, existing);
    return true;
  }

  function queueIncomingMessage(node) {
    if (processedIncomingNodes.has(node)) return;
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    const meta = currentConversationMeta();
    // Opening another chat often inserts its whole history. Never auto-reply to that hydration batch.
    if (Date.now() - conversationChangedAt < 1000) {
      processedIncomingNodes.add(node);
      return;
    }
    if (!text || !text.replace(/\d{1,2}:\d{2}/g, '').trim()) {
      if (meta.stable) chrome.runtime.sendMessage({ type: 'CHAT_ASSISTANT_UNKNOWN', conversationId: meta.id, conversationStable: true, positionName: currentPositionName(), conversationUrl: location.href }).catch(() => {});
      return;
    }
    const domMessageId = incomingMessageId(node);
    const sharedKey = domMessageId ? RealtimeMessagePolicy.messageKey({
      source: 'dom',
      messageId: domMessageId,
      conversationId: meta.conversationId,
      recruiterId: meta.recruiterId,
      jobId: meta.jobId,
      text,
    }) : '';
    if (queueIncomingPayload(text, meta, sharedKey || domMessageId)) processedIncomingNodes.add(node);
  }

  async function reportReplyResult(payload) {
    await chrome.runtime.sendMessage({ type: 'AI_REPLY_RESULT', ...payload }).catch(() => {});
  }

  async function handleIncomingMessage(incoming) {
    const { text, meta, messageKey, context } = incoming;
    if (!text || currentAutoReplyMode === AutoReplyPolicy.MODES.OFF || latestMessageKeyByConversation.get(meta.id) !== messageKey) return;
    generatingConversations.add(meta.id);
    await refreshAutoReplyControl().catch(() => {});
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'AI_REPLY',
        hrMessage: text,
        positionName: context.positionName,
        companyName: context.companyName,
        contextIdentity: context.contextIdentity,
        jobDescription: context.jobDescription,
        conversationId: meta.id,
        conversationStable: meta.stable,
        messageKey,
        conversationUrl: context.conversationUrl,
      });
      if (!response || !response.ok) {
        await reportReplyResult({ conversationId: meta.id, messageKey, operationId: response?.operationId, positionName: currentPositionName(), hrMessage: text, conversationUrl: location.href, sent: false, status: 'failed', reason: response?.error || '后台未返回结果' });
        return;
      }
      if (latestMessageKeyByConversation.get(meta.id) !== messageKey) {
        await reportReplyResult({ conversationId: meta.id, messageKey, operationId: response.operationId, sent: false, status: 'ignored', reason: '已有新消息或用户已接管，旧回复已丢弃' });
        return;
      }
      if (response.action === AutoReplyPolicy.ACTIONS.HANDOFF) {
        await reportReplyResult({ conversationId: meta.id, messageKey, operationId: response.operationId,
          positionName: context.positionName, hrMessage: text, conversationUrl: location.href,
          sent: false, status: 'pending', reason: response.reason || '当前会话暂不能自动回复' });
        return;
      }
      const reply = (response.reply || '').trim();
      if (response.action === AutoReplyPolicy.ACTIONS.REPLY && reply) {
        const currentMeta = currentConversationMeta();
        const input = findVisible(INPUT_SELS);
        const latestControl = await readAutoReplyControl('status', meta.id).catch(() => null);
        const safeToSend = currentAutoReplyMode === AutoReplyPolicy.MODES.AUTO_ROUTINE
          && meta.stable && currentMeta.stable && currentMeta.id === meta.id
          && latestMessageKeyByConversation.get(meta.id) === messageKey
          && Boolean(input) && !inputText(input).trim()
          && latestControl?.ok && !latestControl.paused && latestControl.revision === response.revision;
        if (!safeToSend) {
          let reason = '发送前状态已变化，回复已保留为草稿';
          let placed = false;
          if (currentAutoReplyMode !== AutoReplyPolicy.MODES.OFF && currentMeta.id === meta.id && latestControl?.revision === response.revision && (!input || !inputText(input).trim())) {
            const draftResult = await placeDraft(reply, meta.id, async () => {
              const status = await readAutoReplyControl('status', meta.id);
              return status?.ok && status.revision === response.revision && latestMessageKeyByConversation.get(meta.id) === messageKey;
            });
            placed = Boolean(draftResult && draftResult.ok);
            if (!placed && draftResult?.err) reason = draftResult.err;
          }
          await reportReplyResult({ conversationId: meta.id, messageKey, operationId: response.operationId, reply, sent: false, status: 'draft', reason, draftPlaced: placed, latencyMs: response.latencyMs });
          return;
        }
        const guard = async () => {
          const control = await readAutoReplyControl('status', meta.id).catch(() => null);
          const active = currentConversationMeta();
          return currentAutoReplyMode === AutoReplyPolicy.MODES.AUTO_ROUTINE
            && meta.stable && active.stable && active.id === meta.id
            && Date.now() - conversationChangedAt >= 1000
            && latestMessageKeyByConversation.get(meta.id) === messageKey
            && control?.ok && !control.paused && control.revision === response.revision;
        };
        const sendResult = await sendText(reply, { automated: true, guard });
        await reportReplyResult({
          conversationId: meta.id, messageKey, operationId: response.operationId, reply,
          sent: Boolean(sendResult && sendResult.ok), status: sendResult?.ok ? 'replied' : (sendResult?.blocked ? 'pending' : (sendResult?.guarded ? 'draft' : 'failed')),
          reason: sendResult?.err || '', latencyMs: response.latencyMs,
        });
      } else if (response.action === AutoReplyPolicy.ACTIONS.DRAFT && reply) {
        const currentMeta = currentConversationMeta();
        let placed = false;
        let reason = response.reason || '已生成待确认草稿';
        if (currentAutoReplyMode !== AutoReplyPolicy.MODES.OFF && currentMeta.id === meta.id) {
          reason += '；已保留在岗位情况区，请检查后放入输入框';
        } else if (currentAutoReplyMode === AutoReplyPolicy.MODES.OFF) {
          reason = 'AI 沟通助手已关闭，草稿未写入';
        } else {
          reason = '会话已切换，草稿未写入输入框';
        }
        await reportReplyResult({ conversationId: meta.id, messageKey, operationId: response.operationId, reply, sent: false, status: 'draft', reason, draftPlaced: placed, latencyMs: response.latencyMs });
      }
    } catch (error) {
      await reportReplyResult({ conversationId: meta.id, messageKey, positionName: currentPositionName(), hrMessage: text, conversationUrl: location.href, sent: false, status: 'failed', reason: error?.message || 'AI 回复失败' });
    } finally {
      generatingConversations.delete(meta.id);
      if (chatAssistantPanel) await chatAssistantPanel.update().catch(() => {});
      if (currentAutoReplyMode !== AutoReplyPolicy.MODES.OFF) await refreshAutoReplyControl().catch(() => {});
    }
  }

  const inFlightResumeKeys = new Set();
  const processedResumeReplyNodes = new WeakSet();
  let resumeOnReplyObserver = null;
  let resumeOnReplyList = null;

  async function maybeAutoSendResumeOnReply(replyText) {
    const text = String(replyText || '').replace(/\s+/g, ' ').trim();
    if (!isRealHrReplyText(text) || isRejectionReplyText(text)) return;
    const status = inspectConversationReplyStatus();
    if (!status.conversationKey || inFlightResumeKeys.has(status.conversationKey)) return;
    if (status.hasOwnResumeCard || status.resumeBtnDisabled || status.hasRejectionReply) return;
    inFlightResumeKeys.add(status.conversationKey);
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'SHOULD_AUTO_SEND_RESUME_ON_REPLY',
        conversationKey: status.conversationKey,
        replyText: text,
        hasOwnResumeCard: status.hasOwnResumeCard,
      });
      if (!resp?.allow) return;
      const latest = inspectConversationReplyStatus();
      if (latest.conversationKey !== status.conversationKey || latest.hasOwnResumeCard || latest.resumeBtnDisabled || latest.hasRejectionReply) return;
      const result = await sendResume(resp.defaultResumeName || '');
      if (result.ok) {
        await chrome.runtime.sendMessage({
          type: 'MARK_CHAT_RESUME_SENT',
          conversationKey: status.conversationKey,
          jobId: latest.jobId,
          companyName: latest.companyName,
          jobName: latest.jobName,
          hrName: latest.hrName,
          resumeName: resp.defaultResumeName || '',
        }).catch(() => {});
      }
    } catch (_) {
      /* Never disrupt chat browsing when background is reloading. */
    } finally {
      inFlightResumeKeys.delete(status.conversationKey);
    }
  }

  function setupResumeOnReplyObserver() {
    const chatList = document.querySelector('.chat-message .im-list') ||
      document.querySelector('[class*="chat-list"]') ||
      document.querySelector('[class*="message-list"]');
    if (!chatList || (resumeOnReplyList === chatList && resumeOnReplyObserver)) return;
    if (resumeOnReplyObserver) resumeOnReplyObserver.disconnect();
    resumeOnReplyList = chatList;
    chatList.querySelectorAll(RECEIVED_MESSAGE_SEL).forEach(node => processedResumeReplyNodes.add(node));
    resumeOnReplyObserver = new MutationObserver(mutations => {
      for (const m of mutations) {
        const candidates = [];
        if (m.type === 'characterData') {
          const msg = m.target.parentElement?.closest(RECEIVED_MESSAGE_SEL);
          if (msg) candidates.push(msg);
        } else {
          for (const added of m.addedNodes) {
            if (added.nodeType !== Node.ELEMENT_NODE) continue;
            if (added.matches?.(RECEIVED_MESSAGE_SEL)) candidates.push(added);
            if (added.querySelectorAll) candidates.push(...added.querySelectorAll(RECEIVED_MESSAGE_SEL));
          }
        }
        for (const node of candidates) {
          if (processedResumeReplyNodes.has(node)) continue;
          const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          processedResumeReplyNodes.add(node);
          maybeAutoSendResumeOnReply(text).catch(() => {});
        }
      }
    });
    resumeOnReplyObserver.observe(chatList, { childList: true, subtree: true, characterData: true });
  }

  async function setupAutoReply() {
    setupResumeOnReplyObserver();
    const cfg = await chrome.storage.local.get(['autoReplyMode', 'autoReply']);
    currentAutoReplyMode = AutoReplyPolicy.normalizeMode(cfg.autoReplyMode, cfg.autoReply);
    if (currentAutoReplyMode === AutoReplyPolicy.MODES.OFF) {
      disconnectAutoReply();
      return;
    }

    const chatList = document.querySelector('.chat-message .im-list') ||
      document.querySelector('[class*="chat-list"]') ||
      document.querySelector('[class*="message-list"]');
    if (!chatList) return;
    if (activeChatList === chatList && autoReplyObserver) {
      await refreshAutoReplyControl();
      return;
    }

    if (autoReplyObserver) autoReplyObserver.disconnect();
    activeChatList = chatList;
    setupManualTakeoverObserver(chatList);
    // 现有节点是历史记录；只消费本次监听后到达的消息。
    chatList.querySelectorAll(RECEIVED_MESSAGE_SEL).forEach(node => processedIncomingNodes.add(node));
    await refreshAutoReplyControl();
    if (!conversationSwitchListenerInstalled) {
      conversationSwitchListenerInstalled = true;
      document.addEventListener('click', event => {
        if (event.target && event.target.closest && event.target.closest(SELECTORS.chat.userList)) {
          conversationChangedAt = Date.now();
          setTimeout(() => refreshAutoReplyControl().catch(() => {}), 300);
        }
      }, true);
    }

    autoReplyObserver = new MutationObserver(mutations => {
      for (const m of mutations) {
        if (m.type === 'characterData') {
          const message = m.target.parentElement?.closest(RECEIVED_MESSAGE_SEL);
          if (message) queueIncomingMessage(message);
          continue;
        }
        for (const added of m.addedNodes) {
          if (added.nodeType !== Node.ELEMENT_NODE) {
            const message = added.parentElement?.closest(RECEIVED_MESSAGE_SEL);
            if (message) queueIncomingMessage(message);
            continue;
          }
          const candidates = [];
          if (added.matches && added.matches(RECEIVED_MESSAGE_SEL)) candidates.push(added);
          if (added.querySelectorAll) candidates.push(...added.querySelectorAll(RECEIVED_MESSAGE_SEL));
          const closest = added.closest && added.closest(RECEIVED_MESSAGE_SEL);
          if (closest) candidates.push(closest);
          for (const node of candidates) {
            queueIncomingMessage(node);
          }
        }
      }
    });

    autoReplyObserver.observe(chatList, { childList: true, subtree: true, characterData: true });
  }

  function scheduleAutoReplySetup(delay) {
    if (setupAutoReplyTimer) clearTimeout(setupAutoReplyTimer);
    setupAutoReplyTimer = setTimeout(() => setupAutoReply().catch(() => {}), delay || 250);
  }

  let chatAssistantPanel = null;
  function companyProfileContext() {
    const meta = currentConversationMeta();
    // 仅采用页面实际 href 且岗位ID一致，不按品牌名构造链接，不读取消息正文。
    const link = [...document.querySelectorAll('a[href]')].find(node => {
      if (node.closest('.chat-message, .im-list')) return false;
      try { return new URL(node.href).pathname === '/job_detail/' + meta.jobId + '.html'; } catch { return false; }
    });
    return { conversationId: meta.id, jobId: meta.stable ? meta.jobId : '', companyName: currentJobContext(meta).companyName, jobUrl: link?.href || '' };
  }
  function assistantContext() {
    const meta = currentConversationMeta();
    const list = document.querySelector('.chat-message .im-list');
    const nodes = list ? [...list.querySelectorAll(RECEIVED_MESSAGE_SEL)] : [];
    const last = nodes[nodes.length - 1];
    const hrMessage = (last?.textContent || '').replace(/\s+/g, ' ').trim();
    const domId = last ? incomingMessageId(last) : '';
    const messageKey = domId ? RealtimeMessagePolicy.messageKey({ ...meta, messageId: domId, text: hrMessage }) : AutoReplyPolicy.messageKey(meta.id, hrMessage);
    return { conversationId: meta.id, conversationStable: meta.stable, hrName: meta.hrName || '', ...currentJobContext(meta), positionName: currentPositionName(meta), hrMessage, messageKey };
  }
  function positionAssistantPanel(host, list) {
    const anchor = list.parentElement;
    const rect = anchor.getBoundingClientRect();
    const available = window.innerWidth - rect.right;
    const top = Math.max(16, rect.top);
    const side = rect.width > 0 && available >= 344 && window.innerHeight - top >= 240;
    host.hidden = rect.width <= 0 || rect.height <= 0;
    if (side) {
      if (host.parentElement !== document.body) document.body.appendChild(host);
      host.dataset.layout = 'side';
      host.style.cssText = `position:fixed;left:${rect.right + 12}px;top:${top}px;width:${Math.min(360, available - 24)}px;max-height:${window.innerHeight - top - 16}px;overflow:auto;z-index:100;`;
    } else {
      if (host.parentElement !== anchor) anchor.insertBefore(host, list);
      host.dataset.layout = 'inline';
      host.style.cssText = '';
    }
    chatAssistantPanel?.setDocked(side);
  }
  function refreshAssistantPanel() {
    const list = document.querySelector('.chat-message .im-list');
    if (!list) {
      const existing = document.getElementById('boss-chat-assistant');
      if (existing) existing.hidden = true;
      return;
    }
    let host = document.getElementById('boss-chat-assistant');
    if (!host) {
      host = document.createElement('section'); host.id = 'boss-chat-assistant'; host.setAttribute('aria-label', '岗位情况与回复辅助');
      list.parentElement.insertBefore(host, list);
      chatAssistantPanel = ChatAssistantPanel.mount(host, {
        mode: () => currentAutoReplyMode,
        context: assistantContext,
        companyContext: companyProfileContext,
        request: message => chrome.runtime.sendMessage(message),
        control: readAutoReplyControl,
        place: async (reply, id, revision) => {
          if (currentConversationId() !== id) throw new Error('会话已切换，未写入草稿');
          const guard = async () => {
            if (revision === undefined) return currentConversationId() === id;
            const control = await readAutoReplyControl('status', id);
            return control?.ok && control.revision === revision && currentConversationId() === id;
          };
          const result = await placeDraft(reply, id, guard); if (!result.ok) throw new Error(result.err);
        },
      });
    }
    positionAssistantPanel(host, list);
    chatAssistantPanel.refresh().catch(() => {});
  }
  // Read-only observation remains available even when automatic replies are disabled.
  setInterval(refreshAssistantPanel, 700);
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.autoReplyConversationStates && chatAssistantPanel) chatAssistantPanel.update().catch(() => {});
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (['autoReplyMode', 'autoReply', 'resumeText', 'aiRole', 'aiModel', 'aiApiUrl', 'conversationStrategy'].some(key => changes[key])) {
      latestMessageKeyByConversation.clear();
      for (const batch of pendingIncomingBatches.values()) clearTimeout(batch.timer);
      pendingIncomingBatches.clear();
    }
    if (changes.autoReplyMode || changes.autoReply) scheduleAutoReplySetup(0);
  });
  autoReplyContainerObserver = new MutationObserver(() => {
    const nextChatList = document.querySelector('.chat-message .im-list') || document.querySelector('[class*="chat-list"]') || document.querySelector('[class*="message-list"]');
    if (nextChatList && nextChatList !== activeChatList) scheduleAutoReplySetup(200);
  });
  autoReplyContainerObserver.observe(document.documentElement, { childList: true, subtree: true });

  // 初始化自动回复（延迟等待页面加载）
  setTimeout(() => { setupAutoReply(); setupFeedbackObserver(); }, 5000);

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'CANCEL_CONTACT_WAIT') {
      deliveryTargetCancelVersion++;
      sendResponse({ success: true });
      return;
    }
    if (msg.type === 'CHAT_ASSISTANT' && msg.action === 'context') {
      sendResponse(assistantContext());
      return;
    }
    if (msg.type === 'VERIFY_DELIVERY_TARGET') {
      selectAndVerifyTarget(msg.expectedTarget).then(result => {
        const identity = conversationIdentitySnapshot();
        sendResponse({ ...result, identity });
      }).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (msg.type === 'PREPARE_GREETING_EVIDENCE') {
      prepareGreetingEvidence(msg).then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (msg.type === 'VERIFY_GREETING_PRESENT') {
      verifyGreetingPresent(msg).then(result => sendResponse(result)).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SEND_GREETING_STEP') {
      sendGreetingStep(msg).then(result => sendResponse(result)).catch(error => sendResponse({ success: false, attempted: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SCAN_CHAT_LIST_ITEMS') {
      scanChatListItems(msg.maxItems || 200).then(items => sendResponse({ success: true, items })).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SELECT_AND_INSPECT_CHAT_ITEM') {
      selectAndInspectChatItem(Number(msg.index)).then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SEND_CHAT_FOLLOW_UP_GREETING') {
      (async () => {
        const current = inspectConversationReplyStatus();
        if (msg.expectedConversationKey && current.conversationKey !== msg.expectedConversationKey) {
          return { success: false, attempted: false, error: '当前会话已切换，未发送补发招呼语' };
        }
        if (current.hasHrReply) {
          return { success: true, skipped: true, skippedReason: 'already_replied', attempted: false, evidence: { verified: true, skipped: true, method: 'hr-already-replied' } };
        }
        const result = await sendText(msg.greeting, { automated: true });
        return { success: result.ok, attempted: result.attempted === true, error: result.err || '', evidence: result.evidence || {} };
      })().then(sendResponse).catch(error => sendResponse({ success: false, attempted: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SEND_CHAT_FOLLOW_UP_RESUME') {
      (async () => {
        const current = inspectConversationReplyStatus();
        if (msg.expectedConversationKey && current.conversationKey !== msg.expectedConversationKey) {
          return { success: false, attempted: false, error: '当前会话已切换，未发送附件简历' };
        }
        if (current.hasOwnResumeCard) {
          return { success: true, skipped: true, skippedReason: 'already_sent', attempted: false };
        }
        if (current.hasRejectionReply) {
          return { success: true, skipped: true, skippedReason: 'rejection_reply', attempted: false };
        }
        if (current.resumeBtnDisabled) {
          return { success: true, skipped: true, skippedReason: 'awaiting_hr_reply', attempted: false };
        }
        const result = await sendResume(msg.defaultResumeName || '');
        return { success: result.ok, skipped: result.skipped === true, skippedReason: result.skippedReason || '', attempted: result.attempted === true, error: result.err || '', evidence: result.evidence || {} };
      })().then(sendResponse).catch(error => sendResponse({ success: false, attempted: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SEND_RESUME_STEP') {
      sendResumeStep(msg).then(result => sendResponse(result)).catch(error => sendResponse({ success: false, attempted: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SEND_IMAGES_STEP') {
      sendImagesStep(msg).then(result => sendResponse(result)).catch(error => sendResponse({ success: false, attempted: false, error: error.message }));
      return true;
    }
    if (msg.type === 'SEND_ALL') {
      sendAll(msg).then(r => sendResponse(r)).catch(e => sendResponse({ success: false, error: e.message }));
      return true;
    }
    if (msg.type === 'SEND_PDF_ATTACHMENT') {
      sendPdfAttachment(msg).then(r => sendResponse(r)).catch(error => sendResponse({ success: false, error: error.message, evidence: { verified: false } }));
      return true;
    }
    if (msg.type === 'SCAN_VISIBLE_FEEDBACK') {
      const messages = [...document.querySelectorAll('.item-friend')].map(node => ({ text: node.textContent || '' }));
      const events = FeedbackEvents.buildVisibleFeedbackEvents(messages, location.pathname + location.search, feedbackContext());
      sendResponse({ success: true, events });
    }
    if (msg.type === 'REALTIME_INCOMING_MESSAGE') {
      const normalized = RealtimeMessagePolicy.normalizeEnvelope(msg.envelope);
      const meta = currentConversationMeta();
      if (normalized.ok && RealtimeMessagePolicy.matchesConversation(normalized.envelope, meta)) {
        maybeAutoSendResumeOnReply(normalized.envelope.text).catch(() => {});
      }
      if (!normalized.ok || currentAutoReplyMode === AutoReplyPolicy.MODES.OFF || !RealtimeMessagePolicy.matchesConversation(normalized.envelope, meta)) {
        sendResponse({ success: true, handled: false });
        return;
      }
      const queued = queueIncomingPayload(normalized.envelope.text, meta, RealtimeMessagePolicy.messageKey(normalized.envelope));
      sendResponse({ success: true, handled: queued });
    }
  });
})();
