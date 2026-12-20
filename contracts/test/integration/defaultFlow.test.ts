import { expect } from "chai";
import { ethers } from "hardhat";
import { deployAll, createFundedLoan, USDC, GPU_H100 } from "../helpers/fixtures";
import { increaseTime } from "../helpers/time";

describe("integration 4: default and Dutch-auction liquidation", function () {
  it("starts an auction on default and splits permissionless recovery by shares", async function () {
    const c = await deployAll();
    const investorD = (await ethers.getSigners())[6];
    const curePeriod = 3 * 24 * 60 * 60;
    const { loan, vault, shares, collateralId } = await createFundedLoan(c, {
      curePeriod,
      reserveTarget: USDC(10_000),
    });

    await c.oracle.setMarketIndex(GPU_H100, 6500);
    await loan.checkCovenant();
    expect(await loan.status()).to.equal(3n); // Breach

    await increaseTime(curePeriod + 1);
    await loan.declareDefault();
    expect(await loan.status()).to.equal(4n); // Defaulted
    expect(await c.registry.ownerOf(collateralId)).to.equal(await vault.getAddress());

    expect(await vault.auctionStartPrice()).to.equal(USDC(7_200_000));
    expect(await vault.auctionReservePrice()).to.equal(USDC(3_600_000));

    const initialPrice = await vault.currentAuctionPrice();
    await expect(vault.connect(investorD).buyCollateral(USDC(7_000_000)))
      .to.be.revertedWithCustomError(vault, "PriceAboveMaximum");

    await increaseTime(12 * 60 * 60);
    const auctionPrice = await vault.currentAuctionPrice();
    expect(auctionPrice).to.be.closeTo(USDC(5_400_000), USDC(50));

    // Any buyer can settle the auction. investorD has no liquidation role.
    await c.usdc.mint(await investorD.getAddress(), initialPrice);
    await c.usdc.connect(investorD).approve(await vault.getAddress(), initialPrice);

    const LIQUIDATOR_ROLE = await vault.LIQUIDATOR_ROLE();
    expect(await vault.hasRole(LIQUIDATOR_ROLE, await c.deployer.getAddress())).to.equal(true);

    await vault.connect(investorD).buyCollateral(initialPrice);
    expect(await loan.status()).to.equal(6n); // Closed
    expect(await c.registry.ownerOf(collateralId)).to.equal(await investorD.getAddress());
    expect(await c.registry.lienHolder(collateralId)).to.equal(ethers.ZeroAddress);

    await expect(vault.connect(c.deployer).buyCollateral(initialPrice)).to.be.revertedWithCustomError(
      vault,
      "AlreadyClosed"
    );

    // Recovery split proportional to shares (plus any prior reserve distribute).
    const pendingA = await vault.pending(await c.lenderA.getAddress());
    const pendingB = await vault.pending(await c.lenderB.getAddress());
    const pendingC = await vault.pending(await c.lenderC.getAddress());
    // A:B:C = 3:2:1
    expect(pendingA).to.be.closeTo((pendingA + pendingB + pendingC) * 3n / 6n, 10n);
    expect(await shares.balanceOf(await c.lenderA.getAddress())).to.equal(USDC(3_000_000));
  });
});
