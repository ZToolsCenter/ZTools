export interface ZCoinExchange {
  id: string
  zCoinAmount: number
  creditAmount: string
  status: 'pending' | 'credited'
}
