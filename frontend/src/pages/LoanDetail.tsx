import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  useAccount,
  usePublicClient,
  useReadContract,
  useReadContracts,
  useWriteContract,
} from 'wagmi'
import { formatUnits, parseAbi, parseAbiItem, type Address, zeroAddress } from 'viem'
import { abis } from '../config/contracts'
import { useDeployments } from '../hooks/useDeployments'
import { NotDeployed } from '../components/NotDeployed'
import { StatusBadge } from '../components/StatusBadge'
import { LtvGauge } from '../components/LtvGauge'
import { FundingBar } from '../components/FundingBar'
import { CureCountdown } from '../components/CureCountdown'
import { WaterfallChart, type WaterfallRow } from '../components/WaterfallChart'
import { HoldersTable, type HolderRow } from '../components/HoldersTable'
import { formatUsdc, MAX_UINT256, parseUsdcInput, payoffWithBuffer, errorMessage } from '../lib/format'
import { shortAddress } from '../config/hardhatAccounts'
import { useCureCountdown } from '../hooks/useCureCountdown'

const auctionAbi = parseAbi([
  'function currentAuctionPrice() view returns (uint256)',
  'function auctionStartedAt() view returns (uint64)',
  'function auctionDuration() view returns (uint64)',
  'function auctionStartPrice() view returns (uint256)',
  'function auctionReservePrice() view returns (uint256)',
  'function buyCollateral(uint256 maxPrice)',
])

