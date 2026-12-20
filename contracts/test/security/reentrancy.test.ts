import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { Signer } from "ethers";
import type {
  AssetBackedLoan,
  CollateralRegistry,
  LoanFactory,
  LoanShareToken,
  LoanVault,
  ReentrantToken,
  ValuationOracle,
} from "../../typechain-types";
import { GPU_H100, USDC } from "../helpers/fixtures";

const DAY = 24 * 60 * 60;

interface ReentrantStack {
  token: ReentrantToken;
  registry: CollateralRegistry;
  oracle: ValuationOracle;
  factory: LoanFactory;
  deployer: Signer;
  borrower: Signer;
  lenderA: Signer;
  customer: Signer;
}

async function deployWithReentrantToken(): Promise<ReentrantStack> {
  const [deployer, borrower, lenderA, , , customer] = await ethers.getSigners();

  const token = await ethers.deployContract("ReentrantToken");
  await token.waitForDeployment();

  const registry = await ethers.deployContract("CollateralRegistry");
  await registry.waitForDeployment();

  const oracle = await ethers.deployContract("ValuationOracle");
  await oracle.waitForDeployment();

  const loanImpl = await ethers.deployContract("AssetBackedLoan");
  await loanImpl.waitForDeployment();
  const vaultImpl = await ethers.deployContract("LoanVault");
  await vaultImpl.waitForDeployment();
  const shareImpl = await ethers.deployContract("LoanShareToken");
  await shareImpl.waitForDeployment();

  const factory = await ethers.deployContract("LoanFactory", [
    await loanImpl.getAddress(),
    await vaultImpl.getAddress(),
    await shareImpl.getAddress(),
    await registry.getAddress(),
    await oracle.getAddress(),
    await token.getAddress(),
    await deployer.getAddress(),
  ]);
  await factory.waitForDeployment();

  await registry.grantRole(await registry.REGISTRAR_ROLE(), await deployer.getAddress());
  await registry.grantRole(await registry.LOAN_MANAGER_ROLE(), await deployer.getAddress());
  await registry.grantRole(await registry.LOAN_MANAGER_ROLE(), await factory.getAddress());
  await oracle.grantRole(await oracle.UPDATER_ROLE(), await deployer.getAddress());

  return { token, registry, oracle, factory, deployer, borrower, lenderA, customer };
}

async function mintAndCreateLoan(
  stack: ReentrantStack,
  opts: { fundAndActivate?: boolean; fundingDeadline?: number } = {}
): Promise<{ loan: AssetBackedLoan; vault: LoanVault; shares: LoanShareToken; collateralId: bigint }> {
  const { token, registry, oracle, factory, deployer, borrower, lenderA } = stack;
  const now = await time.latest();

  const txMint = await registry.connect(deployer).mintAsset(await borrower.getAddress(), {
    assetType: GPU_H100,
    externalId: "reentrancy-asset",
    purchaseValue: USDC(10_000_000),
    acquiredAt: now,
    usefulLife: 5 * 365 * DAY,
    residualBps: 1500,
    docHash: ethers.id("reentrancy-doc"),
  });
  const mintReceipt = await txMint.wait();
  const minted = mintReceipt!.logs
    .map((l) => {
      try {
        return registry.interface.parseLog({ topics: [...l.topics], data: l.data });
      } catch {
        return null;
      }
    })
    .find((e) => e && e.name === "AssetMinted");
  const collateralId = minted!.args.tokenId as bigint;

  await oracle.connect(deployer).setMarketIndex(GPU_H100, 10_000);
  await registry.connect(borrower).approve(await factory.getAddress(), collateralId);

  const createTx = await factory.connect(borrower).createLoan({
    collateralId,
    principal: USDC(1_000_000),
    aprBps: 1100,
    numPeriods: 12,
    periodLength: 7 * DAY,
    gracePeriod: DAY,
    maxLtvBps: 8000,
    originationMaxLtvBps: 7000,
    curePeriod: 3 * DAY,
    fundingDeadline: opts.fundingDeadline ?? now + 30 * DAY,
    minTicket: USDC(10_000),
    reserveTarget: 0n,
    agreementHash: ethers.id("reentrancy-loan"),
  });
  const createReceipt = await createTx.wait();
  const created = createReceipt!.logs
    .map((l) => {
      try {
        return factory.interface.parseLog({ topics: [...l.topics], data: l.data });
      } catch {
        return null;
      }
    })
    .find((e) => e && e.name === "LoanCreated");

  const loan = await ethers.getContractAt("AssetBackedLoan", created!.args.loan as string);
  const vault = await ethers.getContractAt("LoanVault", created!.args.vault as string);
  const shares = await ethers.getContractAt("LoanShareToken", created!.args.shares as string);

  if (opts.fundAndActivate !== false) {
    const deposit = USDC(1_000_000);
    await token.mint(await lenderA.getAddress(), deposit);
    await token.connect(lenderA).approve(await vault.getAddress(), deposit);
    await vault.connect(lenderA).deposit(deposit);
    await loan.activate();
  }

  return { loan, vault, shares, collateralId };
}

