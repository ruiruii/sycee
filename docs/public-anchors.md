# 公开技术立场索引 · Public Technical Anchors Index

> **中文导读**：这是 SYCEE 对外可引用技术资产的统一清单。每条给出**精确 permalink**（锁定 commit，不会漂移）、**一句话主张**和**可直接复制的英文引用格式**。用途：以后在 issue、PR、邮件、文档里引用我们的技术立场时，只用这里的链接和措辞，不再临时找、不再改写。分三类：公开笔记、可复现测试资产、已发布实现。末尾有署名归属表和「可说 / 不可说」纪律。
>
> Status: public and citable. Not a standard proposal; not posted to any upstream issue.

---

## 1. 公开笔记 · Published notes

### A1 — 双锚点联合 note（与 x402 Verify 共同署名）

- **主张**：一张机器支付收据需要两个可独立核验的锚点——payTo 锚点（卖家声明并签名的收款地址）与 attempt 锚点（这张收据属于哪个请求）；两者互补，不可互相替代。
- **署名**：Minsu Park, x402 Verify (everythingjustice-crypto) / Rachel, SYCEE
- **Permalink**：`docs/joint-note-x402-verify.md` @ `c56b763`
- **引用**：

> SYCEE × x402 Verify, "Two anchors for a machine-payment receipt — joint note" (2026-12-17). https://github.com/ruiruii/sycee/blob/c56b7633b24706c4c58de395bb53a0263a41491f/docs/joint-note-x402-verify.md

### A2 — 验证纪律 note（第二轮外部审阅后发布）

- **主张**：验证器的判定不得强于它实际执行的检查——key 绝不从记录里取；判定行必须写明检查了什么、没检查什么；`valid` 与 `signatureTrust` 正交，`not_pinned` 绝不读作 verified。
- **署名**：Rachel, SYCEE；由外部审阅者（x402 社区 clean-install pass）报告
- **Permalink**：`docs/verifier-discipline.md` @ `1f3a531`
- **引用**：

> SYCEE, "Verifier discipline: the verdict must not claim more than the check" (2026-12-22). https://github.com/ruiruii/sycee/blob/1f3a5315cedb339b2374140566bb469d96ccf6ca/docs/verifier-discipline.md

---

## 2. 可复现测试资产 · Reproducible test assets

### B1 — 双锚点交叉负向控制语料（payTo × attempt）

- **主张**：两个单侧失败模式各自**只被一个锚点**捕获——`payto-swapped` 只有 payTo 锚点能抓，`attempt-replayed` 只有 attempt 锚点能抓。证明两个锚点不可互相替代。
- **形状**：采用 x402 Verify 维护者提供的**真实响应形状**（`verdict / target / submitted / reference / dns`），可与线上服务直接对照；值为合成 fixture，零依赖、固定字节、manifest SHA-256。
- **合作**：使用 Minsu 提供的真实响应形状；25/25 检查。
- **Permalink**：`conformance/negative-control/two-anchor-cross-controls/` @ `1ce316e`
- **引用**：

> SYCEE, "Two anchors, one receipt — cross controls" (2026-12). https://github.com/ruiruii/sycee/tree/1ce316ed6c538445fcb0212e61401333567db1aa/conformance/negative-control/two-anchor-cross-controls

### B2 — pinned-wrong-key 负向控制

- **主张**：固定正确的 key 但签名错误 → `failed`，不是 `verified`；验证器不得被后续评分/映射检查翻绿。
- **Permalink**：`conformance/negative-control/pinned-wrong-key/` @ `36e29ea`
- **引用**：

> SYCEE, "Pinned wrong key negative control" (2026-12). https://github.com/ruiruii/sycee/tree/36e29ea/conformance/negative-control/pinned-wrong-key

### B3 — door402 验证器 fixtures（红队产出，已交接）

- **主张**：验证器对畸形输入必须优雅 FAIL 而非崩溃；判定行不得比实际检查更强。6 个 case（5 结构 + 1 overclaim）+ manifest + 测试公钥 + 零依赖 checker。
- **状态**：已作为附件交给 Romeo Reynolds，其表示会直接进 door402 测试套件。**注意**：这是交接给第三方的资产，非我方公开仓库锚点——公开引用应指向对方仓库（若其公开），或引用 A2 note 中的同一纪律。
- **本地副本**：`door402-verify-fixtures.zip`

