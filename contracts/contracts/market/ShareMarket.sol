// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IShareMarket} from "../interfaces/IShareMarket.sol";

/// @title ShareMarket
/// @notice Intent-only secondary market for loan shares. Shares stay with the seller until a buy.
/// @dev See README.md (Design). No escrow: listings record intent and buy settles atomically.
contract ShareMarket is IShareMarket, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant PRICE_PRECISION = 1e6;

    IERC20 public immutable usdc;

    uint256 private _nextId;
    mapping(uint256 => Listing) private _listings;
    mapping(address => uint256[]) private _listingIds;

    error NotSeller();
    error InactiveListing();
    error ZeroAmount();
    error ZeroPrice();
    error ExceedsListing();

    constructor(address usdc_) {
        usdc = IERC20(usdc_);
    }

    function list(address shareToken, uint256 amount, uint256 pricePerShare) external returns (uint256 id) {
        if (amount == 0) revert ZeroAmount();
        if (pricePerShare == 0) revert ZeroAmount();

        id = ++_nextId;
        _listings[id] = Listing({
            seller: msg.sender,
            shareToken: shareToken,
            amount: amount,
            pricePerShare: pricePerShare,
            active: true
        });
        _listingIds[shareToken].push(id);

        emit Listed(id, msg.sender, shareToken, amount, pricePerShare);
    }

    function buy(uint256 id, uint256 amount) external nonReentrant {
        Listing storage listing = _listings[id];
        if (!listing.active) revert InactiveListing();
        if (amount == 0) revert ZeroAmount();
        if (amount > listing.amount) revert ExceedsListing();

        address seller = listing.seller;
        address shareToken = listing.shareToken;
        uint256 totalPrice = (amount * listing.pricePerShare) / PRICE_PRECISION;
        if (totalPrice == 0) revert ZeroPrice();

        IERC20 shares = IERC20(shareToken);
        if (shares.balanceOf(seller) < amount) revert ListingUnfillable();
        if (shares.allowance(seller, address(this)) < amount) revert ListingUnfillable();

        listing.amount -= amount;
        if (listing.amount == 0) {
            listing.active = false;
        }

        shares.safeTransferFrom(seller, msg.sender, amount);
        usdc.safeTransferFrom(msg.sender, seller, totalPrice);

        emit Bought(id, msg.sender, amount, totalPrice);
    }

    function cancel(uint256 id) external {
        Listing storage listing = _listings[id];
        if (!listing.active) revert InactiveListing();
        if (listing.seller != msg.sender) revert NotSeller();

        listing.active = false;
        listing.amount = 0;

        emit Cancelled(id, msg.sender);
    }

    function listingsFor(address shareToken) external view returns (Listing[] memory result) {
        uint256[] storage ids = _listingIds[shareToken];
        result = new Listing[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            result[i] = _listings[ids[i]];
        }
    }

    function listingIdsFor(address shareToken) external view returns (uint256[] memory) {
        return _listingIds[shareToken];
    }
}
