/**
 * Telegram HTML message templates. Every dynamic value goes through escapeHtml().
 * Countdowns are computed from `now` at render time, never stored.
 */
import type { IpoView } from '../domain/types';
import { formatCloseCountdown, formatOpenCountdown } from './countdown';
import {
  escapeHtml,
  formatCrore,
  formatMultiple,
  formatPct,
  formatRupees,
  formatSignedPct,
  formatSignedRupees,
} from './html';
import { formatIstDate, formatIstTime } from './time';

export const TELEGRAM_MAX_LENGTH = 4096;
export const DISCLAIMER = '<i>GMP is unofficial grey-market data, not investment advice.</i>';

export interface CardEntry {
  ipo: IpoView;
  highlight: boolean;
}

const fire = (highlight: boolean) => (highlight ? '🔥 ' : '');
const name = (ipo: IpoView) => `<b>${escapeHtml(ipo.companyName)}</b>`;

export function priceBandText(ipo: Pick<IpoView, 'priceBandMin' | 'priceBandMax'>): string {
  const { priceBandMin: min, priceBandMax: max } = ipo;
  if (max == null) return 'TBA';
  if (min == null || min === max) return formatRupees(max);
  return `${formatRupees(min)} – ${formatRupees(max)}`;
}

export function gmpText(ipo: Pick<IpoView, 'gmpAmount' | 'gmpPercentage'>): string {
  if (ipo.gmpAmount == null) return 'Not yet available';
  return `${formatRupees(ipo.gmpAmount)} (${formatPct(ipo.gmpPercentage)})`;
}

/** Day-over-day GMP change, e.g. `+₹15 / +3.2%` (percentage points of the upper price band). */
export function gmpDeltaText(ipo: Pick<IpoView, 'gmpDailyDelta' | 'priceBandMax'>): string | null {
  if (ipo.gmpDailyDelta == null) return null;
  const pts = ipo.priceBandMax ? (ipo.gmpDailyDelta / ipo.priceBandMax) * 100 : null;
  const arrow = ipo.gmpDailyDelta > 0 ? '📈' : ipo.gmpDailyDelta < 0 ? '📉' : '➖';
  return `${arrow} ${formatSignedRupees(ipo.gmpDailyDelta)}${pts != null ? ` / ${formatSignedPct(pts)}` : ''} vs yesterday`;
}

export function subscriptionText(ipo: Pick<IpoView, 'subQib' | 'subNii' | 'subRetail' | 'subTotal'>): string | null {
  if ([ipo.subQib, ipo.subNii, ipo.subRetail, ipo.subTotal].every((v) => v == null)) return null;
  return `QIB ${formatMultiple(ipo.subQib)} · NII ${formatMultiple(ipo.subNii)} · Retail ${formatMultiple(ipo.subRetail)} · Total ${formatMultiple(ipo.subTotal)}`;
}

function datesLine(ipo: IpoView): string {
  const open = ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA';
  const close = ipo.closeDate ? `${formatIstDate(ipo.closeDate)} (${formatIstTime(ipo.closeDate)} IST)` : 'TBA';
  return `🗓 Open: ${open} · Close: ${close}`;
}

function countdownLine(ipo: IpoView, now: Date): string {
  if (ipo.status === 'UPCOMING') {
    return `${formatOpenCountdown(ipo.openDate, now)}\n${formatCloseCountdown(ipo.closeDate, now)}`;
  }
  return formatCloseCountdown(ipo.closeDate, now);
}

/** Core multi-line IPO card body shared by alerts and /open. */
export function ipoCardBody(ipo: IpoView, now: Date): string {
  const lines = [
    `💰 Price band: ${priceBandText(ipo)}`,
    `📦 Lot: ${ipo.lotSize != null ? `${ipo.lotSize} shares` : 'TBA'} · Min retail: ${formatRupees(ipo.minRetailInvestment, 0)}`,
    `🏦 Issue size: ${formatCrore(ipo.issueSizeCr)}`,
    `📈 GMP: ${gmpText(ipo)}`,
  ];
  const delta = gmpDeltaText(ipo);
  if (delta) lines.push(`    ${delta}`);
  lines.push(`💵 Est. profit/lot: ${formatRupees(ipo.estimatedLotProfit, 0)}`);
  const sub = subscriptionText(ipo);
  if (sub) lines.push(`📊 Subscription: ${sub}`);
  lines.push(datesLine(ipo), countdownLine(ipo, now));
  return lines.join('\n');
}

