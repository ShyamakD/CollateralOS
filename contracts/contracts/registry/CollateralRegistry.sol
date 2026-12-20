// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {ICollateralRegistry} from "../interfaces/ICollateralRegistry.sol";

/// @dev Minimal view used by the registry to find the vault owned by a loan.
///      Loans expose `vault()` so the vault may hold encumbered assets.
interface ILoanVaultView {
    function vault() external view returns (address);
}

/// @title CollateralRegistry
/// @notice ERC-721 registry of physical collateral assets with double-pledge protection.
/// @dev See README.md (Design).
contract CollateralRegistry is ERC721, AccessControl, ICollateralRegistry {
    bytes32 public constant REGISTRAR_ROLE = keccak256("REGISTRAR_ROLE");
    bytes32 public constant LOAN_MANAGER_ROLE = keccak256("LOAN_MANAGER_ROLE");

    /// @dev The interface only defines the pledge guards. These errors cover the
    ///      remaining invalid inputs without falling back to revert strings.
    error InvalidLoan();
    error NotLienHolder();
    error InvalidResidualBps();

    mapping(uint256 => Asset) private _assets;

    /// @inheritdoc ICollateralRegistry
    mapping(uint256 => address) public override lienHolder;

    mapping(address => bool) private _registeredLoans;

    uint256 private _nextTokenId = 1;

    constructor() ERC721("CollateralOS Asset", "COSA") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    /// @inheritdoc ICollateralRegistry
    function mintAsset(
        address owner,
        Asset calldata a
    ) external override onlyRole(REGISTRAR_ROLE) returns (uint256 tokenId) {
        if (a.residualBps > 10_000) revert InvalidResidualBps();
        tokenId = _nextTokenId++;
        _assets[tokenId] = a;
        _safeMint(owner, tokenId);
        emit AssetMinted(tokenId, owner, a.assetType, a.purchaseValue);
    }

    /// @inheritdoc ICollateralRegistry
    function getAsset(uint256 tokenId) external view override returns (Asset memory) {
        _requireOwned(tokenId);
        return _assets[tokenId];
    }

    /// @inheritdoc ICollateralRegistry
    /// @dev Callable by the loan manager (factory) or by a loan registered through
    ///      `registerLoan`. The target loan is intentionally not required to be
    ///      registered because the factory sets the lien during loan creation.
    function setLien(uint256 tokenId, address loan) external override {
        if (!hasRole(LOAN_MANAGER_ROLE, msg.sender) && !_registeredLoans[msg.sender]) {
            revert IAccessControl.AccessControlUnauthorizedAccount(msg.sender, LOAN_MANAGER_ROLE);
        }
        if (loan == address(0)) revert InvalidLoan();

        _requireOwned(tokenId);
        if (lienHolder[tokenId] != address(0)) revert AlreadyEncumbered();

        lienHolder[tokenId] = loan;
        emit LienSet(tokenId, loan);
    }

    /// @inheritdoc ICollateralRegistry
    function releaseLien(uint256 tokenId) external override {
        _requireOwned(tokenId);

        address holder = lienHolder[tokenId];
        if (holder == address(0) || holder != msg.sender) revert NotLienHolder();

        delete lienHolder[tokenId];
        emit LienReleased(tokenId, msg.sender);
    }

    /// @inheritdoc ICollateralRegistry
    function registerLoan(address loan) external override onlyRole(LOAN_MANAGER_ROLE) {
        if (loan == address(0)) revert InvalidLoan();
        _registeredLoans[loan] = true;
    }

    /// @dev An encumbered asset may only move to or from its lien holder or that
    ///      loan's vault. Every other transfer reverts Encumbered().
    function _update(
        address to,
        uint256 tokenId,
        address auth
    ) internal override returns (address) {
        address from = _ownerOf(tokenId);
        address lien = lienHolder[tokenId];

        if (lien != address(0)) {
            address vaultAddress = _vaultOf(lien);
            bool allowed = from == lien ||
                to == lien ||
                (vaultAddress != address(0) && (from == vaultAddress || to == vaultAddress));
            if (!allowed) revert Encumbered();
        }

        return super._update(to, tokenId, auth);
    }

    function supportsInterface(
        bytes4 interfaceId
    ) public view override(ERC721, AccessControl) returns (bool) {
        return super.supportsInterface(interfaceId);
    }

    /// @dev Reads the loan's vault with a low-level call so that a lien holder
    ///      without a `vault()` getter still degrades safely to address(0).
    function _vaultOf(address loan) private view returns (address vaultAddress) {
        (bool ok, bytes memory ret) = loan.staticcall(abi.encodeCall(ILoanVaultView.vault, ()));
        if (ok && ret.length >= 32) {
            vaultAddress = abi.decode(ret, (address));
        }
    }
}
