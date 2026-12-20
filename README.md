# CollateralOS

**Programmable asset-backed lending with tokenized loan shares.**

Course project report, CS-GY 9223 Intro to Blockchain, Fall 2026.
Contributors: Shyamak Danavale and Saurabh Mokashi.

---

## 1. Summary

CollateralOS lets a borrower pledge a real-world asset as on-chain collateral and raise a loan from
many lenders at once. The demo asset is an NVIDIA H100 GPU cluster, financed the way data centers
and neoclouds finance hardware today.

- The asset is registered as an **ERC-721** token with a lien that blocks double pledging.
- Lenders fund the loan and receive **ERC-20 loan shares**, one share per USDC funded.
- GPU customer revenue flows into the loan and is split by an automatic **payment waterfall**:
  interest, scheduled principal, a reserve, then the borrower.
- A **valuation oracle** with straight-line depreciation tracks collateral value and the
  loan-to-value (LTV) covenant.
- If LTV breaks the covenant, the loan enters **Breach**, all excess cash is swept to prepay
  principal, and a cure period starts. If it is not cured, the loan **Defaults**.
- Defaulted collateral is sold through a **permissionless Dutch auction**, and the proceeds go to
  share holders pro rata.
- Lenders can exit at any time by selling shares on a **secondary market**.

The core contracts do not depend on the asset type. GPUs are the demo; real estate, vehicles and
equipment fit the same model.

## 2. Problem and motivation

Asset-backed lending today depends on manual servicing. Payments are reconciled by hand, lender
positions are hard to transfer, and the state of a loan (how much is owed, whether a covenant has
been broken) lives in spreadsheets that each party keeps separately.

CollateralOS puts that state on-chain:

| Today | CollateralOS |
|---|---|
| Servicer splits payments by hand | Waterfall runs in the same transaction as the payment |
| Lender positions are illiquid | ERC-20 shares trade on a market, and income follows the holder |
| Covenant tests are periodic and manual | Anyone can call `checkCovenant` against the oracle |
| Collateral can be pledged twice | Registry lien makes a second pledge revert |
| Liquidation price set by one party | Public Dutch auction with a reserve floor |

## 3. Architecture

```
CollateralRegistry (ERC-721 assets + liens)
        ^
LoanFactory --clones--> AssetBackedLoan <-> ValuationOracle
                            |
                         LoanVault <-> LoanShareToken (ERC-20)
                            |  \
                            |   Dutch auction (default recovery)
                            |
                       ShareMarket (list / buy shares for mUSDC)
```

| Contract | Role |
|---|---|
| `MockUSDC` | Demo stablecoin, 6 decimals, open mint |
| `CollateralRegistry` | ERC-721 per physical asset; lien flag; blocks transfers of encumbered assets |
| `ValuationOracle` | Market index per asset type plus depreciation; rejects stale prices |
| `LoanFactory` | Creates each loan as three EIP-1167 clones and escrows the collateral NFT |
| `AssetBackedLoan` | State machine, interest accrual, repayment schedule, covenant, waterfall |
| `LoanVault` | Funding, refunds, reward-per-share distribution, claims, Dutch auction |
| `LoanShareToken` | ERC-20 share; transfer hooks settle income before balances change |
| `ShareMarket` | Non-custodial listings; buyers pay USDC, shares move from the seller |

**Why clones:** the implementations are deployed once and each loan is three minimal proxies. This
keeps the factory under the 24 KB size limit and makes a new loan cost about 0.94M gas.

**Tech stack:** Solidity 0.8.28 (Cancun), OpenZeppelin v5, Hardhat + TypeScript + ethers v6;
frontend in Vite + React + wagmi v2 + viem + Tailwind + Recharts; pnpm workspace.

**Units:** USDC and shares use 6 decimals; rates, LTV and indices use basis points
(10,000 = 100%); time is unix seconds.

## 4. Design

### 4.1 Loan lifecycle

```
Funding --(fully funded, activate)----------> Active
Funding --(deadline passed, underfunded)----> Cancelled   NFT returned, lenders refund
Active  --(LTV > max or missed payment)-----> Breach      cure deadline starts
Breach  --(LTV ok and payments current)-----> Active
Breach  --(cure deadline passed)------------> Defaulted   NFT and reserve go to vault, auction opens
Active/Breach --(debt fully repaid)---------> Repaid      NFT and lien returned to borrower
Defaulted --(auction settled)---------------> Closed
```