export function newIpoAlert(entry: CardEntry, now: Date): string {
  return `🆕 <b>New Mainboard IPO announced</b>\n${fire(entry.highlight)}${name(entry.ipo)}\n\n${ipoCardBody(entry.ipo, now)}`;
}

export function ipoOpenAlert(entry: CardEntry, now: Date): string {
  return `🟢 <b>Mainboard IPO now open</b>\n${fire(entry.highlight)}${name(entry.ipo)}\n\n${ipoCardBody(entry.ipo, now)}`;
}

export function ipoCard(entry: CardEntry, now: Date): string {
  return `${fire(entry.highlight)}${name(entry.ipo)}\n${ipoCardBody(entry.ipo, now)}`;
}

/** Expanded view for the "📊 Details & Subscription" button. */
export function ipoDetails(ipo: IpoView, now: Date): string {
  const lines = [
    `📊 <b>${escapeHtml(ipo.companyName)}</b> — details`,
    '',
    `<b>Subscription (x times)</b>`,
    `• QIB: ${formatMultiple(ipo.subQib)}`,
    `• NII: ${formatMultiple(ipo.subNii)}`,
    `• Retail: ${formatMultiple(ipo.subRetail)}`,
    `• Total: ${formatMultiple(ipo.subTotal)}`,
    '',
    `<b>Issue</b>`,
    `• Price band: ${priceBandText(ipo)}`,
    `• Lot size: ${ipo.lotSize ?? 'TBA'} shares`,
    `• Min retail investment: ${formatRupees(ipo.minRetailInvestment, 0)}`,
    `• Issue size: ${formatCrore(ipo.issueSizeCr)}`,
    `• GMP: ${gmpText(ipo)}`,
    `• Est. profit/lot: ${formatRupees(ipo.estimatedLotProfit, 0)}`,
    '',
    `<b>Timeline (IST)</b>`,
    `• Open: ${ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA'}`,
    `• Close: ${ipo.closeDate ? `${formatIstDate(ipo.closeDate)}, ${formatIstTime(ipo.closeDate)}` : 'TBA'}`,
    `• Allotment: ${ipo.allotmentDate ? formatIstDate(ipo.allotmentDate) : 'TBA'}`,
    `• Listing: ${ipo.listingDate ? formatIstDate(ipo.listingDate) : 'TBA'}`,
    formatCloseCountdown(ipo.closeDate, now),
    '',
    `<b>Registrar</b>: ${registrarText(ipo)}`,
  ];
  return lines.join('\n');
}

function registrarText(ipo: Pick<IpoView, 'registrarName' | 'registrarUrl'>): string {
  const label = escapeHtml(ipo.registrarName ?? 'Not yet known');
  return ipo.registrarUrl ? `<a href="${escapeHtml(ipo.registrarUrl)}">${label}</a>` : label;
}

export type DigestSlot = 'MORNING' | 'EVENING';

function digestLine(entry: CardEntry, now: Date): string {
  const { ipo } = entry;
  const lines = [`${fire(entry.highlight)}${name(ipo)}`];
  lines.push(`   GMP ${gmpText(ipo)} · Lot profit ${formatRupees(ipo.estimatedLotProfit, 0)}`);
  const delta = gmpDeltaText(ipo);
  if (delta) lines.push(`   ${delta}`);
  const sub = subscriptionText(ipo);
  if (sub) lines.push(`   📊 ${sub}`);
  lines.push(`   ${ipo.status === 'UPCOMING' ? formatOpenCountdown(ipo.openDate, now) : formatCloseCountdown(ipo.closeDate, now)}`);
  return lines.join('\n');
}