export function LoanDetail() {
  const { address: loanParam } = useParams()
  const loan = loanParam as Address | undefined
  const { address: connected } = useAccount()
  const { addresses, loading } = useDeployments()
  const publicClient = usePublicClient()
  const { writeContractAsync, isPending } = useWriteContract()

  const [depositAmount, setDepositAmount] = useState('1000000')
  const [revenueAmount, setRevenueAmount] = useState('700000')
  const [repayAmount, setRepayAmount] = useState('')
  const [maxAuctionPrice, setMaxAuctionPrice] = useState('')
  const [maxPriceTouched, setMaxPriceTouched] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [waterfall, setWaterfall] = useState<WaterfallRow[]>([])
  const [holders, setHolders] = useState<HolderRow[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  const loanReads = useReadContracts({
    contracts: loan
      ? [
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'status' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'principal' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'outstandingPrincipal' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'accruedInterest' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'currentLtvBps' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'maxLtvBps' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'vault' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'borrower' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'cureDeadline' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'reserveBalance' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'nextDueDate' },
          { address: loan, abi: abis.AssetBackedLoan, functionName: 'aprBps' },
        ]
      : [],
    query: { enabled: !!loan, refetchInterval: 4_000 },
  })

  const status = loanReads.data?.[0]?.result as number | undefined
  const principal = loanReads.data?.[1]?.result as bigint | undefined
  const outstanding = loanReads.data?.[2]?.result as bigint | undefined
  const interest = loanReads.data?.[3]?.result as bigint | undefined
  const ltvBps = loanReads.data?.[4]?.result as bigint | undefined
  const maxLtvBps = loanReads.data?.[5]?.result as bigint | undefined
  const vault = loanReads.data?.[6]?.result as Address | undefined
  const borrower = loanReads.data?.[7]?.result as Address | undefined
  const cureDeadline = loanReads.data?.[8]?.result as bigint | undefined
  const reserve = loanReads.data?.[9]?.result as bigint | undefined
  const nextDue = loanReads.data?.[10]?.result as bigint | undefined
  const aprBps = loanReads.data?.[11]?.result as number | undefined

  const { data: raised } = useReadContract({
    address: vault,
    abi: abis.LoanVault,
    functionName: 'totalRaised',
    query: { enabled: !!vault, refetchInterval: 4_000 },
  })
  const { data: progressBps } = useReadContract({
    address: vault,
    abi: abis.LoanVault,
    functionName: 'fundingProgressBps',
    query: { enabled: !!vault, refetchInterval: 4_000 },
  })
  const { data: shareToken } = useReadContract({
    address: vault,
    abi: abis.LoanVault,
    functionName: 'shareToken',
    query: { enabled: !!vault },
  })
  const { data: minTicket } = useReadContract({
    address: vault,
    abi: abis.LoanVault,
    functionName: 'minTicket',
    query: { enabled: !!vault },
  })

  const auctionReads = useReadContracts({
    contracts:
      vault && status === 4
        ? [
            { address: vault, abi: auctionAbi, functionName: 'currentAuctionPrice' },
            { address: vault, abi: auctionAbi, functionName: 'auctionStartedAt' },
            { address: vault, abi: auctionAbi, functionName: 'auctionDuration' },
            { address: vault, abi: auctionAbi, functionName: 'auctionStartPrice' },
            { address: vault, abi: auctionAbi, functionName: 'auctionReservePrice' },
          ]
        : [],
    query: { enabled: !!vault && status === 4, refetchInterval: 3_000 },
  })
  const auctionPrice = auctionReads.data?.[0]?.result as bigint | undefined
  const auctionStartedAt = auctionReads.data?.[1]?.result as bigint | undefined
  const auctionDuration = auctionReads.data?.[2]?.result as bigint | undefined
  const auctionStartPrice = auctionReads.data?.[3]?.result as bigint | undefined
  const auctionReservePrice = auctionReads.data?.[4]?.result as bigint | undefined

  // Default the max price to the live quote plus 1% slippage until the user edits it.
  useEffect(() => {
    if (maxPriceTouched || auctionPrice === undefined) return
    const withBuffer = (auctionPrice * 101n + 99n) / 100n
    setMaxAuctionPrice(formatUnits((withBuffer + 999_999n) / 1_000_000n * 1_000_000n, 6))
  }, [auctionPrice, maxPriceTouched])
  const auctionEndsAt =
    auctionStartedAt !== undefined && auctionDuration !== undefined
      ? auctionStartedAt + auctionDuration
      : undefined
  const auctionCountdown = useCureCountdown(auctionEndsAt)

  const refreshEvents = useCallback(async () => {
    if (!loan || !vault || !shareToken || !publicClient) return

    const wfLogs = await publicClient.getContractEvents({
      address: loan,
      abi: abis.AssetBackedLoan,
      eventName: 'WaterfallExecuted',
      fromBlock: 0n,
      strict: true,
    })
    setWaterfall(
      wfLogs.map((log, i) => {
        const args = log.args as {
          amount: bigint
          toInterest: bigint
          toPrincipal: bigint
          toReserve: bigint
          toBorrower: bigint
          toPrepay: bigint
        }
        return {
          id: `${log.transactionHash}-${i}`,
          amount: args.amount,
          toInterest: args.toInterest,
          toPrincipal: args.toPrincipal,
          toReserve: args.toReserve,
          toBorrower: args.toBorrower,
          toPrepay: args.toPrepay,
          blockNumber: log.blockNumber,
        }
      }),
    )

    const transferLogs = await publicClient.getLogs({
      address: shareToken as Address,
      event: parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)'),
      fromBlock: 0n,
    })
    const set = new Set<string>()
    for (const log of transferLogs) {
      if (log.args.to && log.args.to !== zeroAddress) set.add(log.args.to)
      if (log.args.from && log.args.from !== zeroAddress) set.add(log.args.from)
    }
    const rows: HolderRow[] = []
    for (const addr of set) {
      const balance = (await publicClient.readContract({
        address: shareToken as Address,
        abi: abis.LoanShareToken,
        functionName: 'balanceOf',
        args: [addr as Address],
      })) as bigint
      if (balance === 0n) continue
      const pending = (await publicClient.readContract({
        address: vault,
        abi: abis.LoanVault,
        functionName: 'pending',
        args: [addr as Address],
      })) as bigint
      rows.push({ address: addr as Address, balance, pending })
    }
    rows.sort((a, b) => (a.balance > b.balance ? -1 : 1))
    setHolders(rows)
  }, [loan, vault, shareToken, publicClient])

  useEffect(() => {
    void refreshEvents()
    const id = window.setInterval(() => void refreshEvents(), 8_000)
    return () => window.clearInterval(id)
  }, [refreshEvents])

  async function approveUsdc(spender: Address, amount: bigint) {
    if (!addresses) throw new Error('Not deployed')
    const hash = await writeContractAsync({
      address: addresses.MockUSDC,
      abi: abis.MockUSDC,
      functionName: 'approve',
      args: [spender, amount],
    })
    await publicClient!.waitForTransactionReceipt({ hash })
  }

  async function runAction(label: string, fn: () => Promise<void>) {
    setActionError(null)
    setBusy(label)
    try {
      await fn()
      await loanReads.refetch()
      await refreshEvents()
    } catch (err) {
      setActionError(errorMessage(err, 'Action failed'))
    } finally {
      setBusy(null)
    }
  }

  async function onDeposit() {
    if (!vault || !addresses) return
    const amount = parseUsdcInput(depositAmount)
    await runAction('deposit', async () => {
      await approveUsdc(vault, amount)
      const hash = await writeContractAsync({
        address: vault,
        abi: abis.LoanVault,
        functionName: 'deposit',
        args: [amount],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onActivate() {
    if (!loan) return
    await runAction('activate', async () => {
      const hash = await writeContractAsync({
        address: loan,
        abi: abis.AssetBackedLoan,
        functionName: 'activate',
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onCancelFunding() {
    if (!loan) return
    await runAction('cancel', async () => {
      const hash = await writeContractAsync({
        address: loan,
        abi: abis.AssetBackedLoan,
        functionName: 'cancelFunding',
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onRefund() {
    if (!vault) return
    await runAction('refund', async () => {
      const hash = await writeContractAsync({
        address: vault,
        abi: abis.LoanVault,
        functionName: 'refund',
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onPayRevenue() {
    if (!loan || !addresses) return
    const amount = parseUsdcInput(revenueAmount)
    await runAction('revenue', async () => {
      await approveUsdc(loan, amount)
      const hash = await writeContractAsync({
        address: loan,
        abi: abis.AssetBackedLoan,
        functionName: 'payRevenue',
        args: [amount],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onRepay(full = false) {
    if (!loan || !addresses || outstanding === undefined || interest === undefined) return
    await runAction(full ? 'payoff' : 'repay', async () => {
      const quote = interest + outstanding
      if (full) {
        const approval = payoffWithBuffer(quote)
        await approveUsdc(loan, approval)
        const hash = await writeContractAsync({
          address: loan,
          abi: abis.AssetBackedLoan,
          functionName: 'repay',
          args: [MAX_UINT256],
        })
        await publicClient!.waitForTransactionReceipt({ hash })
      } else {
        const amount = parseUsdcInput(repayAmount)
        await approveUsdc(loan, amount)
        const hash = await writeContractAsync({
          address: loan,
          abi: abis.AssetBackedLoan,
          functionName: 'repay',
          args: [amount],
        })
        await publicClient!.waitForTransactionReceipt({ hash })
      }
    })
  }

  async function onCheckCovenant() {
    if (!loan) return
    await runAction('covenant', async () => {
      const hash = await writeContractAsync({
        address: loan,
        abi: abis.AssetBackedLoan,
        functionName: 'checkCovenant',
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onDeclareDefault() {
    if (!loan) return
    await runAction('default', async () => {
      const hash = await writeContractAsync({
        address: loan,
        abi: abis.AssetBackedLoan,
        functionName: 'declareDefault',
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  async function onBuyCollateral() {
    if (!vault || !addresses) return
    const maxPrice = parseUsdcInput(maxAuctionPrice)
    await runAction('auction-buy', async () => {
      await approveUsdc(vault, maxPrice)
      const hash = await writeContractAsync({
        address: vault,
        abi: auctionAbi,
        functionName: 'buyCollateral',
        args: [maxPrice],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
    })
  }

  if (loading) return <p className="text-sm text-ink-muted">Loading deployments…</p>
  if (!addresses) return <NotDeployed />
  if (!loan) return <p className="text-sm text-danger">Missing loan address.</p>

  const isBorrower =
    connected && borrower && connected.toLowerCase() === borrower.toLowerCase()
  const quote =
    interest !== undefined && outstanding !== undefined ? interest + outstanding : undefined

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link to="/" className="text-sm text-accent hover:underline">
            ← Dashboard
          </Link>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight">Loan detail</h2>
          <p className="mt-1 font-mono text-xs text-ink-muted">{loan}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {status !== undefined ? <StatusBadge status={status} /> : null}
            {borrower ? (
              <span className="text-xs text-ink-muted">
                Borrower {shortAddress(borrower)}
                {isBorrower ? ' (you)' : ''}
              </span>
            ) : null}
            {aprBps !== undefined ? (
              <span className="text-xs text-ink-muted">APR {(aprBps / 100).toFixed(1)}%</span>
            ) : null}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel px-4 py-3 text-sm">
          <p className="text-ink-muted">Outstanding</p>
          <p className="font-mono text-lg font-semibold tabular-nums">
            {(status === 5 || status === 6) ? 'Settled' : outstanding !== undefined ? formatUsdc(outstanding) : '…'}
          </p>
          {(status === 5 || status === 6) ? null : (<>
          <p className="mt-1 text-ink-muted">
            Interest {interest !== undefined ? formatUsdc(interest) : '…'}
          </p>
          <p className="text-ink-muted">
            Reserve {reserve !== undefined ? formatUsdc(reserve) : '…'}
          </p>
          </>)}
          {nextDue && (status === 2 || status === 3) ? (
            <p className="mt-1 text-xs text-ink-muted">
              Next due {new Date(Number(nextDue) * 1000).toLocaleString()}
            </p>
          ) : null}
        </div>
      </div>

      {actionError ? (
        <p className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {actionError}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        {(status === 5 || status === 6) ? (
          <div className="rounded-xl border border-line bg-panel p-5 text-sm text-ink-muted">
            Loan closed. LTV no longer applies.
          </div>
        ) : ltvBps !== undefined && maxLtvBps !== undefined ? (
          <LtvGauge ltvBps={ltvBps} maxLtvBps={maxLtvBps} />
        ) : (
          <div className="rounded-xl border border-line bg-panel p-5 text-sm text-ink-muted">
            LTV unavailable in Funding (or still loading).
          </div>
        )}
        {status === 3 ? <CureCountdown cureDeadline={cureDeadline} /> : null}
        {principal !== undefined ? (
          <FundingBar
            raised={(raised as bigint | undefined) ?? 0n}
            principal={principal}
            progressBps={progressBps as bigint | undefined}
          />
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {status === 0 ? (
          <ActionCard title="Funding desk">
            <p className="text-xs text-ink-muted">
              Min ticket {minTicket !== undefined ? formatUsdc(minTicket as bigint) : '…'}
            </p>
            <input
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm"
              placeholder="USDC amount"
            />
            <div className="mt-3 flex flex-wrap gap-2">
              <Btn
                onClick={() => void onDeposit()}
                disabled={!!busy || isPending}
                label={busy === 'deposit' ? 'Depositing…' : 'Deposit'}
              />
              <Btn
                onClick={() => void onActivate()}
                disabled={!!busy || isPending}
                label={busy === 'activate' ? 'Activating…' : 'Activate'}
              />
              <Btn
                onClick={() => void onCancelFunding()}
                disabled={!!busy || isPending}
                label="Cancel funding"
                tone="muted"
              />
            </div>
          </ActionCard>
        ) : null}

        {status === 1 ? (
          <ActionCard title="Cancelled">
            <Btn
              onClick={() => void onRefund()}
              disabled={!!busy || isPending}
              label={busy === 'refund' ? 'Refunding…' : 'Refund deposit'}
            />
          </ActionCard>
        ) : null}

        {status === 2 || status === 3 ? (
          <ActionCard title="Cashflows">
            <label className="block text-xs text-ink-muted">
              Revenue payment (GPU customer)
              <input
                value={revenueAmount}
                onChange={(e) => setRevenueAmount(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-ink"
              />
            </label>
            <Btn
              onClick={() => void onPayRevenue()}
              disabled={!!busy || isPending}
              label={busy === 'revenue' ? 'Paying…' : 'Pay revenue'}
            />
            <label className="mt-4 block text-xs text-ink-muted">
              Partial repay (USDC)
              <input
                value={repayAmount}
                onChange={(e) => setRepayAmount(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-ink"
              />
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              <Btn
                onClick={() => void onRepay(false)}
                disabled={!!busy || isPending || !repayAmount}
                label={busy === 'repay' ? 'Repaying…' : 'Repay'}
              />
              <Btn
                onClick={() => void onRepay(true)}
                disabled={!!busy || isPending || quote === undefined}
                label={
                  busy === 'payoff'
                    ? 'Paying off…'
                    : `Pay off loan${quote !== undefined ? ` (${formatUsdc(quote)})` : ''}`
                }
              />
            </div>
            <p className="mt-2 text-[11px] text-ink-muted">
              Full payoff approves quote plus 1% buffer, then calls repay(type(uint256).max).
            </p>
          </ActionCard>
        ) : null}

        <ActionCard title="Covenant / recovery">
          <div className="flex flex-wrap gap-2">
            {status === 2 || status === 3 ? (
              <Btn
                onClick={() => void onCheckCovenant()}
                disabled={!!busy || isPending}
                label={busy === 'covenant' ? 'Checking…' : 'Check covenant'}
              />
            ) : null}
            {status === 3 ? (
              <Btn
                onClick={() => void onDeclareDefault()}
                disabled={!!busy || isPending}
                label={busy === 'default' ? 'Declaring…' : 'Declare default'}
                tone="danger"
              />
            ) : null}
          </div>
          {status === 4 ? (
            <div className="mt-4 space-y-3 rounded-lg border border-warn/40 bg-warn-soft p-3">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <p className="text-ink-muted">Current auction price</p>
                  <p className="font-mono font-semibold">
                    {auctionPrice !== undefined ? formatUsdc(auctionPrice) : '…'}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Reserve floor</p>
                  <p className="font-mono font-semibold">
                    {auctionReservePrice !== undefined ? formatUsdc(auctionReservePrice) : '…'}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Starting price</p>
                  <p className="font-mono">
                    {auctionStartPrice !== undefined ? formatUsdc(auctionStartPrice) : '…'}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Reserve reached in</p>
                  <p className="font-mono">{auctionCountdown.label ?? '…'}</p>
                </div>
              </div>
              <label className="block text-xs text-ink-muted">
                Maximum price you will pay (USDC)
                <input
                  value={maxAuctionPrice}
                  onChange={(e) => {
                    setMaxPriceTouched(true)
                    setMaxAuctionPrice(e.target.value)
                  }}
                  className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-ink"
                />
              </label>
              <Btn
                onClick={() => void onBuyCollateral()}
                disabled={!!busy || isPending}
                label={busy === 'auction-buy' ? 'Buying collateral…' : 'Buy collateral'}
              />
              <p className="text-[11px] text-ink-muted">
                The price falls linearly until the reserve floor. The maximum-price input protects
                this transaction if the displayed quote changes.
              </p>
            </div>
          ) : null}
          {vault ? (
            <p className="mt-3 font-mono text-[11px] text-ink-muted">
              Vault {shortAddress(vault)}
              {shareToken ? ` · Shares ${shortAddress(shareToken as Address)}` : ''}
            </p>
          ) : null}
        </ActionCard>
      </div>

      <WaterfallChart rows={waterfall} />
      {vault ? (
        <HoldersTable
          holders={holders}
          vault={vault}
          connected={connected}
          onClaimed={() => void refreshEvents()}
        />
      ) : null}
    </div>
  )
}

function ActionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-panel p-5">
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">{title}</p>
      <div className="mt-3 space-y-2">{children}</div>
    </div>
  )
}

function Btn({
  label,
  onClick,
  disabled,
  tone = 'primary',
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  tone?: 'primary' | 'muted' | 'danger'
}) {
  const styles =
    tone === 'danger'
      ? 'bg-danger text-white hover:bg-red-800'
      : tone === 'muted'
        ? 'bg-surface text-ink border border-line hover:bg-slate-100'
        : 'bg-accent text-white hover:bg-teal-800'
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg px-3 py-2 text-xs font-semibold ${styles}`}
    >
      {label}
    </button>
  )
}
