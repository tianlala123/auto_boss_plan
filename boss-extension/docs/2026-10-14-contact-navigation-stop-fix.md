# 建立联系后的聊天接续与停止延迟修复

日期：2026-10-14。用户经 PM 授权实施；范围为聊天页面接续和停止等待，不改招呼语、筛选、附件或图片发送顺序，不执行真实发送。

## 证据与原因

用户日志记录 09:25:25 进入建立联系、09:25:33 停止、09:25:41 退出。两张截图联系人和公司不同，不能据此认定点错目标。

代码中 `goChat` 点击“继续沟通”后直接返回 `navigated:true`，没有导航证据；其 DOM 等待、后台最长 10 秒导航等待，以及目标选择最长 10 秒循环均未响应停止。未进入独立聊天页时原先把 contact 改为 failed 并跳过，即使点击可能已建立联系，也会失去该步骤的恢复保护。

## 已实现

- 搜索页只有实际 URL 已进入聊天页才报告导航成功。继续沟通只补点一次，点击动作本身不证明导航或发送成功。
- 后台等待期间读取页面实际可见的 `a[href]` / `iframe[src]`。仅采用同源 BOSS 聊天页地址，不构造路由、不读取岗位标题充当聊天目标。通用“消息”链接仅作为进入独立聊天页的入口，不能证明目标已建立。
- 进入独立聊天页后沿用原 `VERIFY_DELIVERY_TARGET` 与发送链。首次联系由该原目标核验成功后才确认 contact，然后依次执行招呼语、附件简历、图片。没有增加一遍额外目标选择循环。
- 暂停/停止通知正在等待的搜索或聊天内容脚本；按钮等待按 100ms、导航按 250ms、目标列表空等按 300ms 检查。目标候选点击后的 800ms 等待分为可取消的 100ms 等待；停止后不继续点击其他联系人。
- 明确点击前取消，通过 `goChat → routeContact → unifiedResult → ESTABLISH_CONTACT` 保留 `contactAttempted:false`，恢复 contact 为 pending。已点击、断线或未知结果不能冒充未点击，保留 started/uncertain；恢复继续核对已有聊天，不再建立联系。
- 找不到可核验聊天入口或目标不匹配，保留联系检查点和未发送状态；不会将此计作投递成功。停止后的等待退出不会再强制改成暂停或继续发送。

生产修改：`background.js`、`content-search.js`、`content-chat.js`、`delivery-transport.js`。无新增权限、依赖或持久化字段；取消标识仅存在于当前运行内存和消息回执。

## 验证与限制

- 四个生产 JS 通过语法检查，差异检查通过；全量 **507/507**。
- 新增 9 项离线回归，覆盖真实 href/src 限制、取消导航和目标选择、点击前/后状态、完整返回链、目标冲突不发送、原发送顺序。既有测试同步修正此前把“点击继续沟通”当作导航成功的断言，并补齐原联系检查点数据。
- 证据：`output/t1/contact-navigation-tests-20261014.txt`。全部为离线固定数据，不代表实际页面速度、真实导航或实际发送已通过。
- 定向检查扩展 `docs/` 与 `output/`，未找到可用的该弹窗 DOM/iframe 样本。遵守既有浏览器访问限制，没有重新排障或绕过。**用户截图中的具体弹窗适配仍待现场证据，不能以安全暂停替代适配验收。**

## 最小现场核对（不发送）

1. 在已经打开的 BOSS 弹窗中，用 Edge 开发者工具 Elements 选择弹窗最外层节点；只提供其标签/class/role 和内部 iframe 的 src、聊天链接 href 的结构。URL 去掉 query、hash、账号标识与令牌；不复制聊天正文、姓名、公司、cookie 或完整页面 HTML。
2. 可在该页面 Console 对已选中节点执行以下只读结构摘要，然后交给 PM。这是一次现场采样，不增加插件诊断功能。

```js
(() => {
  const root = $0;
  if (!root || root.nodeType !== 1) return '请先在 Elements 选中弹窗外层元素';
  const safeUrl = value => {
    try {
      const u = new URL(value, location.href);
      return u.origin + u.pathname.replace(/\/[A-Za-z0-9_-]{16,}(?=\/|\.|$)/g, '/[id]');
    } catch { return ''; }
  };
  return [root, ...root.querySelectorAll('*')].slice(0, 160).map(n => ({
    tag: n.tagName, class: typeof n.className === 'string' ? n.className.slice(0, 160) : '',
    role: n.getAttribute('role') || '',
    src: n.tagName === 'IFRAME' ? safeUrl(n.getAttribute('src')) : undefined,
    href: n.tagName === 'A' && /\/web\/geek\/chat/.test(n.getAttribute('href') || '') ? safeUrl(n.getAttribute('href')) : undefined
  }));
})()
```

3. 核对现有任务在等待导航/核对会话时点击停止后的退出表现，以及未再出现发送动作。不要为了验收重新建立联系或向测试方发送内容；真实投递需要单独授权。