Activation also requires LTV at or below the origination limit (for example 70%), which is stricter
than the ongoing covenant (for example 80%).

### 4.2 Valuation

```
age        = min(now - acquiredAt, usefulLife)
deprFactor = 10_000 - (10_000 - residualBps) * age / usefulLife
value      = purchaseValue * deprFactor / 10_000 * indexBps / 10_000
LTV        = (outstandingPrincipal - reserve) * 10_000 / value
```

Prices older than `maxStaleness` (default 1 day) revert with `StalePrice()`.

### 4.3 Interest and schedule

Simple interest accrues per second on outstanding principal:
`principal * aprBps * dt / (10_000 * 365 days)`. Principal is due on a straight-line schedule over
`numPeriods`. A payment is missed if a due date plus the grace period passes without the scheduled
principal or the interest. `repay(type(uint256).max)` pays the loan off in full.

### 4.4 Payment waterfall

Each `payRevenue(amount)` is split in this order:

1. Accrued interest to lenders
2. Scheduled principal due to lenders
3. Top up the reserve to its target (held by the loan; it lowers effective LTV)
4. Remainder: to the borrower when Active, or **100% swept to principal prepayment** when in Breach

Every split emits `WaterfallExecuted`, which the frontend charts.

### 4.5 Reward-per-share accumulator

Lender income is distributed in O(1) regardless of holder count:

```
distribute(amount): accPerShare += (amount * 1e18 + dust) / totalSupply   (remainder carried as dust)
pending(user)     : owed[user] + balance * accPerShare / 1e18 - rewardDebt[user]
```

The share token calls the vault before and after every transfer. The first hook settles both
parties at their old balances, the second resets their debt at the new balances. This means a
**buyer of shares never receives income paid before the purchase**, and the seller keeps it. A fuzz
test checks that total claimed plus pending never exceeds total distributed, within one unit of
rounding per user.

### 4.6 Secondary market

Listings are non-custodial. The seller approves the market, and `buy` moves shares from seller to
buyer and USDC from buyer to seller in one transaction. Shares stay in the seller's wallet while
listed, so income earned during the listing stays with the seller. Partial fills are allowed.

### 4.7 Default recovery: permissionless Dutch auction

The first version let one address with `LIQUIDATOR_ROLE` buy the collateral at a price it chose
itself. That is a centralization risk: a compromised or dishonest liquidator could underpay and
hurt lenders. It was replaced with a public linear Dutch auction that opens automatically on
default:

```
S = 120% of outstanding principal (start)
R = 60%  of outstanding principal (reserve floor)
D = 24 hours
P(t) = max(R, S - (S - R) * t / D)
```

Any address may call `buyCollateral(maxPrice)`. `maxPrice` is slippage protection: the call reverts
with `PriceAboveMaximum` if the on-chain price is above it. Settlement marks the auction closed
first, then takes payment, releases the lien, moves the loan to Closed, transfers the NFT, and
distributes the proceeds to share holders. The pricing formula lives in a pure library,
`DutchAuctionMath.sol`, so it can be tested on its own. The old `liquidate(uint256)` call remains
as an alias whose argument now means the maximum price, not the sale price.

## 5. Security

**Defaults used everywhere:** OpenZeppelin v5, `SafeERC20`, `ReentrancyGuard` on every function
that moves tokens, checks-effects-interactions ordering, custom errors, and role-based access
control (`REGISTRAR_ROLE`, `LOAN_MANAGER_ROLE`, `UPDATER_ROLE`).

**Security test suite (all passing):**

| Property | Test |
|---|---|
| Reentrancy on `claim`, `refund`, `payRevenue`, `ShareMarket.buy`, auction settlement | `security/reentrancy.test.ts` with a malicious ERC-20 |
| Only the vault can mint or burn shares; only the loan can distribute | `security/access.test.ts` |
| Only the lien holder can release a lien; only the updater can write prices | access, oracle |
| A second pledge of the same NFT reverts `AlreadyEncumbered` | `security/doublePledge.test.ts` |
| A borrower cannot move escrowed collateral | doublePledge |
| Stale oracle blocks `activate` and `checkCovenant` | `security/oracle.test.ts` |
| Accumulator invariant under random distribute, transfer and claim | `security/accumulator.fuzz.test.ts` |
| Funding cap, minimum ticket, overpayment rejected | access |
| Auction slippage, single settlement | `integration/defaultFlow.test.ts` |

