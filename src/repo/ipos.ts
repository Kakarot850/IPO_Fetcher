import type { Db } from '../db';
import type { IpoStatus } from '../domain/types';
import { DAY_MS } from '../services/time';

type IpoDb = Pick<Db, 'ipo'>;

export async function getIpo(db: IpoDb, ipoId: string) {
  return db.ipo.findUnique({ where: { ipoId } });
}

export async function listByStatus(db: IpoDb, statuses: IpoStatus[]) {
  return db.ipo.findMany({
    where: { status: { in: statuses }, issueType: 'MAINBOARD' },
    orderBy: [{ closeDate: 'asc' }, { companyName: 'asc' }],
  });
}

/** IPOs relevant to the alert planner: active, plus anything that listed in the last few days. */
export async function listTrackedIpos(db: IpoDb, now: Date, listedLookbackDays = 3) {
  return db.ipo.findMany({
    where: {
      issueType: 'MAINBOARD',
      OR: [
        { status: { in: ['UPCOMING', 'OPEN', 'CLOSED', 'ALLOTTED'] } },
        { status: 'LISTED', listingDate: { gte: new Date(now.getTime() - listedLookbackDays * DAY_MS) } },
      ],
    },
    orderBy: [{ closeDate: 'asc' }, { companyName: 'asc' }],
  });
}

/** Closed IPOs awaiting allotment/listing, or listed within the last `days`. */
export async function listRecentlyClosed(db: IpoDb, now: Date, days = 7) {
  return db.ipo.findMany({
    where: {
      issueType: 'MAINBOARD',
      OR: [
        { status: { in: ['CLOSED', 'ALLOTTED'] } },
        { status: 'LISTED', listingDate: { gte: new Date(now.getTime() - days * DAY_MS) } },
      ],
    },
    orderBy: [{ closeDate: 'desc' }],
    take: 15,
  });
}
