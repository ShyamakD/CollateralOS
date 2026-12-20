// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ICollateralRegistry
/// @notice ERC-721 registry of physical collateral assets with lien tracking.
/// @dev See README.md (Design).
interface ICollateralRegistry {
    struct Asset {
        bytes32 assetType; // keccak256("GPU_H100"), keccak256("REAL_ESTATE"), ...
        string externalId; // e.g. cluster serial / parcel ID
        uint256 purchaseValue; // USDC 6dp
        uint64 acquiredAt;
        uint64 usefulLife; // seconds, for straight-line depreciation
        uint16 residualBps; // value floor as % of purchase value
        bytes32 docHash; // hash of off-chain appraisal / invoice
    }

    event AssetMinted(
        uint256 indexed tokenId,
        address indexed owner,
        bytes32 indexed assetType,
        uint256 purchaseValue
    );
    event LienSet(uint256 indexed tokenId, address indexed loan);
    event LienReleased(uint256 indexed tokenId, address indexed loan);

    error AlreadyEncumbered();
    error Encumbered();

    function mintAsset(address owner, Asset calldata a) external returns (uint256 tokenId);

    function getAsset(uint256 tokenId) external view returns (Asset memory);

    function setLien(uint256 tokenId, address loan) external;

    function releaseLien(uint256 tokenId) external;

    function lienHolder(uint256 tokenId) external view returns (address);

    function registerLoan(address loan) external;
}
