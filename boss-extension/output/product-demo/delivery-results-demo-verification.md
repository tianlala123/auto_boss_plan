# 投递信息六类结果 Demo

## 2026-10-12 正式面板集成

用户经 PM 确认 Demo 验收通过，授权接入主工作区。实施基线 `d40a35c`，分支 `master`；生产仅修改 `src/sidepanel.html`、`src/sidepanel.css`、`src/sidepanel.js`。

- 正式页复用原 `DeliveryUiState.summarizeRunResults`，默认成功，六类数量与对应单列表来自同一数据；每页5条，空类仍可点，刷新数据保留选择并将页码收敛到有效范围。分类按钮不随刷新重建，避免轮询丢失其键盘焦点。
- 原 `filterSamples.detail` 按 `RunFunnel.jobKey` 合并到原因展示。PHASE/DONE/GET_STATE 的空样本不会抹去同一岗位已收到的明细；outcomes清空/岗位移出时移除对应缓存。不新增持久化；重新加载面板后只能显示后台实际返回的信息，不虚构已丢失的样本明细。
- 取消外层折叠、旧排除子列表与专用样式。历史跳过原因直接显示原记录，不重写为已核实条件冲突。长原因保留原文字，不因原摘要240字限制丢失完整说明。
- 每条仅在有已发送正文或有效发送步骤时显示一个详情，刷新与切换保留展开状态；未请求步骤不展示。重试按钮及其 uncertain/running 禁用条件不变，顶部待确认恢复操作与消息调用不变。
- 未改后台、归类规则、接口、存储结构、写作策略、发送流程；未带入任何Demo示例数据。顶部暂停/停止疑点仍为只读记录。

验证：`node --check src/sidepanel.js` 通过；`node --test tests/*.test.js` 全量 **461/461通过**，完整输出 `result-integration-tests.txt`。新增 `tests/result-categories.test.js` 直接执行生产渲染函数的5项回归；原外层折叠/独立排除列表专用断言移除或更新，由新行为测试覆盖，猎头排除明细另有执行断言。语法与离线测试不等于页面验收。

页面：沿用本次会话已确认的 IAB file URL 协议拒绝，未重复访问、未改协议或换浏览器绕过。**正式集成后的宽窄页面与鼠标/键盘实际验收仍未完成**。用户通过的是独立 Demo，不将其冒充正式页验收。PM的 `docs/product-decisions.md` 已有修改保留，未混入本次提交；本记录作为本次实施状态交付。

以下保留独立 Demo 当时的交付记录。

2026-10-12；仅独立结果区原型。等待 PM 审查及实际页面验收。

入口：`REPO_ROOT\origin-verson\boss-extension\output\product-demo\delivery-results-demo.html`

## 本次范围

- 六类按钮：成功、筛选排除、跳过、失败、待确认、未完成；默认成功，实蓝底白字标记选择。
- 单列表每页 5 条，类别数、列表标题、当前范围均来自同一分类结果。切换保留各类别页码与展开的详情；更换示例场景保留当前类别；刷新重置。
- 原因直接展示；仅有额外发送正文或步骤时提供一个详情入口。筛选排除与未完成示例没有无效折叠入口。
- 一般场景：成功 7、筛选排除 13、跳过 2、失败 0、待确认 1、未完成 2，共 25 条；包含失败场景仅增加 1 条失败，共 26 条。
- 650px 以下分类三列两行，按钮内标签与数量上下排列，长原因自然换行；无列表嵌套滚动，使用页面滚动及分页。
- 全部岗位、公司、原因和招呼语为虚构。无网络请求、扩展 API、配置读写和发送接口；未修改生产代码、策略或业务状态。

## 复用来源

- `src/delivery-ui-state.js`：直接加载 `summarizeRunResults`（约第 97 行）及 `normalizeReceipt`（约第 45 行）；六类映射保持原义，deferred/stopped 归未完成。未知状态仍沿生产规则归未完成。
- `src/run-funnel.js`：直接加载 `reasonLabel` 及既有 `REASON_LABELS`；薪资、猎头、去重等排除标签不自行重命名业务规则。
- `src/sidepanel.js:1081`：现有初筛排除原因展示；`1120` 起结果列表与发送回执关联。Demo 改变布局和详情入口，不复制真实记录。
- `src/sidepanel.css`：沿用页面底色、白色面板、边框及 `#174ea6` 强调色，系统字体。
- 历史适配跳过示例保留旧原因，明确不能作为已证实条件冲突或新规则验收证据。

## 已验证

执行：

```powershell
& 'D:\Program Files (x86)\node\node.exe' --check origin-verson/boss-extension/output/product-demo/delivery-results-demo.js
& 'D:\Program Files (x86)\node\node.exe' --test origin-verson/boss-extension/output/product-demo/delivery-results-demo.test.cjs
```

语法检查通过。5 项离线测试全部通过：默认及六类数量、分页与切换记忆、零数空态与场景切换、详情合并及无效入口移除、历史原因/待确认/未完成分离、响应式规则及不调用发送接口的静态检查。测试使用轻量 DOM 替身，不是浏览器渲染或鼠标验收。

依 impeccable layout 指导做了两路独立只读检查：布局源码审查未发现证实的布局 bug；机械布局扫描退出码 0，结果为空。根据窄屏潜在拥挤，将分类内标签与数量在窄屏改为上下排列。以上不是截图证据。

## 页面证据与未验收边界

本轮使用受支持 CUA 在 IAB 创建此 Demo 的 file 标签，明确返回：

> Browser Use rejected this action due to browser security policy. The requested URL protocol is not allowed. Allowed protocols: "http:", "https:".

已停止浏览器尝试；未改协议、未换浏览器或其他执行方式绕过。当前没有宽窄屏真实截图，按钮实际鼠标/键盘交互、320/375px 排版和详情展开视觉仍待页面验收。可供 PM 审查源文件和离线证据，再由 PM 决定给用户查看，不自行判 PM 通过。

## 顶部暂停与下方停止：仅只读核查

`sidepanel.js:1286` 的 `renderRuntimeEligibility` 按当前 phase/blocker 更新顶部；`1818` 附近 PHASE 分支可更新顶部及随消息携带的 outcomes；`1866` 附近 DONE 分支写入结果并设停止/结束状态。结果行则按保存的 outcome.status/reason 展示，单凭行内“任务已停止”不能推导当前执行器仍处于 stopped。

这说明顶部状态与记录状态存在不同更新时间和语义，但没有现场消息时序与同轮标识证据，不能确认截图矛盾由异轮、旧快照或竞态造成。本轮未复现、未修改该路径，不把猜测写成根因，也不把该疑点作为 Demo 阻塞。
