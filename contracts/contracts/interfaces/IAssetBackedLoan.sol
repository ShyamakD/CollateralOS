// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IAssetBackedLoan
/// @notice Core loan state machine: funding, accrual, covenant, waterfall, default.
/// @dev See README.md (Design).
interface IAssetBackedLoan {
    enum Status {
        Funding,
        Cancelled,
        Active,
        Breach,
        Defaulted,
        Repaid,
        Closed
    }

    enum BreachReason {
        LTV,
        MISSED_PAYMENT
    }

    event LoanActivated();
    event FundingCancelled();
    event Repayment(address indexed payer, uint256 interest, uint256 principal);
    event WaterfallExecuted(
        uint256 amount,
        uint256 toInterest,
        uint256 toPrincipal,
        uint256 toReserve,
        uint256 toBorrower,
        uint256 toPrepay
    );
    event CovenantBreached(uint256 ltvBps, BreachReason reason);
    event BreachCured(uint256 ltvBps);
    event LoanDefaulted();
    event LoanRepaid();

    function activate() external;

    function cancelFunding() external;

    function payRevenue(uint256 amount) external;

    function repay(uint256 amount) external;

    function checkCovenant() external returns (Status);

    function declareDefault() external;

    function status() external view returns (Status);

    function outstandingPrincipal() external view returns (uint256);

    function accruedInterest() external view returns (uint256);

    function currentLtvBps() external view returns (uint256);

    function nextDueDate() external view returns (uint64);

    function scheduledPrincipalDue() external view returns (uint256);

    function reserveBalance() external view returns (uint256);

    function cureDeadline() external view returns (uint64);
}
