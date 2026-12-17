(function (root) {
  const MAX_LENGTH = 100;

  function clean(text) {
    let value = String(text || '').trim();
    // 只截取有明确分隔标记的正文；不猜测多版本或说明与正文混写的内容。
    const markers = [...value.matchAll(/(?:以下内容可直接(?:原样)?发送|以下是(?:为你准备的)?(?:招呼语|打招呼消息)|招呼语正文)[：:]\s*/g)];
    if (markers.length === 1) value = value.slice(markers[0].index + markers[0][0].length);
    value = value.replace(/^```(?:text)?\s*\n([\s\S]*?)\n```$/i, '$1').trim();
    return value.replace(/^['"“”「」『』]+|['"“”「」『』]+$/g, '').replace(/^(招呼语|打招呼|消息)[：:]\s*/i, '').trim();
  }

  function hasAssistantCommentary(text) {
    return /(?:^|\n)\s*(?:这个打招呼|这段招呼语|我(?:帮你|为你|已经|已).{0,20}(?:准备|生成|写好)|以下.{0,30}(?:发送|招呼语)|下面.{0,20}(?:招呼语|消息)|(?:说明|解析|版本[一二三123]|修改建议|字数)[：:]|如果你.{0,20}(?:需要|希望)|你可以直接)/.test(String(text || ''));
  }


  const PHONE_EXCHANGE_CLAUSE_SPLIT_RE = /[，,。；;！!？?\n]|但是|不过|但/;
  const PHONE_EXCHANGE_REFUSAL_RE = /(?:拒绝|谢绝|不便|暂时?不|暂不|先不|不想|无法|无需|不需要|没必要|(?<![方能可])不方便|(?<!能)不能|(?<!要)不要).{0,8}(?:交换|互换|换|发|留|提供|给)/;
  const PHONE_EXCHANGE_QUESTION_RE = /(?:方不方便|能不能|要不要|[吗呢]$)/;
  const PHONE_WORD_RE_SRC = '(?:手机号|手机号码|电话号码|电话(?!面试|会议|系统|客服|销售|营销|机器人|回访|邀约|沟通经验|沟通能力|礼仪|话术|技巧|岗位|工作|业务|服务|支持|咨询|记录|录音)|手机(?!端|app|应用|客户端|游戏|测试|设备|卡|壳|系统|行业|厂商|品牌|屏幕|软件|研发|产品|开发|项目|页面|版))';
  const PHONE_EXCHANGE_PATTERNS = Object.freeze([
    new RegExp(`(?<!更)(?:交换|互换|换(?:一?下|个)?)(?:您的|你的|咱俩|咱们|一?下|个)?\\s*(?:${PHONE_WORD_RE_SRC}|联系方式)`, 'i'),
    new RegExp(`(?:发起|申请|请求|同意|点击|点一下).{0,6}(?:交换|互换|换)(?:一?下|个)?\\s*(?:${PHONE_WORD_RE_SRC}|联系方式)`, 'i'),
    new RegExp(`(?:发|留|给|提供|告知|告诉|报|分享|加)(?:我|下|一下|个|一份|您的|你的|你|您){0,4}${PHONE_WORD_RE_SRC}`, 'i'),
    /(?:手机号|手机号码|电话号码).{0,8}(?:发(?:我|一下|过来|给我)|留(?:我|一下|个)|给(?:我|一下)|提供|告知|告诉|是多少|多少|方便|吗|呢|交换|互换)/i,
    new RegExp(`${PHONE_WORD_RE_SRC}.{0,6}(?:发(?:我|一下|过来|给我)|留(?:我|一下|个)|给(?:我|一下)|提供|告知|告诉|是多少|交换|互换)`, 'i'),
    /(?:exchange|swap|share)\s+(?:our\s+|your\s+|my\s+)?(?:phone|mobile)(?:\s+number)?s?/i,
  ]);

  function hasPhoneExchangeRequest(text) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 2500);
    if (!normalized) return false;
    const clauses = normalized.split(PHONE_EXCHANGE_CLAUSE_SPLIT_RE).map(part => part.trim()).filter(Boolean);
    return clauses.some(clause => {
      if (!PHONE_EXCHANGE_PATTERNS.some(pattern => pattern.test(clause))) return false;
      if (PHONE_EXCHANGE_REFUSAL_RE.test(clause) && !PHONE_EXCHANGE_QUESTION_RE.test(clause)) return false;
      return true;
    });
  }

  function validate(text) {
    const greeting = clean(text);
    if (!greeting) return { ok: false, code: 'empty', message: 'AI 未返回可用招呼语', length: 0 };
    if (hasAssistantCommentary(greeting)) return { ok: false, code: 'assistant_commentary', message: '只输出给HR的消息正文，不要助手说明、多个版本或修改建议', length: greeting.length };
    if (hasPhoneExchangeRequest(greeting)) return { ok: false, code: 'phone_exchange_forbidden', message: '禁止发送交换手机号、换电话或索要电话号码的要求', length: greeting.length };
    if (greeting.length > MAX_LENGTH) return { ok: false, code: 'too_long', message: `招呼语需控制在 ${MAX_LENGTH} 字以内（当前 ${greeting.length} 字），请保留最核心的相关经历，说人话，删去套话与重复内容`, length: greeting.length };
    return { ok: true, code: 'ok', message: '正文可发送', length: greeting.length };
  }

  function hash(text) {
    let value = 2166136261;
    for (const char of String(text || '')) { value ^= char.charCodeAt(0); value = Math.imul(value, 16777619); }
    return (value >>> 0).toString(36);
  }


  function cacheKey(job, context) {
    return ['greet3', hash(job?.id || `${job?.name || ''}|${job?.company || ''}`), hash(context?.jobText), hash(context?.resumeText), hash(context?.model), hash(context?.strategy), hash(context?.prompt)].join('_');
  }


  root.GreetingPolicy = { MAX_LENGTH, clean, hasAssistantCommentary, hasPhoneExchangeRequest, validate, cacheKey };
  if (typeof module !== 'undefined') module.exports = root.GreetingPolicy;
}(globalThis));