---

## 3. 公开技术评论 · Public issue comment

### C1 — x402 #4127 全文技术评论

- **主张**：读完 issue 正文与全部 27 条评论后的技术意见（Measurement & Trust workstream）。
- **Permalink**：comment ID `7814062849`，https://github.com/x402-foundation/x402/issues/4127#issuecomment-7814062849
- **引用**：

> Rachel (SYCEE), comment on x402-foundation/x402#4127 (2026-12-10). https://github.com/x402-foundation/x402/issues/4127#issuecomment-7814062849

---

## 4. 已发布实现 · Published packages

| 包 | 版本 | 用途 | 链接 |
|---|---|---|---|
| `@sycee/core` | 0.5.3 | 验证核心、四态签名信任、warning 措辞 | https://www.npmjs.com/package/@sycee/core |
| `sycee-verify` | 0.3.11 | CLI：`--require-pinned`、key-file/URL pin | https://www.npmjs.com/package/sycee-verify |
| `@sycee/probe` | 0.3.7 | observer 报告验证入口 | https://www.npmjs.com/package/@sycee/probe |

- **引用**（统一）：

> SYCEE, npm packages `@sycee/core` 0.5.3, `sycee-verify` 0.3.11, `@sycee/probe` 0.3.7 (2026-12-22). https://www.npmjs.com/package/sycee-verify

- **发行记录**：CHANGELOG · `810996d`（自签名 key-file 路径修复）

---

## 5. 署名归属 · Attribution map

| 合作方 | 贡献 | 署名落点 |
|---|---|---|
| **Minsu Park**（x402 Verify） | 共同界定 payTo × attempt 边界；提供真实响应形状用于交叉语料 | A1 联合署名；B1 README 致谢 |
| **外部审阅者**（x402 clean-install pass） | 两轮发现验证器 over-claim 与自签名 key-file 绕过 | CHANGELOG `Reported-by`；A2 note `Reported by` |
| **Romeo Reynolds**（door402 kit） | 接受四轮红队审阅；接收 fixtures 进其测试套件 | B3 交接记录（对方为 kit 作者，非我方联合署名） |

---

## 6. 可说 / 不可说 · Claim discipline

对外引用时遵守以下边界，与 A2 note 的纪律一致：

- ✅ 可以说：joint note 由双方共同署名、可引用；两轮审阅都导致公开发包修复；两个锚点各有独立负向控制证据。
- ✅ 可以说：`not_pinned` 只证明字节完整，不证明签名者身份；pin 由验证器独立解析，不从记录取。
- ❌ 不要说：joint note 是标准提案，或已提交上游 issue（明确不是）。
- ❌ 不要把 `not_pinned` / unpinned 说成 verified；不要在判定行省掉限定词。
- ❌ B3 fixtures 是我方公开仓库锚点（已交接给对方，公开引用应指向对方或 A2）。
- ❌ 不要声称 door402 kit 存在密码学绕过——四轮红队结论是**没有绕过**，只有健壮性与 over-claim 两个可修点。

---

## 7. 外部坐标 · Ecosystem references（非 SYCEE 锚点）

本节记录可被背景引用的外部玩家，**不是** SYCEE 的公开锚点，也不代表合作关系或联合署名。

- **t54 Labs — 支付前信任门**：`x402-secure` / Trustline 用五个公开信号在 agent 付款前给端点打分，代码层确定性拦截；公开资料见 [`docs/observations.md`](./docs/observations.md) §4（2026-12-23 读）。
- **可引用的判断**：t54 的存在与机构支持说明「agent 出错时谁承担金融责任」这一上层正在成形，与 SYCEE 此前关于价值在责任层而非微支付本身的分析一致。
- **不可混淆**：不把 t54 写成 SYCEE 的合作方、投资方或联合署名；不把其融资额/交易量当作我方结论的证据塞进 `observations.md`；不把 Minsu 的 private note 当作公开引用来源。

---

*索引维护：每条锚点锁定 commit permalink；新增锚点时在此登记并更新 CHANGELOG。*
