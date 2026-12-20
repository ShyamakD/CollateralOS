// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IShareMarket
/// @notice Intent-only secondary market for loan shares (no escrow).
/// @dev See README.md (Design).
interface IShareMarket {
    struct Listing {
        address seller;
        address shareToken;
        uint256 amount;
        uint256 pricePerShare; // USDC 6dp per 1 whole share (1e6 units)
        bool active;
    }

    event Listed(
        uint256 indexed id,
        address indexed seller,
        address indexed shareToken,
        uint256 amount,
        uint256 pricePerShare
    );
    event Bought(uint256 indexed id, address indexed buyer, uint256 amount, uint256 totalPrice);
    event Cancelled(uint256 indexed id, address indexed seller);

    error ListingUnfillable();

    function list(address shareToken, uint256 amount, uint256 pricePerShare) external returns (uint256 id);

    function buy(uint256 id, uint256 amount) external;

    function cancel(uint256 id) external;

    function listingsFor(address shareToken) external view returns (Listing[] memory);
}
