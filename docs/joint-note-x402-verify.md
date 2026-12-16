# Two anchors for a machine-payment receipt — joint note

**SYCEE × x402 Verify · joint note**
Date: 2026-12-17 · Status: agreed by both authors. Each side hosts a copy and links to one canonical version.

> This note is jointly authored and publicly citable. It fixes the boundary between the payTo layer and the attempt layer so that neither is read as the other. It does not propose a standard change, and it is not posted to any upstream issue.

---

A complete machine-payment receipt needs two anchors that can be checked independently: who the seller authorised to be paid, and which request the payment belongs to. x402 Verify supplies the first: a wallet the seller declares in DNS or a well-known file and signs with that wallet, read by four independent observers on separate clouds, three of which must agree, with a bounded validity window. SYCEE works on the second — binding a settlement to one ingress-frozen arrival, so a receipt can say which request it belongs to, not only which wallet was paid. The two are complementary, not overlapping: one answers "is this a wallet the seller declared", the other answers "which request does this receipt belong to". Neither replaces the other.

— Minsu Park, x402 Verify (everythingjustice-crypto) / Rachel, SYCEE
