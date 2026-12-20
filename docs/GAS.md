# Gas report

> CR-9 adds permissionless Dutch-auction recovery. Regenerate this report with
> `pnpm gas:report` to replace the legacy `liquidate` measurement with `buyCollateral`.

Generated: **2026-12-12** by `contracts/scripts/gas-report.ts`.

## Assumptions

| Parameter | Value |
|---|---|
| Report date | 2026-12-12 |
| ETH price | $3,000 |
| L1 gas price | 5 gwei |
| L2 | Base |
| Base L2 gas price | 0.05 gwei (execution) |
| Base L1 data / blob overhead | +15% on execution cost |

**L1 fee model:** `USD = gas_used × 5 gwei × $3000`.

**Base L2 fee model (simplified):** `USD = gas_used × 0.05 gwei × $3000 × 1.15`.
The multiplier approximates the L1 data / blob component that Base posts for calldata. This is an
estimate for slides, not a live fee oracle.

Hardhat measures execution gas on the local EVM. L1 vs L2 costs apply the fee models above to the
same gas figures.

## Per-action measurements

| Action | Gas used | L1 cost (USD) | Base L2 cost (USD) |
|---|---:|---:|---:|
| `mintAsset` | 198403 | $2.98 | $0.03 |
| `createLoan` | 940611 | $14.11 | $0.16 |
| `deposit` | 182979 | $2.74 | $0.03 |
| `activate` | 204464 | $3.07 | $0.04 |
| `payRevenue` | 271801 | $4.08 | $0.05 |
| `claim` | 102262 | $1.53 | $0.02 |
| `checkCovenant` | 101952 | $1.53 | $0.02 |
| `list` | 202245 | $3.03 | $0.03 |
| `buy` | 200304 | $3.00 | $0.03 |
| `declareDefault` | 151569 | $2.27 | $0.03 |
| `liquidate` | 135058 | $2.03 | $0.02 |

## Headline (12-period, 3-lender loan)

Lifecycle gas counted as: 1× `mintAsset` + 1× `createLoan` + 3× `deposit` + 1× `activate` + 12× `payRevenue` + 3× `claim`.

- Total gas: **5460813**
- **A 12-period loan with 3 lenders costs $81.91 in total on L1 vs $0.94 on L2 (Base).**

Secondary market (`list` / `buy`), covenant checks, default, and liquidation are excluded from the
headline so it matches a clean repayment path.
