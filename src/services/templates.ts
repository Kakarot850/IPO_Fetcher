/**
 * Telegram HTML message templates. Every dynamic value goes through escapeHtml().
 * Countdowns are computed from `now` at render time, never stored.
 *
 * Layout: the company name is the headline (bold, upper-case: Telegram has no font sizes),
 * GMP and the closing date are bold, and secondary data (issue size, etc.) lives only in the
 * "📊 Details" view.
 */
import type { IpoView } from '../domain/types';
import { formatCloseCountdown, formatDuration, formatOpenCountdown } from './countdown';
import {
  escapeHtml,
  formatCrore,
  formatMultiple,
  formatPct,
  formatRupees,
  formatSignedPct,
  formatSignedRupees,
} from './html';
import { formatIstDate, formatIstTime, sameIstDay } from './time';

export const TELEGRAM_MAX_LENGTH = 4096;
export const DISCLAIMER = '<i>GMP is unofficial grey-market data, not investment advice.</i>';

export interface CardEntry {
  ipo: IpoView;
  highlight: boolean;
}

const fire = (highlight: boolean) => (highlight ? '🔥 ' : '');

/** Headline: bold, upper-case company name (with 🔥 when it meets the group threshold). */
export function ipoTitle(ipo: Pick<IpoView, 'companyName'>, highlight = false): string {
  return `${fire(highlight)}<b>${escapeHtml(ipo.companyName.toUpperCase())}</b>`;
}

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

/** `📈 <b>GMP ₹40 (23.3%)</b> · ₹3,480/lot` */
export function gmpHeadline(ipo: Pick<IpoView, 'gmpAmount' | 'gmpPercentage' | 'estimatedLotProfit'>): string {
  const profit = ipo.estimatedLotProfit != null ? ` · ${formatRupees(ipo.estimatedLotProfit, 0)}/lot` : '';
  return `📈 <b>GMP ${gmpText(ipo)}</b>${profit}`;
}

