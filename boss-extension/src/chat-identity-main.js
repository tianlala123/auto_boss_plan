// Vue belongs to the page world. Return only a conversation list item's row-level identity.
(function () {
  if (globalThis.__bossExtChatIdentityMain) return;
  globalThis.__bossExtChatIdentityMain = true;
  document.addEventListener('boss-ext-read-chat-identity', event => {
    const target = event.target;
    if (!target || typeof target.setAttribute !== 'function') return;
    if (typeof target.closest === 'function' && !target.closest('.user-list-content, .user-item, [class*="user-list"]')) return;
    let node = (typeof target.closest === 'function' ? target.closest('.friend-content') : null) || target;
    for (let level = 0; node && level < 3; level++, node = node.parentElement) {
      const vm = node.__vue__;
      const source = vm?.source || vm?.$props?.source || vm?._props?.source;
      const scalar = value => (typeof value === 'string' || typeof value === 'number')
        ? String(value).trim().slice(0, 240) : '';
      const recruiterId = scalar(source?.uid);
      const encryptBossId = scalar(source?.encryptBossId);
      const jobId = scalar(source?.encryptJobId);
      if (recruiterId && jobId) {
        target.setAttribute('data-boss-ext-chat-identity', JSON.stringify({
          recruiterId, encryptBossId, jobId,
          companyName: scalar(source.brandName),
          positionName: scalar(source.jobName),
          hrName: scalar(source.name),
        }));
        return;
      }
    }
  }, true);
})();