**Static analysis:** Slither 0.11.6 reported 30 findings, none High or Critical. One real bug was
fixed: `mintAsset` now rejects `residualBps > 10_000`, which would otherwise underflow the
valuation. The rest were accepted with reasons: intended rounding in the valuation formula,
exact-zero checks, `block.timestamp` use (required for deadlines and accrual), and reentrancy
warnings on functions that are already `nonReentrant` and only call trusted clones.

To re-run Slither from `contracts/`:

```bash
python3 -m venv .slither-venv
.slither-venv/bin/pip install slither-analyzer solc-select
.slither-venv/bin/solc-select install 0.8.28 && .slither-venv/bin/solc-select use 0.8.28
.slither-venv/bin/slither . --filter-paths "mocks|node_modules|test|@openzeppelin" --exclude-dependencies
```

**Coverage:** about 96% of lines in `core/` and 95% overall (targets were 90% and 85%).

## 6. Testing

138 tests across unit, integration and security suites.

- **Unit:** one file per contract and library, covering every happy path and custom error.
- **Integration:** full 12-period lifecycle with three lenders ($3M / $2M / $1M), funding failure
  and refunds, breach and cure with cash sweep, default and auction, mid-loan secondary sale, and
  missed-payment breach.
- **Security:** see Section 5.

CI (GitHub Actions) installs with a frozen lockfile, runs the contract tests and builds the
frontend on every push and pull request.

## 7. Gas and cost

Measured on the Hardhat EVM with `pnpm gas:report`. Assumptions: ETH $3,000, L1 gas 5 gwei,
Base L2 execution gas 0.05 gwei plus 15% for L1 data. These are estimates, not live fees.

| Action | Gas | L1 (USD) | Base L2 (USD) |
|---|---:|---:|---:|
| `mintAsset` | 198,403 | $2.98 | $0.03 |
| `createLoan` | 940,635 | $14.11 | $0.16 |
| `deposit` | 182,979 | $2.74 | $0.03 |
| `activate` | 204,376 | $3.07 | $0.04 |
| `payRevenue` | 271,801 | $4.08 | $0.05 |
| `claim` | 102,306 | $1.53 | $0.02 |
| `checkCovenant` | 101,952 | $1.53 | $0.02 |
| `list` (market) | 202,245 | $3.03 | $0.03 |
| `buy` (market) | 200,304 | $3.00 | $0.03 |
| `declareDefault` | 199,511 | $2.99 | $0.03 |
| `buyCollateral` | 149,294 | $2.24 | $0.03 |

**Headline:** a full 12-period loan with 3 lenders (mint, create, 3 deposits, activate,
12 revenue payments, 3 claims) uses about 5.46M gas: **$81.91 on L1 vs $0.94 on Base**.

## 8. How to run

### Prerequisites

- Node.js 22+
- pnpm 11 (`corepack enable`)

### Install, compile, test

```bash
pnpm install
pnpm compile
pnpm test
```

### Run the full demo locally

Terminal A, keep the local chain running:

```bash
pnpm node
```

Terminal B, deploy, seed a demo loan and start the UI:

```bash
pnpm deploy:local
pnpm demo:seed
pnpm frontend:dev
```

Open http://localhost:5173. `deploy:local` writes `contracts/deployments/localhost.json`, which
the frontend reads. If you change a contract ABI, run `pnpm --filter frontend sync-abis`.

`demo:seed` mints a $10M H100 cluster, creates a $6M loan at 11% APR, funds it from three lenders
($3M / $2M / $1M), activates it and moves the chain forward one period. For the demo,
`periodLength` is 5 minutes and `curePeriod` is 3 minutes.

### Demo accounts

Switch accounts with the wallet selector in the top right. These are Hardhat's default test
accounts.

| Index | Role |
|---|---|
| 0 | Deployer, registrar, oracle updater |
| 1 | Borrower |
| 2, 3, 4 | Lenders A, B, C |
| 5 | GPU customer |
| 6 | Investor D (secondary buyer) |
| 7 | Liquidator (any account can buy at auction) |

