export const AFTERCARE_STATUSES = ['COLLECTED', 'COMPLETED']
export const CONTACT_PERMISSION_VERSION = 'repair-progress-sms-v2'

export function contactPhone(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 30) return null
  const digits = value.replace(/[\s()+.-]/g, '')
  const national = digits.startsWith('0044') ? `0${digits.slice(4)}` : digits.startsWith('44') ? `0${digits.slice(2)}` : digits
  return /^0[1-9]\d{9}$/.test(national) ? `+44${national.slice(1)}` : null
}
export function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' && value.length <= max ? value.trim() : ''
}
export function publicReviewLinks(settings: { key: string; value: string }[]) {
  const hosts: Record<string, string[]> = {
    google_review_link: ['g.page', 'google.com', 'www.google.com', 'search.google.com', 'maps.app.goo.gl'],
    trustpilot_review_link: ['trustpilot.com', 'www.trustpilot.com', 'uk.trustpilot.com'],
  }
  return settings.flatMap(setting => {
    try {
      const url = new URL(setting.value)
      if (url.protocol !== 'https:' || !hosts[setting.key]?.includes(url.hostname) || /YOUR_|PLACEHOLDER/i.test(setting.value)) return []
      return [{ label: setting.key === 'google_review_link' ? 'Google' : 'Trustpilot', url: url.toString() }]
    } catch { return [] }
  })
}
