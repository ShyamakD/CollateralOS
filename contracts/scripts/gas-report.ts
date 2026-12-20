import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const GPU_H100 = ethers.keccak256(ethers.toUtf8Bytes("GPU_H100"));
const USDC = (dollars: number | bigint) => BigInt(dollars) * 1_000_000n;

/** Assumptions fixed for docs/GAS.md (do not silently change without updating the report). */
const REPORT_DATE = "2026-12-12";
const ETH_USD = 3000;
const L1_GAS_PRICE_GWEI = 5;
/** Base L2 execution gas price order of magnitude (post-EIP-4844 era). */
const BASE_L2_GAS_PRICE_GWEI = 0.05;
/**
 * Base fee model (simplified, documented):
 * cost ≈ gas_used * L2_gas_price * ETH_USD
 * Real Base transactions also pay an L1 data / blob component. For these contract calls we
 * approximate that overhead as +15% on top of pure L2 execution cost.
 */
const BASE_L1_DATA_OVERHEAD = 1.15;

type GasRow = { action: string; gas: bigint };

function usdL1(gas: bigint): number {
  return (Number(gas) * L1_GAS_PRICE_GWEI * 1e-9) * ETH_USD;
}

function usdBase(gas: bigint): number {
  return (Number(gas) * BASE_L2_GAS_PRICE_GWEI * 1e-9) * ETH_USD * BASE_L1_DATA_OVERHEAD;
}

