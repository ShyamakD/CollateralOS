import { expect } from "chai";
import { ethers } from "hardhat";

describe("DutchAuctionMath", function () {
  async function harness() {
    return ethers.deployContract("DutchAuctionHarness");
  }

  it("starts at the configured start price", async function () {
    const h = await harness();
    expect(await h.currentPrice(1200, 600, 100, 1000, 100)).to.equal(1200n);
  });

  it("decreases linearly with elapsed time", async function () {
    const h = await harness();
    expect(await h.currentPrice(1200, 600, 100, 1000, 600)).to.equal(900n);
  });

  it("never falls below the reserve price", async function () {
    const h = await harness();
    expect(await h.currentPrice(1200, 600, 100, 1000, 1100)).to.equal(600n);
    expect(await h.currentPrice(1200, 600, 100, 1000, 10_000)).to.equal(600n);
  });

  it("rejects an inverted range or zero duration", async function () {
    const h = await harness();
    await expect(h.currentPrice(500, 600, 100, 1000, 100)).to.be.revertedWithCustomError(
      h,
      "InvalidAuctionParameters"
    );
    await expect(h.currentPrice(1200, 600, 100, 0, 100)).to.be.revertedWithCustomError(
      h,
      "InvalidAuctionParameters"
    );
  });
});
