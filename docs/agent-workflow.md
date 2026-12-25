# Hub 答疑与变式核验

学习空间的 `/tutor/preview` 返回外发范围和预算。确认后，`/tutor/stream` 在同一空间的生成锁内运行 [LangGraph](../verafolio/workflow.py)。测验沿用独立线程的交卷中断。

```mermaid
flowchart TD
    Start([开始]) -->|测验| Wait[await_submission]
    Wait -->|interrupt 后以相同批次恢复| Submit[交卷]
    Start -->|答疑或变式| R[retrieve_and_budget]
    R --> G[generate_candidate]
    G --> V[verify_and_audit]
    V -->|通过| Done[交付答复或保存练习]
    V -->|失败且修复不足两次| P[repair_candidate]
    P --> V
    V -->|两次修复仍失败| Review[待人工核验]
```

## 证据与授权

- [Hub](../verafolio/tutor.py) 在预览、确认和图内检索时复用相同范围与预算算法。图节点重新查询并比对授权指纹，增加一次读取，避免将变化后的资料交给模型。推理期间释放空间行锁，外发及修复前重查授权，提交前锁定授权记录。撤销、来源变化、网络中断走原错误路径。
- 普通追问复用 [KnowledgeVault](../verafolio/vault.py) 的标题、词法和向量融合检索。数据库先按空间、章节和排除页过滤。仅使用本地可用索引，配置外部嵌入时保留本地词法检索。范围追问以可读页为锚点，变式绑定父题引用。资料清单和评议没有讲义段落，沿用各自的输入范围。
- 材料预算为 4096 个估算 token。沿用预览算法，将段落数组序列化后的 UTF-8 字节数除以 3 向上取整。依次保留高排名段落，末段按字符二分截短。模型只收到预览中的段落文本。系统消息、历史、图片和模型实际分词另计。
- `retrieval.hit_ids` 按本轮排序从 S1 编号，`kept_ids` 是裁剪后允许引用的子集。编号只在本次请求内有效。另有 `limit_tokens`、`used_tokens`、`trimmed_tokens`、`clipped` 和 `dropped`，后两项分别为截短和舍弃段落数。

## 候选与审计

- 生成使用已预览的学科包、SKILL.md 规则和 Explain、Solve、Practice、Plan、Research 模式。讲义答疑约定形如 `{"answer":"队列先进先出。","citations":[{"id":"S1","quote":"队列先进先出。"}]}`。引文必须逐字匹配对应段落，正文不能自行标页码。服务端从允许集合恢复引用对象，模型不能指定文档或页号。兼容整段或片段的逐字摘录、固定的证据不足答复和澄清提问。
- 逐句检查原文片段或词项重合度、数字和否定词。非直接摘录要求至少半数英文单词和中文相邻字对出现在引文中。该方法可能漏过含义改变，也可能拒绝翻译、推导或联网补充。清单和评议只检查非空及页码标注。通过状态表示通过这些检查，不能证明语义蕴含。
- 变式由 Hub 绑定空间、父题和考点，过滤重复题干与选项。[题干规则](../verafolio/quiz.py) 独立还原整数算式，匹配脚本后由 [VerificationSandbox](../verafolio/sandbox.py) 比对结果和答案。生产默认使用隔离 Docker。仅 `rule_verified` 可计分。无算式时仅接受固定的「根据原文，以下哪项与资料一致？」题干，选项必须逐字匹配整个授权段落，提示和解析由服务端生成。这种原文辨认练习沿用 `unverified`，只供练习。沙箱失败或脚本不匹配必须修复。
- 修复只向原授权范围追加固定错误说明，如引文越界、脚本与题干不符或答案未通过沙箱。每轮重新生成并核验。最多两次修复，供应商内部的续写与传输恢复另计。等待时可接收进度，正文和提问卡等通过后才发送。代价是用户需要等待完整候选。

## 事务与轨迹

`AsyncPostgresSaver` 使用 Hub 事务的 psycopg 连接。变式写入与检查点共用 Saver 锁，避免流水线写入争用连接。失败轮次回滚练习保存点，耗尽时提交脱敏轨迹。测验使用空间 ID 作为线程，生成使用 `tutor/<空间 ID>`。原文、问题、候选、脚本和服务调用对象只经运行时上下文进入图，关闭外部追踪。预览记录、通过后的会话历史和练习仍由 Hub 管理。

SSE 的 `workflow` 事件提供 `operation`、`path`（节点、毫秒、失败码）、`retrieval`、`retries`、`first_pass`、`repaired_pass` 和 `status`。通过后沿用 `delta` 与 `done`，变式只返回引用。耗尽时返回 `error` 和 `needs_review`，不发送失败正文、练习或会话 ID。人工核验仅有状态与轨迹，未保存待审原文。

## 增量实验

2026-12-25 在 Windows、Python 3.12、PostgreSQL 17 与 pgvector 上，通过 [Seam 4 HTTP 和 SSE](../tests/test_workflow_loop.py) 运行 6 个固定场景。使用 OpenAI 兼容接口的确定性模拟响应和受限本地算式沙箱。每个场景一次请求，故意注入错误以验证路由。

| 场景 | 首次通过 | 修复次数 | 最终状态 |
| --- | --- | ---: | --- |
| 超预算锚点裁剪 | 是 | 0 | 通过 |
| 选项错误后纠正 | 否 | 1 | 通过 |
| 越界编号后又引用排除页 | 否 | 2 | 通过 |
| 伪造引文后又添加无依据数字 | 否 | 2 | 通过 |
| 连续错误选项 | 否 | 2 | 待人工核验 |
| 连续反转原文含义 | 否 | 2 | 待人工核验 |

首次通过 1/6（16.7%），修复挽回 3/5（60%），最终通过 4/6（66.7%）。全部 6 个测试符合预期。该比例只描述指定候选序列，无法推算线上模型准确率。未调用外部模型或生产 Docker 验算镜像。

按[开发指南](development.md)启动 Docker，在独立 PostgreSQL 容器复测。

```sh
uv run --locked --no-env-file scripts/check.py backend tests/test_workflow_loop.py
```
