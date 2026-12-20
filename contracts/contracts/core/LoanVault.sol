// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ILoanVault} from "../interfaces/ILoanVault.sol";
import {ILoanShareToken} from "../interfaces/ILoanShareToken.sol";
import {IAssetBackedLoan} from "../interfaces/IAssetBackedLoan.sol";
import {LoanMath} from "../libraries/LoanMath.sol";
import {DutchAuctionMath} from "../libraries/DutchAuctionMath.sol";

/// @dev Implementation-only callback so the vault can finish recovery (lien release + Closed).
interface ILoanCloseCallback {
    function markClosed() external;
}

/// @title LoanVault
/// @notice Funding, reward-per-share distributions, claims, and recovery liquidation.
contract LoanVault is Initializable, AccessControl, ReentrancyGuard, ILoanVault {
    using SafeERC20 for IERC20;

    bytes32 public constant LIQUIDATOR_ROLE = keccak256("LIQUIDATOR_ROLE");

    uint256 public constant AUCTION_START_BPS = 12_000;
    uint256 public constant AUCTION_RESERVE_BPS = 6_000;
    uint64 public constant AUCTION_DURATION = 1 days;

    address public loan;
    ILoanShareToken public shareToken;
    IERC20 public usdc;
    address public borrower;
    address public registry;
    uint256 public collateralId;
    uint256 public principal;
    uint256 public minTicket;

    uint256 public override totalRaised;
    uint256 public accPerShare;
    uint256 public dust;
    uint256 public totalDistributed;

    mapping(address => uint256) public rewardDebt;
    mapping(address => uint256) public owed;

    bool public defaulted;
    bool public closed;
    bool public fundsReleased;

    uint64 public auctionStartedAt;
    uint64 public auctionDuration;
    uint256 public auctionStartPrice;
    uint256 public auctionReservePrice;

    error NotLoan();
    error NotShareToken();
    error NotFunding();
    error NotCancelled();
    error BelowMinTicket();
    error ExceedsPrincipal();
    error ZeroAmount();
    error AlreadyReleased();
    error NotDefaulted();
    error AlreadyClosed();
    error NothingToRefund();
    error NothingToClaim();
    error ZeroSupply();
    error AuctionNotActive();
    error PriceAboveMaximum(uint256 currentPrice, uint256 maxPrice);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address loan_,
        address shareToken_,
        address usdc_,
        address borrower_,
        address registry_,
        uint256 collateralId_,
        address admin_,
        uint256 principal_,
        uint256 minTicket_
    ) external initializer {
        loan = loan_;
        shareToken = ILoanShareToken(shareToken_);
        usdc = IERC20(usdc_);
        borrower = borrower_;
        registry = registry_;
        collateralId = collateralId_;
        principal = principal_;
        minTicket = minTicket_;

        _grantRole(DEFAULT_ADMIN_ROLE, admin_);
        _grantRole(LIQUIDATOR_ROLE, admin_);
    }

    modifier onlyLoan() {
        if (msg.sender != loan) revert NotLoan();
        _;
    }

    modifier onlyShareToken() {
        if (msg.sender != address(shareToken)) revert NotShareToken();
        _;
    }

    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (IAssetBackedLoan(loan).status() != IAssetBackedLoan.Status.Funding) revert NotFunding();
        if (amount < minTicket) revert BelowMinTicket();
        if (totalRaised + amount > principal) revert ExceedsPrincipal();

        totalRaised += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        shareToken.mint(msg.sender, amount);

        emit Deposited(msg.sender, amount);
    }

    function refund() external nonReentrant {
        if (IAssetBackedLoan(loan).status() != IAssetBackedLoan.Status.Cancelled) revert NotCancelled();

        uint256 bal = shareToken.balanceOf(msg.sender);
        if (bal == 0) revert NothingToRefund();

        _settle(msg.sender);
        shareToken.burn(msg.sender, bal);
        rewardDebt[msg.sender] = 0;
        owed[msg.sender] = 0;

        usdc.safeTransfer(msg.sender, bal);
        emit Refunded(msg.sender, bal);
    }

    function releaseToBorrower() external onlyLoan nonReentrant {
        if (fundsReleased) revert AlreadyReleased();
        fundsReleased = true;
        usdc.safeTransfer(borrower, totalRaised);
    }

    function distribute(uint256 amount) external onlyLoan nonReentrant {
        _distribute(amount);
    }

    function claim() external nonReentrant returns (uint256 amount) {
        _settle(msg.sender);
        amount = owed[msg.sender];
        if (amount == 0) revert NothingToClaim();
        owed[msg.sender] = 0;
        rewardDebt[msg.sender] = _currentDebt(msg.sender);
        usdc.safeTransfer(msg.sender, amount);
        emit Claimed(msg.sender, amount);
    }

    function pending(address user) external view returns (uint256) {
        uint256 bal = shareToken.balanceOf(user);
        uint256 accrued = (bal * accPerShare) / LoanMath.ACC_PRECISION;
        uint256 debt = rewardDebt[user];
        uint256 extra = accrued > debt ? accrued - debt : 0;
        return owed[user] + extra;
    }

    function beforeShareTransfer(address from, address to) external onlyShareToken {
        if (from != address(0)) {
            _settle(from);
        }
        if (to != address(0)) {
            _settle(to);
        }
    }

    function afterShareTransfer(address from, address to) external onlyShareToken {
        if (from != address(0)) {
            rewardDebt[from] = _currentDebt(from);
        }
        if (to != address(0)) {
            rewardDebt[to] = _currentDebt(to);
        }
    }

    function onDefault() external onlyLoan {
        defaulted = true;

        uint256 debt = IAssetBackedLoan(loan).outstandingPrincipal();
        auctionStartedAt = uint64(block.timestamp);
        auctionDuration = AUCTION_DURATION;
        auctionStartPrice = (debt * AUCTION_START_BPS) / LoanMath.BPS;
        auctionReservePrice = (debt * AUCTION_RESERVE_BPS) / LoanMath.BPS;

        emit AuctionStarted(auctionStartPrice, auctionReservePrice, auctionStartedAt, auctionDuration);
    }

    /// @notice Backwards-compatible entry point. `maxPrice` protects the buyer
    ///         from paying more than expected while the auction price changes.
    function liquidate(uint256 maxPrice) external nonReentrant {
        _buyCollateral(maxPrice);
    }

    function buyCollateral(uint256 maxPrice) external nonReentrant {
        _buyCollateral(maxPrice);
    }

    function currentAuctionPrice() public view returns (uint256) {
        if (!defaulted || closed) revert AuctionNotActive();
        return DutchAuctionMath.currentPrice(
            auctionStartPrice,
            auctionReservePrice,
            auctionStartedAt,
            auctionDuration,
            block.timestamp
        );
    }

    function _buyCollateral(uint256 maxPrice) internal {
        if (!defaulted) revert NotDefaulted();
        if (closed) revert AlreadyClosed();
        if (maxPrice == 0) revert ZeroAmount();

        uint256 price = currentAuctionPrice();
        if (price > maxPrice) revert PriceAboveMaximum(price, maxPrice);

        closed = true;
        usdc.safeTransferFrom(msg.sender, address(this), price);

        // Lien release (loan is lienHolder) before NFT transfer so buyer need not be privileged.
        ILoanCloseCallback(loan).markClosed();
        IERC721(registry).transferFrom(address(this), msg.sender, collateralId);

        _distribute(price);
        emit Liquidated(msg.sender, price);
        emit AuctionPurchased(msg.sender, price, maxPrice);
    }

    function fundingProgressBps() external view returns (uint256) {
        if (principal == 0) return 0;
        return (totalRaised * LoanMath.BPS) / principal;
    }

    function _distribute(uint256 amount) internal {
        if (amount == 0) revert ZeroAmount();
        uint256 total = shareToken.totalSupply();
        if (total == 0) revert ZeroSupply();

        uint256 scaled = amount * LoanMath.ACC_PRECISION + dust;
        accPerShare += scaled / total;
        dust = scaled % total;
        totalDistributed += amount;

        emit Distributed(amount, accPerShare);
    }

    function _settle(address user) internal {
        uint256 bal = shareToken.balanceOf(user);
        uint256 accrued = (bal * accPerShare) / LoanMath.ACC_PRECISION;
        uint256 debt = rewardDebt[user];
        if (accrued > debt) {
            owed[user] += accrued - debt;
        }
        rewardDebt[user] = accrued;
    }

    function _currentDebt(address user) internal view returns (uint256) {
        return (shareToken.balanceOf(user) * accPerShare) / LoanMath.ACC_PRECISION;
    }
}
