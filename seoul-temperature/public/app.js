const element = (id) => document.getElementById(id);
const showText = (id, value) => { element(id).textContent = value; };
const formatNumber = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 6 }).format;
const clock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
});
const timestamp = (time) => time ? clock.format(new Date(time)) : '—';
const signed = (value) => `${value > 0 ? '+' : ''}${formatNumber(value)}`;
const issues = {
  timeout: ['응답 지연', '외부 응답 시간이 초과됐습니다. 잠시 후 다시 시도하세요.'],
  auth: ['출처 접근 거부', '데이터 출처가 요청을 거절했습니다. 출처의 접근 상태를 확인하세요.'],
  rate_limit: ['호출 제한', '출처의 호출 한도에 도달했습니다. 잠시 기다린 뒤 다시 시도하세요.'],
  offline: ['출처 연결 실패', '외부 데이터에 연결할 수 없습니다. 연결 상태를 확인하고 다시 시도하세요.'],
  schema_error: ['응답 형식 변경', '출처 응답에서 값 또는 시각을 읽을 수 없습니다. 출처 응답 형식을 확인하세요.'],
};

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || '요청을 처리하지 못했습니다.');
  return data;
}

function link(url, label) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  anchor.textContent = label;
  return anchor;
}

function renderLive(state) {
  const last = state.last_good;
  const error = issues[state.error_code];
  const status = element('live-status');
  status.textContent = error ? '오래된 상태 · stale' : last ? '최신 · fresh' : '조회 대기';
  status.dataset.status = state.freshness ?? '';
  element('source').href = state.source_url;
  showText('live-value', last ? formatNumber(last.normalized_value) : '—');
  showText('live-detail', error
    ? `${error[0]} (${state.error_code}) · ${error[1]} ${last ? '마지막 정상값을 표시 중입니다.' : '저장된 정상값이 없습니다.'}`
    : last ? '공개 출처에서 정상 조회했습니다.' : '조회하고 저장을 누르면 현재 기온을 가져옵니다.');
  showText('source-time', timestamp(last?.source_time));
  showText('fetch-time', timestamp(last?.fetched_at));
  showText('live-delta', state.delta === null ? '—' : signed(state.delta));
  showText('live-comparison', state.delta === null
    ? '서로 다른 KST 날짜의 기록 두 건이 필요합니다.'
    : state.records.slice(-2).map((record) => record.record_date).join(' → '));
  showText('record-count', `${state.row_count}건`);

  const tbody = element('record-rows');
  tbody.replaceChildren();
  for (const record of state.records.toReversed()) {
    const row = tbody.insertRow();
    const fields = [
      record.record_date, `${formatNumber(record.normalized_value)} ${record.unit}`,
      timestamp(record.source_time), timestamp(record.fetched_at),
    ];
    for (const value of fields) row.insertCell().textContent = value;
    row.insertCell().append(link(record.source_url, `${record.source_name} ↗`));
  }
  if (!state.row_count) {
    const cell = tbody.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = '아직 저장된 실제 기록이 없습니다.';
  }
  element('raw-box').hidden = !last;
  if (last) {
    const { raw, ...stored } = last;
    showText('raw-data', JSON.stringify({ 원본_응답: raw, 일별_저장값: stored }, null, 2));
  }

  element('refresh').querySelector('span').textContent = error ? '다시 시도' : '조회하고 저장';
}

const refresh = element('refresh');
async function liveAction(save = false) {
  const message = element('request-message');
  refresh.disabled = true;
  message.hidden = true;
  try {
    renderLive(await request('/api/live', { method: save ? 'POST' : 'GET' }));
  } catch (error) {
    message.hidden = false;
    message.textContent = error instanceof TypeError || error instanceof SyntaxError
      ? '대시보드 서버에 연결할 수 없습니다. 잠시 후 다시 시도하세요.'
      : error.message;
  } finally {
    refresh.disabled = false;
  }
}
refresh.addEventListener('click', () => liveAction(true));
void liveAction();

const dayOne = ['T04-NORMAL-D1-A', 'T04-NORMAL-D1-B', 'T04-NORMAL-D1-B'];
const dayTwo = 'T04-NORMAL-D2';
const recovery = 'T04-RECOVER-D2';
const labControls = ['baseline', 'next-day', 'reset', 'failure-kind', 'simulate', 'recover'].map(element);
let failure = null;

function stateText(state) {
  const last = state.last_good;
  const label = state.freshness === 'stale' ? '마지막 정상값' : '저장값';
  const value = last ? ` · ${label} ${formatNumber(last.normalized_value)} ${last.unit}` : '';
  const delta = state.delta === null ? '' : ` · 전일 대비 ${signed(state.delta)} ${last.unit}`;
  return `저장 ${state.row_count}건${value}${delta}`;
}

function renderTest(state, results) {
  const error = issues[state.error_code];
  showText('test-status', error ? `${error[0]} · 오래된 값` : state.last_good ? '정상 조회' : '재생 대기');
  showText('test-code', state.freshness ? `${state.freshness} / ${state.error_code}` : '—');
  showText('test-detail', error?.[1] ?? (results.at(-1)?.id === recovery
    ? '조회가 복구되어 다음 합성 날짜의 기록이 1건 추가됐습니다.'
    : state.last_good ? `마지막 저장 날짜 ${state.last_good.record_date} (KST)`
      : '1일차 준비를 누르면 같은 날짜에 세 번 저장을 시도합니다.'));
  showText('test-values', stateText(state));
  element('recover').hidden = !error;

  const steps = element('test-steps');
  steps.hidden = !results.length;
  steps.replaceChildren(...results.map(({ id, state }) => {
    const li = document.createElement('li');
    li.textContent = `${id} · ${stateText(state)}`;
    return li;
  }));
}

async function runTest(sequence, nextFailure = null) {
  labControls.forEach((control) => { control.disabled = true; });
  const getState = (ids) => request(`/api/replay?${new URLSearchParams(ids.map((id) => ['id', id]))}`);
  try {
    const results = await Promise.all(sequence.map(async (id, index) => ({
      id, state: await getState(sequence.slice(0, index + 1)),
    })));
    const state = results.at(-1)?.state ?? await getState([]);
    failure = nextFailure;
    renderTest(state, results);
  } catch {
    showText('test-detail', '합성 테스트를 불러오지 못했습니다. 대시보드 서버가 실행 중인지 확인하세요.');
  } finally {
    labControls.forEach((control) => { control.disabled = false; });
  }
}

element('baseline').addEventListener('click', () => runTest(dayOne));
element('next-day').addEventListener('click', () => runTest([...dayOne, dayTwo]));
element('reset').addEventListener('click', () => runTest([]));
element('simulate').addEventListener('click', () => {
  const fixture = element('failure-kind').value;
  return runTest([...dayOne.slice(0, 2), fixture], fixture);
});
element('recover').addEventListener('click', () => {
  if (failure) return runTest([...dayOne.slice(0, 2), failure, recovery]);
});
