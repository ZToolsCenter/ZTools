export interface LinuxDOAuthorization {
  sessionId: string
  pollToken: string
}

export type LinuxDOAuthRequest =
  | { action: 'available' }
  | { action: 'start'; bindFor?: string }
  | ({ action: 'status' } & LinuxDOAuthorization)
  | ({ action: 'bind'; bindFor: string } & LinuxDOAuthorization)

export interface LinuxDOAuthResponse {
  success: boolean
  enabled?: boolean
  sessionId?: string
  pollToken?: string
  expiresIn?: number
  status?: 'pending' | 'authorized' | 'success' | 'error'
  token?: string
  refreshToken?: string
  username?: string
  isNew?: boolean
  linuxDoUsername?: string
  error?: string
}
