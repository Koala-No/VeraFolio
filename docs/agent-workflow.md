# 服务端答疑与变式验算

FastAPI 的 TutorWorkflow 用一张 LangGraph 状态图处理交卷、答疑和变式。生成请求最多进行一次初试和两次修复。只有通过审计的正文和通过验算的变式能进入后续学习记录。

```mermaid
stateDiagram-v2
    [*] --> await_submission: 交卷
    await_submission --> [*]: interrupt 后以同一 batch_token 恢复
    [*] --> retrieve_and_budget: 答疑或变式
    retrieve_and_budget --> generate_candidate
    generate_candidate --> verify_and_audit
    verify_and_audit --> repair_candidate: 失败且 retry_count < 2
    repair_candidate --> verify_and_audit: 使用诊断重新生成并增加计数
    verify_and_audit --> [*]: first_pass 或 repaired
    verify_and_audit --> [*]: 第三次失败，manual_review
```

## 一次请求能用哪些资料

预览、确认和图内检索共用相同的范围与预算规则。图在取得空间生成锁后重读证据，核对外发指纹。这多一次读取，可以发现授权后到生成前的变化。普通答疑通过 KnowledgeVault 在当前空间与所选章节内检索，先过滤排除页，再合并词项和本机向量结果。配置外部嵌入服务时，沿用 `local_only` 限制。指定学习单元时优先使用可见卡片，变式固定使用当前允许的父题原文，清单和作答评议可以没有原文。

原文预算为 **2,048 个估算 Token**。与预览共用 UTF-8 JSON 字节数除以 3 向上取整的算法。按检索顺序保留片段，最后一段用二分法寻找能放入的最长字符前缀，丢弃后续片段。模型实际分词可能不同。系统提示、历史消息与图片另计。

## 发布条件

- 答疑复用 Explain、Solve、Practice、Plan、Research 模式及学科包 SKILL.md 规则。结构化答复包含 `answer` 和 `citations`。每条引用的 `id` 从 1 开始，指向本次裁剪后的片段，`quote` 必须是对应片段内的非空连续原文。服务端从允许集合恢复文档和页码，并检查正文中的引用编号和页码。兼容纯文本服务时，只有正文完整复现的片段才附为引文。无引用的纯文本仍可返回。文本匹配可以检出错引，无法证明推论在语义上成立。
- 变式先检查 VariantQuestion 字段、父题、选项和重复题，再由既有题型规则从题干独立推导算式。脚本匹配算式后交给 VerificationSandbox，计算结果必须与所选项文本一致。循环队列按已确认的 rear 约定推导，指向队尾时计入队尾一格。缺脚本、无法推导或验算不通过的候选都进入修复。通过后在保存事务内重查来源和题目，防止并发变化。
- 修复使用相同资料和具体诊断，例如计算结果与选项不一致、引文编号越界或摘录不符。失败候选留在请求内存。SSE 在审计期间仍能发送进度，正文和追问卡片需要等审计通过，首段正文因此更晚出现。耗尽修复次数时返回 `error` 和「待人工核验」，保留原有练习。撤销授权或模型连接中断直接停止。

## 检查点和指标

交卷线程沿用空间 ID，`interrupt`、草稿和交卷共用数据库事务。生成线程使用 `tutor/<space_id>`，以事务级咨询锁串行化。AsyncPostgresSaver 在原事务中同步保存节点状态，练习和检查点一起提交或回滚。节点内读取另用短连接，避免与检查点写入争用同一个 psycopg 连接。

节点路径、耗时、诊断和重试次数进入检查点。原文、脚本、候选文本与模型连接只随请求存在。进程中断后交卷可按令牌恢复，生成请求需从检索重新开始。每次生成重置计数与轨迹。

SSE 的 `done` 和待人工核验的 `error` 携带 `metrics`，服务端也输出同一份结构化日志。按顺序读取 `trace[].node`、`ms` 和验算节点的 `diagnostic`。首节点耗时包含检索、范围复核与裁剪。`retrieval` 记录命中片段摘要 ID、预算、已用与裁掉的估算 Token 数和整段丢弃数。`retry_count` 只统计图内修复，模型连接层的续写另计。

## Seam 4 实测

在 Windows、Python 3.12、pgvector PostgreSQL 17 环境，用确定性假模型和 LocalDeterministicSandboxAdapter 通过 HTTP 预览、确认与 SSE 测量。已配置 `VERAFOLIO_TEST_DATABASE_URL` 时可运行下方命令，数据库名须为 `verafolio_test`，测试账号需有建库权限。也可使用[隔离测试脚本](development.md#tests)自动创建测试环境。

```sh
uv run --locked pytest -qs tests/test_workflow_loop.py
```

| 输入场景 | 首节点耗时（毫秒） | 修复次数 | 最终状态 |
| --- | ---: | ---: | --- |
| 正确算式与选项 | 36.255 | 0 | first_pass |
| 算式正确，首次选项错误 | 39.453 | 1 | repaired |
| 三次均选错 | 34.412 | 2 | manual_review |
| 越界编号，随后伪造摘录 | 45.733 | 2 | repaired |
| 引用预算外页面 | 53.643 | 1 | repaired |

上表五个原始场景首次通过 1/5（20%），首次失败后修复通过 3/4（75%），最终通过 4/5（80%）。单看变式，首次通过 1/3，修复通过 1/2。预算场景命中 8 页，估算量从 3,104 降至 2,048，整页丢弃 2 页。以上为指定故障输入的单轮路径验证，无法估计真实模型的线上正确率。

增量回归另含英文等差数列首轮通过、稀疏引文和代码下标修复一次通过。另有一条原文包含推理结束标签的回归，首轮通过。当前命令覆盖 8 个用例，首轮通过 3/8，首轮失败后修复通过 4/5，最终通过 7/8。四个变式用例中，首轮通过 2/4，修复通过 1/2。
