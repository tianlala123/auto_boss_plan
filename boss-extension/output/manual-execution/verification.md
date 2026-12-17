# 手动执行来源与成功目标依赖收尾

日期：2026-10-08。状态：本阶段技术修正及提交候选验证完成，纳入本阶段本地 Git 提交；未推送。真实浏览器、定时闹钟、模型及发送未验收。

## 基线与提交范围

基线为 `master` / `3d11bf902a407afb3745ad7f2a8948c6bb910861`。初始暂存区为空。首轮独立提交因 HEAD 缺少工作区已有的成功目标补充链路而受阻；后续只读核查确认这些依赖属于既有授权，PM 授权按核查范围收尾，并要求修正分页及恢复两处偏差。

验证期间另一窗口提交了简历项目 `740f58d7caa73c26dfda569a67b542872a469296`，它是本阶段提交的实际父提交。已确认该提交只涉及 boss-desktop-app；扩展生产、测试及共享 fixture 与本阶段已验证候选一致，无须因无关提交重跑测试。本阶段不包含该简历项目的差异。

- 生产文件仅 `src/background.js`、`src/content-search.js`。
- 测试：`success-target.test.js`、`manual-execution-source.test.js`、`greeting-body-optimization.test.js`、`article-improvements.test.js`、`extension-schedule-integration.test.js`、`p0-greeting-flow.test.js`、`p0-delivery-recovery.test.js`。
- `p0-delivery-recovery.test.js` 的标题与源码断言同步支持空搜索队列主动暂停；PM 已明确纳入白名单。其余发送保护断言保留，并新增直接执行生产恢复函数的行为测试。
- 文档只纳入产品决策中本阶段授权、结果及证据，和本交付记录及必要测试输出。未纳入 AGENTS.md、PM 协作条款、其他项目、旧备份、补丁、候选导出目录。

## 实际修正

1. 手动来源：运行内 `state.scheduledExecution` 由本次入口确定。手动投递、选中后投递、继续及后续补充不因队列携带 scheduleSlotKey 而改用定时时间限制。自动启动、闹钟恢复及后台自动恢复定时来源任务继续检查计划；scheduleSlotKey 仍用于岗位组配额与记账。未为来源增加持久化字段。
2. 必要成功目标依赖：数量用于本轮确认成功目标，未满时沿原关键词和城市分页补充；岗位排除、跳过与失败不占成功数。继续沿用已有筛选、公司去重、日限额、分组配额和发送检查点。已有运行快照保存 searchRun 及待筛批次，不新增存储系统。
3. 分页纠偏：背景采集以 nextPage 是否有效前进判断分页异常，不再以 added=0 判错。采集脚本区分岗位重叠与整页标识重复；不同组合的已见岗位可以继续翻页，相同整页响应仍报错。接口失败、结构异常和无法确认后续分页不冒充耗尽。
4. 恢复纠偏：直接执行生产 pauseInterruptedDeliveryOnWorkerLoad，恢复累计结果、下一页和待筛批次。未完成的收集／筛选可自动继续，手动挑选队列仍交用户选择；不再因后台重载统一调用 enterPausedState 并把计划改为 runtime 阻塞。用户主动暂停（包括空队列）保留原原因；原 shouldPauseForWorkerRecovery 判断的发送中断继续保留队列和检查点等待核对。
5. 待筛批次重筛时先退回上一批漏斗计数，去掉该批未完成结果，避免重复计数；已确认成功仍计入本轮。发送入口继续验证目标会话，确认过的招呼语不会因继续而重复发送。

## 本轮验证

- 修正 C 两点前运行新增回归：原 10 项通过，新 8 项均失败，见 [closure-before-tests.txt](closure-before-tests.txt)。这些失败覆盖真实缺陷，而非最终交付结果。
- 修正后 27 项针对性检查通过，见 [closure-targeted-tests.txt](closure-targeted-tests.txt)。包含 18 项成功目标／分页／恢复测试及 9 项手动来源测试；其中后台恢复加投递入口检查使用实际生产函数、固定时钟和模拟存储。
- 提交候选以 `git ls-tree` + `git cat-file` 原始 blob 导出；包含测试依赖的既有根目录 `docs/contracts/fixtures/resume-send-authorization.v1.json`，未修改该 fixture。115 个导出 blob 逐项 hash-object 核对一致。
- 代码候选树：`34b8beeade844504fbe894f1af1d83b33ccc1b71`；src 子树：`4c9e4e643a82d78e8f98b8037ccb5ef71d00c205`；tests 子树：`27fb3cb5cb95a47f3114594e16020b59e047e632`。最终提交仅再加入本阶段文档／证据，生产与测试子树保持一致。
- 在该候选目录运行 `node --check src/background.js`、`node --check src/content-search.js` 均通过，见 [candidate-checks.txt](candidate-checks.txt)。
- 同一候选运行 `node --test --test-reporter=tap tests/*.test.js`：**416 项通过，0 失败**，见 [candidate-all-tests.txt](candidate-all-tests.txt)。这是提交候选验证，不是混合工作区结果。
- 首次候选导出使用 git archive 时受到 CRLF 转换，且漏带共享 fixture，另有一条旧暂停条件的源码断言需要同步；首次共 6 项失败。已保留本地失败输出，没有通过修改生产逻辑迎合断言或删除测试来掩盖问题。改用原始 blob、补齐既有 fixture 并更新必要源码断言后，全套通过。

## 保留与未验证

既有薪资、猎头、活跃度、关键词排序、公司去重、AI 适配及表达规则保持不变。不增加二次确认、公司评分门禁、新数据库、依赖或服务。

所有测试使用隔离 VM、固定响应及模拟存储；没有真实投递、招聘消息发送、外部模型或真实配置写入。真实 BOSS 多页响应、实际 Service Worker 回收与闹钟、页面交互仍需现场验收。本轮不重复绕过已知浏览器阻塞，不把测试通过当作真实验收。不进入 T3，公司查询不在本阶段范围。
