export const SYNC_SUBSCRIPTION_REQUIRED = 'SYNC_SUBSCRIPTION_REQUIRED'

export interface OfficialSyncPlan {
  id: string
  label: string
  zCoinCost: number
}

export interface OfficialSyncSubscription {
  status: 'inactive' | 'scheduled' | 'active' | 'expired'
  startsAt: number
  expiresAt: number
  billingStartsAt: number
  zCoinBalance: number
  plans: OfficialSyncPlan[]
}

export interface OfficialSyncPurchaseInput {
  uid: string
  planId: string
  requestKey: string
}

export type OfficialSyncSubscriptionResult =
  | { success: true; data: OfficialSyncSubscription }
  | { success: false; error: string; definitive?: boolean }
