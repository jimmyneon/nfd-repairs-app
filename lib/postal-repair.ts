// Postal service channels are deliberately distinct from the shop phone/email.
export const HDMI_POSTAL_SOURCE = 'hdmi_repair_uk'
export const HDMI_REPLY_ADDRESS = 'ps5hdmirepair@gmail.com'
export const POSTAL_CONTACT_MESSAGE = 'Postal repair — contact the customer through the PS5 HDMI email channel only.'

export function isPostalRepair(job: { source?: string | null } | null | undefined) {
  return job?.source === HDMI_POSTAL_SOURCE
}
