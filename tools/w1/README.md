# tools/w1 — x402 证据层现状普查（W1）

`gates-probe` 驱动的自动化证据层普查管线。每周一由 GitHub Actions 官方
runner 真实跑出数据并回写 `reports/w1.md` 与 `reports/w1.json`（`report.mjs`
同时写出这两份）。`reports/w1-en.md` 是 2026-10-10 扫描的手写英文页，仓库里
没有英文渲染器，周任务不覆盖它。

## 它在测什么

SYCEE 在此是**测量方**：仅记录抽样端点的指定公开路径和候选证据面，不对实现者打分或排名。本管线做**双层抽样**：

- **权威层（authority）**：公开结算权威（facilitator / ledger / receipt
  服务）。对每种做形态分类，仅对哈希链账本形态跑完整 gates 谓词深度。
- **卖家层（seller）**：公开 discovery 目录所列的**资源服务器（卖家）**。
  只探指定账本 / 回执密钥候选路径；不能判定其他公开路径、内部架构或结算归属。

报告的核心数字是**样本及候选面覆盖**。目录每次仅请求一次，未翻页、资源未去重，不能推导市场规模、付费量或采用率。

## 三件套 + 分类器

| 文件 | 作用 |
|---|---|
| `discover.mjs` | 取 Circle / CDP 公开 discovery 单次响应，并解析出**卖家 origin 清单**（`sellers.txt`）；同时输出证据权威端点种子（`endpoints.txt`）与 `discovery.json` |
| `scan.mjs` | 双层扫描：权威层做形态分类 + 账本深度；卖家层用并发池只探证据面 |
| `report.mjs` | 渲染 `reports/w1.md`（样本规模及候选证据面覆盖 + 双层形态分布 + 逐端点明细 + 账本深度表） |
| `surface.mjs` | 形态分类器（探测 `/v2/ledger`、`/v2/pubkey`、`/v1/receipt-key`；权威层另加 `/supported`、`/health`） |

## 形态定义

| 形态 | 含义 |
|---|---|
| `attestation-ledger` | 指定账本路径返回候选 JSON，需另行验证 |
| `signed-receipt` | 指定回执密钥路径返回候选 JSON，不等于回执签名已验证 |
| `settlement-only` | 权威样本有 HTTP 响应、所查证据面未检出（历史机器标签） |
| `no-evidence` | 有 HTTP 响应，所查证据面未检出 |
| `unreachable` | 本次所有所查路径未获 HTTP 响应 |

**可达性语义**：只要任一被探路径返回了 HTTP 响应（含 404）即视为可达；
即使是错误响应也计入；收到响应不证明服务在线可结算，无响应不证明全局离线。v1.2 新扫描将 **2xx 且可解析为 JSON** 计作候选面，未验证 schema 或签名。此前原始扫描实际允许 2xx/3xx，保留历史原始数据及扫描时间。

## 本地复现（需正常出网）

```bash
node tools/w1/discover.mjs --out tools/w1/endpoints.txt --sellers-out tools/w1/sellers.txt --discovery-out tools/w1/discovery.json
node tools/w1/scan.mjs --list tools/w1/endpoints.txt --sellers tools/w1/sellers.txt --out tools/w1/w1-raw.json
node tools/w1/report.mjs
```

沙箱无法直连大多数端点（DNS 被占位），真实数据由 CI 产出。