/** `🔚 <b>Closes Thu, 3 Dec, 5:00 PM</b>` (IST) */
export function closeHeadline(ipo: Pick<IpoView, 'closeDate'>, now?: Date): string {
  if (!ipo.closeDate) return '🔚 <b>Closes: TBA</b>';
  const day = now && sameIstDay(ipo.closeDate, now) ? 'today' : formatIstDate(ipo.closeDate);
  return `🔚 <b>Closes ${day}, ${formatIstTime(ipo.closeDate)}</b>`;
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

/** `💰 ₹163 – ₹172 · Lot 87 · Min ₹14,964` */
function priceLine(ipo: IpoView): string {
  const lot = ipo.lotSize != null ? `Lot ${ipo.lotSize}` : 'Lot TBA';
  const min = ipo.minRetailInvestment != null ? ` · Min ${formatRupees(ipo.minRetailInvestment, 0)}` : '';
  return `💰 ${priceBandText(ipo)} · ${lot}${min}`;
}

/** Core IPO card body shared by alerts and /open. */
export function ipoCardBody(ipo: IpoView, now: Date): string {
  const lines = [gmpHeadline(ipo)];
  const delta = gmpDeltaText(ipo);
  if (delta) lines.push(`      ${delta}`);
  lines.push(priceLine(ipo));
  const sub = subscriptionText(ipo);
  if (sub) lines.push(`📊 ${sub}`);
  if (ipo.status === 'UPCOMING') {
    lines.push(`🗓 Opens ${ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA'}`, closeHeadline(ipo, now));
    lines.push(formatOpenCountdown(ipo.openDate, now));
  } else {
    lines.push(closeHeadline(ipo, now), formatCloseCountdown(ipo.closeDate, now));
  }
  return lines.join('\n');
}

export function newIpoAlert(entry: CardEntry, now: Date): string {
  return `🆕 <i>New Mainboard IPO</i>\n${ipoTitle(entry.ipo, entry.highlight)}\n\n${ipoCardBody(entry.ipo, now)}`;
}

export function ipoOpenAlert(entry: CardEntry, now: Date): string {
  return `🟢 <i>Now open for bidding</i>\n${ipoTitle(entry.ipo, entry.highlight)}\n\n${ipoCardBody(entry.ipo, now)}`;
}

export function ipoCard(entry: CardEntry, now: Date): string {
  return `${ipoTitle(entry.ipo, entry.highlight)}\n${ipoCardBody(entry.ipo, now)}`;
}

/** Expanded view for the "📊 Details & Subscription" button (the only place with issue size). */
export function ipoDetails(ipo: IpoView, now: Date): string {
  const lines = [
    `📊 <i>Details</i>`,
    ipoTitle(ipo),
    '',
    gmpHeadline(ipo),
    closeHeadline(ipo, now),
    formatCloseCountdown(ipo.closeDate, now),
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
    '',
    `<b>Timeline (IST)</b>`,
    `• Open: ${ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA'}`,
    `• Allotment: ${ipo.allotmentDate ? formatIstDate(ipo.allotmentDate) : 'TBA'}`,
    `• Listing: ${ipo.listingDate ? formatIstDate(ipo.listingDate) : 'TBA'}`,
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
  const lines = [ipoTitle(ipo, entry.highlight), `   ${gmpHeadline(ipo)}`];
  const delta = gmpDeltaText(ipo);
  if (delta) lines.push(`   ${delta}`);
  const sub = subscriptionText(ipo);
  if (sub) lines.push(`   📊 ${sub}`);
  if (ipo.status === 'UPCOMING') {
    lines.push(`   🗓 Opens ${ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA'}`, `   ${closeHeadline(ipo, now)}`);
  } else {
    const left = ipo.closeDate && ipo.closeDate > now ? ` · ⏳ ${formatDuration(ipo.closeDate.getTime() - now.getTime())} left` : '';
    lines.push(`   ${closeHeadline(ipo, now)}${left}`);
  }
  return lines.join('\n');
}

/** Daily GMP & trend digest listing OPEN and UPCOMING Mainboard IPOs. */
export function dailyDigest(entries: CardEntry[], now: Date, slot: DigestSlot): string {
  const open = entries.filter((e) => e.ipo.status === 'OPEN');
  const upcoming = entries.filter((e) => e.ipo.status === 'UPCOMING');
  const title = slot === 'MORNING' ? '🌅 Morning' : '🌆 Evening';
  const parts = [`${title} <b>GMP &amp; Trend Digest</b> — ${formatIstDate(now)}`];
  if (open.length) parts.push(`\n🟢 <i>Open now</i>\n\n${open.map((e) => digestLine(e, now)).join('\n\n')}`);
  if (upcoming.length) parts.push(`\n🗓 <i>Upcoming</i>\n\n${upcoming.map((e) => digestLine(e, now)).join('\n\n')}`);
  if (!open.length && !upcoming.length) parts.push('\nNo open or upcoming Mainboard IPOs right now.');
  parts.push(`\n${DISCLAIMER}`);
  return truncateMessage(parts.join('\n'));
}

export type UrgencySlot = 'MORNING' | 'AFTERNOON';

export function closingUrgencyPing(entry: CardEntry, now: Date): string {
  const { ipo } = entry;
  const close = ipo.closeDate ? formatIstTime(ipo.closeDate) : '5:00 PM';
  const lines = [
    `🚨 <i>Closing today</i>`,
    ipoTitle(ipo, entry.highlight),
    '',
    closeHeadline(ipo, now),
    formatCloseCountdown(ipo.closeDate, now),
    gmpHeadline(ipo),
    `📊 ${subscriptionText(ipo) ?? 'Subscription not yet reported'}`,
    priceLine(ipo),
    '',
    `⚠️ <b>Retail applicants:</b> approve your UPI mandate in your UPI app before <b>${close} IST today</b>, or the bid will not go through.`,
  ];
  return lines.join('\n');
}

export function allotmentAlert(entry: CardEntry): string {
  const { ipo } = entry;
  const lines = [`📬 <i>Allotment status is live</i>`, ipoTitle(ipo, entry.highlight), '', `🏢 Registrar: ${registrarText(ipo)}`];
  if (ipo.registrarUrl) lines.push(`👉 <a href="${escapeHtml(ipo.registrarUrl)}">Check your allotment here</a> (PAN or application no.)`);
  else lines.push('👉 Check the registrar website or your broker app with your PAN.');
  if (ipo.listingDate) lines.push(`📅 Listing: <b>${formatIstDate(ipo.listingDate)}</b> (~10:00 AM IST)`);
  lines.push(`📈 Last GMP: <b>${gmpText(ipo)}</b>`);
  return lines.join('\n');
}

export function listingAlert(entry: CardEntry): string {
  const { ipo } = entry;
  const lines = [`🔔 <i>Listing day</i>`, ipoTitle(ipo, entry.highlight), ''];
  lines.push(`💰 Issue price: ${formatRupees(ipo.priceBandMax)} · Listed at: <b>${formatRupees(ipo.listingPrice)}</b>`);
  const gain = ipo.actualListingGainPct;
  if (gain != null) {
    const lotGain =
      ipo.listingPrice != null && ipo.priceBandMax != null && ipo.lotSize != null
        ? (ipo.listingPrice - ipo.priceBandMax) * ipo.lotSize
        : null;
    lines.push(`${gain >= 0 ? '🟢' : '🔴'} Listing gain: <b>${formatSignedPct(gain)}</b> (${formatSignedRupees(lotGain)}/lot)`);
  }
  lines.push(`🔮 Final GMP estimate: <b>${ipo.gmpPercentage != null ? formatSignedPct(ipo.gmpPercentage) : '—'}</b>`);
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
    `⏰ <i>Reminder: closes soon</i>`,
    ipoTitle(ipo),
    '',
    closeHeadline(ipo, now),
    formatCloseCountdown(ipo.closeDate, now),
    gmpHeadline(ipo),
    `📊 ${subscriptionText(ipo) ?? 'Subscription not yet reported'}`,
    '',
    `⚠️ Approve your UPI mandate before <b>${ipo.closeDate ? formatIstTime(ipo.closeDate) : '5:00 PM'} IST</b>.`,
  ].join('\n');
}

// ── Command list views ──────────────────────────────────────────────────────

function strictHiddenNote(hiddenByStrict: number, minGainPct: number): string {
  if (hiddenByStrict <= 0) return '';
  return `\n<i>(${hiddenByStrict} IPO${hiddenByStrict === 1 ? '' : 's'} below ${minGainPct}% GMP hidden — STRICT mode)</i>`;
}

export function openList(entries: CardEntry[], now: Date, hiddenByStrict = 0, minGainPct = 0): string {
  if (!entries.length) {
    if (hiddenByStrict > 0) {
      return `🟢 <b>Open Mainboard IPOs</b>\n\nNo open Mainboard IPOs meet this group's <b>${minGainPct}%</b> GMP filter (${hiddenByStrict} hidden in STRICT mode).`;
    }
    return '🟢 <b>Open Mainboard IPOs</b>\n\nNo Mainboard IPO is open right now. Try /upcoming.';
  }
  return truncateMessage(
    `🟢 <b>Open Mainboard IPOs</b> (${entries.length})\n\n${entries.map((e) => ipoCard(e, now)).join('\n\n')}${strictHiddenNote(hiddenByStrict, minGainPct)}\n\n${DISCLAIMER}`,
  );
}

export function upcomingList(entries: CardEntry[], now: Date, hiddenByStrict = 0, minGainPct = 0): string {
  if (!entries.length) {
    if (hiddenByStrict > 0) {
      return `🗓 <b>Upcoming Mainboard IPOs</b>\n\nNo upcoming Mainboard IPOs meet this group's <b>${minGainPct}%</b> GMP filter (${hiddenByStrict} hidden in STRICT mode).`;
    }
    return '🗓 <b>Upcoming Mainboard IPOs</b>\n\nNo upcoming Mainboard IPOs announced yet.';
  }
  const items = entries.map(({ ipo, highlight }) =>
    [
      ipoTitle(ipo, highlight),
      `   ${gmpHeadline(ipo)}`,
      `   ${priceLine(ipo)}`,
      `   🗓 Opens ${ipo.openDate ? formatIstDate(ipo.openDate) : 'TBA'} · ${formatOpenCountdown(ipo.openDate, now).replace(/^🗓 /, '')}`,
      `   ${closeHeadline(ipo, now)}`,
    ].join('\n'),
  );
  return truncateMessage(
    `🗓 <b>Upcoming Mainboard IPOs</b> (${entries.length})\n\n${items.join('\n\n')}${strictHiddenNote(hiddenByStrict, minGainPct)}`,
  );
}

export function gmpLeaderboard(entries: CardEntry[], hiddenByStrict = 0, minGainPct = 0): string {
  const ranked = [...entries].sort((a, b) => (b.ipo.gmpPercentage ?? -Infinity) - (a.ipo.gmpPercentage ?? -Infinity));
  if (!ranked.length) {
    if (hiddenByStrict > 0) {
      return `🏆 <b>GMP Leaderboard</b>\n\nNo open or upcoming Mainboard IPOs meet this group's <b>${minGainPct}%</b> GMP filter (${hiddenByStrict} hidden in STRICT mode).`;
    }
    return '🏆 <b>GMP Leaderboard</b>\n\nNo open or upcoming Mainboard IPOs right now.';
  }
  const medals = ['🥇', '🥈', '🥉'];
  const rows = ranked.map(({ ipo, highlight }, i) => {
    const rank = medals[i] ?? `${i + 1}.`;
    const status = ipo.status === 'OPEN' ? '🟢' : '🗓';
    const close = ipo.closeDate ? ` · closes <b>${formatIstDate(ipo.closeDate)}</b>` : '';
    return `${rank} ${ipoTitle(ipo, highlight)} ${status}\n     <b>${formatPct(ipo.gmpPercentage)}</b> · ${formatRupees(ipo.gmpAmount)} · ${formatRupees(ipo.estimatedLotProfit, 0)}/lot${close}`;
  });
  return truncateMessage(
    `🏆 <b>GMP Leaderboard</b> (Mainboard, est. listing gain)\n\n${rows.join('\n\n')}\n\n🟢 open · 🗓 upcoming${strictHiddenNote(hiddenByStrict, minGainPct)}\n${DISCLAIMER}`,
  );
}

export function closedList(entries: CardEntry[], hiddenByStrict = 0, minGainPct = 0): string {
  if (!entries.length) {
    if (hiddenByStrict > 0) {
      return `🔒 <b>Recently closed</b>\n\nNo recently closed Mainboard IPOs meet this group's <b>${minGainPct}%</b> GMP filter (${hiddenByStrict} hidden in STRICT mode).`;
    }
    return '🔒 <b>Recently closed</b>\n\nNo recently closed Mainboard IPOs.';
  }
  const rows = entries.map(({ ipo, highlight }) => {
    const stage =
      ipo.status === 'LISTED'
        ? `Listed ${formatRupees(ipo.listingPrice)} (${formatSignedPct(ipo.actualListingGainPct)})`
        : ipo.status === 'ALLOTTED'
          ? 'Allotment out'
          : 'Awaiting allotment';
    const lines = [
      ipoTitle(ipo, highlight),
      `   ${stage}`,
      `   📈 <b>GMP ${gmpText(ipo)}</b> · Total sub ${formatMultiple(ipo.subTotal)}`,
      `   📅 Allotment ${ipo.allotmentDate ? formatIstDate(ipo.allotmentDate) : 'TBA'} · Listing ${ipo.listingDate ? formatIstDate(ipo.listingDate) : 'TBA'}`,
      `   🏢 ${registrarText(ipo)}`,
    ];
    return lines.join('\n');
  });
  return truncateMessage(
    `🔒 <b>Recently closed Mainboard IPOs</b>\n\n${rows.join('\n\n')}${strictHiddenNote(hiddenByStrict, minGainPct)}`,
  );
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
    '• <code>/set 15</code> (or <code>/setgain 15</code>) — GMP % threshold (e.g. <code>/set 20 strict</code>)',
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
    '/set &lt;pct&gt; — <i>(admin)</i> alias of /setgain (e.g. <code>/set 20 strict</code>, <code>/set off</code>)',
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