### Demo walkthrough

1. **Dashboard:** the seeded loan is Active, $6M principal, 60% LTV, 100% funded.
2. **Revenue** (GPU customer): on the loan page, pay 700,000. The waterfall chart shows
   interest, $500k principal, $100k reserve and the remainder to the borrower.
3. **Claim** (Lender A): pending income drops to zero and arrives in the wallet.
4. **Secondary sale:** as Lender A on Market, list 1M shares at $0.99; switch to Investor D and
   buy. The holder table updates.
5. **Stress** (Deployer): on Oracle admin, set the GPU index to 50%. LTV rises above the 80% limit.
6. **Breach:** on the loan page, click Check covenant. The loan enters Breach and the cure
   countdown starts.
7. **Default:** on Oracle admin, click +3 min (cure), then Declare default on the loan page. The
   reserve goes to holders and the auction opens at 120% of principal.
8. **Auction:** advance time (for example several hours) and buy the collateral as any account.
   The max price field defaults to the live quote plus 1%. The loan closes and the proceeds
   appear as pending income for each holder in proportion to their shares.

### Useful scripts

| Command | Purpose |
|---|---|
| `pnpm test` | Contract tests |
| `pnpm coverage` | Coverage report |
| `pnpm gas:report` | Print the gas and cost table above |
| `pnpm frontend:build` | Production build of the UI |

### Optional: Sepolia

Copy `contracts/.env.example` to `contracts/.env`, set `SEPOLIA_RPC_URL` and `DEPLOYER_KEY`, then:

```bash
cd contracts
npx hardhat run scripts/deploy.ts --network sepolia
```

Never commit `.env`. A Sepolia deployment is not required for the local demo.

## 9. Repository layout

```
contracts/
  contracts/   core/, registry/, oracle/, market/, libraries/, interfaces/, mocks/
  test/        unit/, integration/, security/, helpers/
  scripts/     deploy.ts, demo-seed.ts, gas-report.ts
  deployments/ <network>.json written by deploy.ts
frontend/
  src/pages/       Dashboard, CreateLoan, LoanDetail, Market, OracleAdmin
  src/components/  LtvGauge, FundingBar, WaterfallChart, StatusBadge, ...
.github/workflows/ci.yml
```

## 10. Limitations and future work

- **Trusted roles:** the registrar and oracle updater are trusted. Production would use multiple
  appraisers or an oracle network, with delayed governance on parameter changes.
- **Fixed auction parameters:** the 120% start, 60% floor and 24-hour duration should be set per
  asset type. There is no rule yet for an auction that gets no buyer.
- **Off-chain enforcement:** the NFT is a claim about a physical GPU cluster, not legal title.
  Custody, repossession, identity checks and securities compliance stay off-chain. A transfer
  allowlist on shares is a natural next step.
- **Timestamps:** deadlines and accrual use `block.timestamp`, so small validator time skew is
  accepted.
- **Branch coverage** in `core/` is lower than line coverage; most uncovered branches are error
  paths.

## 11. Contributions

**Shyamak Danavale** designed and built the CollateralOS lending architecture: collateral
registry, oracle valuation, loan state machine, tokenized shares and accumulator, payment
waterfall, secondary market, frontend, deployment and demo tooling.

**Saurabh Mokashi** designed and built the Dutch-auction recovery: the pricing library,
permissionless settlement, auction security and integration tests, the frontend auction panel,
gas-report integration and the CI workflow.

## References

1. [ERC-20 Token Standard](https://eips.ethereum.org/EIPS/eip-20)
2. [ERC-721 Non-Fungible Token Standard](https://eips.ethereum.org/EIPS/eip-721)
3. [ERC-1167 Minimal Proxy Contract](https://eips.ethereum.org/EIPS/eip-1167)
4. [OpenZeppelin Access Control](https://docs.openzeppelin.com/contracts/5.x/access-control)
5. [OpenZeppelin ReentrancyGuard](https://docs.openzeppelin.com/contracts/5.x/api/utils#ReentrancyGuard)
6. [Sky Protocol, Collateral Liquidation](https://developers.skyeco.com/protocol/vaults/collateral-liquidation/)
