import nodemailer from 'nodemailer';
import type { TicketDocument } from '@/lib/ticketing/types';
import { formatNpr } from '@/lib/pricing';
import { generateConcertTicketPdf } from '@/lib/pdfTicket';
import { markTicketEmailSent } from '@/lib/ticketing/repository';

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
 * Generates the official PDF ticket and sends it as an attachment to the customer's email.
 */
export async function sendVerifiedTicketEmail(
  ticket: TicketDocument
): Promise<EmailDeliveryResult> {
  if (!isSmtpConfigured()) {
    return {
      sent: false,
      configured: false,
      message:
        'SMTP email credentials (EMAIL_HOST, EMAIL_PORT, EMAIL_USER, EMAIL_PASSWORD) are not configured yet. Customer can download the PDF ticket directly on Step 6.',
    };
  }

  const host = process.env.EMAIL_HOST!.trim();
  const port = Number(process.env.EMAIL_PORT!.trim()) || 587;
  const user = process.env.EMAIL_USER!.trim();
  const pass = process.env.EMAIL_PASSWORD!.trim();
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || 'https://jmmevents.com'
  ).replace(/\/+$/, '');

  try {
    const pdfBytes = await generateConcertTicketPdf(ticket);

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: {
        user,
        pass,
      },
    });

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 620px; margin: 0 auto; background: #ffffff; border: 1px solid #e9d5ff; border-radius: 16px; overflow: hidden;">
        <div style="background: linear-gradient(135deg, #6d28d9, #4f46e5); padding: 28px 32px; color: #ffffff;">
          <p style="margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; color: #fde68a;">
            JAY MEDIA OFFICIAL BOX OFFICE
          </p>
          <h1 style="margin: 8px 0 4px; font-size: 22px; font-weight: 800; color: #ffffff;">
            Your Concert E-Ticket is Confirmed!
          </h1>
          <p style="margin: 0; font-size: 14px; color: #ede9fe;">
            ${ticket.eventName}
          </p>
        </div>

        <div style="padding: 28px 32px; color: #1e293b;">
          <p style="margin-top: 0; font-size: 15px; line-height: 1.6;">
            Dear <strong>${ticket.customerName}</strong>,
          </p>
          <p style="font-size: 14px; line-height: 1.6; color: #475569;">
            Thank you for booking with <strong>JAY MEDIA</strong>! Your payment has been verified by our team and your official PDF concert pass is attached to this email.
          </p>

          <div style="background: #faf5ff; border: 1px solid #e9d5ff; border-radius: 12px; padding: 18px 20px; margin: 22px 0;">
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Event</td>
                <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0f172a;">${ticket.eventName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Artist</td>
                <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0f172a;">${ticket.artistName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Venue</td>
                <td style="padding: 6px 0; font-weight: 600; text-align: right; color: #0f172a;">${ticket.venue}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Date &amp; Time</td>
                <td style="padding: 6px 0; font-weight: 600; text-align: right; color: #0f172a;">${ticket.eventDateDisplay} • ${ticket.eventTime}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Booking ID</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; text-align: right; color: #6d28d9;">${ticket.bookingId}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Ticket ID</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; text-align: right; color: #6d28d9;">${ticket.ticketId}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Passes</td>
                <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0f172a;">${ticket.quantity} &times; ${ticket.ticketCategory}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0 2px; border-top: 1px dashed #d8b4fe; font-weight: 700; color: #0f172a;">Total Paid</td>
                <td style="padding: 8px 0 2px; border-top: 1px dashed #d8b4fe; font-family: monospace; font-size: 15px; font-weight: 800; text-align: right; color: #059669;">${formatNpr(ticket.amountPaid, 'Rs.')}</td>
              </tr>
            </table>
          </div>

          <p style="font-size: 13px; line-height: 1.6; color: #475569;">
            Please carry the attached PDF e-ticket (on your phone or printed) along with a valid government photo ID for QR verification at Itahari Stadium.
          </p>

          <p style="margin-top: 24px; font-size: 12px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 16px;">
            JAY MEDIA Management Pvt. Ltd. • Central Mall, Biratnagar, Nepal • <a href="${appUrl}/Events-booking" style="color: #6d28d9;">${appUrl}/Events-booking</a>
          </p>
        </div>
      </div>
    `;

    const info = await transporter.sendMail({
      from: `"JAY MEDIA Box Office" <${user}>`,
      to: ticket.email,
      subject: `Your Official E-Ticket (${ticket.ticketId}) — ${ticket.eventName}`,
      html: htmlBody,
      attachments: [
        {
          filename: `JAY-MEDIA-${ticket.ticketId}.pdf`,
          content: Buffer.from(pdfBytes),
          contentType: 'application/pdf',
        },
      ],
    });

    await markTicketEmailSent(ticket.ticketId);

    return {
      sent: true,
      configured: true,
      messageId: info.messageId,
      message: `E-ticket delivered to ${ticket.email}.`,
    };
  } catch (err) {
    console.error('[Nodemailer Ticket Delivery Error]:', err);
    return {
      sent: false,
      configured: true,
      message:
        'Unable to send ticket email right now. Your downloadable PDF ticket remains available immediately.',
    };
  }
}
