import { useEffect, useState } from 'react'
import { useAccount, usePublicClient, useReadContract, useWriteContract } from 'wagmi'
import { abis } from '../config/contracts'
import { useDeployments } from '../hooks/useDeployments'
import { NotDeployed } from '../components/NotDeployed'
import { DEMO_ACCOUNTS } from '../config/hardhatAccounts'
import { GPU_H100 } from '../lib/constants'
import { formatBps, formatUsdc, errorMessage } from '../lib/format'

export function OracleAdmin() {
  const { address } = useAccount()
  const { addresses, loading } = useDeployments()
  const publicClient = usePublicClient()
  const { writeContractAsync, isPending } = useWriteContract()

  const [indexBps, setIndexBps] = useState(10_000)
  const [advanceSeconds, setAdvanceSeconds] = useState(300)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sampleTokenId, setSampleTokenId] = useState('1')
  const [sampleValue, setSampleValue] = useState<bigint | null>(null)

  const { data: market, refetch } = useReadContract({
    address: addresses?.ValuationOracle,
    abi: abis.ValuationOracle,
    functionName: 'marketIndex',
    args: [GPU_H100],
    query: { enabled: !!addresses?.ValuationOracle },
  })

  const { data: updaterRole } = useReadContract({
    address: addresses?.ValuationOracle,
    abi: abis.ValuationOracle,
    functionName: 'UPDATER_ROLE',
    query: { enabled: !!addresses?.ValuationOracle },
  })

  const { data: isUpdater } = useReadContract({
    address: addresses?.ValuationOracle,
    abi: abis.ValuationOracle,
    functionName: 'hasRole',
    args: [updaterRole as `0x${string}`, address!],
    query: { enabled: !!addresses?.ValuationOracle && !!updaterRole && !!address },
  })

  useEffect(() => {
    if (market) {
      const [bps] = market as [number, bigint]
      setIndexBps(Number(bps))
    }
  }, [market])

  const isDeployer =
    address &&
    address.toLowerCase() === DEMO_ACCOUNTS[0].address.toLowerCase()

  async function onSetIndex() {
    if (!addresses) return
    setError(null)
    setMessage(null)
    try {
      const hash = await writeContractAsync({
        address: addresses.ValuationOracle,
        abi: abis.ValuationOracle,
        functionName: 'setMarketIndex',
        args: [GPU_H100, indexBps],
      })
      await publicClient!.waitForTransactionReceipt({ hash })
      await refetch()
      setMessage(`GPU_H100 index set to ${indexBps} bps.`)
    } catch (err) {
      setError(errorMessage(err, 'Update failed'))
    }
  }

  async function onAdvanceTime(seconds = advanceSeconds) {
    setError(null)
    setMessage(null)
    try {
      const rpc = 'http://127.0.0.1:8545'
      const increase = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'evm_increaseTime',
          params: [seconds],
        }),
      })
      const increaseJson = (await increase.json()) as { error?: { message: string } }
      if (increaseJson.error) throw new Error(increaseJson.error.message)

      const mine = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'evm_mine',
          params: [],
        }),
      })
      const mineJson = (await mine.json()) as { error?: { message: string } }
      if (mineJson.error) throw new Error(mineJson.error.message)

      setMessage(`Advanced time by ${seconds}s and mined a block.`)
    } catch (err) {
      setError(
        errorMessage(err, 'evm_increaseTime failed (local Hardhat node only)'),
      )
    }
  }

  async function onReadValue() {
    if (!addresses || !publicClient) return
    setError(null)
    try {
      // Call by functionName so we never touch contract.valueOf (Object.prototype collision).
      const value = (await publicClient.readContract({
        address: addresses.ValuationOracle,
        abi: abis.ValuationOracle,
        functionName: 'valueOf',
        args: [addresses.CollateralRegistry, BigInt(sampleTokenId)],
      })) as bigint
      setSampleValue(value)
    } catch (err) {
      setSampleValue(null)
      setError(errorMessage(err, 'valueOf failed'))
    }
  }

  if (loading) return <p className="text-sm text-ink-muted">Loading deployments…</p>
  if (!addresses) return <NotDeployed />

  const currentBps = market ? Number((market as [number, bigint])[0]) : null
  const updatedAt = market ? Number((market as [number, bigint])[1]) : null
  const showControls = Boolean(isUpdater || isDeployer)

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Oracle</p>
        <h2 className="mt-1 text-3xl font-semibold tracking-tight">Oracle admin</h2>
        <p className="mt-2 text-sm text-ink-muted">
          Adjust the GPU_H100 market index and advance local chain time for demos.
        </p>
      </div>

      <div className="rounded-xl border border-line bg-panel p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
          GPU_H100 index
        </p>
        <p className="mt-2 font-mono text-3xl font-semibold tabular-nums">
          {currentBps !== null ? formatBps(currentBps) : '…'}
          <span className="ml-2 text-base font-normal text-ink-muted">
            ({currentBps ?? '…'} bps)
          </span>
        </p>
        {updatedAt ? (
          <p className="mt-1 text-xs text-ink-muted">
            Updated {new Date(updatedAt * 1000).toLocaleString()}
          </p>
        ) : null}

        {showControls ? (
          <div className="mt-6 space-y-4">
            <label className="block text-sm">
              <div className="flex justify-between">
                <span className="font-medium">Index slider</span>
                <span className="font-mono tabular-nums">{indexBps} bps</span>
              </div>
              <input
                type="range"
                min={3_000}
                max={12_000}
                step={100}
                value={indexBps}
                onChange={(e) => setIndexBps(Number(e.target.value))}
                className="mt-3 w-full accent-accent"
              />
              <div className="mt-1 flex justify-between text-[11px] text-ink-muted">
                <span>3,000</span>
                <span>10,000 par</span>
                <span>12,000</span>
              </div>
            </label>
            <button
              type="button"
              onClick={() => void onSetIndex()}
              disabled={isPending}
              className="rounded-lg bg-ink px-4 py-2.5 text-sm font-semibold text-white"
            >
              {isPending ? 'Updating…' : 'Set market index'}
            </button>
          </div>
        ) : (
          <p className="mt-4 text-sm text-ink-muted">
            Switch to the Deployer / Oracle wallet (updater role) to change the index.
          </p>
        )}
      </div>

      <div className="rounded-xl border border-line bg-panel p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
          Local time travel
        </p>
        <p className="mt-2 text-sm text-ink-muted">
          Calls evm_increaseTime and evm_mine on the Hardhat RPC (localhost only).
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            Seconds
            <input
              type="number"
              value={advanceSeconds}
              onChange={(e) => setAdvanceSeconds(Number(e.target.value))}
              className="mt-1 block w-36 rounded-lg border border-line bg-surface px-3 py-2 font-mono"
            />
          </label>
          <button
            type="button"
            onClick={() => void onAdvanceTime()}
            className="rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white"
          >
            Advance time
          </button>
          <button
            type="button"
            onClick={() => {
              setAdvanceSeconds(180)
              void onAdvanceTime(180)
            }}
            className="rounded-lg border border-line px-3 py-2 text-xs font-semibold"
          >
            +3 min (cure)
          </button>
          <button
            type="button"
            onClick={() => {
              setAdvanceSeconds(300)
              void onAdvanceTime(300)
            }}
            className="rounded-lg border border-line px-3 py-2 text-xs font-semibold"
          >
            +5 min (period)
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-panel p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
          Collateral valueOf
        </p>
        <p className="mt-2 text-sm text-ink-muted">
          Reads oracle value via readContract functionName &quot;valueOf&quot; (avoids the JS
          prototype collision).
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            Token ID
            <input
              value={sampleTokenId}
              onChange={(e) => setSampleTokenId(e.target.value)}
              className="mt-1 block w-28 rounded-lg border border-line bg-surface px-3 py-2 font-mono"
            />
          </label>
          <button
            type="button"
            onClick={() => void onReadValue()}
            className="rounded-lg border border-line px-4 py-2.5 text-sm font-semibold"
          >
            Read value
          </button>
        </div>
        {sampleValue !== null ? (
          <p className="mt-3 font-mono text-lg font-semibold">{formatUsdc(sampleValue)}</p>
        ) : null}
      </div>

      {message ? <p className="text-sm text-ok">{message}</p> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  )
}
