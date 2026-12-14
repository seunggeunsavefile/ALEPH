import { githubStore, localStore } from './storage.mjs';
import auth from './fixtures/aleph-t04/fixtures/auth-401.json' with { type: 'json' };
import first from './fixtures/aleph-t04/fixtures/normal-d1-a.json' with { type: 'json' };
import repeat from './fixtures/aleph-t04/fixtures/normal-d1-b.json' with { type: 'json' };
import next from './fixtures/aleph-t04/fixtures/normal-d2.json' with { type: 'json' };
import offline from './fixtures/aleph-t04/fixtures/offline.json' with { type: 'json' };
import rate from './fixtures/aleph-t04/fixtures/rate-429.json' with { type: 'json' };
import recover from './fixtures/aleph-t04/fixtures/recover-d2.json' with { type: 'json' };
import schema from './fixtures/aleph-t04/fixtures/schema-break.json' with { type: 'json' };
import timeout from './fixtures/aleph-t04/fixtures/timeout.json' with { type: 'json' };

const timezone = 'Asia/Seoul';
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, dateStyle: 'short' });
const dateInSeoul = (time) => dateFormat.format(new Date(time));
const sourceUrl = 'https://api.open-meteo.com/v1/forecast?latitude=37.5665&longitude=126.978&current=temperature_2m&temperature_unit=celsius&timeformat=unixtime';
const fixtures = new Map([auth, first, repeat, next, offline, rate, recover, schema, timeout]
  .map((fixture) => [fixture.fixture_id, fixture]));

const blank = () => ({ records: [], last_good: null, freshness: null, error_code: 'none', last_attempt: null });
const validTime = (time) => typeof time === 'string' && Number.isFinite(Date.parse(time));

function transportError(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status < 200 || status >= 300) return 'offline';
  return 'none';
}

function fail(state, error_code, last_attempt) {
  return { ...state, freshness: 'stale', error_code, last_attempt };
}

function saveReading(state, reading, raw, attemptedAt) {
  if (!reading || !Number.isFinite(reading.normalized_value)
    || (reading.source_time !== null && !validTime(reading.source_time))
    || !validTime(reading.fetched_at)
    || typeof reading.unit !== 'string' || !reading.unit
    || reading.record_timezone !== timezone
    || reading.record_date !== dateInSeoul(reading.fetched_at)) {
    return fail(state, 'schema_error', attemptedAt);
  }
  const id = `${reading.signal_id}:${reading.record_date}`;
  const latest = { ...reading, id, source_observed_at: reading.source_time, raw };
  const records = state.records.filter((record) => record.id !== id);
  records.push(latest);
  records.sort((a, b) => a.record_date.localeCompare(b.record_date));
  return { records, last_good: latest, freshness: 'fresh', error_code: 'none', last_attempt: attemptedAt };
}

function snapshot(state) {
  const [previous, current] = state.records.slice(-2);
  const delta = previous && current && previous.unit === current.unit
    ? Number((current.normalized_value - previous.normalized_value).toFixed(6))
    : null;
  return { ...state, row_count: state.records.length, delta, source_url: sourceUrl, record_timezone: timezone };
}

function replay(sequence) {
  let state = blank();
  for (const id of sequence) {
    const { transport, virtual_now, payload } = fixtures.get(id);
    let error = transportError(transport.status);
    if (transport.mode === 'offline') error = 'offline';
    if (transport.mode === 'timeout' || transport.delay_ms > transport.deadline_ms) error = 'timeout';
    state = error === 'none'
      ? saveReading(state, payload, payload, virtual_now)
      : fail(state, error, virtual_now);
  }
  return snapshot(state);
}

async function fetchLiveReading() {
  let response;
  const deadline = AbortSignal.timeout(8000);
  try {
    response = await fetch(sourceUrl, { signal: deadline });
  } catch {
    return { error: deadline.aborted ? 'timeout' : 'offline', time: new Date().toISOString() };
  }
  const error = transportError(response.status);
  if (error !== 'none') return { error, time: new Date().toISOString() };

  let raw;
  try {
    raw = await response.json();
  } catch {
    return { error: deadline.aborted ? 'timeout' : 'schema_error', time: new Date().toISOString() };
  }
  const now = new Date().toISOString();
  const sourceTime = raw?.current?.time;
  const date = new Date(Number.isSafeInteger(sourceTime) ? sourceTime * 1000 : NaN);
  if (!Number.isFinite(+date) || raw?.current_units?.temperature_2m !== '°C') {
    return { error: 'schema_error', time: now };
  }
  return {
    time: now,
    raw,
    reading: {
      signal_id: 'seoul-temperature-2m',
      normalized_value: raw.current.temperature_2m,
      unit: '°C',
      source_name: 'Open-Meteo',
      source_url: sourceUrl,
      source_time: date.toISOString(),
      fetched_at: now,
      record_timezone: timezone,
      record_date: dateInSeoul(now),
    },
  };
}

function applyLiveResult(state, { reading, raw, error, time }) {
  if (error) return state.last_attempt > time ? state : fail(state, error, time);

  const existing = state.records.find((record) => record.record_date === reading.record_date);
  if (existing?.fetched_at > time) return state;
  const updated = saveReading(state, reading, raw, time);
  if (!(state.last_attempt > time)) return updated;
  if (updated.freshness !== 'fresh') return state;
  return {
    ...state,
    records: updated.records,
    last_good: state.last_good?.fetched_at > time ? state.last_good : updated.last_good,
  };
}

export function send(res, status, mime, body) {
  res.writeHead(status, {
    'Content-Type': `${mime}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

function json(res, status, data) {
  send(res, status, 'application/json', JSON.stringify(data));
}

export async function handleReplay(req, res) {
  if (req.method !== 'GET') return json(res, 405, { message: '지원하지 않는 요청입니다.' });
  const sequence = new URL(req.url, 'http://localhost').searchParams.getAll('id');
  if (sequence.length > 24 || sequence.some((id) => !fixtures.has(id))) {
    return json(res, 400, { message: '지원하지 않는 테스트 입력입니다.' });
  }
  return json(res, 200, replay(sequence));
}

export function createLiveHandler(mode) {
  let pendingRefresh;
  return async (req, res) => {
    try {
      const store = mode === 'github' ? githubStore(blank) : localStore(blank);
      if (req.method === 'GET') return json(res, 200, snapshot(await store.read()));
      if (req.method === 'POST') {
        pendingRefresh ??= (async () => {
          const result = await fetchLiveReading();
          return snapshot(await store.update((state) => applyLiveResult(state, result)));
        })().finally(() => { pendingRefresh = undefined; });
        return json(res, 200, await pendingRefresh);
      }
      return json(res, 405, { message: '지원하지 않는 요청입니다.' });
    } catch (error) {
      console.error('Dashboard storage:', error.message);
      return json(res, 503, { message: '기록 저장소를 읽거나 갱신하지 못했습니다. 잠시 후 다시 시도하세요.' });
    }
  };
}
