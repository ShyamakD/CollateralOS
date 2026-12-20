import { useEffect, useMemo, useState } from 'react'
import {
  useAccount,
  usePublicClient,
  useReadContract,
  useWriteContract,
} from 'wagmi'
import type { Address } from 'viem'
import { abis } from '../config/contracts'
import { useDeployments } from '../hooks/useDeployments'
import { NotDeployed } from '../components/NotDeployed'
import { shortAddress } from '../config/hardhatAccounts'
import { formatShares, formatUsdc, parseSharePriceInput, parseSharesInput, errorMessage } from '../lib/format'

type Listing = {
  seller: Address
  shareToken: Address
  amount: bigint
  pricePerShare: bigint
  active: boolean
  id: number
}

export function Market() {
  const { address } = useAccount()
  const { addresses, loading } = useDeployments()
  const publicClient = usePublicClient()
  const { writeContractAsync, isPending } = useWriteContract()

  const [selectedLoan, setSelectedLoan] = useState<Address | ''>('')
  const [listings, setListings] = useState<Listing[]>([])
  const [listAmount, setListAmount] = useState('1000000')
  const [listPrice, setListPrice] = useState('0.99')
  const [buyAmounts, setBuyAmounts] = useState<Record<number, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const { data: loans } = useReadContract({
    address: addresses?.LoanFactory,
    abi: abis.LoanFactory,
    functionName: 'allLoans',
    query: { enabled: !!addresses?.LoanFactory },
  })

  const loanList = (loans as Address[] | undefined) ?? []

  const { data: vault } = useReadContract({
    address: selectedLoan || undefined,
    abi: abis.AssetBackedLoan,
    functionName: 'vault',
    query: { enabled: !!selectedLoan },
  })

  const { data: shareToken } = useReadContract({
    address: vault as Address | undefined,
    abi: abis.LoanVault,
    functionName: 'shareToken',
    query: { enabled: !!vault },
  })

  const market = addresses?.ShareMarket

  const refreshListings = async () => {
    if (!market || !shareToken || !publicClient) {
      setListings([])
      return
    }
    try {
      const [raw, ids] = (await Promise.all([
        publicClient.readContract({
          address: market,
          abi: abis.ShareMarket,
          functionName: 'listingsFor',
          args: [shareToken as Address],
        }),
        publicClient.readContract({
          address: market,
          abi: abis.ShareMarket,
          functionName: 'listingIdsFor',
          args: [shareToken as Address],
        }),
      ])) as [
        {
          seller: Address
          shareToken: Address
          amount: bigint
          pricePerShare: bigint
          active: boolean
        }[],
        bigint[],
      ]

      const mapped: Listing[] = raw
        .map((row, index) => ({ ...row, id: Number(ids[index]) }))
        .filter((r) => r.active && r.amount > 0n)
      setListings(mapped)
    } catch {
      setListings([])
    }
  }

  useEffect(() => {
    void refreshListings()
  }, [market, shareToken, publicClient])

  useEffect(() => {
    if (!selectedLoan && loanList.length) setSelectedLoan(loanList[0])
  }, [loanList, selectedLoan])

  const shareLabel = useMemo(
    () => (shareToken ? shortAddress(shareToken as Address) : 'n/a'),
    [shareToken],
  )

  async function approveShares(amount: bigint) {
    if (!shareToken || !market) return
    const hash = await writeContractAsync({
      address: shareToken as Address,
      abi: abis.LoanShareToken,
      functionName: 'approve',
      args: [market, amount],
    })
    await publicClient!.waitForTransactionReceipt({ hash })
  }

  async function approveUsdc(amount: bigint) {
    if (!addresses || !market) return
    const hash = await writeContractAsync({
      address: addresses.MockUSDC,
      abi: abis.MockUSDC,
      functionName: 'approve',
      args: [market, amount],
    })
    await publicClient!.waitForTransactionReceipt({ hash })
  }

  async function onList(e: React.FormEvent) {
    e.preventDefault()
    if (!market || !shareToken) return
    setError(null)
    setBusy(true)
    try {
      const amount = parseSharesInput(listAmount)
      const pricePerShare = parseSharePriceInput(listPrice)
      await approveShares(amount)
      const hash = await writeContractAsync({
        address: market,
        abi: abis.ShareMarket,
        functionName: 'list',
        args: [shareToken as Address, amount, pricePerShare],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
      await refreshListings()
    } catch (err) {
      setError(errorMessage(err, 'List failed'))
    } finally {
      setBusy(false)
    }
  }

  async function onBuy(id: number, listing: Listing) {
    if (!market || !addresses) return
    setError(null)
    setBusy(true)
    try {
      const amount = parseSharesInput(buyAmounts[id] || String(Number(listing.amount) / 1e6))
      const total = (amount * listing.pricePerShare) / 1_000_000n
      await approveUsdc(total)
      const hash = await writeContractAsync({
        address: market,
        abi: abis.ShareMarket,
        functionName: 'buy',
        args: [BigInt(id), amount],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
      await refreshListings()
    } catch (err) {
      setError(errorMessage(err, 'Buy failed'))
    } finally {
      setBusy(false)
    }
  }

  async function onCancel(id: number) {
    if (!market) return
    setBusy(true)
    try {
      const hash = await writeContractAsync({
        address: market,
        abi: abis.ShareMarket,
        functionName: 'cancel',
        args: [BigInt(id)],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
      await refreshListings()
    } catch (err) {
      setError(errorMessage(err, 'Cancel failed'))
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <p className="text-sm text-ink-muted">Loading deployments…</p>
  if (!addresses) return <NotDeployed />

  if (!market) {
    return (
      <div className="rounded-xl border border-line bg-panel p-8">
        <h2 className="text-2xl font-semibold">Secondary market</h2>
        <p className="mt-3 text-sm text-ink-muted">
          ShareMarket address is not in deployments/localhost.json yet (WS3/WS5). Once deployed,
          listings and trades will appear here.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Secondary</p>
        <h2 className="mt-1 text-3xl font-semibold tracking-tight">Share market</h2>
        <p className="mt-2 text-sm text-ink-muted">
          List and buy loan shares. Price is USDC per whole share (6 decimals).
        </p>
      </div>

      <label className="block max-w-md text-sm">
        <span className="font-medium">Loan</span>
        <select
          value={selectedLoan}
          onChange={(e) => setSelectedLoan(e.target.value as Address)}
          className="mt-1.5 w-full rounded-lg border border-line bg-panel px-3 py-2"
        >
          {loanList.map((l) => (
            <option key={l} value={l}>
              {shortAddress(l)}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-ink-muted">Share token {shareLabel}</p>
      </label>

      {error ? <p className="text-sm text-danger">{error}</p> : null}

      <form
        onSubmit={(e) => void onList(e)}
        className="grid gap-3 rounded-xl border border-line bg-panel p-5 sm:grid-cols-3"
      >
        <label className="text-sm">
          Shares
          <input
            value={listAmount}
            onChange={(e) => setListAmount(e.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm"
          />
        </label>
        <label className="text-sm">
          Price per share (USDC)
          <input
            value={listPrice}
            onChange={(e) => setListPrice(e.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm"
          />
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={busy || isPending || !shareToken}
            className="w-full rounded-lg bg-ink px-4 py-2.5 text-sm font-semibold text-white"
          >
            {busy ? 'Working…' : 'List shares'}
          </button>
        </div>
      </form>

      <div className="overflow-hidden rounded-xl border border-line bg-panel">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-surface text-xs uppercase tracking-wide text-ink-muted">
            <tr>
              <th className="px-5 py-3">ID</th>
              <th className="px-5 py-3">Seller</th>
              <th className="px-5 py-3">Amount</th>
              <th className="px-5 py-3">Price / share</th>
              <th className="px-5 py-3">Buy</th>
            </tr>
          </thead>
          <tbody>
            {listings.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-5 py-8 text-ink-muted">
                  No active listings for this loan.
                </td>
              </tr>
            ) : (
              listings.map((l) => {
                const isSeller =
                  address && l.seller.toLowerCase() === address.toLowerCase()
                return (
                  <tr key={l.id} className="border-t border-line">
                    <td className="px-5 py-3 font-mono">{l.id}</td>
                    <td className="px-5 py-3 font-mono text-xs">{shortAddress(l.seller)}</td>
                    <td className="px-5 py-3 font-mono">{formatShares(l.amount)}</td>
                    <td className="px-5 py-3 font-mono">{formatUsdc(l.pricePerShare, 4)}</td>
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          value={buyAmounts[l.id] ?? ''}
                          onChange={(e) =>
                            setBuyAmounts((prev) => ({ ...prev, [l.id]: e.target.value }))
                          }
                          placeholder="shares"
                          className="w-28 rounded border border-line bg-surface px-2 py-1 font-mono text-xs"
                        />
                        <button
                          type="button"
                          disabled={busy || !!isSeller}
                          onClick={() => void onBuy(l.id, l)}
                          className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          Buy
                        </button>
                        {isSeller ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onCancel(l.id)}
                            className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
