import type {
  ConcertEventDocument,
  ManualQrPaymentConfig,
  TicketTypeDocument,
} from './types';

export const DEFAULT_CONCERT_EVENT_ID = 'atif-aslam-live-in-nepal';
export const DEFAULT_GENERAL_TICKET_TYPE_ID = 'atif-aslam-general';

export const SEEDED_CONCERT_EVENT: ConcertEventDocument = {
  eventId: DEFAULT_CONCERT_EVENT_ID,
  organizer: 'JAY MEDIA',
  eventName: 'Atif Aslam Live in Nepal: Subah Aye Na Tour',
  artistName: 'Atif Aslam',
  artistBio:
    'Legendary South Asian playback singer, songwriter, and global live arena headliner celebrated for timeless anthems including "Tajdar-e-Haram," "Tere Bin," "Dil Diyan Gallan," "Jeena Jeena," "Pehli Nazar Mein," and "Woh Lamhe."',
  tourSubtitle: 'Subah Aye Na Tour • Eastern Echoes Stadium Concert',
  description:
    'JAY MEDIA proudly presents Atif Aslam Live in Nepal: Subah Aye Na Tour at Itahari Stadium, Itahari, Nepal. Experience an unforgettable open-air stadium spectacle featuring Atif Aslam and his full international touring band performing his iconic Sufi, romantic, and rock repertoire on a world-class concert stage engineered with tour-grade line-array acoustics, widescreen LED visuals, and intelligent DMX lighting.',
  venue: 'Itahari Stadium, Itahari, Nepal',
  venueCity: 'Itahari, Koshi Province, Nepal',
  eventDate: '2026-12-19',
  eventDateDisplay: 'Saturday, December 19, 2026 (Poush 4, 2083)',
  eventTime: '6:00 PM Onwards',
  doorsOpenTime: 'Gates Open at 3:30 PM NPT',
  bannerImage: '/images/official/atif-aslam-banner.jpg',
  stageImage: '/images/official/atif-aslam-stage.jpg',
  status: 'published',
  highlights: [
    'Live full-band stadium concert by global icon Atif Aslam',
    'Official Subah Aye Na Tour stop at Itahari Stadium, Nepal',
    'Special Offer: Rs. 1,000 instant discount on General Pass',
    'Strictly 1 ticket per mobile number & email for fair fan access',
  ],
  termsAndConditions: [
    'Strictly 1 General ticket is permitted per unique Nepal mobile number (+977) and per unique email address.',
    'After completing QR payment and clicking Continue, our JAY MEDIA verification team will contact you and deliver your official e-ticket via email.',
    'Attendees must present their official JAY MEDIA e-ticket along with a valid government-issued photo ID matching the booking details at Itahari Stadium.',
    'Tickets are non-refundable and non-transferable except in the event of official concert cancellation by JAY MEDIA.',
    'Stadium gates open at 3:30 PM NPT on Saturday, December 19, 2026; attendees are advised to arrive early for smooth security and QR verification.',
    'Outside food, beverages, glass bottles, laser pointers, professional recording rigs, weapons, and prohibited substances are strictly forbidden inside Itahari Stadium.',
    'Unpaid reservations that are not submitted within 15 minutes automatically expire and release the held ticket.',
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

export const SEEDED_GENERAL_TICKET_TYPE: TicketTypeDocument = {
  ticketTypeId: DEFAULT_GENERAL_TICKET_TYPE_ID,
  eventId: DEFAULT_CONCERT_EVENT_ID,
  category: 'General',
  description:
    'Official General Enclosure stadium standing pass with dedicated entry lanes, food & beverage court access, and full concert sightlines.',
  perks: [
    '1 Official General Enclosure stadium admission pass',
    'Dedicated digital QR verification entry gate access',
    'Full stadium line-array sound & widescreen LED view',
    'Verified e-ticket delivered directly to your email by JAY MEDIA team',
  ],
  originalPrice: 5500,
  discountAmount: 1000,
  finalPrice: 4500,
  currency: 'NPR',
  availableQuantity: 2500,
  soldQuantity: 0,
  maxPerOrder: 1,
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

export const DEFAULT_MANUAL_QR_CONFIG: ManualQrPaymentConfig = {
  provider: 'fonepay_manual_qr',
  qrImage: '/images/official/events-fonepay-qr.jpg',
  merchantName: 'JAY MEDIA MANAGEMENT PVT LTD',
  terminalId: '2222400022244586',
  branch: 'BIRATNAGAR BRANCH',
  bankName: 'Citizens Bank International Ltd. (Fonepay)',
  bookingHoldMinutes: 15,
  salesOpen: true,
  supportEmail: 'jaymediamanagement@gmail.com',
  supportPhone: '+977 9851143338',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
