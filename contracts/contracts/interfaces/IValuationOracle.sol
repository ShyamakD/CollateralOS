// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IValuationOracle
/// @notice Market index per asset type plus depreciation-aware collateral valuation.
/// @dev See README.md (Design).
interface IValuationOracle {
    event MarketIndexUpdated(bytes32 indexed assetType, uint16 indexBps, uint64 timestamp);

    error StalePrice();

    function setMarketIndex(bytes32 assetType, uint16 indexBps) external;

    function marketIndex(bytes32 assetType) external view returns (uint16 indexBps, uint64 updatedAt);

    function valueOf(address registry, uint256 tokenId) external view returns (uint256 usdcValue);

    function maxStaleness() external view returns (uint64);
}
