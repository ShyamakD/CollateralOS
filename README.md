# CollateralOS

Programmable asset-backed lending with tokenized loan shares. A borrower pledges an asset (demo: an H100 GPU cluster), lenders fund the loan and receive ERC-20 shares, revenue runs through a payment waterfall, and an oracle plus depreciation track LTV covenants. Shares can trade on a simple secondary market.

Course project: CS-GY 9223 Intro to Blockchain, Fall 2026.

Contributors: Shyamak Danavale and Saurabh Mokashi.

Defaulted collateral is recovered through a permissionless linear Dutch auction. The price falls
from 120% of outstanding principal to a 60% reserve floor over 24 hours. Buyers set a maximum
acceptable price, and the proceeds are distributed pro rata to loan-share holders.

## Architecture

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

Implementations are deployed once; each loan is three EIP-1167 clones (`AssetBackedLoan`, `LoanVault`, `LoanShareToken`). Demo currency is `MockUSDC` (6 decimals, open mint).

## Setup

```bash
pnpm install
pnpm --filter @collateralos/contracts compile
```

## Tests

```bash
pnpm test
# or
pnpm --filter @collateralos/contracts test
```

## Local node, deploy, seed

```bash
# Terminal A: keep the node running while you deploy / seed / use the UI
cd contracts && npx hardhat node

# Terminal B
cd contracts
npx hardhat run scripts/deploy.ts --network localhost
npx hardhat run scripts/demo-seed.ts --network localhost
```

`deploy.ts` writes `contracts/deployments/localhost.json` in the shape expected by `frontend/src/config/contracts.ts`. `demo-seed.ts` runs Section 8 steps 1 to 4 (mint asset, set oracle, create loan, fund and activate) with `periodLength = 5 minutes` and `curePeriod = 3 minutes`.

Hardhat account labels (see frontend account switcher): 0 deployer/registrar/oracle, 1 borrower, 2 to 4 lenders A to C, 5 GPU customer, 6 investor D, 7 liquidator.

## Frontend

```bash
pnpm --filter frontend sync-abis   # after contract ABI changes
pnpm --filter frontend dev
```

Open the Vite URL, switch accounts in the UI, and continue the live demo from Section 8 step 5 (revenue, market, breach / cure or default).

Production build check:

```bash
pnpm --filter frontend build
```

## Gas report

```bash
cd contracts && npx hardhat run scripts/gas-report.ts
```

Writes `docs/GAS.md` with per-action gas and L1 vs Base L2 USD estimates under documented assumptions.

## Sepolia (optional)

Do not commit secrets. Copy `.env.example` to `contracts/.env` and set `SEPOLIA_RPC_URL` and `DEPLOYER_KEY`.

```bash
cd contracts
npx hardhat run scripts/deploy.ts --network sepolia
```

This repo does not require a Sepolia deploy for local demo. Document the resulting `contracts/deployments/sepolia.json` if you publish one.

## Package scripts

| Script | Where | Purpose |
|---|---|---|
| `pnpm test` | root | Contract tests |
| `pnpm compile` | root | Compile contracts |
| `pnpm deploy:local` | root | Deploy to localhost node |
| `pnpm demo:seed` | root | Seed demo loan on localhost |
| `pnpm gas:report` | root | Regenerate `docs/GAS.md` |

## Docs

- `docs/TECH_PLAN.md`: source of truth for interfaces and workstreams
- `docs/CHANGE_REQUESTS.md`: approved interface gaps
- `docs/SECURITY.md`: Slither and security notes
- `docs/GAS.md`: gas and cost table
- `docs/DUTCH_AUCTION_REPORT.md`: two-page contribution report and references
