import { BaseError, ContractFunctionRevertedError, formatUnits, parseUnits } from 'viem'

export const USDC_DECIMALS = 6
export const SHARE_DECIMALS = 6
export const BPS_DENOM = 10_000

export function formatUsdc(amount: bigint, digits = 2): string {
  const n = Number(formatUnits(amount, USDC_DECIMALS))
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n)
}

export function formatShares(amount: bigint, digits = 2): string {
  const n = Number(formatUnits(amount, SHARE_DECIMALS))
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n)
}

export function formatBps(bps: bigint | number, digits = 1): string {
  const value = Number(bps) / 100
  return `${value.toFixed(digits)}%`
}

export function parseUsdcInput(value: string): bigint {
  const cleaned = value.replace(/,/g, '').trim()
  if (!cleaned) return 0n
  return parseUnits(cleaned, USDC_DECIMALS)
}

export function parseSharesInput(value: string): bigint {
  const cleaned = value.replace(/,/g, '').trim()
  if (!cleaned) return 0n
  return parseUnits(cleaned, SHARE_DECIMALS)
}

export function parseSharePriceInput(value: string): bigint {
  const cleaned = value.replace(/,/g, '').trim()
  if (!cleaned) return 0n
  return parseUnits(cleaned, USDC_DECIMALS)
}

export function payoffWithBuffer(quote: bigint): bigint {
  return quote + quote / 100n
}

export const MAX_UINT256 = 2n ** 256n - 1n

export function formatDuration(seconds: number): string {
  if (seconds <= 0) return '0s'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

export const LOAN_STATUS = [
  'Funding',
  'Cancelled',
  'Active',
  'Breach',
  'Defaulted',
  'Repaid',
  'Closed',
] as const

export type LoanStatusName = (typeof LOAN_STATUS)[number]

export function statusName(status: number): LoanStatusName {
  return LOAN_STATUS[status] ?? 'Funding'
}

/** Short, human-readable message for a failed wallet/contract call. */
export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName
      if (name) {
        const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        return `Transaction reverted: ${words}`
      }
      if (revert.reason) return `Transaction reverted: ${revert.reason}`
    }
    return err.shortMessage || fallback
  }
  return err instanceof Error ? err.message : fallback
}
