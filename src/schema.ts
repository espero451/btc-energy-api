import { SchemaComposer } from 'graphql-compose'
import { BlockchainClient } from './blockchain-client'
import { ENERGY_PER_BYTE_KWH, EnergyService } from './energy-service'

const schemaComposer = new SchemaComposer()
const energyService = new EnergyService(new BlockchainClient())

const EnergyPerTransactionByBlockResultTC = schemaComposer.createObjectTC({
  name: 'EnergyPerTransactionByBlockResult',
  fields: {
    blockHash: 'String!',
    blockHeight: 'Int!',
    transactionCount: 'Int!',
    energyPerTransactionKWh: 'Float!',
    totalBlockEnergyKWh: 'Float!',
    energyPerByteKWh: 'Float!',
    unit: 'String!',
  },
})

const DailyEnergyConsumptionPointTC = schemaComposer.createObjectTC({
  name: 'DailyEnergyConsumptionPoint',
  fields: {
    date: 'String!',
    totalEnergyKWh: 'Float!',
    blockCount: 'Int!',
    energyPerByteKWh: 'Float!',
    unit: 'String!',
  },
})

const WalletEnergyConsumptionResultTC = schemaComposer.createObjectTC({
  name: 'WalletEnergyConsumptionResult',
  fields: {
    address: 'String!',
    transactionCount: 'Int!',
    totalEnergyKWh: 'Float!',
    energyPerByteKWh: 'Float!',
    unit: 'String!',
  },
})

schemaComposer.Query.addFields({
  hello: {
    type: () => 'String!',
    resolve: () => 'BTC Energy API is running',
  },
  energyPerTransactionByBlock: {
    type: EnergyPerTransactionByBlockResultTC,
    args: {
      blockHash: 'String',
      blockHeight: 'Int',
    },
    resolve: async (_source, args) => {
      if (typeof args.blockHeight === 'number' && args.blockHeight <= 0) {
        throw new Error('Argument "blockHeight" must be greater than 0')
      }

      if (typeof args.blockHash === 'string' && args.blockHash.trim().length === 0) {
        throw new Error('Argument "blockHash" must not be empty')
      }

      const result = await energyService.getEnergyPerTransactionByBlock({
        blockHash: args.blockHash?.trim(),
        blockHeight: args.blockHeight,
      })

      return {
        ...result,
        energyPerByteKWh: ENERGY_PER_BYTE_KWH,
        unit: 'kWh',
      }
    },
  },
  dailyEnergyConsumptionLastDays: {
    type: [DailyEnergyConsumptionPointTC],
    args: {
      days: 'Int!',
    },
    resolve: async (_source, args) => {
      if (args.days < 1 || args.days > 30) {
        throw new Error('Argument "days" must be between 1 and 30')
      }

      const points = await energyService.getDailyEnergyConsumptionLastDays(args.days)

      return points.map((point) => ({
        ...point,
        energyPerByteKWh: ENERGY_PER_BYTE_KWH,
        unit: 'kWh',
      }))
    },
  },
  walletEnergyConsumption: {
    type: WalletEnergyConsumptionResultTC,
    args: {
      address: 'String!',
    },
    resolve: async (_source, args) => {
      const normalizedAddress = args.address.trim()
      if (normalizedAddress.length < 26 || normalizedAddress.length > 62) {
        throw new Error('Argument "address" has invalid format')
      }

      const result = await energyService.getWalletEnergyConsumption(normalizedAddress)

      return {
        ...result,
        energyPerByteKWh: ENERGY_PER_BYTE_KWH,
        unit: 'kWh',
      }
    },
  },
})

export const schema = schemaComposer.buildSchema()
