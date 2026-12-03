/**
 * In-memory stand-in for the subset of PrismaClient used by the bot and the cron tick.
 * Supports the query shapes this codebase issues; enforces the same unique constraints.
 */
import type { IpoView } from '../../src/domain/types';

type Row = Record<string, any>;

function uniqueError() {
  return Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
}
function notFound() {
  return Object.assign(new Error('Record not found'), { code: 'P2025' });
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (key === 'AND') return (cond as Row[]).every((c) => matches(row, c));
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date) && typeof cond !== 'bigint') {
      return Object.entries(cond as Row).every(([op, v]) => {
        switch (op) {
          case 'in':
            return (v as unknown[]).includes(value);
          case 'lt':
            return value < v;
          case 'lte':
            return value <= v;
          case 'gt':
            return value > v;
          case 'gte':
            return value >= v;
          default:
            throw new Error(`fake-db: unsupported operator ${op}`);
        }
      });
    }
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  });
}

function compositeKey(where: Row): [string, Row] {
  const [name, value] = Object.entries(where)[0]!;
  return [name, typeof value === 'object' && value !== null && !(value instanceof Date) && typeof value !== 'bigint' ? value : where];
}

function table(defaults: (data: Row) => Row, uniques: string[][]) {
  const rows: Row[] = [];
  let seq = 1;
  const findBy = (where: Row) => {
    const [, fields] = compositeKey(where);
    return rows.find((r) => matches(r, fields));
  };
  const violates = (candidate: Row, except?: Row) =>
    uniques.some((cols) => rows.some((r) => r !== except && cols.every((c) => r[c] === candidate[c])));
  const api = {
    rows,
    async create({ data }: { data: Row }) {
      const row = { id: seq++, ...defaults(data), ...data };
      if (violates(row)) throw uniqueError();
      rows.push(row);
      return { ...row };
    },
    async findUnique({ where }: { where: Row }) {
      const r = findBy(where);
      return r ? { ...r } : null;
    },
    async findFirst({ where }: { where?: Row } = {}) {
      const r = rows.find((row) => matches(row, where));
      return r ? { ...r } : null;
    },
    async findMany({ where, orderBy, take }: { where?: Row; orderBy?: Row | Row[]; take?: number } = {}) {
      let out = rows.filter((r) => matches(r, where)).map((r) => ({ ...r }));
      const orders = orderBy ? (Array.isArray(orderBy) ? orderBy : [orderBy]) : [];
      out.sort((a, b) => {
        for (const o of orders) {
          const [k, dir] = Object.entries(o)[0]!;
          const av = a[k] instanceof Date ? a[k].getTime() : a[k];
          const bv = b[k] instanceof Date ? b[k].getTime() : b[k];
          if (av === bv) continue;
          if (av == null) return 1;
          if (bv == null) return -1;
          return (av < bv ? -1 : 1) * (dir === 'desc' ? -1 : 1);
        }
        return 0;
      });
      if (take != null) out = out.slice(0, take);
      return out;
    },
    async update({ where, data }: { where: Row; data: Row }) {
      const r = findBy(where);
      if (!r) throw notFound();
      Object.assign(r, data, { updatedAt: new Date() });
      return { ...r };
    },
    async updateMany({ where, data }: { where?: Row; data: Row }) {
      const hits = rows.filter((r) => matches(r, where));
      hits.forEach((r) => Object.assign(r, data));
      return { count: hits.length };
    },
    async upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
      const r = findBy(where);
      if (r) {
        Object.assign(r, update, { updatedAt: new Date() });
        return { ...r };
      }
      return api.create({ data: create });
    },
    async deleteMany({ where }: { where?: Row } = {}) {
      const hits = rows.filter((r) => matches(r, where));
      hits.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return { count: hits.length };
    },
    async delete({ where }: { where: Row }) {
      const r = findBy(where);
      if (!r) throw notFound();
      rows.splice(rows.indexOf(r), 1);
      return r;
    },
  };
  return api;
}

/** `clock` plays the role of Postgres now() for @default(now()) columns. */
export function createFakeDb(clock: () => Date = () => new Date('2026-01-01T00:00:00Z')) {
  return {
    group: table(
      (d) => ({
        title: null,
        isActive: true,
        minGainPct: 0,
        filterMode: 'HIGHLIGHT',
        dailyDigestEnabled: true,
        autoPinActive: false,
        lastPinnedMessageId: null,
        createdAt: clock(),
        updatedAt: clock(),
        ...d,
      }),
      [['chatId']],
    ),
    ipo: table((d) => ({ firstSeenAt: clock(), updatedAt: clock(), sourceUrl: null, ...d }), [['ipoId']]),
    gmpHistory: table((d) => ({ capturedAt: clock(), ...d }), [['ipoId', 'dateBucket']]),
    alertLog: table((d) => ({ messageId: null, createdAt: clock(), ...d }), [['chatId', 'ipoId', 'alertType', 'dateBucket']]),
    dmReminder: table((d) => ({ sentAt: null, createdAt: clock(), ...d }), [['userId', 'ipoId']]),
  };
}

export type FakeDb = ReturnType<typeof createFakeDb>;

export function seedIpo(db: FakeDb, ipo: IpoView) {
  db.ipo.rows.push({ ...ipo, sourceUrl: null, updatedAt: new Date() });
}
