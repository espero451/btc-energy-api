import { BlockchainClient, RawBlock } from './blockchain-client'

const ENERGY_PER_BYTE_KWH = 4.56
const DAY_MS = 24 * 60 * 60 * 1000

export type EnergyPerTransactionByBlockInput = {
  blockHash?: string | null
  blockHeight?: number | null
}

export type EnergyPerTransactionByBlockResult = {
  blockHash: string
  blockHeight: number
  transactionCount: number
  energyPerTransactionKWh: number
  totalBlockEnergyKWh: number
}

export type DailyEnergyConsumptionPoint = {
  date: string
  totalEnergyKWh: number
  blockCount: number
}

export type WalletEnergyConsumptionResult = {
  address: string
  transactionCount: number
  totalEnergyKWh: number
}

function sumBlockTxBytes(block: RawBlock): number {
  return block.tx.reduce((sum, tx) => sum + tx.size, 0)
}

function formatDateFromUnixMs(unixMs: number): string {
  return new Date(unixMs).toISOString().slice(0, 10)
}

function utcDayStartUnixMs(daysAgo: number): number {
  const now = new Date()
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return dayStart - daysAgo * DAY_MS
}

function assertExactlyOneBlockSelector(
  input: EnergyPerTransactionByBlockInput,
): void {
  const hasHash = typeof input.blockHash === 'string' && input.blockHash.length > 0
  const hasHeight = typeof input.blockHeight === 'number'

  if (hasHash === hasHeight) {
    throw new Error('Provide exactly one of blockHash or blockHeight')
  }
}

export class EnergyService {
  constructor(private readonly blockchainClient: BlockchainClient) {}

  async getEnergyPerTransactionByBlock(
    input: EnergyPerTransactionByBlockInput,
  ): Promise<EnergyPerTransactionByBlockResult> {
    assertExactlyOneBlockSelector(input)

    const block = input.blockHash
      ? await this.blockchainClient.getRawBlockByHash(input.blockHash)
      : await this.blockchainClient.getRawBlockByHeight(input.blockHeight as number)

    const transactionCount = block.tx.length
    const totalBytes = sumBlockTxBytes(block)
    const totalBlockEnergyKWh = totalBytes * ENERGY_PER_BYTE_KWH
    const energyPerTransactionKWh = transactionCount > 0
      ? totalBlockEnergyKWh / transactionCount
      : 0

    return {
      blockHash: block.hash,
      blockHeight: block.height,
      transactionCount,
      energyPerTransactionKWh,
      totalBlockEnergyKWh,
    }
  }

  async getDailyEnergyConsumptionLastDays(days: number): Promise<DailyEnergyConsumptionPoint[]> {
    const cumulativePoints = await this.blockchainClient.getDailyCumulativeBlockSizeByLastDays(days)
    const cumulativeByDate = new Map<string, number>()

    for (const point of cumulativePoints) {
      cumulativeByDate.set(point.date, point.sizeMb)
    }

    const points: DailyEnergyConsumptionPoint[] = []
    for (let daysAgo = days; daysAgo >= 1; daysAgo -= 1) { // Excluding today
      const dayStartUnixMs = utcDayStartUnixMs(daysAgo)
      const dayLabel = formatDateFromUnixMs(dayStartUnixMs)
      const prevDayLabel = formatDateFromUnixMs(dayStartUnixMs - DAY_MS)
      const currentSizeMb = cumulativeByDate.get(dayLabel) ?? 0
      const previousSizeMb = cumulativeByDate.get(prevDayLabel) ?? 0
      // Daily blockchain growth is a delta of cumulative chart points.
      const dailySizeMb = Math.max(0, currentSizeMb - previousSizeMb)
      // The chart returns MB, convert to bytes for the energy formula.
      const dailyBytes = dailySizeMb * 1_000_000
      const blockHashes = await this.blockchainClient.getBlockHashesByDayStartUnixMs(dayStartUnixMs)

      points.push({
        date: dayLabel,
        totalEnergyKWh: dailyBytes * ENERGY_PER_BYTE_KWH,
        blockCount: blockHashes.length,
      })
    }

    return points
  }

  async getWalletEnergyConsumption(address: string): Promise<WalletEnergyConsumptionResult> {
    const transactions = await this.blockchainClient.getWalletTransactions(address)
    const totalBytes = transactions.reduce((sum, tx) => sum + (tx.size ?? 0), 0)

    return {
      address,
      transactionCount: transactions.length,
      totalEnergyKWh: totalBytes * ENERGY_PER_BYTE_KWH,
    }
  }
}

export { ENERGY_PER_BYTE_KWH }
