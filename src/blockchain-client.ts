const BLOCKCHAIN_API_BASE_URL = 'https://blockchain.info'
const BLOCKCHAIN_CHARTS_API_BASE_URL = 'https://api.blockchain.info'
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000
const CACHE_TTL_MS = 15 * 60 * 1_000
const REQUEST_DELAY_MS = 350
const MAX_CONCURRENCY = 1
const WALLET_PAGE_SIZE = 50
const MAX_WALLET_PAGES = 20

export type BlockTx = {
  hash: string
  size: number
}

export type RawBlock = {
  hash: string
  height: number
  time: number
  tx: BlockTx[]
}

type BlockHeightResponse = {
  blocks: RawBlock[]
}

type DayBlocksItem = {
  hash: string
  size?: number
}

type DayBlocksResponse = DayBlocksItem[]

export type DailyBlocksAggregate = {
  date: string
  blockCount: number
  totalBytes: number
}

export type DailyCumulativeSizePoint = {
  date: string
  sizeMb: number
}

type RawAddrTransaction = {
  hash: string
  size?: number
}

type RawAddrResponse = {
  n_tx: number
  txs: RawAddrTransaction[]
}

type ChartValue = {
  x: number
  y: number
}

type ChartResponse = {
  values: ChartValue[]
}

type CacheEntry<TValue> = {
  expiresAt: number
  value: TValue
}

// --- In-memory Cache -------------------------------------------------------

const cache = new Map<string, CacheEntry<unknown>>()
const inFlight = new Map<string, Promise<unknown>>()
const waitQueue: Array<() => void> = []
let activeRequests = 0
let lastRequestStartedAt = 0

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function acquireRequestSlot(): Promise<void> {
  if (activeRequests < MAX_CONCURRENCY) {
    activeRequests += 1
    return
  }

  await new Promise<void>((resolve) => {
    waitQueue.push(resolve)
  })
  activeRequests += 1
}

function releaseRequestSlot(): void {
  activeRequests -= 1
  const next = waitQueue.shift()

  if (next) {
    next()
  }
}

async function runThrottled<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
  await acquireRequestSlot()

  try {
    const now = Date.now()
    const waitMs = Math.max(0, REQUEST_DELAY_MS - (now - lastRequestStartedAt))

    if (waitMs > 0) {
      await delay(waitMs)
    }

    lastRequestStartedAt = Date.now()
    return operation()
  } finally {
    releaseRequestSlot()
  }
}

async function getCachedOrFetch<TValue>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<TValue>,
): Promise<TValue> {
  const now = Date.now()
  const cached = cache.get(key)

  if (cached && cached.expiresAt > now) {
    return cached.value as TValue
  }

  const pending = inFlight.get(key)
  if (pending) {
    return pending as Promise<TValue>
  }

  const requestPromise = fetcher()
    .then((value) => {
      cache.set(key, { expiresAt: now + ttlMs, value })
      return value
    })
    .finally(() => {
      inFlight.delete(key)
    })

  inFlight.set(key, requestPromise)
  return requestPromise
}

// --- HTTP Layer ------------------------------------------------------------

async function fetchJson<TResponse>(pathWithQuery: string): Promise<TResponse> {
  return runThrottled(async () => {
    const controller = new AbortController()
    const timeoutHandle = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS)
    const url = pathWithQuery.startsWith('http')
      ? pathWithQuery
      : `${BLOCKCHAIN_API_BASE_URL}${pathWithQuery}`

    try {
      const response = await fetch(url, { signal: controller.signal })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      return await response.json() as TResponse
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('Blockchain API request timed out')
      }

      if (error instanceof Error) {
        throw new Error(`Blockchain API request failed: ${error.message}`)
      }

      throw new Error('Blockchain API request failed with unknown error')
    } finally {
      clearTimeout(timeoutHandle)
    }
  })
}

// --- Public Client ---------------------------------------------------------

export class BlockchainClient {
  async getRawBlockByHash(blockHash: string): Promise<RawBlock> {
    const key = `rawblock:${blockHash}`
    const path = `/rawblock/${encodeURIComponent(blockHash)}`

    return getCachedOrFetch(key, CACHE_TTL_MS, async () => {
      const block = await fetchJson<RawBlock>(path)
      return block
    })
  }

