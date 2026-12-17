(function (root) {
  function mount(host, adapter) {
    const shadow = host.attachShadow({ mode: 'open' });
    const settingsMode = adapter.settings === true;
    shadow.innerHTML = `<style>
      :host{display:block;flex:none;min-width:0;font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#202124}
      *{box-sizing:border-box}[hidden]{display:none!important}
      .shell{background:#fff;border-bottom:1px solid #dadce0}.toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px}.toolbar strong{flex:1;min-width:130px;font-weight:500}
      .body{padding:0 12px 12px}p{margin:6px 0;overflow-wrap:anywhere}button,select,textarea{font:inherit}
      button{border:1px solid #bdc1c6;background:#fff;color:#174ea6;border-radius:5px;padding:5px 9px;cursor:pointer;min-height:32px}button:disabled{color:#5f6368;cursor:default;background:#f1f3f4}
      button:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid #1a73e8;outline-offset:2px}
      textarea,select{width:100%;border:1px solid #9aa0a6;border-radius:4px;padding:7px;color:#202124;background:#fff}textarea{resize:vertical;min-height:65px}.row{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.row>*{max-width:100%}
      .muted{color:#5f6368;font-size:12px}.notice{color:#8a4200}label{display:block;margin:6px 0}input{vertical-align:middle}
      summary{cursor:pointer;padding:8px 0;color:#3c4043}.draft{white-space:pre-wrap;max-height:180px;overflow:auto}.status{padding:0 12px}.settings .body{padding:4px 0}.settings{border:0}
      .identity{display:none;padding-bottom:10px;border-bottom:1px solid #e8eaed;margin-bottom:12px}.identity p{margin:3px 0}
      .company-profile{border-top:1px solid #dadce0;background:#fff;padding:12px;overflow-wrap:anywhere}.company-profile p{white-space:pre-wrap}.company-profile a{color:#174ea6}.company-profile button{max-width:100%}
      :host([data-layout="side"]) .shell{border:1px solid #dadce0;border-radius:10px;overflow:hidden}
      :host([data-layout="side"]) .toolbar strong{flex-basis:100%}
      :host([data-layout="side"]) .identity{display:block}
      :host([data-layout="side"]) .draft{max-height:none;min-height:90px}
      :host([data-layout="side"]) #place{background:#1967d2;border-color:#1967d2;color:#fff}
      :host([data-layout="side"]) #place:disabled{background:#f1f3f4;border-color:#bdc1c6;color:#5f6368}
      @media(max-width:520px){.toolbar{padding:8px;gap:6px}.body{padding:0 8px 10px}}
    </style><section class="shell ${settingsMode ? 'settings' : ''}">
      <div class="toolbar" ${settingsMode ? 'hidden' : ''}><strong id="summary">AI 沟通 · 正在读取</strong><button id="generate" type="button">生成回复</button><button id="control" type="button">暂停</button><button id="toggle" type="button" aria-expanded="false" aria-controls="body">展开</button></div>
      <p id="status" class="notice status" role="status" aria-live="polite" hidden></p>
      <div class="body" id="body" ${settingsMode ? '' : 'hidden'}>
        <div class="identity"><p id="contact"></p><p id="position" class="muted"></p></div>
        <div ${settingsMode ? 'hidden' : ''}><p id="draft" class="draft"></p><div class="row"><button id="place" type="button" disabled>放入输入框</button></div><p class="muted">生成和填入不会发送。</p></div>
        <div id="material" ${settingsMode ? '' : 'hidden'}>
          <p id="bound"></p>
          <div class="row"><button id="current" type="button">使用已导入简历</button><button id="load" type="button">选择桌面端简历</button></div>
          <div id="chooser" hidden><label>本会话回复素材<select id="resumes"><option value="">请选择一份简历</option></select></label><p id="preview" class="muted"></p><div class="row"><button id="recommend" type="button">AI 推荐版本</button><button id="bind" type="button">用于本会话</button></div></div>
          <p class="muted">用于生成回复，不会发送附件。</p>
        </div>
        <details id="supplement"><summary>补充说明</summary>
          <label for="fact">补充这次沟通需要的真实信息</label><textarea id="fact" maxlength="2000" placeholder="例如：可以短期出差，具体时间需要提前沟通。"></textarea>
          <label ${settingsMode ? '' : 'hidden'}><input type="checkbox" id="remember"> 同时记入桌面端，供以后使用</label>
          <button id="save" type="button">保存说明</button><div id="facts"></div>
        </details>
        <p id="notice" class="notice" role="status" aria-live="polite" hidden></p>
      </div>
    </section><section class="company-profile" ${settingsMode || !adapter.companyContext ? 'hidden' : ''} aria-label="BOSS 公司资料">
      <button id="companyRead" type="button">查看 BOSS 公司资料</button>
      <p id="companyStatus" role="status" aria-live="polite" class="muted">按需读取平台资料并由 AI 整理，不代表外网调查或工商核验。</p>
      <div id="companyFacts"></div><div id="companyAdvice"></div>
    </section>`;
    const $ = id => shadow.getElementById(id);
    let activeId = '', state = null, paused = false, ticket = 0, busyId = '', operation = 0, lastSignature = '', candidates = [];
    const edits = new Map();
    let companyBusy = false, companyTicket = 0, companySignature = '';
    const companyKey = context => JSON.stringify([context?.conversationId, context?.jobId, context?.companyName]);
    function refreshCompany() {
      if (!adapter.companyContext) return;
      const context = adapter.companyContext(), key = companyKey(context);
      if (key === companySignature) return;
      companySignature = key; companyTicket++; companyBusy = false;
      $('companyFacts').replaceChildren(); $('companyAdvice').replaceChildren();
      $('companyRead').disabled = !context.companyName;
      $('companyStatus').textContent = context.companyName ? '按需读取平台资料并由 AI 整理，不代表外网调查或工商核验。' : '请先选中有公司信息的会话。';
    }
    $('companyRead').onclick = async () => {
      if (!adapter.companyContext || companyBusy) return;
      refreshCompany();
      const context = adapter.companyContext(), key = companyKey(context), op = ++companyTicket;
      const current = () => op === companyTicket && companyKey(adapter.companyContext()) === key;
      companyBusy = true; $('companyRead').disabled = true;
      $('companyFacts').replaceChildren(); $('companyAdvice').replaceChildren();
      $('companyStatus').textContent = '正在独立 BOSS 标签页读取公司资料…';
      try {
        const read = await adapter.request({ type: 'BOSS_COMPANY_PROFILE', action: 'read', context });
        if (!current()) return;
        if (!read?.ok) throw new Error(read?.error || '未取得公司资料');
        const profile = read.profile;
        const source = new URL(profile.source);
        if (source.protocol !== 'https:' || !['www.zhipin.com', 'm.zhipin.com', 'zhipin.com'].includes(source.hostname) || source.username || source.password || source.port || !/^\/(gongsi|companys)\/[^/]+\.html$/.test(source.pathname)) throw new Error('公司资料来源无效');
        $('companyFacts').append(el('strong', 'BOSS 平台资料'));
        for (const [field, label] of Object.entries({ description: '公司介绍', industry: '行业', scale: '规模', location: '所在地', legalName: '主体全称（平台列示）' })) {
          $('companyFacts').append(el('p', `${label}：${profile.fields?.[field] || '未取得'}`));
        }
        const link = el('a', '查看 BOSS 公司来源'); link.href = source.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        $('companyFacts').append(link, el('p', `读取时间：${profile.readAt}（非发布日期）`, 'muted'));
        $('companyAdvice').append(el('strong', 'AI 整理与建议（仅依据上述资料）'));
        $('companyStatus').textContent = '平台资料已读取，正在 AI 整理…';
        const organized = await adapter.request({ type: 'BOSS_COMPANY_PROFILE', action: 'summarize', profile });
        if (!current()) return;
        if (!organized?.ok) { $('companyStatus').textContent = '平台资料已保留；AI 整理未完成：' + (organized?.error || '未返回结果'); return; }
        $('companyAdvice').append(el('p', organized.summary));
        $('companyStatus').textContent = '已完成本次资料整理；仅依据 BOSS 平台展示内容。';
      } catch (error) { if (current()) $('companyStatus').textContent = error.message || '公司资料读取未完成'; }
      finally { if (op === companyTicket) { companyBusy = false; $('companyRead').disabled = false; } }
    };
    let docked = false, userCollapsed = false;
    function setDocked(value) {
      if (settingsMode || docked === value) return;
      docked = value; userCollapsed = false;
      expand(docked);
    }
    function expand(open) {
      $('body').hidden = !open && !settingsMode;
      $('toggle').textContent = open ? '收起' : '展开';
      $('toggle').setAttribute('aria-expanded', String(open));
    }
    function note(message) {
      $('notice').textContent = message || ''; $('notice').hidden = !message;
      if (message) expand(true);
    }
    function valid(id) { return id === activeId && adapter.context().conversationId === id; }
    async function request(action, extra = {}) {
      const id = activeId;
      if (!id || !valid(id)) throw new Error('会话已切换，请稍后再试');
      const response = await adapter.request({ type: 'CHAT_ASSISTANT', action, conversationId: id, ...extra });
      if (!response?.ok) throw new Error(response?.error || '聊天辅助暂不可用');
      if (!valid(id)) return null;
      return response;
    }
    function el(tag, value, className) {
      const node = document.createElement(tag); node.textContent = value || ''; if (className) node.className = className; return node;
    }
    function paint(response) {
      if (!response || response.state.id !== activeId || (state && response.state.revision < state.revision)) return;
      state = response.state; paused = response.paused;
      if (busyId !== activeId) shadow.querySelectorAll('.shell button').forEach(button => { button.disabled = false; });
      const mode = adapter.mode ? adapter.mode() : 'draft';
      const modeLabel = mode === 'off' ? '已关闭' : mode === 'auto_routine' ? '自动回复' : '仅生成草稿';
      $('summary').textContent = `AI 沟通 · ${paused ? '本会话已暂停' : modeLabel}`;
      $('status').textContent = state.contextConflict ? '当前岗位信息存在冲突，请刷新聊天页后重试。' : paused ? response.reason || '本会话已暂停，可手动生成草稿。' : '';
      $('status').hidden = !$('status').textContent;
      $('control').textContent = paused ? '恢复' : '暂停';
      $('bound').textContent = state.resume ? `本会话使用：${state.resume.title}` : '默认使用扩展中已导入的简历和补充说明，无需再次确认。';
      if (state.recommendation) $('preview').textContent = `建议：${state.recommendation.title}。${state.recommendation.reason}`;
      $('facts').replaceChildren();
      for (const fact of state.facts) {
        const p = el('p', fact.text); const button = el('button', '本会话不再使用'); button.type = 'button';
        button.addEventListener('click', () => run(async () => { paint(await request('removeFact', { factId: fact.id })); note('本会话已撤回；如曾记入桌面端，需在桌面端单独修正。'); }));
        const label = fact.rememberStatus === 'saved' ? '已记入桌面端' : ['unknown', 'pending', 'requested'].includes(fact.rememberStatus) ? '当前会话已保存；桌面端保存未确认，请到桌面端检查，不会自动重试。' : '仅当前会话';
        p.append(el('small', ` · ${label}`, 'muted'), document.createTextNode(' '), button); $('facts').append(p);
      }
      $('draft').textContent = state.draft?.reply || state.draft?.reason || '有新消息时自动生成，也可以点击“生成回复”处理已有消息。';
      $('place').disabled = !state.draft?.reply;
      $('generate').textContent = state.draft?.reply ? '重新生成' : '生成回复';
      if (!userCollapsed && (docked || state.draft?.reply || state.draft?.reason)) expand(true);
    }
    async function run(fn) {
      if (busyId === activeId) return;
      const id = activeId; busyId = id; const op = ++operation; const buttons = [...shadow.querySelectorAll('.shell button')]; const disabled = buttons.map(b => b.disabled); buttons.forEach(b => { b.disabled = true; });
      note('处理中…');
      try { await fn(); if (valid(id) && $('notice').textContent === '处理中…') note('已完成。'); }
      catch (error) { if (valid(id)) note(error.message || '操作失败，请重试'); }
      finally { if (op === operation) busyId = ''; if (valid(id)) { buttons.forEach((b, i) => { b.disabled = disabled[i]; }); $('place').disabled = !state?.draft?.reply; } }
    }
    $('toggle').onclick = () => { userCollapsed = !$('body').hidden; expand(!userCollapsed); };
    $('control').onclick = () => run(async () => {
      const id = activeId; const result = await adapter.control(paused ? 'resume' : 'pause', id);
      if (!result?.ok) throw new Error(result?.error || '状态更新失败');
      if (valid(id)) paint(await request('status'));
    });
    $('current').onclick = () => run(async () => { paint(await request('bind', { resumeId: 'extension' })); });
    $('load').onclick = () => run(async () => {
      const response = await request('sources'); if (!response) return;
      candidates = response.sources; $('resumes').replaceChildren(el('option', '请选择一份简历')); $('resumes').firstChild.value = '';
      for (const candidate of candidates) { const option = el('option', candidate.title); option.value = candidate.id; $('resumes').append(option); }
      $('chooser').hidden = false; note(candidates.length ? '按岗位方向选择，并检查摘要；不会自动选择第一份。' : '桌面端暂无简历，可以使用已导入素材。');
    });
    $('resumes').onchange = () => { $('preview').textContent = candidates.find(c => c.id === $('resumes').value)?.preview || ''; };
    $('recommend').onclick = () => run(async () => { paint(await request('recommend')); });
    $('bind').onclick = () => run(async () => {
      const chosen = candidates.find(c => c.id === $('resumes').value); if (!chosen) throw new Error('请先选择一份简历');
      paint(await request('bind', { resumeId: chosen.id, version: chosen.version }));
    });
    $('fact').oninput = () => { edits.set(activeId, $('fact').value); };
    $('save').onclick = () => run(async () => {
      const response = await request('supplement', { text: $('fact').value, remember: $('remember').checked }); if (!response) return;
      edits.delete(activeId); $('fact').value = ''; $('remember').checked = false; paint(response);
      note('已补充。可以重新生成草稿；不会自动恢复回复。');
    });
    $('generate').onclick = () => run(async () => { paint(await request('draft')); });
    $('place').onclick = () => run(async () => { if (state?.draft?.reply) { await adapter.place(state.draft.reply, activeId, state.revision); note('已填入，检查后由你发送。'); } });

    async function refresh() {
      refreshCompany();
      const context = adapter.context();
      $('contact').textContent = [context.hrName, context.companyName].filter(Boolean).join(' · ');
      $('position').textContent = context.positionName || '尚未识别岗位';
      if (activeId !== context.conversationId) {
        if (activeId) edits.set(activeId, $('fact').value);
        activeId = context.conversationId; state = null; candidates = []; lastSignature = ''; ticket++;
        userCollapsed = false;
        $('summary').textContent = 'AI 沟通 · 正在切换'; $('facts').replaceChildren(); $('draft').textContent = ''; expand(docked); $('supplement').open = false;
        $('bound').textContent = ''; $('chooser').hidden = true; $('preview').textContent = ''; $('fact').value = edits.get(activeId) || ''; $('remember').checked = false; note('');
        paused = false; $('status').textContent = '正在读取当前会话…'; $('status').hidden = false;
        shadow.querySelectorAll('.shell button').forEach(button => { button.disabled = true; });
        $('place').disabled = true;
      }
      if (!context.conversationStable) { $('summary').textContent = 'AI 沟通 · 未识别会话'; $('status').textContent = '请在 BOSS 中选中聊天；若已选中，请刷新聊天页。'; $('status').hidden = false; return; }
      const signature = JSON.stringify([context, adapter.mode?.()]);
      if (signature === lastSignature) return;
      lastSignature = signature; const requestTicket = ++ticket; const id = activeId;
      try {
        const response = await adapter.request({ type: 'CHAT_ASSISTANT', action: 'context', ...context });
        if (requestTicket !== ticket || !valid(id)) return;
        if (!response?.ok) throw new Error(response?.error || '读取失败');
        paint(response);
      } catch (error) { if (requestTicket === ticket && valid(id)) { note(error.message); lastSignature = ''; } }
    }
    function update() { lastSignature = ''; return refresh(); }
    refresh();
    return { refresh, update, setDocked };
  }
  root.ChatAssistantPanel = { mount };
  if (typeof module !== 'undefined') module.exports = { mount };
}(globalThis));
