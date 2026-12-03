/**
 * Pure alert planner: given the tracked IPOs, active groups and the current time, decides
 * which messages are due. It never sends anything; the dispatcher claims and sends.
 */
import type { InlineKeyboard } from 'grammy';
import { allotmentKeyboard, ipoCardKeyboard } from '../bot/keyboards';
import type { GroupSettings, IpoView } from '../domain/types';
import { alertKeyString, DIGEST_IPO_ID, ONCE_BUCKET, type AlertKey, type AlertType } from '../repo/alerts';
import {
  allotmentAlert,
  closingUrgencyPing,
  dailyDigest,
  ipoOpenAlert,
  listingAlert,
  newIpoAlert,
  type CardEntry,
} from './templates';
import { evaluateThreshold } from './threshold';
import { DAY_MS, istMinutesOfDay, sameIstDay } from './time';
import {
  activeWindow,
  DIGEST_WINDOWS,
  LISTING_START_MIN,
  URGENCY_WINDOWS,
  windowBucket,
  withinActiveHours,
} from './windows';

export interface PlannedAlert {
  key: AlertKey;
  text: string;
  keyboard?: InlineKeyboard;
  /** Pin after sending (daily digest in groups with auto-pin on). */
  pin: boolean;
}

export interface PlanInput {
  ipos: IpoView[];
  groups: GroupSettings[];
  now: Date;
  /** Keys already present in alert_logs (see loadAlertKeys); used to skip work early. */
  sentKeys?: Set<string>;
}

/** The alert types and buckets the planner can produce for `now` (for preloading sent keys). */
export function plannerBuckets(now: Date): { types: AlertType[]; buckets: string[] } {
  const buckets = new Set<string>([ONCE_BUCKET]);
  for (const w of [...DIGEST_WINDOWS, ...URGENCY_WINDOWS]) buckets.add(windowBucket(w, now));
  return {
    types: ['NEW_IPO', 'IPO_OPEN', 'DIGEST', 'CLOSING_URGENCY', 'ALLOTMENT', 'LISTING'],
    buckets: [...buckets],
  };
}

export function planAlerts({ ipos, groups, now, sentKeys = new Set() }: PlanInput): PlannedAlert[] {
  const plans: PlannedAlert[] = [];
  const t = now.getTime();
  const activeHours = withinActiveHours(now);
  const urgency = activeWindow(URGENCY_WINDOWS, now);
  const digest = activeWindow(DIGEST_WINDOWS, now);
  const minutes = istMinutesOfDay(now);

  const add = (
    group: GroupSettings,
    ipoId: string,
    alertType: AlertType,
    dateBucket: string,
    build: () => Omit<PlannedAlert, 'key'>,
  ) => {
    const key: AlertKey = { chatId: group.chatId, ipoId, alertType, dateBucket };
    if (sentKeys.has(alertKeyString(key))) return;
    plans.push({ key, ...build() });
  };

  for (const group of groups) {
    for (const ipo of ipos) {
      if (ipo.issueType !== 'MAINBOARD') continue;
      const decision = evaluateThreshold(ipo, group);
      if (!decision.include) continue;
      const entry: CardEntry = { ipo, highlight: decision.highlight };
      const closesLater = !!ipo.closeDate && ipo.closeDate.getTime() > t;

      // 1. Newly announced (first seen after the group joined).
      if (activeHours && ipo.status === 'UPCOMING' && ipo.firstSeenAt.getTime() >= group.createdAt.getTime()) {
        add(group, ipo.ipoId, 'NEW_IPO', ONCE_BUCKET, () => ({
          text: newIpoAlert(entry, now),
          keyboard: ipoCardKeyboard(ipo, now),
          pin: false,
        }));
      }

      // 2. Newly opened.
      if (activeHours && ipo.status === 'OPEN' && closesLater) {
        add(group, ipo.ipoId, 'IPO_OPEN', ONCE_BUCKET, () => ({
          text: ipoOpenAlert(entry, now),
          keyboard: ipoCardKeyboard(ipo, now),
          pin: false,
        }));
      }

      // 3. Closing-day urgency pings (10:00 and 15:00 IST windows).
      if (urgency && ipo.status === 'OPEN' && closesLater && sameIstDay(ipo.closeDate!, now)) {
        add(group, ipo.ipoId, 'CLOSING_URGENCY', windowBucket(urgency, now), () => ({
          text: closingUrgencyPing(entry, now),
          keyboard: ipoCardKeyboard(ipo, now),
          pin: false,
        }));
      }

      // 4. Allotment live — held until the registrar link is known (max one day after allotment).
      const registrarReady =
        !!ipo.registrarUrl || (!!ipo.allotmentDate && t >= ipo.allotmentDate.getTime() + DAY_MS);
      if (activeHours && ipo.status === 'ALLOTTED' && registrarReady) {
        add(group, ipo.ipoId, 'ALLOTMENT', ONCE_BUCKET, () => ({
          text: allotmentAlert(entry),
          keyboard: allotmentKeyboard(ipo.registrarUrl),
          pin: false,
        }));
      }

      // 5. Listing day, from 10:05 IST once the listing price is known.
      if (
        ipo.status === 'LISTED' &&
        ipo.listingPrice != null &&
        ipo.listingDate &&
        sameIstDay(ipo.listingDate, now) &&
        minutes >= LISTING_START_MIN
      ) {
        add(group, ipo.ipoId, 'LISTING', ONCE_BUCKET, () => ({ text: listingAlert(entry), pin: false }));
      }
    }

    // 6. Daily digest (09:30 and 18:30 IST windows).
    if (digest && group.dailyDigestEnabled) {
      const entries = ipos
        .filter((ipo) => ipo.issueType === 'MAINBOARD' && (ipo.status === 'OPEN' || ipo.status === 'UPCOMING'))
        .filter((ipo) => ipo.status === 'UPCOMING' || (ipo.closeDate?.getTime() ?? 0) > t)
        .map((ipo) => ({ ipo, d: evaluateThreshold(ipo, group) }))
        .filter(({ d }) => d.include)
        .map(({ ipo, d }) => ({ ipo, highlight: d.highlight }));
      if (entries.length) {
        add(group, DIGEST_IPO_ID, 'DIGEST', windowBucket(digest, now), () => ({
          text: dailyDigest(entries, now, digest.slot),
          pin: group.autoPinActive,
        }));
      }
    }
  }
  return plans;
}
