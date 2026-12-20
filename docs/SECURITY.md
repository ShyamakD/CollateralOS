# Security

Static analysis, Section 7 security suite, and coverage for CollateralOS contracts.
Run from `contracts/`. Slither was executed with a local venv (`pip install slither-analyzer`).

Command:

```bash
python3 -m venv .slither-venv
.slither-venv/bin/pip install slither-analyzer solc-select
.slither-venv/bin/solc-select install 0.8.28 && .slither-venv/bin/solc-select use 0.8.28
.slither-venv/bin/slither . --filter-paths "mocks|node_modules|test|@openzeppelin" --exclude-dependencies
```

Date of run: 2026-12-12. Analyzer: slither-analyzer 0.11.6. Scope: `core/`, `registry/`, `oracle/`, `libraries/` (mocks and OZ filtered).

---

## Coverage (`npx hardhat coverage`)

| Scope | Lines | Stmts | Branches | Funcs |
|---|---|---|---|---|
| `core/` | **96.67%** | 93.49% | 63.13% | 92.98% |
| All files | **95.71%** | 92.64% | 69.67% | 91.35% |

Targets from TECH_PLAN Section 7: core 90%+ lines, overall 85%+ lines. Both met.

Notable file lines: `AssetBackedLoan` 95%, `LoanVault` 100%, `LoanFactory` 95.24%, `LoanShareToken` 100%, `CollateralRegistry` 100%, `ValuationOracle` 100%.

---

## Security suite (Section 7)

| Requirement | Where | Status |
|---|---|---|
| Reentrancy on `claim`, `refund`, `payRevenue` | `test/security/reentrancy.test.ts` + `mocks/ReentrantToken.sol` | Pass |
| Reentrancy on `ShareMarket.buy` | same file | Pass |
| Dutch-auction slippage, single settlement, reentrancy | default-flow + reentrancy suites | Pass |
| Anyone may repay on behalf; credited correctly | `test/security/access.test.ts` | Pass |
| Non-vault `mint` / `burn` | access | Pass |
| Non-loan `distribute` | access | Pass |
| Non-lienHolder `releaseLien` | access | Pass |
| Non-updater oracle write | access + oracle | Pass |
| Double pledge / second `createLoan` -> `AlreadyEncumbered` | `doublePledge.test.ts` | Pass |
| Borrower cannot transfer escrowed NFT | doublePledge | Pass |
| Stale oracle on `checkCovenant` / `activate` | `oracle.test.ts` | Pass |
| Accumulator fuzz invariant | `accumulator.fuzz.test.ts` | Pass |
| Funding cap / `minTicket` | access | Pass |
| Overpayment rejected | access | Pass |

---

## Code fix applied (CR-7)

`CollateralRegistry.mintAsset` now reverts `InvalidResidualBps()` when `residualBps > 10_000`. Without this check, `ValuationOracle.valueOf` underflows on `10_000 - residualBps`. Documented in `docs/CHANGE_REQUESTS.md` as CR-7. Covered by unit test.

---

## Slither triage (30 findings)

No High or Critical findings. No code changes required beyond CR-7.

### Medium

| Detector | Location | Resolution |
|---|---|---|
| `divide-before-multiply` | `ValuationOracle.valueOf` | **Accepted.** Spec formula is `purchaseValue * deprFactor / 10_000 * indexBps / 10_000` (TECH_PLAN 5.3). Truncation is intentional and unit-tested. |
| `incorrect-equality` (x4) | `_hasMissedPayment` (`activatedAt == 0`), `claim` / `refund` (`amount`/`bal == 0`), `_tryCompleteRepayment` (debt == 0) | **False positive.** Exact zero is the correct domain check for unset timestamps and cleared balances/debt. |
| `reentrancy-no-eth` | `AssetBackedLoan.payRevenue`, `repay` | **Accepted.** Both are `nonReentrant`. External calls are to the paired vault / registry. Covenant status updates after those calls cannot be exploited under the guard. Covered by malicious ERC-20 reentrancy tests. |
| `reentrancy-no-eth` | `LoanVault.refund` | **Accepted.** Function is `nonReentrant`. `shareToken.burn` is a trusted clone that only invokes vault share hooks. |

### Low

| Detector | Location | Resolution |
|---|---|---|
| `reentrancy-benign` (x6) | `liquidate`, `payRevenue`, `repay`, `declareDefault`, `_tryCompleteRepayment`, `createLoan` | **Accepted.** Guards and/or trusted clone / registry callees. No ETH held; state either set before calls (`closed = true` in `liquidate`) or protected by `nonReentrant`. |
| `reentrancy-events` | `LoanFactory.createLoan` | **Accepted.** Event after initialize / lien / escrow; clones are trusted implementations. |
| `missing-zero-check` (x3) | `LoanVault.initialize` (`loan_`, `borrower_`, `registry_`) | **Accepted.** Factory is the only production initializer and already rejects zero addresses for implementations and dependencies. Demo clones are not user-facing. |
| `timestamp` (x10) | Loan deadlines, accrual, cure, oracle staleness | **Accepted.** Protocol semantics require `block.timestamp` (funding deadline, cure, staleness, interest). Miner skew is an accepted demo/L1 limitation. |

### Informational

| Detector | Location | Resolution |
|---|---|---|
| `low-level-calls` | `CollateralRegistry._vaultOf` | **Accepted.** Intentional `staticcall` to read `loan.vault()` with safe fallback to `address(0)` (CR-1). |
| `missing-inheritance` | `AssetBackedLoan` vs `ILoanCloseCallback` | **False positive / accepted.** `markClosed` is implemented on the loan; the callback interface lives next to the vault for a narrow compile-time type. Behavior matches the design. |

---

## Known gaps

1. Branch coverage on `core/` is ~63% before the Dutch-auction contribution is included in a new coverage run. Extra branches are mostly error paths and edge statuses.
2. Trusted registrar and oracle-updater roles remain demo assumptions; see TECH_PLAN Section 13.
3. Auction start and reserve ratios are fixed constants. Production deployment should make them asset-specific risk parameters with delayed governance changes.
