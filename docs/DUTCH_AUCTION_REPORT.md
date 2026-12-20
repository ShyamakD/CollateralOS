# Permissionless Dutch-Auction Recovery for CollateralOS

**Course:** CS-GY 9223 Intro to Blockchain, Fall 2026  
**Group:** Shyamak Danavale and Saurabh Mokashi

## 1. Motivation

CollateralOS represents physical collateral as an ERC-721 token, funds loans through transferable
ERC-20 shares, and distributes borrower payments to lenders using a reward-per-share accumulator.
The original default flow moved the collateral NFT into the loan vault, after which an address with
`LIQUIDATOR_ROLE` called `liquidate(price)`. The caller supplied the final sale price directly.

That mechanism was useful for demonstrating recovery, but it introduced two centralization
assumptions. First, only an administrator-selected address could buy the defaulted collateral.
Second, the same address selected the price. A compromised or dishonest liquidator could choose a
low price and reduce lender recovery. The system also provided no transparent price-discovery rule
that lenders or buyers could verify before submitting a transaction.

This contribution replaces administrator-priced liquidation with a permissionless linear Dutch
auction. The auction begins automatically when the loan defaults. Any address can purchase the
collateral, while the contract determines the price from public state and elapsed block time.

## 2. Design

When `AssetBackedLoan.declareDefault()` calls `LoanVault.onDefault()`, the vault records:

- the auction start timestamp;
- a starting price equal to 120% of outstanding principal;
- a reserve price equal to 60% of outstanding principal; and
- a duration of 24 hours.

Let `S` be the starting price, `R` the reserve price, `t` elapsed seconds, and `D` the auction
duration. The live price is:

```text
P(t) = max(R, S - ((S - R) * t / D))
```

Before the auction starts, the price is `S`. During the auction it decreases linearly. At and after
the duration it remains at `R`, so the collateral can never be purchased below the documented
floor.

The pricing calculation is isolated in `DutchAuctionMath.sol`. Keeping the calculation pure makes
the economic rule easier to test and audit independently of token transfers and loan state.

## 3. Settlement and Security

A buyer calls `buyCollateral(maxPrice)`. The `maxPrice` argument is a slippage guard. If the current
on-chain auction price is higher than the buyer's limit, the transaction reverts with
`PriceAboveMaximum`. This protects a buyer when the displayed interface value differs from the
price in the mined block.

On successful settlement, the vault:

1. marks the auction closed;
2. transfers the calculated amount of MockUSDC from the buyer;
3. calls the loan to release the collateral lien and move the loan to `Closed`;
4. transfers the ERC-721 collateral to the buyer; and
5. distributes the recovery payment to loan-share holders through the existing accumulator.

The function follows checks-effects-interactions ordering and is protected by OpenZeppelin's
`ReentrancyGuard`. Setting `closed` before external token and NFT calls prevents a second sale even
if an external contract behaves unexpectedly. The legacy `liquidate(uint256)` function remains as
a compatibility alias, but its argument now means the maximum acceptable price. It cannot select
the actual sale price.

## 4. Testing

The contribution adds unit, integration, and adversarial coverage:

- starting-price behavior;
- linear decay at an intermediate timestamp;
- enforcement of the reserve floor;
- invalid parameter rejection;
- automatic auction creation on default;
- rejection when the buyer's maximum is too low;
- purchase by an address without `LIQUIDATOR_ROLE`;
- correct NFT ownership and lien release;
- rejection of a second purchase;
- proportional lender recovery; and
- malicious ERC-20 re-entry during auction settlement.

The repository's CI workflow installs the frozen pnpm dependencies, runs the Hardhat test suite,
and builds the React frontend for every push and pull request.

## 5. Frontend and Demonstration

The loan detail page now displays the starting price, current price, reserve floor, and time until
the reserve is reached. The buyer enters a maximum acceptable USDC price rather than choosing the
liquidation price. The interface explains that the quote decreases with time and that the maximum
protects the transaction from an unfavorable execution.

A demo can show the complete flow: fund and activate a loan, lower the oracle index, trigger an LTV
breach, advance past the cure period, declare default, advance the auction clock, and purchase the
NFT from an unprivileged account. The final screen shows the new NFT owner and the recovery pending
for lenders in their 3:2:1 ownership ratio.

## 6. Limitations and Future Work

The 120% start ratio, 60% reserve ratio, and 24-hour duration are fixed demonstration parameters.
A production implementation should configure them per collateral type through delayed governance.
It should also define what happens if an auction receives no buyer, incorporate independent asset
appraisals, and consider circuit breakers for faulty oracle or off-chain collateral information.

The NFT represents a claim about a physical GPU cluster, not legal title by itself. Enforcement,
custody, identity verification, and securities compliance remain off-chain concerns.

## 7. Individual Contributions

Shyamak Danavale developed the original CollateralOS lending architecture, including the collateral
registry, oracle valuation, loan state machine, tokenized shares, payment waterfall, and secondary
market. Saurabh Mokashi contributed the Dutch-auction recovery design, Solidity pricing library,
permissionless settlement changes, auction security and integration tests, frontend auction panel,
gas-report integration, CI workflow, and this technical report.

## References

1. Ethereum Improvement Proposals, [ERC-20 Token Standard](https://eips.ethereum.org/EIPS/eip-20).
2. Ethereum Improvement Proposals, [ERC-721 Non-Fungible Token Standard](https://eips.ethereum.org/EIPS/eip-721).
3. Ethereum Improvement Proposals, [ERC-1167 Minimal Proxy Contract](https://eips.ethereum.org/EIPS/eip-1167).
4. OpenZeppelin, [Access Control](https://docs.openzeppelin.com/contracts/5.x/access-control).
5. OpenZeppelin, [ReentrancyGuard](https://docs.openzeppelin.com/contracts/5.x/api/utils#ReentrancyGuard).
6. Sky Protocol, [Collateral Liquidation](https://developers.skyeco.com/protocol/vaults/collateral-liquidation/).
