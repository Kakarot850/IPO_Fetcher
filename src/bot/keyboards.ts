import { InlineKeyboard } from 'grammy';
import type { IpoView } from '../domain/types';

/**
 * Callback data (≤ 64 bytes):
 *   d:<ipoId>:<origin>  expand details        origin: c = single card, o = /open list, u = /upcoming list
 *   b:<ipoId>:<origin>  collapse back
 *   r:<ipoId>           remind me 3h before close
 *   s:<action>          settings (mode | digest | pin | g:<pct> | done)
 */
export type Origin = 'c' | 'o' | 'u';

export const cb = {
  details: (ipoId: string, origin: Origin) => `d:${ipoId}:${origin}`,
  back: (ipoId: string, origin: Origin) => `b:${ipoId}:${origin}`,
  remind: (ipoId: string) => `r:${ipoId}`,
  settings: (action: string) => `s:${action}`,
};

export function canRemind(ipo: Pick<IpoView, 'status' | 'closeDate'>, now: Date): boolean {
  return (ipo.status === 'OPEN' || ipo.status === 'UPCOMING') && !!ipo.closeDate && ipo.closeDate > now;
}

export function ipoCardKeyboard(ipo: Pick<IpoView, 'ipoId' | 'status' | 'closeDate'>, now: Date): InlineKeyboard {
  const kb = new InlineKeyboard().text('📊 Details & Subscription', cb.details(ipo.ipoId, 'c'));
  if (canRemind(ipo, now)) kb.row().text('🔔 Remind Me Before Close', cb.remind(ipo.ipoId));
  return kb;
}

export function detailsKeyboard(ipo: Pick<IpoView, 'ipoId' | 'status' | 'closeDate'>, origin: Origin, now: Date): InlineKeyboard {
  const kb = new InlineKeyboard().text('⬅️ Back', cb.back(ipo.ipoId, origin));
  if (canRemind(ipo, now)) kb.text('🔔 Remind Me', cb.remind(ipo.ipoId));
  return kb;
}

function shortName(name: string, max = 22): string {
  return name.length <= max ? name : `${name.slice(0, max - 1)}…`;
}

/** One row per IPO for list messages (/open, /upcoming). */
export function listKeyboard(ipos: Array<Pick<IpoView, 'ipoId' | 'companyName' | 'status' | 'closeDate'>>, origin: Origin, now: Date) {
  const kb = new InlineKeyboard();
  for (const ipo of ipos.slice(0, 20)) {
    kb.text(`📊 ${shortName(ipo.companyName)}`, cb.details(ipo.ipoId, origin));
    if (canRemind(ipo, now)) kb.text('🔔 Remind', cb.remind(ipo.ipoId));
    kb.row();
  }
  return kb;
}

export function allotmentKeyboard(url: string | null): InlineKeyboard | undefined {
  return url ? new InlineKeyboard().url('📬 Check allotment', url) : undefined;
}

export function settingsKeyboard(group: {
  minGainPct: number;
  filterMode: string;
  dailyDigestEnabled: boolean;
  autoPinActive: boolean;
}): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text(`🧭 Mode: ${group.filterMode === 'STRICT' ? 'STRICT' : 'HIGHLIGHT'} ⇄`, cb.settings('mode'))
    .row()
    .text(`📰 Digests: ${group.dailyDigestEnabled ? 'ON ✅' : 'OFF ❌'}`, cb.settings('digest'))
    .text(`📌 Auto-pin: ${group.autoPinActive ? 'ON ✅' : 'OFF ❌'}`, cb.settings('pin'))
    .row();
  for (const pct of [0, 10, 20, 30, 50]) {
    const label = pct === 0 ? 'Off' : `${pct}%`;
    kb.text(group.minGainPct === pct ? `• ${label} •` : label, cb.settings(`g:${pct}`));
  }
  return kb.row().text('✅ Done', cb.settings('done'));
}

export function deepLink(botUsername: string, payload: string): string {
  return `https://t.me/${botUsername}?start=${payload}`;
}
