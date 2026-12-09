import { Job } from './types-v3'

export interface EmbeddedEmailData {
  job: Job
  trackingUrl: string
  depositUrl?: string
  statusMessage?: string
  fastDropoffUrl?: string
  includePrice?: boolean
}

export function generateEmbeddedJobEmail(data: EmbeddedEmailData, type: 'JOB_CREATED' | 'STATUS_UPDATE'): { subject: string; html: string; text: string } {
  const { job, trackingUrl, depositUrl, statusMessage, fastDropoffUrl } = data
  // Suppress price when explicitly disabled or when price is 0/null (backup measure
  // so customers never see "£0.00" and think the repair is free)
  const hasValidPrice = job.price_total != null && parseFloat(job.price_total.toString()) > 0
  const showPrice = hasValidPrice && data.includePrice !== false
  const isReadyForDropoff = type === 'JOB_CREATED' && job.status === 'AWAITING_DEVICE' && !job.device_in_shop

  const jobCreatedJourneyHtml = type !== 'JOB_CREATED'
    ? ''
    : job.device_in_shop
      ? `
              <div style="background-color: #F0FDF4; border-left: 4px solid #009B4D; border-radius: 8px; padding: 25px; margin: 25px 0;">
                <h3 style="color: #009B4D; margin: 0 0 18px 0; font-size: 20px; font-weight: bold;">📋 What Happens Next?</h3>
                <p style="color: #111827; margin: 0 0 14px 0; font-size: 15px; line-height: 1.6;"><strong>1. Your device is already with us</strong><br><span style="color:#4B5563;">It has been checked into the workshop and is linked to this job.</span></p>
                <p style="color: #111827; margin: 0 0 14px 0; font-size: 15px; line-height: 1.6;"><strong>2. Track the repair</strong><br><span style="color:#4B5563;">Use your tracking link at any time to see the latest status.</span></p>
                <p style="color: #111827; margin: 0 0 14px 0; font-size: 15px; line-height: 1.6;"><strong>3. We keep you updated</strong><br><span style="color:#4B5563;">We’ll send updates as the repair moves through the workshop.</span></p>
                <p style="color: #111827; margin: 0; font-size: 15px; line-height: 1.6;"><strong>4. Collect when it’s ready</strong><br><span style="color:#4B5563;">We’ll let you know as soon as the repair is complete and ready to collect.</span></p>
              </div>
        `
      : `
              <div style="background-color: #F0FDF4; border-left: 4px solid #009B4D; border-radius: 8px; padding: 25px; margin: 25px 0;">
                <h3 style="color: #009B4D; margin: 0 0 18px 0; font-size: 20px; font-weight: bold;">📋 What Happens Next?</h3>
                <p style="color: #111827; margin: 0 0 14px 0; font-size: 15px; line-height: 1.6;"><strong>1. ${isReadyForDropoff ? 'Parts confirmed' : 'We confirm the part'}</strong><br><span style="color:#4B5563;">${isReadyForDropoff ? 'Everything is ready for you to bring the device in.' : 'We’ll check stock first. If a part needs ordering, we’ll arrange that and let you know when it is ready before you bring the device in.'}</span></p>
                <p style="color: #111827; margin: 0 0 14px 0; font-size: 15px; line-height: 1.6;"><strong>2. Bring your device to our Lymington shop</strong><br><span style="color:#4B5563;">Once we confirm the part is ready, bring your device to New Forest Device Repairs, 5A New Street, Lymington. No appointment is needed. All repairs are carried out at our shop; online repair requests do not book a home visit.</span></p>
                <p style="color: #111827; margin: 0 0 14px 0; font-size: 15px; line-height: 1.6;"><strong>3. We repair it and you can track progress</strong><br><span style="color:#4B5563;">Use the tracking link in this email at any time. We’ll also send updates as the repair moves through the workshop.</span></p>
                <p style="color: #111827; margin: 0; font-size: 15px; line-height: 1.6;"><strong>4. Collect when it’s ready</strong><br><span style="color:#4B5563;">We’ll let you know as soon as the repair is complete and ready to collect.</span></p>
              </div>
        `

  const jobCreatedJourneyText = type !== 'JOB_CREATED'
    ? ''
    : job.device_in_shop
      ? `
WHAT HAPPENS NEXT
1. Your device is already with us and checked into the workshop.
2. Use your tracking link at any time to see the latest status.
3. We’ll keep you updated as the repair progresses.
4. We’ll let you know when it is ready to collect.
`
      : `
WHAT HAPPENS NEXT
1. ${isReadyForDropoff ? 'Parts confirmed — everything is ready for you to bring the device in.' : 'We confirm the part first. If a part needs ordering, we’ll arrange that and tell you when it is ready before you bring the device in.'}
2. Bring your device to our Lymington shop once we confirm the part is ready:
   New Forest Device Repairs, 5A New Street, Lymington.
   No appointment is needed. All repairs are carried out at our shop; online repair requests do not book a home visit.
3. We repair it and you can follow progress using your tracking link.
4. We’ll let you know when it is ready to collect.
`

  // Generate QR code for READY_TO_COLLECT status
  const qrCodeUrl = job.status === 'READY_TO_COLLECT' 
    ? `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(trackingUrl)}`
    : null

  const statusLabels: Record<string, string> = {
    QUOTE_APPROVED: 'Quote Approved',
    AWAITING_DEVICE: 'Awaiting Device',
    DROPPED_OFF: 'Dropped Off',
    RECEIVED: 'Received',
    AWAITING_DEPOSIT: 'Awaiting Deposit',
    PARTS_ORDERED: 'Parts Ordered',
    PARTS_ARRIVED: 'Parts Arrived',
    IN_REPAIR: 'In Repair',
    DELAYED: 'Delayed',
    READY_TO_BOOK_IN: 'Ready to Book In',
    READY_TO_COLLECT: 'Ready to Collect',
    COLLECTED: 'Collected',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
  }

  const statusColors: Record<string, string> = {
    QUOTE_APPROVED: '#0891B2',
    AWAITING_DEVICE: '#0F766E',
    DROPPED_OFF: '#3B82F6',
    RECEIVED: '#2563EB',
    AWAITING_DEPOSIT: '#EAB308',
    PARTS_ORDERED: '#9333EA',
    PARTS_ARRIVED: '#7C3AED',
    IN_REPAIR: '#EA580C',
    DELAYED: '#DC2626',
    READY_TO_BOOK_IN: '#3B82F6',
    READY_TO_COLLECT: '#16A34A',
    COLLECTED: '#15803D',
    COMPLETED: '#6B7280',
    CANCELLED: '#1F2937',
  }

  const subject = type === 'JOB_CREATED' 
    ? (isReadyForDropoff
        ? `Ready for Drop-Off: ${job.job_ref} - ${job.device_make} ${job.device_model}`
        : `Job Created: ${job.job_ref} - ${job.device_make} ${job.device_model}`)
    : `Status Update: ${job.job_ref} - ${statusLabels[job.status]}`

  // Embedded job tracking section
  const embeddedTracking = `
    <div style="background-color: #f8f9fa; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <h3 style="color: #333333; margin: 0 0 15px 0; font-size: 18px;">Job Details</h3>
      
      <!-- Status Badge -->
      <div style="text-align: center; margin-bottom: 20px;">
        <span style="display: inline-block; background-color: ${statusColors[job.status]}; color: #ffffff; padding: 10px 20px; border-radius: 20px; font-weight: bold; font-size: 14px;">
          ${statusLabels[job.status]}
        </span>
      </div>

      <!-- Job Information -->
      <table width="100%" cellpadding="8" cellspacing="0" style="border-collapse: collapse;">
        <tr>
          <td style="border-bottom: 1px solid #e5e7eb; padding: 12px 0;">
            <strong style="color: #6B7280; font-size: 14px;">Job Reference</strong><br>
            <span style="color: #111827; font-size: 16px; font-weight: bold;">${job.job_ref}</span>
          </td>
        </tr>
        <tr>
          <td style="border-bottom: 1px solid #e5e7eb; padding: 12px 0;">
            <strong style="color: #6B7280; font-size: 14px;">Device</strong><br>
            <span style="color: #111827; font-size: 16px;">${job.device_make} ${job.device_model}</span>
          </td>
        </tr>
        <tr>
          <td style="border-bottom: 1px solid #e5e7eb; padding: 12px 0;">
            <strong style="color: #6B7280; font-size: 14px;">Issue</strong><br>
            <span style="color: #111827; font-size: 16px;">${job.issue}</span>
          </td>
        </tr>
        ${showPrice ? `
        <tr>
          <td style="border-bottom: 1px solid #e5e7eb; padding: 12px 0;">
            <strong style="color: #6B7280; font-size: 14px;">Total Price</strong><br>
            <span style="color: #111827; font-size: 20px; font-weight: bold;">£${job.price_total.toFixed(2)}</span>
          </td>
        </tr>
        ` : ''}
        ${showPrice && job.deposit_required ? `
        <tr>
          <td style="border-bottom: 1px solid #e5e7eb; padding: 12px 0;">
            <strong style="color: #6B7280; font-size: 14px;">Deposit Required</strong><br>
            <span style="color: #F59E0B; font-size: 18px; font-weight: bold;">£${job.deposit_amount?.toFixed(2) || '20.00'}</span>
            ${!job.deposit_received ? '<br><span style="color: #DC2626; font-size: 12px;">⚠️ Not yet received</span>' : '<br><span style="color: #059669; font-size: 12px;">✓ Received</span>'}
          </td>
        </tr>
        ` : ''}
        <tr>
          <td style="padding: 12px 0;">
            <strong style="color: #6B7280; font-size: 14px;">Created</strong><br>
            <span style="color: #111827; font-size: 14px;">${new Date(job.created_at).toLocaleDateString('en-GB', { 
              day: 'numeric', 
              month: 'long', 
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            })}</span>
          </td>
        </tr>
      </table>
    </div>
  `

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f3f4f6;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f3f4f6; padding: 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); max-width: 600px;">
          
          <!-- Header -->
          <tr>
            <td style="background: linear-gradient(135deg, #009B4D 0%, #007A3D 100%); padding: 30px; text-align: center; border-radius: 8px 8px 0 0;">
              <h1 style="color: #ffffff; margin: 0; font-size: 28px; font-weight: bold;">New Forest Device Repairs</h1>
              <p style="color: rgba(255,255,255,0.9); margin: 10px 0 0 0; font-size: 14px;">${type === 'JOB_CREATED' ? (job.device_in_shop ? 'Your repair is booked in' : (isReadyForDropoff ? 'Your repair is ready for drop-off' : 'Your repair request is set up')) : 'Quick update on your repair'}</p>
            </td>
          </tr>

          <!-- Main Content -->
          <tr>
            <td style="padding: 30px;">
              <h2 style="color: #111827; margin: 0 0 20px 0; font-size: 24px;">
                ${type === 'JOB_CREATED' ? (job.device_in_shop ? 'Your device is booked in' : (isReadyForDropoff ? 'You’re all set — just bring it in' : 'Your repair request is set up')) : 'Here\'s what\'s happening'}
              </h2>
              
              ${statusMessage ? `
              <p style="color: #4B5563; font-size: 16px; line-height: 1.6; margin: 0 0 20px 0;">
                ${statusMessage}
              </p>
              ` : ''}

              ${isReadyForDropoff ? `
              <div style="background-color: #ECFDF5; border: 2px solid #86EFAC; border-radius: 10px; padding: 22px; margin: 0 0 24px 0;">
                <h3 style="color: #047857; margin: 0 0 10px 0; font-size: 20px;">Bring your device in whenever suits you</h3>
                <p style="color: #065F46; margin: 0 0 12px 0; font-size: 15px; line-height: 1.6;">
                  No appointment is needed. Pop into the shop with your device during opening hours and we’ll take it from there.
                </p>
                <p style="color: #065F46; margin: 0 0 12px 0; font-size: 14px; line-height: 1.6;">
                  <strong>New Forest Device Repairs</strong><br>
                  5A New Street, Lymington, Hampshire<br>
                  Mon 10am–5pm · Tue closed · Wed–Fri 10am–5pm · Sat 10am–3pm · Sun closed
                </p>
                <a href="https://nfdr.uk/h" style="display: inline-block; color: #047857; font-weight: 700; font-size: 14px; text-decoration: underline;">Check live opening hours &amp; directions</a>
              </div>
              ` : ''}

              ${jobCreatedJourneyHtml}

              ${embeddedTracking}

              ${qrCodeUrl ? `
              <!-- QR Code for Collection -->
              <div style="background-color: #F0FDF4; border: 2px solid #009B4D; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center;">
                <h3 style="color: #009B4D; margin: 0 0 15px 0; font-size: 18px;">Collection QR Code</h3>
                <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">
                  Scan this code when you collect your device to help us find it quickly
                </p>
                <img src="${qrCodeUrl}" alt="Collection QR Code" style="width: 200px; height: 200px; border: 2px solid #009B4D; border-radius: 8px;" />
              </div>
              ` : ''}

              ${depositUrl && hasValidPrice && !job.payment_received && job.status !== 'CANCELLED' ? `
              <div style="background-color: #FEF3C7; border-left: 4px solid #F59E0B; padding: 15px; margin: 20px 0; border-radius: 4px;">
                <p style="color: #92400E; margin: 0 0 10px 0; font-weight: bold;">Quick heads up</p>
                <p style="color: #78350F; margin: 0 0 15px 0; font-size: 14px;">
                  ${job.deposit_required && !job.deposit_received ? `To get your parts order started, could you please arrange a £${job.deposit_amount?.toFixed(2) || '20.00'} deposit? It comes off your total. You can also pay in full by card or Klarna where eligible. With a deposit, the remaining balance is payable by cash or card on collection.` : 'Prefer to pay online? Pay the remaining balance by card or eligible Klarna, or pay cash/card when you collect.'}
                </p>
                <a href="${depositUrl}" style="display: inline-block; background-color: #F59E0B; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: bold; font-size: 14px;">
                  Choose Payment Option
                </a>
              </div>
              ` : ''}

              ${fastDropoffUrl ? `
              <!-- Optional Fast Drop-Off -->
              <div style="background-color: #ECFDF5; border: 2px solid #A7F3D0; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center;">
                <h3 style="color: #047857; margin: 0 0 10px 0; font-size: 19px;">⚡ Fast Drop-Off</h3>
                <p style="color: #065F46; margin: 0 0 15px 0; font-size: 14px; line-height: 1.6;">
                  Complete the one-minute repair agreement before you come in. Then simply hand us the device and go — no appointment needed.
                </p>
                <a href="${fastDropoffUrl}" style="display: inline-block; background-color: #059669; color: #ffffff; text-decoration: none; padding: 13px 24px; border-radius: 7px; font-weight: bold; font-size: 14px;">
                  Set Up Fast Drop-Off
                </a>
                <p style="color: #047857; margin: 12px 0 0 0; font-size: 12px;">
                  Prefer not to do it online? No problem — we can complete the check-in with you when you arrive.
                </p>
              </div>
              ` : ''}

              <!-- Action Buttons -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 30px 0;">
                <tr>
                  <td align="center">
                    <a href="${trackingUrl}" style="display: inline-block; background-color: #009B4D; color: #ffffff; padding: 16px 45px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 16px; box-shadow: 0 2px 8px rgba(0, 155, 77, 0.25); margin-bottom: 12px;">View Full Tracking Page</a>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top: 12px;">
                    <a href="https://nfdr.uk/start" style="display: inline-block; background-color: #ffffff; color: #009B4D; padding: 14px 35px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px; border: 2px solid #009B4D;">Contact Us</a>
                  </td>
                </tr>
              </table>

              <p style="color: #999999; font-size: 12px; line-height: 1.5; margin: 25px 0 0 0; text-align: center; font-style: italic;">
                ⚠️ This is an automated notification email. Please do not reply to this email.<br>
                For questions or support, please use the Contact Us button above.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f8f9fa; padding: 30px; text-align: center; border-top: 1px solid #e5e7eb;">
              <p style="color: #1a1a2e; font-size: 15px; font-weight: 600; margin: 0 0 12px 0;">
                New Forest Device Repairs
              </p>
              <p style="color: #666666; font-size: 13px; margin: 0 0 8px 0;">
                🌐 <a href="https://nfdr.uk" style="color: #009B4D; text-decoration: none; font-weight: 500;">nfdr.uk</a>
              </p>
              <p style="color: #999999; font-size: 11px; margin: 15px 0 0 0; line-height: 1.4;">
                Job Reference: ${job.job_ref}<br>
                This is an automated notification from nfdr.uk
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `

  const text = `