/** Daily GMP & trend digest listing OPEN and UPCOMING Mainboard IPOs. */
export function dailyDigest(entries: CardEntry[], now: Date, slot: DigestSlot): string {
  const open = entries.filter((e) => e.ipo.status === 'OPEN');
  const upcoming = entries.filter((e) => e.ipo.status === 'UPCOMING');
  const title = slot === 'MORNING' ? '🌅 Morning' : '🌆 Evening';
  const parts = [`${title} <b>GMP &amp; Trend Digest</b> — ${formatIstDate(now)}`];
  if (open.length) parts.push(`\n🟢 <b>Open now</b>\n${open.map((e) => digestLine(e, now)).join('\n\n')}`);
  if (upcoming.length) parts.push(`\n🗓 <b>Upcoming</b>\n${upcoming.map((e) => digestLine(e, now)).join('\n\n')}`);
  if (!open.length && !upcoming.length) parts.push('\nNo open or upcoming Mainboard IPOs right now.');
  parts.push(`\n${DISCLAIMER}`);
  return truncateMessage(parts.join('\n'));
}

export type UrgencySlot = 'MORNING' | 'AFTERNOON';

export function closingUrgencyPing(entry: CardEntry, now: Date): string {
  const { ipo } = entry;
  const close = ipo.closeDate ? formatIstTime(ipo.closeDate) : '5:00 PM';
  const lines = [
    `🚨 <b>Closing today:</b> ${fire(entry.highlight)}${name(ipo)}`,
    `${formatCloseCountdown(ipo.closeDate, now)} (${close} IST)`,
    '',
    `📊 Live demand: ${subscriptionText(ipo) ?? 'not yet reported'}`,
    `📈 GMP: ${gmpText(ipo)} · Lot profit ${formatRupees(ipo.estimatedLotProfit, 0)}`,
    `💰 ${priceBandText(ipo)} × ${ipo.lotSize ?? '?'} shares = ${formatRupees(ipo.minRetailInvestment, 0)} min`,
    '',
    `⚠️ <b>Retail applicants:</b> approve your UPI mandate in your UPI app before <b>${close} IST today</b>, or the bid will not go through.`,
  ];
  return lines.join('\n');
}

export function allotmentAlert(entry: CardEntry): string {
  const { ipo } = entry;
  const lines = [
    `📬 <b>Allotment status is live:</b> ${fire(entry.highlight)}${name(ipo)}`,
    '',
    `🏢 Registrar: ${registrarText(ipo)}`,
  ];
  if (ipo.registrarUrl) lines.push(`👉 <a href="${escapeHtml(ipo.registrarUrl)}">Check your allotment here</a> (PAN or application no.)`);
  else lines.push('👉 Check the registrar website or your broker app with your PAN.');
  if (ipo.listingDate) lines.push(`📅 Listing: ${formatIstDate(ipo.listingDate)} (~10:00 AM IST)`);
  lines.push(`📈 Last GMP: ${gmpText(ipo)}`);
  return lines.join('\n');
}

export function listingAlert(entry: CardEntry): string {
  const { ipo } = entry;
  const lines = [`🔔 <b>Listing day:</b> ${fire(entry.highlight)}${name(ipo)}`, ''];
  lines.push(`💰 Issue price: ${formatRupees(ipo.priceBandMax)} · Listed at: ${formatRupees(ipo.listingPrice)}`);
  const gain = ipo.actualListingGainPct;
  if (gain != null) {
    const lotGain = ipo.listingPrice != null && ipo.priceBandMax != null && ipo.lotSize != null
      ? (ipo.listingPrice - ipo.priceBandMax) * ipo.lotSize
      : null;
    lines.push(`${gain >= 0 ? '🟢' : '🔴'} Listing gain: <b>${formatSignedPct(gain)}</b> (${formatSignedRupees(lotGain)}/lot)`);
  }
  lines.push(`🔮 Final GMP estimate: ${ipo.gmpPercentage != null ? formatSignedPct(ipo.gmpPercentage) : '—'}`);
  if (gain != null && ipo.gmpPercentage != null) {
    // Compare the same 1-dp figures the reader sees above.
    const diff = Number(gain.toFixed(1)) - Number(ipo.gmpPercentage.toFixed(1));
    const verdict =
      Math.abs(diff) < 2 ? '🎯 In line with GMP' : diff > 0 ? `🚀 Beat GMP by ${diff.toFixed(1)} pts` : `📉 Missed GMP by ${Math.abs(diff).toFixed(1)} pts`;
    lines.push(verdict);
  }
  return lines.join('\n');
}

