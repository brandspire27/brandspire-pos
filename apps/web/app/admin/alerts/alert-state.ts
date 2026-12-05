export type AccessAlert = {
  key: string;
  kind: 'OWNER' | 'SALES';
  label: string;
  createdAt: string;
};

export type AccessAlertFeed = {
  checkedAt: string;
  pendingCount: number;
  items: AccessAlert[];
};

export type AlertState = {
  startedAt: string;
  readThrough: string;
  readKeys: string[];
  ringKeys: string[];
  desktopKeys: string[];
  desktopEnabled: boolean;
};

const MAX_STORED_KEYS = 500;
type Delivery = 'ringKeys' | 'desktopKeys';
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));

export function initialAlertState(checkedAt: string): AlertState {
  return { startedAt: checkedAt, readThrough: '', readKeys: [], ringKeys: [], desktopKeys: [], desktopEnabled: false };
}

export function parseAlertState(value: string | null): AlertState | null {
  if (!value) return null;
  try {
    const data = JSON.parse(value) as Partial<AlertState> | null;
    if (!data || !timestamp(data.startedAt)) return null;
    const keys = (list: unknown): string[] => Array.isArray(list)
      ? list.filter((key): key is string => typeof key === 'string' && /^(OWNER|SALES):.{1,120}$/.test(key)).slice(-MAX_STORED_KEYS)
      : [];
    return {
      startedAt: data.startedAt,
      readThrough: timestamp(data.readThrough) ? data.readThrough : '',
      readKeys: keys(data.readKeys),
      ringKeys: keys(data.ringKeys),
      desktopKeys: keys(data.desktopKeys),
      desktopEnabled: data.desktopEnabled === true
    };
  } catch {
    return null;
  }
}

export function unreadAlerts(feed: AccessAlertFeed, state: AlertState): AccessAlert[] {
  const readKeys = new Set(state.readKeys);
  return feed.items.filter(item => item.createdAt > state.readThrough && !readKeys.has(item.key));
}

export function undeliveredAlerts(feed: AccessAlertFeed, state: AlertState, delivery: Delivery = 'ringKeys'): AccessAlert[] {
  const deliveredKeys = new Set(state[delivery]);
  return unreadAlerts(feed, state).filter(item => item.createdAt > state.startedAt && !deliveredKeys.has(item.key));
}

function appendKeys(existing: string[], additions: string[]) {
  return [...new Set([...existing, ...additions])].slice(-MAX_STORED_KEYS);
}

export function markAlertsRead(state: AlertState, feed: AccessAlertFeed, key?: string): AlertState {
  if (key) return { ...state, readKeys: appendKeys(state.readKeys, [key]) };
  return {
    ...state,
    readThrough: feed.checkedAt > state.readThrough ? feed.checkedAt : state.readThrough,
    readKeys: [],
    ringKeys: [],
    desktopKeys: []
  };
}

export function markAlertsDelivered(state: AlertState, items: AccessAlert[], delivery: Delivery = 'ringKeys'): AlertState {
  return { ...state, [delivery]: appendKeys(state[delivery], items.map(item => item.key)) };
}
