export type RegistrationAction = 'create' | 'reuse' | 'confirm' | 'skip'

export interface RegistrationRow {
  name: string
  username: string | null
  tasks: number
  action: RegistrationAction
  reason: string
  inProject: boolean
}
export interface RegistrationPreview {
  project: string
  proof: string
  availableSeats: number | null
  rows: RegistrationRow[]
}
export interface RegistrationReceipt {
  linked: number
  created: number
  reused: number
  joined: number
  rows: RegistrationRow[]
}
export const suggestedRow = (row: RegistrationRow) => row.action === 'create' || row.action === 'reuse'
