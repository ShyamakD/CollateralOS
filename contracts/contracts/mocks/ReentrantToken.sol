// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ILoanVault} from "../interfaces/ILoanVault.sol";
import {IAssetBackedLoan} from "../interfaces/IAssetBackedLoan.sol";

/// @dev Malicious 6dp ERC-20 used in security tests. On transfer / transferFrom it may
///      re-enter vault or loan entrypoints; ReentrancyGuard should block those calls.
interface IShareMarketBuy {
    function buy(uint256 id, uint256 amount) external;
}

interface IDutchAuctionBuy {
    function buyCollateral(uint256 maxPrice) external;
}

contract ReentrantToken is ERC20 {
    enum Attack {
        None,
        Claim,
        Refund,
        PayRevenue,
        Buy,
        BuyCollateral
    }

    Attack public attack;
    address public vault;
    address public loan;
    address public market;
    uint256 public listingId;
    uint256 public buyAmount;
    uint256 public payAmount;
    uint256 public attackAttempts;
    bool private _inAttack;

    constructor() ERC20("Reentrant USDC", "rUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function configure(
        Attack attack_,
        address vault_,
        address loan_,
        address market_,
        uint256 listingId_,
        uint256 buyAmount_,
        uint256 payAmount_
    ) external {
        attack = attack_;
        vault = vault_;
        loan = loan_;
        market = market_;
        listingId = listingId_;
        buyAmount = buyAmount_;
        payAmount = payAmount_;
        attackAttempts = 0;
    }

    function clearAttack() external {
        attack = Attack.None;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (_inAttack || attack == Attack.None) {
            return;
        }

        _inAttack = true;
        attackAttempts += 1;
        Attack current = attack;

        if (current == Attack.Claim) {
            try ILoanVault(vault).claim() {} catch {}
        } else if (current == Attack.Refund) {
            try ILoanVault(vault).refund() {} catch {}
        } else if (current == Attack.PayRevenue) {
            try IAssetBackedLoan(loan).payRevenue(payAmount) {} catch {}
        } else if (current == Attack.Buy && market != address(0)) {
            try IShareMarketBuy(market).buy(listingId, buyAmount) {} catch {}
        } else if (current == Attack.BuyCollateral) {
            try IDutchAuctionBuy(vault).buyCollateral(payAmount) {} catch {}
        }

        _inAttack = false;
    }
}
