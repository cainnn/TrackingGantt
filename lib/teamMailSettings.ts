export type MailTLS = 'implicit' | 'starttls'
export type MailConnection = {
  host: string
  port: number
  tls: MailTLS
  username: string
}
export type MailSettings = MailConnection & {
  sender: string
  public_url: string
  imap: MailConnection | null
}
export type MailTest = {
  id: string
  at: string
  state: 'submitting' | 'accepted' | 'received' | 'uncertain'
}
export type SavedMail = MailSettings & { revision: string; test: MailTest | null }
export type MailDetails = {settings: SavedMail | null; defaultSender: string; workspace: string}

export function sameConnection(a: MailConnection, b: MailConnection) {
  return a.host.trim().toLowerCase() === b.host.trim().toLowerCase() &&
    a.username.trim() === b.username.trim() && a.port === b.port && a.tls === b.tls
}

// A previously approved secret must never be reused against a new destination.
// Removing IMAP grants no new access, so it does not require the password.
export function needsMailPassword(saved: MailSettings | null, draft: MailSettings) {
  return !saved || !sameConnection(saved, draft) ||
    !!(draft.imap && (!saved.imap || !sameConnection(saved.imap, draft.imap)))
}

export function mailTestLabel(id: string) {
  return id.slice(0, 8).toUpperCase()
}
