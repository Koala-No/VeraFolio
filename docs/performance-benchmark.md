# Hub 离线性能基准

2026-12-25 在 `5720034` 的生产代码上运行[基准脚本](../scripts/benchmark_backend.py)。使用合成资料、本机 PostgreSQL 和词法向量，无需模型密钥或付费服务。下表为单机单轮观察值，缓存状态、磁盘和调度都会影响结果。

## 复现

在仓库根目录准备 Python 3.12、uv 和运行 Linux 容器的 Docker。首次获取依赖和镜像需要联网。

```sh
uv sync --locked --no-dev
docker pull pgvector/pgvector:pg17
```

此后可离线运行。第一条测导入、检索和合并，第二条独立追踪导入分配。只复测合并时给第一条追加 `--sync-only`，无需 Docker。

```sh
uv run --offline --no-sync python scripts/benchmark_backend.py
uv run --offline --no-sync python scripts/benchmark_backend.py --trace
```

脚本输出 JSON，校验失败时以非零状态退出。每次测导入都新建临时容器，随机口令和端口，仅绑定 127.0.0.1，结束时删除容器及匿名卷。若新机器上的 pg17 标签已变化，可拉取下表的镜像摘要并在本地标记为 `pgvector/pgvector:pg17` 后复测。

| 环境 | 实测配置 |
| --- | --- |
| 主机 | Windows Server 2022 x64，构建 20348，Xeon Platinum 8559C，8 逻辑核，32 GiB |
| 运行时 | CPython 3.12.16，uv 0.14.0，PyMuPDF 1.28.2，jieba 0.42.1 |
| Docker | Desktop Linux 引擎 29.9.2，8 逻辑核，约 15.6 GiB |
| 存储 | PostgreSQL 17.12，pgvector 1.0.0 |
| 镜像 | `pgvector/pgvector@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061` |

## 千页导入

用 PyMuPDF 生成 1000 页、521586 字节的文本 PDF。每页三行英文队列讲义，首行带唯一编号。通过应用生命周期初始化数据库，调用建空间接口后对 [KnowledgeVault.ingest](../verafolio/vault.py) 计时，覆盖 PDF 解析、切块、分词、向量计算、写库和事务提交。生成 PDF、容器启动、HTTP 上传和结果核查均在计时外。两轮均返回 1000 页、零扫描页、3000 块，查库确认 3000 条向量。

| 独立进程 | 导入 ms | 导入前历史峰值 MiB | 导入结束时历史峰值 MiB | tracemalloc 峰值 MiB |
| --- | ---: | ---: | ---: | ---: |
| 常规 | 2365.62 | 163.68 | 256.32 | 未启用 |
| 追踪 | 15468.09 | 163.09 | 324.10 | 89.82 |

RSS 取 Python 进程截至采样时的高水位，包含启动和生成资料，排除数据库和 Docker 内存。Windows 用 PeakWorkingSetSize，Linux 和 macOS 用 ru_maxrss。两次高水位之差不能当作导入独占内存。tracemalloc 仅在导入阶段追踪 Python 分配，无法覆盖所有原生分配，追踪本身显著增加耗时。此负载未覆盖扫描件、插图和长段落。

## 并发混合检索

在常规导入后的同一空间运行 4 个 asyncio 任务，每个先预热一次，再连续发出 50 次查询，每次等返回后再发下一次。按步长 97 遍历页码，查询形如 `queue0001 FIFO`。每次从调用 KnowledgeVault.search 到返回计时，包含连接池等待、分词、[pgvector 余弦检索](../verafolio/vectors.py)、PostgreSQL 全文检索与排名融合。使用本地 1024 维 LexicalHashEmbedder，关闭可选重排器。取全部计时样本排序后的第 ⌈n × p⌉ 项。

| 并发 | 请求 | P50 ms | P95 ms | P99 ms | 请求/秒 | 目标页进入前五 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 200 | 215.67 | 283.36 | 311.10 | 17.88 | 200/200 |

唯一编号便于核查检索链路。自然语言问法的质量另见 [Web 端离线检索对照](retrieval-evaluation.md)，两组数据的语料、向量维度和存储不同。

## 多设备 HLC 合并

4 个模拟设备各生成 2500 条修改同一空间 brief_muted 的 SyncEnvelope。每个物理时间值配 10 个逻辑计数，设备间 HLC 相同，事件 ID 逆序。另用固定种子 42 抽取 1000 条深拷贝重投，按种子 0 至 3 打乱成四份输入。4 个线程各轮并发调用 Python [merge_sync](../verafolio/sync.py)，先预热一轮，再计时十轮。吞吐按所有输入条数除以墙钟时间计算，含重复投递、线程调度和排序，排除造数、模型校验、正确性核查及网络和持久化。

| 合并次数 | 总输入 | 每次去重后 | 耗时 ms | 输入事件/秒 |
| ---: | ---: | ---: | ---: | ---: |
| 40 | 440000 | 10000 | 886.41 | 496383 |

40 份结果逐条等于按 HLC 和设备序生成的预期序列。重复回放保持相同序列，同 ID 不同内容触发冲突。此处测单进程线程并发，受 Python GIL 影响。没有模拟真实设备的网络同步或时钟推进。

## 既有证据

- [单题草稿保存基准](draft-benchmark.md)记录另附千页资料时，浏览器单窗口保存 P95 从 3059.4 ms 降至 12.5 ms。每组预热 4 次、计时 40 次，计时排除导入。
- [Web 同步投影](../web/src/syncEngine.ts)按设备和试卷标识关联提交与作答，选择排序后第一份完整提交。[同步用例](../web/tests/sync.test.ts)覆盖交错答案、迟到草稿和缺失作答。Python 基准仅验证事件合并，整卷选择由上述 Web 用例验证。

## Windows 11 本机复测

2026-12-25，Core i7-13700H，Windows 11 构建 26300，Python 3.12.16，PostgreSQL 17.12 和 pgvector 1.0.0。采用上方相同命令和输入规模，两个进程各运行一次。

| 项目 | 结果 |
| --- | --- |
| 1000 页导入 | 3100.95 ms，3000 块和 3000 条向量，RSS 高水位从 167.72 升至 265.89 MiB |
| 开启 tracemalloc | 26932.84 ms，追踪峰值 89.80 MiB，RSS 高水位 327.98 MiB |
| 4 路并发检索 | P50 / P95 / P99 为 147.78 / 177.20 / 222.76 ms，26.28 请求/秒，前五命中 200/200 |
| 4 设备合并 | 440000 条输入用时 1489.39 ms，295424 条/秒，40 次结果一致，重放幂等和冲突拒绝通过 |