function fmtUsd(n: number): string {
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

async function gasOf(
  txPromise: Promise<{ wait: () => Promise<{ gasUsed: bigint } | null> }>
): Promise<bigint> {
  const tx = await txPromise;
  const receipt = await tx.wait();
  if (!receipt) throw new Error("missing receipt");
  return receipt.gasUsed;
}

async function main() {
  const [deployer, borrower, lenderA, lenderB, lenderC, customer, , liquidator] =
    await ethers.getSigners();

  const usdc = await ethers.deployContract("MockUSDC");
  await usdc.waitForDeployment();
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
    await usdc.getAddress(),
    await deployer.getAddress(),
  ]);
  await factory.waitForDeployment();
  await registry.grantRole(await registry.REGISTRAR_ROLE(), await deployer.getAddress());
  await registry.grantRole(await registry.LOAN_MANAGER_ROLE(), await deployer.getAddress());
  await registry.grantRole(await registry.LOAN_MANAGER_ROLE(), await factory.getAddress());
  await oracle.grantRole(await oracle.UPDATER_ROLE(), await deployer.getAddress());
  const market = await ethers.deployContract("ShareMarket", [await usdc.getAddress()]);
  await market.waitForDeployment();

  const rows: GasRow[] = [];
  const now = (await ethers.provider.getBlock("latest"))!.timestamp;

  const mintGas = await gasOf(
    registry.mintAsset(await borrower.getAddress(), {
      assetType: GPU_H100,
      externalId: "H100-Cluster-Gas",
      purchaseValue: USDC(10_000_000),
      acquiredAt: now,
      usefulLife: 5 * 365 * 24 * 60 * 60,
      residualBps: 1500,
      docHash: ethers.keccak256(ethers.toUtf8Bytes("gas-invoice")),
    })
  );
  rows.push({ action: "mintAsset", gas: mintGas });
  const collateralId = 1n;

  await oracle.setMarketIndex(GPU_H100, 10_000);

  const periodLength = 7 * 24 * 60 * 60;
  const curePeriod = 3 * 24 * 60 * 60;
  const params = {
    collateralId,
    principal: USDC(6_000_000),
    aprBps: 1100,
    numPeriods: 12,
    periodLength,
    gracePeriod: 1 * 24 * 60 * 60,
    maxLtvBps: 8000,
    originationMaxLtvBps: 7000,
    curePeriod,
    fundingDeadline: now + 30 * 24 * 60 * 60,
    minTicket: USDC(10_000),
    reserveTarget: USDC(100_000),
    agreementHash: ethers.keccak256(ethers.toUtf8Bytes("gas-loan")),
  };

  await registry.connect(borrower).approve(await factory.getAddress(), collateralId);
  const createGas = await gasOf(factory.connect(borrower).createLoan(params));
  rows.push({ action: "createLoan", gas: createGas });

  const loans = await factory.allLoans();
  const loan = await ethers.getContractAt("AssetBackedLoan", loans[0]);
  const vaultAddr = await loan.vault();
  const vault = await ethers.getContractAt("LoanVault", vaultAddr);
  const sharesAddr = await vault.shareToken();
  const shares = await ethers.getContractAt("LoanShareToken", sharesAddr);

  const depositAmounts = [USDC(3_000_000), USDC(2_000_000), USDC(1_000_000)];
  const lenders = [lenderA, lenderB, lenderC];
  let depositGasSample = 0n;
  for (let i = 0; i < 3; i++) {
    await usdc.mint(await lenders[i].getAddress(), depositAmounts[i]);
    await usdc.connect(lenders[i]).approve(vaultAddr, depositAmounts[i]);
    const g = await gasOf(vault.connect(lenders[i]).deposit(depositAmounts[i]));
    if (i === 0) depositGasSample = g;
  }
  rows.push({ action: "deposit", gas: depositGasSample });

  const activateGas = await gasOf(loan.activate());
  rows.push({ action: "activate", gas: activateGas });

  const revenue = USDC(700_000);
  await usdc.mint(await customer.getAddress(), revenue);
  await usdc.connect(customer).approve(await loan.getAddress(), revenue);
  const payGas = await gasOf(loan.connect(customer).payRevenue(revenue));
  rows.push({ action: "payRevenue", gas: payGas });

  const claimGas = await gasOf(vault.connect(lenderA).claim());
  rows.push({ action: "claim", gas: claimGas });

  await oracle.setMarketIndex(GPU_H100, 6500);
  const covenantGas = await gasOf(loan.checkCovenant());
  rows.push({ action: "checkCovenant", gas: covenantGas });

  const listAmount = USDC(1_000_000);
  await shares.connect(lenderB).approve(await market.getAddress(), listAmount);
  const listGas = await gasOf(
    market.connect(lenderB).list(sharesAddr, listAmount, 990_000n)
  );
  rows.push({ action: "list", gas: listGas });

  const buyAmount = USDC(500_000);
  const buyCost = (buyAmount * 990_000n) / 1_000_000n;
  await usdc.mint(await customer.getAddress(), buyCost);
  await usdc.connect(customer).approve(await market.getAddress(), buyCost);
  const listingId = 1n;
  const buyGas = await gasOf(market.connect(customer).buy(listingId, buyAmount));
  rows.push({ action: "buy", gas: buyGas });

  await ethers.provider.send("evm_increaseTime", [curePeriod + 1]);
  await ethers.provider.send("evm_mine", []);
  const defaultGas = await gasOf(loan.declareDefault());
  rows.push({ action: "declareDefault", gas: defaultGas });

  await ethers.provider.send("evm_increaseTime", [12 * 60 * 60]);
  await ethers.provider.send("evm_mine", []);
  const maxAuctionPrice = await vault.auctionStartPrice();
  await usdc.mint(await liquidator.getAddress(), maxAuctionPrice);
  await usdc.connect(liquidator).approve(vaultAddr, maxAuctionPrice);
  const auctionGas = await gasOf(vault.connect(liquidator).buyCollateral(maxAuctionPrice));
  rows.push({ action: "buyCollateral", gas: auctionGas });

  // Headline lifecycle: mint + create + 3 deposits + activate + 12 payRevenue + 3 claims
  const lifecycleGas =
    mintGas +
    createGas +
    depositGasSample * 3n +
    activateGas +
    payGas * 12n +
    claimGas * 3n;
  const lifecycleL1 = usdL1(lifecycleGas);
  const lifecycleBase = usdBase(lifecycleGas);

  const tableLines = [
    "| Action | Gas used | L1 cost (USD) | Base L2 cost (USD) |",
    "|---|---:|---:|---:|",
    ...rows.map(
      (r) =>
        `| \`${r.action}\` | ${r.gas.toString()} | ${fmtUsd(usdL1(r.gas))} | ${fmtUsd(usdBase(r.gas))} |`
    ),
  ];

  const md = `# Gas report

Generated: **${REPORT_DATE}** by \`contracts/scripts/gas-report.ts\`.

## Assumptions

| Parameter | Value |
|---|---|
| Report date | ${REPORT_DATE} |
| ETH price | $${ETH_USD.toLocaleString("en-US")} |
| L1 gas price | ${L1_GAS_PRICE_GWEI} gwei |
| L2 | Base |
| Base L2 gas price | ${BASE_L2_GAS_PRICE_GWEI} gwei (execution) |
| Base L1 data / blob overhead | +${Math.round((BASE_L1_DATA_OVERHEAD - 1) * 100)}% on execution cost |

**L1 fee model:** \`USD = gas_used × ${L1_GAS_PRICE_GWEI} gwei × $${ETH_USD}\`.

**Base L2 fee model (simplified):** \`USD = gas_used × ${BASE_L2_GAS_PRICE_GWEI} gwei × $${ETH_USD} × ${BASE_L1_DATA_OVERHEAD}\`.
The multiplier approximates the L1 data / blob component that Base posts for calldata. This is an
estimate for slides, not a live fee oracle.

Hardhat measures execution gas on the local EVM. L1 vs L2 costs apply the fee models above to the
same gas figures.

## Per-action measurements

${tableLines.join("\n")}

## Headline (12-period, 3-lender loan)

Lifecycle gas counted as: 1× \`mintAsset\` + 1× \`createLoan\` + 3× \`deposit\` + 1× \`activate\` + 12× \`payRevenue\` + 3× \`claim\`.

- Total gas: **${lifecycleGas.toString()}**
- **A 12-period loan with 3 lenders costs ${fmtUsd(lifecycleL1)} in total on L1 vs ${fmtUsd(lifecycleBase)} on L2 (Base).**

Secondary market (\`list\` / \`buy\`), covenant checks, default, and liquidation are excluded from the
headline so it matches a clean repayment path.
`;

  const outPath = path.join(__dirname, "..", "..", "docs", "GAS.md");
  fs.writeFileSync(outPath, md);
  console.log(`Wrote ${outPath}`);
  console.log(
    `Headline: A 12-period loan with 3 lenders costs ${fmtUsd(lifecycleL1)} on L1 vs ${fmtUsd(lifecycleBase)} on Base.`
  );
  for (const r of rows) {
    console.log(`${r.action}: ${r.gas} gas`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
