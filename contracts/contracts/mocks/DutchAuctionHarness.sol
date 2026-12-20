// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DutchAuctionMath} from "../libraries/DutchAuctionMath.sol";

contract DutchAuctionHarness {
    function currentPrice(
        uint256 startPrice,
        uint256 reservePrice,
        uint64 startedAt,
        uint64 duration,
        uint256 timestamp
    ) external pure returns (uint256) {
        return DutchAuctionMath.currentPrice(startPrice, reservePrice, startedAt, duration, timestamp);
    }
}
