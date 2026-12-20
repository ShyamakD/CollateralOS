// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title DutchAuctionMath
/// @notice Linear price decay with a hard reserve-price floor.
library DutchAuctionMath {
    error InvalidAuctionParameters();

    function currentPrice(
        uint256 startPrice,
        uint256 reservePrice,
        uint64 startedAt,
        uint64 duration,
        uint256 timestamp
    ) internal pure returns (uint256) {
        if (startPrice < reservePrice || duration == 0) revert InvalidAuctionParameters();
        if (timestamp <= startedAt) return startPrice;

        uint256 elapsed = timestamp - startedAt;
        if (elapsed >= duration) return reservePrice;

        uint256 discount = ((startPrice - reservePrice) * elapsed) / duration;
        return startPrice - discount;
    }
}
