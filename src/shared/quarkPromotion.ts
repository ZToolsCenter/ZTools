export interface QuarkPromotion {
  id: number
  shareUrl: string
  verified: boolean
  remainingAttempts?: number
}

export interface QuarkPromotionVerification {
  verified: boolean
  zCoinBalance: number
  remainingAttempts?: number
}

export interface QuarkPromotionVerificationInput {
  uid: string
  id: number
  verificationCode: string
}

export type QuarkPromotionResult<T> = { success: true; data: T } | { success: false; error: string }
