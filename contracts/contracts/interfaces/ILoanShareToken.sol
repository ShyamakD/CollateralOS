// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title ILoanShareToken
/// @notice ERC-20 loan shares, 6 decimals, one token per loan. Mint and burn only by the vault.
/// @dev See README.md (Design). The transfer hooks live on the vault.
interface ILoanShareToken is IERC20 {
    function mint(address to, uint256 amount) external;

    function burn(address from, uint256 amount) external;
}