  async getRawBlockByHeight(blockHeight: number): Promise<RawBlock> {
    const key = `blockheight:${blockHeight}`
    const path = `/block-height/${blockHeight}?format=json`

    return getCachedOrFetch(key, CACHE_TTL_MS, async () => {
      const payload = await fetchJson<BlockHeightResponse>(path)
      const block = payload.blocks?.[0]

      if (!block) {
        throw new Error('Block not found by provided height')
      }

      return block
    })
  }

  async getBlockHashesByDayStartUnixMs(dayStartUnixMs: number): Promise<string[]> {
    const key = `dayblocks:${dayStartUnixMs}`
    const path = `/blocks/${dayStartUnixMs}?format=json`

    return getCachedOrFetch(key, CACHE_TTL_MS, async () => {
      const payload = await fetchJson<DayBlocksResponse>(path)
      return payload.map((block) => block.hash)
    })
  }

  async getDailyBlocksAggregateByLastDays(days: number): Promise<DailyBlocksAggregate[]> {
    const key = `charts:aggregate:${days}`
    const blocksSizeUrl =
      `${BLOCKCHAIN_CHARTS_API_BASE_URL}/charts/blocks-size?timespan=${days}days&format=json`
    const avgBlockSizeUrl =
      `${BLOCKCHAIN_CHARTS_API_BASE_URL}/charts/avg-block-size?timespan=${days}days&format=json`

    return getCachedOrFetch(key, CACHE_TTL_MS, async () => {
      const [sizePayload, avgPayload] = await Promise.all([
        fetchJson<ChartResponse>(blocksSizeUrl),
        fetchJson<ChartResponse>(avgBlockSizeUrl),
      ])

      const bytesByDay = new Map<string, number>()
      for (const item of sizePayload.values) {
        const day = new Date(item.x * 1_000).toISOString().slice(0, 10)
        bytesByDay.set(day, item.y)
      }

      return avgPayload.values.map((item) => {
        const day = new Date(item.x * 1_000).toISOString().slice(0, 10)
        const totalBytes = bytesByDay.get(day) ?? 0
        const blockCount = item.y > 0
          ? Math.max(0, Math.round(totalBytes / item.y))
          : 0

        return {
          date: day,
          blockCount,
          totalBytes,
        }
      })
    })
  }

  async getDailyCumulativeBlockSizeByLastDays(days: number): Promise<DailyCumulativeSizePoint[]> {
    const daysWithBaseline = days + 1
    const key = `charts:blocks-size:cumulative:${daysWithBaseline}`
    const url =
      `${BLOCKCHAIN_CHARTS_API_BASE_URL}/charts/blocks-size?timespan=${daysWithBaseline}days&format=json`

    return getCachedOrFetch(key, CACHE_TTL_MS, async () => {
      const payload = await fetchJson<ChartResponse>(url)

      return payload.values.map((item) => ({
        date: new Date(item.x * 1_000).toISOString().slice(0, 10),
        sizeMb: item.y,
      }))
    })
  }

  async getWalletTransactions(address: string): Promise<RawAddrTransaction[]> {
    const walletKey = `wallet:${address}`

    return getCachedOrFetch(walletKey, CACHE_TTL_MS, async () => {
      const allTxs: RawAddrTransaction[] = []
      let offset = 0
      let totalExpected = Number.MAX_SAFE_INTEGER
      let pageCount = 0

      while (allTxs.length < totalExpected && pageCount < MAX_WALLET_PAGES) {
        const path = `/rawaddr/${encodeURIComponent(address)}?limit=${WALLET_PAGE_SIZE}&offset=${offset}`
        const page = await fetchJson<RawAddrResponse>(path)

        totalExpected = page.n_tx
        allTxs.push(...page.txs)

        if (page.txs.length < WALLET_PAGE_SIZE) {
          break
        }

        offset += WALLET_PAGE_SIZE
        pageCount += 1
      }

      return allTxs
    })
  }
}
