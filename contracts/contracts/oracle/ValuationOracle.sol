// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ICollateralRegistry} from "../interfaces/ICollateralRegistry.sol";
import {IValuationOracle} from "../interfaces/IValuationOracle.sol";

/// @title ValuationOracle
/// @notice Market index per asset type plus depreciation-aware collateral valuation.
/// @dev See README.md (Design).
contract ValuationOracle is AccessControl, IValuationOracle {
    bytes32 public constant UPDATER_ROLE = keccak256("UPDATER_ROLE");

    uint16 private constant BPS = 10_000;
    uint64 private constant DEFAULT_MAX_STALENESS = 1 days;

    struct Index {
        uint16 indexBps;
        uint64 updatedAt;
    }

    mapping(bytes32 => Index) private _marketIndex;

    uint64 private _maxStaleness;

    /// @dev Emitted by the admin setter required by Section 5.3. The getter is
    ///      frozen in IValuationOracle; the setter is documented in CR-2.
    event MaxStalenessUpdated(uint64 maxStaleness);

    constructor() {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _maxStaleness = DEFAULT_MAX_STALENESS;
    }

    /// @inheritdoc IValuationOracle
    function setMarketIndex(
        bytes32 assetType,
        uint16 indexBps
    ) external override onlyRole(UPDATER_ROLE) {
        uint64 timestamp = uint64(block.timestamp);
        _marketIndex[assetType] = Index({indexBps: indexBps, updatedAt: timestamp});
        emit MarketIndexUpdated(assetType, indexBps, timestamp);
    }

    /// @inheritdoc IValuationOracle
    function marketIndex(
        bytes32 assetType
    ) external view override returns (uint16 indexBps, uint64 updatedAt) {
        Index memory index = _marketIndex[assetType];
        return (index.indexBps, index.updatedAt);
    }

    /// @inheritdoc IValuationOracle
    function valueOf(
        address registry,
        uint256 tokenId
    ) external view override returns (uint256 usdcValue) {
        ICollateralRegistry.Asset memory asset = ICollateralRegistry(registry).getAsset(tokenId);
        Index memory index = _marketIndex[asset.assetType];

        if (block.timestamp > uint256(index.updatedAt) + _maxStaleness) revert StalePrice();

        uint256 age = block.timestamp > asset.acquiredAt ? block.timestamp - asset.acquiredAt : 0;
        if (age > asset.usefulLife) age = asset.usefulLife;

        // deprFactor = 10_000 - (10_000 - residualBps) * age / usefulLife.
        // A zero useful life is treated as fully depreciated to the residual.
        uint256 deprFactor = asset.usefulLife == 0
            ? asset.residualBps
            : BPS - (uint256(BPS - asset.residualBps) * age) / asset.usefulLife;

        usdcValue = (asset.purchaseValue * deprFactor) / BPS;
        usdcValue = (usdcValue * index.indexBps) / BPS;
    }

    /// @inheritdoc IValuationOracle
    function maxStaleness() external view override returns (uint64) {
        return _maxStaleness;
    }

    /// @notice Admin setter for the freshness window. Defaults to one day.
    function setMaxStaleness(uint64 newMaxStaleness) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _maxStaleness = newMaxStaleness;
        emit MaxStalenessUpdated(newMaxStaleness);
    }
}