describe("Security: reentrancy", function () {
  it("blocks re-entry into claim during USDC payout", async function () {
    const stack = await deployWithReentrantToken();
    const { token, lenderA, customer } = stack;
    const { loan, vault } = await mintAndCreateLoan(stack);

    const pay = USDC(50_000);
    await token.mint(await customer.getAddress(), pay);
    await token.connect(customer).approve(await loan.getAddress(), pay);
    await loan.connect(customer).payRevenue(pay);

    const pending = await vault.pending(await lenderA.getAddress());
    expect(pending).to.be.gt(0n);

    await token.configure(
      1, // Attack.Claim
      await vault.getAddress(),
      await loan.getAddress(),
      ethers.ZeroAddress,
      0,
      0,
      0
    );

    const before = await token.balanceOf(await lenderA.getAddress());
    await vault.connect(lenderA).claim();
    expect(await token.attackAttempts()).to.be.gt(0n);
    expect(await token.balanceOf(await lenderA.getAddress())).to.equal(before + pending);
    expect(await vault.pending(await lenderA.getAddress())).to.equal(0n);

    await token.clearAttack();
  });

  it("blocks re-entry into refund during USDC payout", async function () {
    const stack = await deployWithReentrantToken();
    const { token, lenderA } = stack;
    const now = await time.latest();
    const { loan, vault } = await mintAndCreateLoan(stack, {
      fundAndActivate: false,
      fundingDeadline: now + 100,
    });

    const deposit = USDC(500_000);
    await token.mint(await lenderA.getAddress(), deposit);
    await token.connect(lenderA).approve(await vault.getAddress(), deposit);
    await vault.connect(lenderA).deposit(deposit);

    await time.increase(101);
    await loan.cancelFunding();

    await token.configure(
      2, // Attack.Refund
      await vault.getAddress(),
      await loan.getAddress(),
      ethers.ZeroAddress,
      0,
      0,
      0
    );

    const before = await token.balanceOf(await lenderA.getAddress());
    await vault.connect(lenderA).refund();
    expect(await token.attackAttempts()).to.be.gt(0n);
    expect(await token.balanceOf(await lenderA.getAddress())).to.equal(before + deposit);

    await token.clearAttack();
  });

  it("blocks re-entry into payRevenue during waterfall transfers", async function () {
    const stack = await deployWithReentrantToken();
    const { token, customer } = stack;
    const { loan, vault } = await mintAndCreateLoan(stack);

    const pay = USDC(40_000);
    await token.mint(await customer.getAddress(), pay * 2n);
    await token.connect(customer).approve(await loan.getAddress(), pay * 2n);

    await token.configure(
      3, // Attack.PayRevenue
      await vault.getAddress(),
      await loan.getAddress(),
      ethers.ZeroAddress,
      0,
      0,
      USDC(1)
    );

    const customerBefore = await token.balanceOf(await customer.getAddress());
    await expect(loan.connect(customer).payRevenue(pay)).to.emit(loan, "WaterfallExecuted");
    expect(await token.attackAttempts()).to.be.gt(0n);
    expect(await token.balanceOf(await customer.getAddress())).to.equal(customerBefore - pay);
    expect(await loan.status()).to.equal(2n); // Active; re-entry did not corrupt state

    await token.clearAttack();
  });

  it("blocks re-entry into ShareMarket.buy during USDC payout", async function () {
    const marketFactory = await ethers.getContractFactory("ShareMarket");

    const stack = await deployWithReentrantToken();
    const { token, deployer, lenderA, customer } = stack;
    const { loan, vault, shares } = await mintAndCreateLoan(stack);

    const market = await marketFactory.deploy(await token.getAddress());
    await market.waitForDeployment();

    const pay = USDC(20_000);
    await token.mint(await customer.getAddress(), pay);
    await token.connect(customer).approve(await loan.getAddress(), pay);
    await loan.connect(customer).payRevenue(pay);

    const listAmount = USDC(100_000);
    const pricePerShare = 970_000n;
    await shares.connect(lenderA).approve(await market.getAddress(), listAmount);
    const listTx = await market.connect(lenderA).list(await shares.getAddress(), listAmount, pricePerShare);
    const listReceipt = await listTx.wait();

    let listingId = 0n;
    for (const log of listReceipt!.logs) {
      try {
        const parsed = market.interface.parseLog({ topics: [...log.topics], data: log.data });
        if (parsed && (parsed.name === "Listed" || parsed.name === "ListingCreated")) {
          listingId = parsed.args[0] as bigint;
          break;
        }
      } catch {
        // ignore unrelated logs
      }
    }

    const buyAmount = USDC(10_000);
    const totalPrice = (buyAmount * pricePerShare) / USDC(1);
    await token.mint(await deployer.getAddress(), totalPrice * 2n);
    await token.connect(deployer).approve(await market.getAddress(), totalPrice * 2n);

    await token.configure(
      4, // Attack.Buy
      await vault.getAddress(),
      await loan.getAddress(),
      await market.getAddress(),
      listingId,
      buyAmount,
      0
    );

    await market.connect(deployer).buy(listingId, buyAmount);
    expect(await token.attackAttempts()).to.be.gt(0n);
    await token.clearAttack();
  });

  it("blocks re-entry while a Dutch-auction buyer pays for collateral", async function () {
    const stack = await deployWithReentrantToken();
    const { token, oracle, deployer } = stack;
    const { loan, vault } = await mintAndCreateLoan(stack);

    await oracle.setMarketIndex(GPU_H100, 500);
    await loan.checkCovenant();
    expect(await loan.status()).to.equal(3n); // Breach

    await time.increase(3 * DAY + 1);
    await loan.declareDefault();

    const maxPrice = await vault.currentAuctionPrice();
    await token.mint(await deployer.getAddress(), maxPrice);
    await token.connect(deployer).approve(await vault.getAddress(), maxPrice);

    await token.configure(
      5, // Attack.BuyCollateral
      await vault.getAddress(),
      await loan.getAddress(),
      ethers.ZeroAddress,
      0,
      0,
      maxPrice
    );

    await vault.connect(deployer).buyCollateral(maxPrice);
    expect(await token.attackAttempts()).to.be.gt(0n);
    expect(await loan.status()).to.equal(6n); // Closed exactly once
    await token.clearAttack();
  });
});