Hi ${job.customer_name},

${type === 'JOB_CREATED' 
  ? (job.device_in_shop
      ? `Thank you for choosing New Forest Device Repairs! We've received your ${job.device_make} ${job.device_model} and created a repair job for you.`
      : `Thank you for choosing New Forest Device Repairs! We've created a repair job for your ${job.device_make} ${job.device_model}.`)
  : `Your ${job.device_make} ${job.device_model} repair has been updated.`
}

${statusMessage ? `\n${statusMessage}\n` : ''}

${jobCreatedJourneyText}

${isReadyForDropoff ? `
NEXT STEP — BRING YOUR DEVICE TO OUR LYMINGTON SHOP
No appointment needed. Pop into New Forest Device Repairs whenever convenient during opening hours. This is a shop drop-off, not a home visit.

5A New Street, Lymington, Hampshire
Normal hours: Mon 10am–5pm, Tue closed, Wed–Fri 10am–5pm, Sat 10am–3pm, Sun closed.
Live opening hours & directions: https://nfdr.uk/h
` : ''}

JOB DETAILS
-----------
Job Reference: ${job.job_ref}
Device: ${job.device_make} ${job.device_model}
Issue: ${job.issue}
Status: ${statusLabels[job.status]}
${showPrice ? `Total Price: £${job.price_total.toFixed(2)}
${job.deposit_required ? `Deposit Required: £${job.deposit_amount?.toFixed(2) || '20.00'} ${!job.deposit_received ? '(Not yet received)' : '(Received)'}` : ''}` : ''}
Created: ${new Date(job.created_at).toLocaleDateString('en-GB')}

${depositUrl && hasValidPrice && !job.payment_received && job.status !== 'CANCELLED' ? `
PAYMENT OPTIONS
${job.deposit_required && !job.deposit_received ? `To get your parts order started, could you please arrange a £${job.deposit_amount?.toFixed(2) || '20.00'} deposit? It comes off your total. You can also pay in full by card or Klarna where eligible. With a deposit, the remaining balance is payable by cash or card on collection.` : 'Prefer to pay online? Pay the remaining balance by card or eligible Klarna, or pay cash/card when you collect.'}
Payment options: ${depositUrl}
` : ''}

${fastDropoffUrl ? `
FAST DROP-OFF
Complete the one-minute repair agreement before you come in, then simply hand us the device and go. No appointment needed.
Set it up here: ${fastDropoffUrl}
If you prefer, ignore this and we'll complete the check-in with you when you arrive.
` : ''}

View full tracking page: ${trackingUrl}

Contact us: https://nfdr.uk/start

---
⚠️ DO NOT REPLY TO THIS EMAIL
This is an automated notification. For questions or support, please use the contact link above.

New Forest Device Repairs
Web: nfdr.uk
Job Reference: ${job.job_ref}
  `

  return { subject, html, text }
}
