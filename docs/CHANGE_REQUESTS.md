# Change Requests

Interface changes that must be approved before they are applied to the frozen files in
`contracts/contracts/interfaces/`. Until then the implementations work around the gap.

## CR-1: Loan must expose `vault()` for encumbered transfers

**Requested by:** WS1 (CollateralRegistry)
**Affects:** `IAssetBackedLoan` (or a separate minimal interface)
**Status:** WS2 added `vault()` to `AssetBackedLoan`; the interface file is unchanged.

Section 5.2 requires an encumbered NFT to move only to or from its lien holder or that loan's
vault. The registry therefore needs to read the vault address from the loan. `IAssetBackedLoan`
does not currently declare a getter.

**Assumption used in CollateralRegistry.sol:**

```solidity
interface ILoanVaultView {
    function vault() external view returns (address);
}
```

The registry performs a low-level staticcall to `loan.vault()`. If the getter is missing or the
call fails, the vault is treated as `address(0)` and only transfers to or from the lien holder are
allowed. WS2 must add `function vault() external view returns (address);` to the loan
implementation (it can live on the contract without changing `IAssetBackedLoan`).

**WS2 status:** Done. `AssetBackedLoan` exposes `address public vault`.

## CR-2: IValuationOracle is missing the admin max-staleness setter

**Requested by:** WS1 (ValuationOracle)
**Affects:** `IValuationOracle`

Section 5.3 says `maxStaleness` is "default 1 days, admin-settable", but the frozen interface only
declares the getter. `ValuationOracle` adds:

```solidity
function setMaxStaleness(uint64 newMaxStaleness) external; // DEFAULT_ADMIN_ROLE
event MaxStalenessUpdated(uint64 maxStaleness);
```

No existing signature changes. If the interface is updated, the setter and event should be moved
into it.

## CR-3: Extra implementation errors for invalid inputs

**Requested by:** WS1 (CollateralRegistry)
**Affects:** none (implementation-only, interface unchanged)

`ICollateralRegistry` only declares `AlreadyEncumbered` and `Encumbered`. The registry adds two
errors for inputs the interface does not cover:

```solidity
error InvalidLoan();   // setLien/registerLoan with address(0)
error NotLienHolder(); // releaseLien by anyone except the current lien holder
```

These can be promoted to the interface in a future revision if the team wants one canonical error
list.

## Tooling note: `valueOf` collides with `Object.prototype.valueOf`

**Affects:** tests and frontend, not the contract

`IValuationOracle.valueOf` is part of the frozen interface, but in JavaScript and TypeScript an
ethers contract proxy resolves `.valueOf` to `Object.prototype.valueOf`, which returns the contract
object instead of calling the Solidity function. Call it explicitly:

```ts
const value = await oracle.getFunction("valueOf")(registryAddress, tokenId);
```

The WS1 tests use this pattern. Frontend code must do the same.


## CR-4: Missed-payment interest wording (Section 5.5)

**Requested by:** WS2 (AssetBackedLoan)
**Affects:** docs/TECH_PLAN.md Section 5.5 (clarification; no interface change)

Continuous per-second accrual means `accruedInterest() > 0` almost always after a due date, even
when interest due at that date was paid. Treating "accrued interest older than the due date is
unpaid" as `interestAccrued > 0` would false-trigger `MISSED_PAYMENT`.

**WS2 behavior:** `MISSED_PAYMENT` uses the principal schedule only: for the largest `k` with
`now > dueDate(k) + gracePeriod`, breach if `principalPaid < principal * k / numPeriods`.

**Proposal:** clarify Section 5.5 to match principal-schedule detection, or define a per-period
interest snapshot at each `dueDate(k)`.

## CR-5: Compiler 0.8.28 with evmVersion cancun

**Requested by:** WS1
**Affects:** `contracts/hardhat.config.ts` (Section 2 pins 0.8.24)

OpenZeppelin 5.6.1 `Bytes.sol` uses the `mcopy` opcode, which solc 0.8.24 rejects. The config
now compiles with solc 0.8.28 and `evmVersion: "cancun"`. Contract pragmas stay `^0.8.24`.
**Status:** Approved by owner.

## CR-6: `repay(type(uint256).max)` means full payoff (Aave convention)

**Requested by:** WS2 (AssetBackedLoan)
**Affects:** `IAssetBackedLoan.repay` semantics (docs/TECH_PLAN.md Section 5.5); signature unchanged
**Status:** Approved by owner.

`repay(uint256 amount)` treats `amount == type(uint256).max` as "pay the full current debt".
On that path the loan accrues first, then pulls exactly `interestAccrued + outstandingPrincipal`
via `safeTransferFrom` (never the approved allowance), applies interest then principal, and
completes repayment in the same transaction via `_tryCompleteRepayment` (lien released, NFT
returned, leftover reserve to borrower, status `Repaid`).

Any finite amount above debt still reverts `Overpayment()`. `amount == 0` still reverts
`ZeroAmount()`. Exact-amount same-transaction payoff (e.g. via `RepayHelper`) remains valid.

## CR-7: Reject `residualBps` above 10_000 on mint

**Requested by:** WS3 (security)
**Affects:** none (implementation-only on `CollateralRegistry`; interface unchanged)
**Status:** Applied.

`mintAsset` previously stored any `uint16` residual. Values above `10_000` make
`ValuationOracle.valueOf` underflow on `10_000 - residualBps`. The registry now reverts
`InvalidResidualBps()` when `a.residualBps > 10_000`. Exact `10_000` (no depreciation) remains
valid.

## CR-8: Expose listing ids alongside `listingsFor`

**Requested by:** WS3 (market)
**Affects:** none (implementation-only on `ShareMarket`; `IShareMarket` unchanged)
**Status:** Approved by owner.

`listingsFor(address shareToken)` returns `Listing` structs without their ids, so a frontend
cannot call `buy(id)` or `cancel(id)` for a listing it just read. `ShareMarket` adds:

```solidity
function listingIdsFor(address shareToken) external view returns (uint256[] memory);
```

The returned ids are in the same order as the entries from `listingsFor`, including inactive
listings. If approved, the function should be promoted to `IShareMarket` in a future interface
revision.

## CR-9: Permissionless Dutch-auction collateral recovery

**Requested by:** Saurabh Mokashi
**Affects:** `ILoanVault`, `LoanVault`, default-flow tests, frontend recovery UI
**Status:** Implemented for review.

The original `liquidate(uint256 price)` gave a privileged liquidator both exclusive execution
rights and control over the sale price. After default, the vault now starts a 24-hour linear
Dutch auction automatically. The starting price is 120% of outstanding principal and the reserve
floor is 60%. Any address can buy the collateral at the current price, and the buyer supplies a
maximum acceptable price as slippage protection.

New interface surface:

```solidity
event AuctionStarted(uint256 startPrice, uint256 reservePrice, uint64 startedAt, uint64 duration);
event AuctionPurchased(address indexed buyer, uint256 price, uint256 maxPrice);

function buyCollateral(uint256 maxPrice) external;
function currentAuctionPrice() external view returns (uint256);
```

`liquidate(uint256)` remains as a backwards-compatible alias, but its argument is now a maximum
acceptable price. The actual payment is always calculated on-chain from elapsed time. Auction
proceeds continue through the existing reward-per-share accumulator.
