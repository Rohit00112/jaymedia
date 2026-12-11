import nodemailer from 'nodemailer';
import type { IssuedTicketWithToken, TicketDocument } from '@/lib/ticketing/types';
import { formatNpr } from '@/lib/pricing';
import { generateConcertBookingPdf } from '@/lib/pdfTicket';
import { markTicketsEmailSent } from '@/lib/ticketing/repository';
import {
  escapeHtml,
  sanitizeHeaderFilename,
  stripHeaderNewlines,
} from '@/lib/security/sanitize';

export interface EmailDeliveryResult {
  sent: boolean;
  configured: boolean;
  messageId?: string;
  message: string;
}

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.EMAIL_HOST?.trim() &&
      process.env.EMAIL_PORT?.trim() &&
      process.env.EMAIL_USER?.trim() &&
      process.env.EMAIL_PASSWORD?.trim()
  );
}

/**
 * Generates the official multi-guest PDF ticket pack (one individual QR pass per guest)
 * and sends it to the buyer's email address.
 */
export async function sendVerifiedBookingTicketsEmail(
  tickets: TicketDocument[],
  issuedWithTokens?: IssuedTicketWithToken[]
): Promise<EmailDeliveryResult> {
  if (tickets.length === 0) {
    return {
      sent: false,
      configured: isSmtpConfigured(),
      message: 'No tickets provided for email delivery.',
    };
  }

  if (!isSmtpConfigured()) {
    return {
      sent: false,
      configured: false,
      message:
        'SMTP email credentials (EMAIL_HOST, EMAIL_PORT, EMAIL_USER, EMAIL_PASSWORD) are not configured yet.',
    };
  }

  const primary = tickets[0];
  const host = process.env.EMAIL_HOST!.trim();
  const port = Number(process.env.EMAIL_PORT!.trim()) || 587;
  const user = process.env.EMAIL_USER!.trim();
  const pass = process.env.EMAIL_PASSWORD!.trim();
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || 'https://jmmevents.com'
  ).replace(/\/+$/, '');

  try {
    const pdfBytes = await generateConcertBookingPdf(tickets, issuedWithTokens, {
      assetBaseUrl: appUrl,
      design: 'mobile_pass',
    });

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });

    const guestRowsHtml = tickets
      .map(
        (t) => `
          <tr>
            <td style="padding: 6px 0; color: #475569;">Guest ${escapeHtml(t.guestNumber)}: <strong>${escapeHtml(t.guestName)}</strong></td>
            <td style="padding: 6px 0; font-family: monospace; font-weight: 700; text-align: right; color: #6d28d9;">${escapeHtml(t.ticketId)}</td>
          </tr>
        `
      )
      .join('');

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 620px; margin: 0 auto; background: #ffffff; border: 1px solid #e9d5ff; border-radius: 16px; overflow: hidden;">
        <div style="background: linear-gradient(135deg, #6d28d9, #4f46e5); padding: 28px 32px; color: #ffffff;">
          <p style="margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; color: #fde68a;">
            JAY MEDIA OFFICIAL BOX OFFICE
          </p>
          <h1 style="margin: 8px 0 4px; font-size: 22px; font-weight: 800; color: #ffffff;">
            Your ${tickets.length} Individual Concert E-Ticket${tickets.length > 1 ? 's are' : ' is'} Confirmed!
          </h1>
          <p style="margin: 0; font-size: 14px; color: #ede9fe;">
            ${escapeHtml(primary.eventName)}
          </p>
        </div>

        <div style="padding: 28px 32px; color: #1e293b;">
          <p style="margin-top: 0; font-size: 15px; line-height: 1.6;">
            Dear <strong>${escapeHtml(primary.customerName)}</strong>,
          </p>
          <p style="font-size: 14px; line-height: 1.6; color: #475569;">
            Your payment has been verified by <strong>JAY MEDIA</strong>! Attached is your official PDF pass pack containing <strong>${tickets.length} separate QR ticket${tickets.length > 1 ? 's' : ''}</strong> (one unique single-entry QR code per guest).
          </p>

          <div style="background: #faf5ff; border: 1px solid #e9d5ff; border-radius: 12px; padding: 18px 20px; margin: 22px 0;">
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Event</td>
                <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0f172a;">${escapeHtml(primary.eventName)}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Venue</td>
                <td style="padding: 6px 0; font-weight: 600; text-align: right; color: #0f172a;">${escapeHtml(primary.venue)}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Date &amp; Time</td>
                <td style="padding: 6px 0; font-weight: 600; text-align: right; color: #0f172a;">${escapeHtml(primary.eventDateDisplay)} • ${escapeHtml(primary.eventTime)}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Booking ID</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; text-align: right; color: #6d28d9;">${escapeHtml(primary.bookingId)}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Category</td>
                <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0f172a;">${tickets.length} &times; ${escapeHtml(primary.ticketCategory)}</td>
              </tr>
              ${guestRowsHtml}
              <tr>
                <td style="padding: 8px 0 2px; border-top: 1px dashed #d8b4fe; font-weight: 700; color: #0f172a;">Total Paid</td>
                <td style="padding: 8px 0 2px; border-top: 1px dashed #d8b4fe; font-family: monospace; font-size: 15px; font-weight: 800; text-align: right; color: #059669;">${escapeHtml(formatNpr(primary.amountPaid, 'Rs.'))}</td>
              </tr>
            </table>
          </div>

          <p style="font-size: 13px; line-height: 1.6; color: #475569;">
            Each guest must present their individual QR page at Itahari Stadium gates. Once scanned, a ticket is marked as USED and cannot be reused.
          </p>

          <p style="margin-top: 24px; font-size: 12px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 16px;">
            JAY MEDIA Management Pvt. Ltd. • Central Mall, Biratnagar, Nepal • <a href="${escapeHtml(appUrl)}/Events-booking" style="color: #6d28d9;">${escapeHtml(appUrl)}/Events-booking</a>
          </p>
        </div>
      </div>
    `;

    const safeBookingId = sanitizeHeaderFilename(primary.bookingId, 'BOOKING');
    const safeEventTitle = stripHeaderNewlines(primary.eventName);

    const info = await transporter.sendMail({
      from: `"JAY MEDIA Box Office" <${user}>`,
      to: primary.email,
      subject: stripHeaderNewlines(
        `Your Official E-Tickets (${safeBookingId} • ${tickets.length} Pass${tickets.length > 1 ? 'es' : ''}) — ${safeEventTitle}`
      ),
      html: htmlBody,
      attachments: [
        {
          filename: `JAY-MEDIA-${safeBookingId}-Tickets.pdf`,
          content: Buffer.from(pdfBytes),
          contentType: 'application/pdf',
        },
      ],
    });

    await markTicketsEmailSent(tickets.map((t) => t.ticketId));

    return {
      sent: true,
      configured: true,
      messageId: info.messageId,
      message: `${tickets.length} individual e-ticket(s) delivered to ${primary.email}.`,
    };
  } catch (err) {
    console.error('[Nodemailer Ticket Delivery Error]:', err);
    return {
      sent: false,
      configured: true,
      message:
        'Unable to send ticket email right now. Tickets remain issued and downloadable.',
    };
  }
}

export async function sendVerifiedTicketEmail(
  ticket: TicketDocument
): Promise<EmailDeliveryResult> {
  return sendVerifiedBookingTicketsEmail([ticket]);
}