export function reminderDm(ipo: IpoView, now: Date): string {
  return [
    `⏰ <b>Reminder:</b> ${name(ipo)} closes soon`,
    formatCloseCountdown(ipo.closeDate, now),
    `📈 GMP: ${gmpText(ipo)} · Lot profit ${formatRupees(ipo.estimatedLotProfit, 0)}`,
    `📊 ${subscriptionText(ipo) ?? 'Subscription not yet reported'}`,
    '',
    `⚠️ Approve your UPI mandate before ${ipo.closeDate ? formatIstTime(ipo.closeDate) : '5:00 PM'} IST.`,
  ].join('\n');
}

// ── Command list views ──────────────────────────────────────────────────────

export function openList(entries: CardEntry[], now: Date): string {
  if (!entries.length) return '🟢 <b>Open Mainboard IPOs</b>\n\nNo Mainboard IPO is open right now. Try /upcoming.';
  return truncateMessage(
    `🟢 <b>Open Mainboard IPOs</b> (${entries.length})\n\n${entries.map((e) => ipoCard(e, now)).join('\n\n')}\n\n${DISCLAIMER}`,
  );
}

export function upcomingList(entries: CardEntry[], now: Date): string {
  if (!entries.length) return '🗓 <b>Upcoming Mainboard IPOs</b>\n\nNo upcoming Mainboard IPOs announced yet.';
  const items = entries.map(({ ipo, highlight }) =>
    [
      `${fire(highlight)}${name(ipo)}`,
      `   💰 ${priceBandText(ipo)} · Lot ${ipo.lotSize ?? 'TBA'} · ${formatCrore(ipo.issueSizeCr)}`,
      `   📈 GMP ${gmpText(ipo)}`,
      `   ${formatOpenCountdown(ipo.openDate, now)} (${ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA'})`,
    ].join('\n'),
  );
  return truncateMessage(`🗓 <b>Upcoming Mainboard IPOs</b> (${entries.length})\n\n${items.join('\n\n')}`);
}

export function gmpLeaderboard(entries: CardEntry[]): string {
  const ranked = [...entries].sort((a, b) => (b.ipo.gmpPercentage ?? -Infinity) - (a.ipo.gmpPercentage ?? -Infinity));
  if (!ranked.length) return '🏆 <b>GMP Leaderboard</b>\n\nNo open or upcoming Mainboard IPOs right now.';
  const medals = ['🥇', '🥈', '🥉'];
  const rows = ranked.map(({ ipo, highlight }, i) => {
    const rank = medals[i] ?? `${i + 1}.`;
    const status = ipo.status === 'OPEN' ? '🟢' : '🗓';
    return `${rank} ${fire(highlight)}${name(ipo)} ${status}\n     ${formatPct(ipo.gmpPercentage)} · ${formatRupees(ipo.gmpAmount)} · ${formatRupees(ipo.estimatedLotProfit, 0)}/lot`;
  });
  return truncateMessage(`🏆 <b>GMP Leaderboard</b> (Mainboard, est. listing gain)\n\n${rows.join('\n')}\n\n🟢 open · 🗓 upcoming\n${DISCLAIMER}`);
}

export function closedList(entries: CardEntry[]): string {
  if (!entries.length) return '🔒 <b>Recently closed</b>\n\nNo recently closed Mainboard IPOs.';
  const rows = entries.map(({ ipo, highlight }) => {
    const stage =
      ipo.status === 'LISTED'
        ? `Listed ${formatRupees(ipo.listingPrice)} (${formatSignedPct(ipo.actualListingGainPct)})`
        : ipo.status === 'ALLOTTED'
          ? 'Allotment out'
          : 'Awaiting allotment';
    const lines = [
      `${fire(highlight)}${name(ipo)} — ${stage}`,
      `   📊 Total sub ${formatMultiple(ipo.subTotal)} · GMP ${gmpText(ipo)}`,
      `   📅 Allotment ${ipo.allotmentDate ? formatIstDate(ipo.allotmentDate) : 'TBA'} · Listing ${ipo.listingDate ? formatIstDate(ipo.listingDate) : 'TBA'}`,
      `   🏢 ${registrarText(ipo)}`,
    ];
    return lines.join('\n');
  });
  return truncateMessage(`🔒 <b>Recently closed Mainboard IPOs</b>\n\n${rows.join('\n\n')}`);
}

