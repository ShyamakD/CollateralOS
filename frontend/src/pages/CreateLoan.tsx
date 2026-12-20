import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  useAccount,
  usePublicClient,
  useReadContract,
  useWriteContract,
  useWaitForTransactionReceipt,
} from 'wagmi'
import { decodeEventLog, type Address, type Hex } from 'viem'
import { abis } from '../config/contracts'
import { useDeployments } from '../hooks/useDeployments'
import { NotDeployed } from '../components/NotDeployed'
import { DEMO_DEFAULTS, GPU_H100 } from '../lib/constants'
import { parseUsdcInput, errorMessage } from '../lib/format'
import { keccak256, toBytes } from 'viem'

type OwnedAsset = {
  tokenId: bigint
  externalId: string
  purchaseValue: bigint
  lienHolder: Address
}

export function CreateLoan() {
  const navigate = useNavigate()
  const { address } = useAccount()
  const { addresses, loading } = useDeployments()
  const publicClient = usePublicClient()
  const { writeContractAsync, isPending } = useWriteContract()

  const [assets, setAssets] = useState<OwnedAsset[]>([])
  const [loadingAssets, setLoadingAssets] = useState(false)
  const [collateralId, setCollateralId] = useState('')
  const [principal, setPrincipal] = useState<string>(DEMO_DEFAULTS.principalUsdc)
  const [aprBps, setAprBps] = useState<string>(String(DEMO_DEFAULTS.aprBps))
  const [numPeriods, setNumPeriods] = useState<string>(String(DEMO_DEFAULTS.numPeriods))
  const [periodLength, setPeriodLength] = useState<string>(String(DEMO_DEFAULTS.periodLength))
  const [gracePeriod, setGracePeriod] = useState<string>(String(DEMO_DEFAULTS.gracePeriod))
  const [maxLtvBps, setMaxLtvBps] = useState<string>(String(DEMO_DEFAULTS.maxLtvBps))
  const [originationMaxLtvBps, setOriginationMaxLtvBps] = useState<string>(
    String(DEMO_DEFAULTS.originationMaxLtvBps),
  )
  const [curePeriod, setCurePeriod] = useState<string>(String(DEMO_DEFAULTS.curePeriod))
  const [minTicket, setMinTicket] = useState<string>(DEMO_DEFAULTS.minTicketUsdc)
  const [reserveTarget, setReserveTarget] = useState<string>(DEMO_DEFAULTS.reserveTargetUsdc)
  const [error, setError] = useState<string | null>(null)
  const [step, setStep] = useState<'idle' | 'approve' | 'create'>('idle')
  const [txHash, setTxHash] = useState<Hex | undefined>()

  const { isSuccess: txDone } = useWaitForTransactionReceipt({ hash: txHash })

  const freeAssets = useMemo(
    () => assets.filter((a) => a.lienHolder === '0x0000000000000000000000000000000000000000'),
    [assets],
  )

  useEffect(() => {
    if (!addresses?.CollateralRegistry || !address || !publicClient) return
    let cancelled = false
    async function load() {
      setLoadingAssets(true)
      try {
        const logs = await publicClient!.getContractEvents({
          address: addresses!.CollateralRegistry,
          abi: abis.CollateralRegistry,
          eventName: 'AssetMinted',
          fromBlock: 0n,
          strict: true,
        })
        const owned: OwnedAsset[] = []
        for (const log of logs) {
          const args = log.args as { tokenId?: bigint }
          if (args.tokenId === undefined) continue
          const tokenId = args.tokenId
          const owner = await publicClient!.readContract({
            address: addresses!.CollateralRegistry,
            abi: abis.CollateralRegistry,
            functionName: 'ownerOf',
            args: [tokenId],
          })
          if ((owner as string).toLowerCase() !== address!.toLowerCase()) continue
          const asset = (await publicClient!.readContract({
            address: addresses!.CollateralRegistry,
            abi: abis.CollateralRegistry,
            functionName: 'getAsset',
            args: [tokenId],
          })) as {
            externalId: string
            purchaseValue: bigint
          }
          const lienHolder = (await publicClient!.readContract({
            address: addresses!.CollateralRegistry,
            abi: abis.CollateralRegistry,
            functionName: 'lienHolder',
            args: [tokenId],
          })) as Address
          owned.push({
            tokenId,
            externalId: asset.externalId,
            purchaseValue: asset.purchaseValue,
            lienHolder,
          })
        }
        if (!cancelled) {
          setAssets(owned)
          if (owned.length && !collateralId) {
            const free = owned.find(
              (a) => a.lienHolder === '0x0000000000000000000000000000000000000000',
            )
            if (free) setCollateralId(String(free.tokenId))
          }
        }
      } finally {
        if (!cancelled) setLoadingAssets(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [addresses, address, publicClient, collateralId])

  const { data: latestBlock } = useReadContract({
    address: addresses?.LoanFactory,
    abi: abis.LoanFactory,
    functionName: 'loanCount',
    query: { enabled: false },
  })
  void latestBlock

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!addresses || !address || !publicClient) return
    setError(null)
    try {
      const tokenId = BigInt(collateralId)
      setStep('approve')
      const approveHash = await writeContractAsync({
        address: addresses.CollateralRegistry,
        abi: abis.CollateralRegistry,
        functionName: 'approve',
        args: [addresses.LoanFactory, tokenId],
      })
      await publicClient.waitForTransactionReceipt({ hash: approveHash })

      const now = Math.floor(Date.now() / 1000)
      const params = {
        collateralId: tokenId,
        principal: parseUsdcInput(principal),
        aprBps: Number(aprBps),
        numPeriods: Number(numPeriods),
        periodLength: Number(periodLength),
        gracePeriod: Number(gracePeriod),
        maxLtvBps: Number(maxLtvBps),
        originationMaxLtvBps: Number(originationMaxLtvBps),
        curePeriod: Number(curePeriod),
        fundingDeadline: BigInt(now + DEMO_DEFAULTS.fundingWindowSeconds),
        minTicket: parseUsdcInput(minTicket),
        reserveTarget: parseUsdcInput(reserveTarget),
        agreementHash: keccak256(toBytes('demo-agreement')),
      }

      setStep('create')
      const createHash = await writeContractAsync({
        address: addresses.LoanFactory,
        abi: abis.LoanFactory,
        functionName: 'createLoan',
        args: [params],
      })
      setTxHash(createHash)
      const receipt = await publicClient.waitForTransactionReceipt({ hash: createHash })
      let loanAddress: Address | undefined
      for (const log of receipt.logs) {
        try {
          const decoded = decodeEventLog({
            abi: abis.LoanFactory,
            data: log.data,
            topics: log.topics,
          })
          if (decoded.eventName === 'LoanCreated') {
            const created = decoded.args as unknown as { loan: Address }
            loanAddress = created.loan
            break
          }
        } catch {
          // not this event
        }
      }
      if (loanAddress) navigate(`/loans/${loanAddress}`)
      else navigate('/')
    } catch (err) {
      setError(errorMessage(err, 'Transaction failed'))
      setStep('idle')
    }
  }

  if (loading) return <p className="text-sm text-ink-muted">Loading deployments…</p>
  if (!addresses) return <NotDeployed />

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Origination</p>
        <h2 className="mt-1 text-3xl font-semibold tracking-tight">Create loan</h2>
        <p className="mt-2 text-sm text-ink-muted">
          Select an owned collateral NFT, set terms, then approve and create (two transactions).
        </p>
      </div>

      <form onSubmit={(e) => void onSubmit(e)} className="space-y-5 rounded-xl border border-line bg-panel p-6 shadow-sm">
        <label className="block text-sm">
          <span className="font-medium">Collateral NFT</span>
          <select
            required
            value={collateralId}
            onChange={(e) => setCollateralId(e.target.value)}
            className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2"
          >
            <option value="">{loadingAssets ? 'Loading…' : 'Select asset'}</option>
            {freeAssets.map((a) => (
              <option key={String(a.tokenId)} value={String(a.tokenId)}>
                #{String(a.tokenId)} · {a.externalId || 'asset'} ·{' '}
                {(Number(a.purchaseValue) / 1e6).toLocaleString()} USDC
              </option>
            ))}
          </select>
          {assets.length > 0 && freeAssets.length === 0 ? (
            <p className="mt-1 text-xs text-warn">All owned assets are encumbered.</p>
          ) : null}
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Principal (USDC)" value={principal} onChange={setPrincipal} />
          <Field label="APR (bps)" value={aprBps} onChange={setAprBps} />
          <Field label="Periods" value={numPeriods} onChange={setNumPeriods} />
          <Field label="Period length (sec)" value={periodLength} onChange={setPeriodLength} />
          <Field label="Grace period (sec)" value={gracePeriod} onChange={setGracePeriod} />
          <Field label="Max LTV (bps)" value={maxLtvBps} onChange={setMaxLtvBps} />
          <Field
            label="Origination max LTV (bps)"
            value={originationMaxLtvBps}
            onChange={setOriginationMaxLtvBps}
          />
          <Field label="Cure period (sec)" value={curePeriod} onChange={setCurePeriod} />
          <Field label="Min ticket (USDC)" value={minTicket} onChange={setMinTicket} />
          <Field label="Reserve target (USDC)" value={reserveTarget} onChange={setReserveTarget} />
        </div>

        <p className="text-xs text-ink-muted">
          Asset type reference: GPU_H100 ({GPU_H100.slice(0, 10)}…). Defaults match the demo scenario
          (5 min periods, 3 min cure).
        </p>

        {error ? <p className="text-sm text-danger">{error}</p> : null}
        {txDone ? <p className="text-sm text-ok">Loan created.</p> : null}

        <button
          type="submit"
          disabled={isPending || step !== 'idle' || !collateralId}
          className="w-full rounded-lg bg-ink px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {step === 'approve'
            ? 'Approving NFT…'
            : step === 'create'
              ? 'Creating loan…'
              : 'Approve NFT and create loan'}
        </button>
      </form>
    </div>
  )
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      <input
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm"
      />
    </label>
  )
}
