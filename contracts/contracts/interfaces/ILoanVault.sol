// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ILoanVault
/// @notice Lender funding, refunds, reward-per-share distributions, claims and recovery.
/// @dev Section 5.7 of docs/TECH_PLAN.md. Do not add functions without a change request.
interface ILoanVault {
    event Deposited(address indexed lender, uint256 amount);
    event Refunded(address indexed lender, uint256 amount);
    event Distributed(uint256 amount, uint256 accPerShare);
    event Claimed(address indexed user, uint256 amount);
    event Liquidated(address indexed buyer, uint256 price);
    event AuctionStarted(uint256 startPrice, uint256 reservePrice, uint64 startedAt, uint64 duration);
    event AuctionPurchased(address indexed buyer, uint256 price, uint256 maxPrice);

    function deposit(uint256 amount) external;

    function refund() external;

    function releaseToBorrower() external;

    function distribute(uint256 amount) external;

    function claim() external returns (uint256);

    function pending(address user) external view returns (uint256);

    function beforeShareTransfer(address from, address to) external;

    function afterShareTransfer(address from, address to) external;

    function onDefault() external;

    /// @notice Backwards-compatible alias for buyCollateral. The argument is the
    ///         buyer's maximum acceptable price, not an administrator-set sale price.
    function liquidate(uint256 maxPrice) external;

    function buyCollateral(uint256 maxPrice) external;

    function currentAuctionPrice() external view returns (uint256);

    function totalRaised() external view returns (uint256);

    function fundingProgressBps() external view returns (uint256);
}