// ── Static texts ─────────────────────────────────────────────────────────────

export function welcomeCard(botUsername: string | null): string {
  return [
    '👋 <b>Mainboard IPO Tracker is ready!</b>',
    '',
    'I track Indian <b>Mainboard</b> IPOs only (no SME) and post:',
    '• 🆕 New IPO and 🟢 IPO-open alerts',
    '• 🌅 09:30 and 🌆 18:30 IST GMP &amp; trend digests',
    '• 🚨 10:00 and 15:00 IST closing-day reminders (UPI cut-off 5 PM)',
    '• 📬 Allotment links and 🔔 listing-day results',
    '',
    '<b>Admins, set me up:</b>',
    '• <code>/setgain 15</code> — only highlight IPOs with GMP ≥ 15%',
    '• /settings — strict/highlight mode, digests, auto-pin',
    '',
    'Try /open, /upcoming, /gmp or /closed.',
    botUsername ? `For private reminders, start a chat with @${escapeHtml(botUsername)}.` : '',
  ]
    .filter((l, i, arr) => l !== '' || arr[i - 1] !== '')
    .join('\n')
    .trim();
}

export function helpText(): string {
  return [
    '📖 <b>Mainboard IPO Tracker — commands</b>',
    '',
    '/open — open Mainboard IPOs with live countdowns',
    '/upcoming — IPOs opening soon',
    '/gmp — leaderboard ranked by GMP %',
    '/closed — recently closed, allotment &amp; listing',
    '/setgain &lt;pct&gt; — <i>(admin)</i> minimum GMP % threshold',
    '/settings — <i>(admin)</i> mode, digests, auto-pin',
    '/help — this message',
    '',
    '<b>Modes</b>',
    '• HIGHLIGHT: every IPO is posted; ones meeting the threshold get 🔥',
    '• STRICT: IPOs below the threshold are not posted',
    '',
    'Tap <b>🔔 Remind Me Before Close</b> on any IPO card to get a private DM 3 hours before it closes.',
    '',
    DISCLAIMER,
  ].join('\n');
}

export function settingsText(group: {
  title?: string | null;
  minGainPct: number;
  filterMode: string;
  dailyDigestEnabled: boolean;
  autoPinActive: boolean;
}): string {
  return [
    `⚙️ <b>Settings</b>${group.title ? ` — ${escapeHtml(group.title)}` : ''}`,
    '',
    `🎯 Min GMP gain: <b>${group.minGainPct > 0 ? `${group.minGainPct}%` : 'off'}</b> (change with <code>/setgain 20</code>)`,
    `🧭 Mode: <b>${group.filterMode}</b> — ${group.filterMode === 'STRICT' ? 'IPOs below the threshold are hidden' : 'all IPOs shown, qualifiers get 🔥'}`,
    `📰 Daily digests (09:30 &amp; 18:30 IST): <b>${group.dailyDigestEnabled ? 'on' : 'off'}</b>`,
    `📌 Auto-pin digest: <b>${group.autoPinActive ? 'on' : 'off'}</b>`,
  ].join('\n');
}

/** Keeps messages under Telegram's 4096-char limit without cutting through an HTML tag. */
export function truncateMessage(text: string, limit = TELEGRAM_MAX_LENGTH): string {
  if (text.length <= limit) return text;
  const suffix = '\n\n… (truncated)';
  let cut = text.slice(0, limit - suffix.length);
  // Each line is tag-balanced, so cutting at a line break never splits an HTML element.
  const blockBreak = cut.lastIndexOf('\n\n');
  cut = blockBreak > limit / 2 ? cut.slice(0, blockBreak) : cut.slice(0, Math.max(0, cut.lastIndexOf('\n')));
  return cut + suffix;
}
