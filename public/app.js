const $ = (sel) => document.querySelector(sel);
const iconSvg = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}" /></svg>`;
const EDIT_ICON = iconSvg('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z');
const DELETE_ICON = iconSvg('M3 6h18M8 6V4h8v2m3 0-.8 14H5.8L5 6m4 4v7m6-7v7');

const INTRO_COLLAPSED_KEY = 'a-bloc-bike-fit-intro-collapsed';
const SOURCE_NAMES = { garmin: 'Garmin', wahoo: 'Wahoo', hammerhead: 'Hammerhead', coros: 'COROS', strava_web: 'Strava web' };

let gearCache = [];
let mappingCache = [];
let inspection = null;
let selectedSensor = null;
let pickerRequest = 0;
const sourceStates = {};
const activityResults = new Map();
const processingActivities = new Set();
let syncing = false;
let importedSegments = [];
let localSegments = [];
let localSegmentsSort = { key: 'name', direction: 1 };
let activityPage = 0;
let activitiesLoading = false;
let garminLoginDisabledUntil = null;
let garminPauseTimer = null;
let garminRelayAvailable = false;
let garminRelayPausedUntil = null;
let garminStatusTimer = null;
let garminTestInProgress = false;
let signedIn = false;

async function init() {
  document.querySelectorAll('[data-tab]').forEach(tab => {
    tab.onclick = () => switchTab(tab.dataset.tab);
  });
  // segment-counts.js loads the subscription; listen before it can report.
  document.addEventListener('abloc:subscription', onSubscriptionChange);
  document.addEventListener('click', ev => {
    if (!ev.target.closest('[data-open-config]')) return;
    ev.preventDefault();
    switchTab('configurationPanel');
  });
  initIntro();
  $('#garminForm').onsubmit = onSaveGarmin;
  $('#garminTest').onclick = onTestGarmin;
  updateGarminPauseWarning(garminLoginDisabledUntil);
  $('#wahooConnect').onclick = () => { window.location.href = '/auth/wahoo/login'; };
  $('#wahooTest').onclick = onTestWahoo;
  $('#wahooDisconnect').onclick = onDisconnectWahoo;
  document.querySelectorAll('form[data-provider]').forEach(form => { form.onsubmit = onSaveProviderCredentials; });
  document.querySelectorAll('[data-test-provider]').forEach(button => {
    button.onclick = () => onTestProvider(button.dataset.testProvider, button);
  });
  const requestedPanel = document.getElementById(window.location.hash.slice(1));

  const me = await api('/api/me');
  loadGarminLoginStatus();
  if (!me.authenticated) {
    $('#loginSection').classList.remove('hidden');
    $('#mainSection').classList.remove('hidden');
    disableSignedOutControls();
    switchTab(requestedPanel && requestedPanel.classList.contains('tab-panel')
      ? requestedPanel.id
      : 'gearPanel');
    return;
  }
  $('#mainSection').classList.remove('hidden');
  signedIn = true;
  updateGarminPauseWarning(garminLoginDisabledUntil);
  renderSignedInUser(me.athlete);

  $('#automationStatus').classList.remove('hidden');
  // Bind before loading: an unbound form would submit natively and reload the page.
  bindBikeFit();
  await Promise.all([
    loadGear(),
    loadMappings(),
    loadGearWebhook(),
    loadSettings().catch(e => {
      console.error('Failed to load source settings:', e);
      setAutomationStatus('Source', 'err', 'Could not check', e.message);
    }),
  ]);
  $('#gearWebhookEnabled').onchange = onToggleGearWebhook;
  if (requestedPanel && requestedPanel.classList.contains('tab-panel')) {
    switchTab(requestedPanel.id);
  }
  $('#refreshSegments').onclick = loadStarredSegments;
  $('#exportSegments').onclick = () => { window.location.href = '/api/segments/export'; };
  $('#unstarAllSegments').onclick = onUnstarAllSegments;
  $('#segmentImportFile').onchange = onImportSegments;
  $('#saveSelectedSegments').onclick = onSaveSelectedSegments;
  $('#starSelectedSegments').onclick = onStarSelectedSegments;
  $('#selectAllImportedSegments').onchange = ev => {
    document.querySelectorAll('[data-import-segment]').forEach(input => {
      input.checked = ev.target.checked;
    });
    updateSelectAllImportedSegments();
  };
  $('#importedSegmentsTable').onchange = ev => {
    if (ev.target.matches('[data-import-segment]')) updateSelectAllImportedSegments();
  };
  $('#refreshLocalSegments').onclick = loadLocalSegments;
  $('#addLocalSegmentForm').onsubmit = onAddLocalSegment;
  document.querySelectorAll('#localSegmentsTable [data-sort]').forEach(button => {
    button.onclick = () => {
      const key = button.dataset.sort;
      const direction = localSegmentsSort.key === key ? -localSegmentsSort.direction : 1;
      localSegmentsSort = { key, direction };
      document.querySelectorAll('#localSegmentsTable th').forEach(th => th.removeAttribute('aria-sort'));
      button.closest('th').setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      document.querySelectorAll('#localSegmentsTable [data-sort] span').forEach(indicator => {
        indicator.textContent = '';
      });
      button.querySelector('span').textContent = direction === 1 ? '↑' : '↓';
      renderLocalSegments();
    };
  });
  await loadActivities(true);
}

function bindBikeFit() {
  $('#addMapping').onclick = openMappingPanel;
  $('#closeMappingPanel').onclick = closeMappingPanel;
  document.querySelectorAll('[data-mapping-source]').forEach(button => {
    button.onclick = () => chooseMappingSource(button.dataset.mappingSource);
  });
  $('#inspectFile').onchange = onInspect;
  $('#changeOriginalActivity').onclick = changeOriginalActivity;
  $('#mappingForm').onsubmit = onSaveMapping;
  $('#refreshActivities').onclick = refreshActivities;
  $('#loadMoreActivities').onclick = () => loadActivities();

  const form = $('#syncForm');
  const showOptions = show => {
    $('#syncOptions').classList.toggle('hidden', !show);
    $('#syncOptionsToggle').setAttribute('aria-expanded', String(show));
  };
  $('#syncOptionsToggle').onclick = () => showOptions($('#syncOptions').classList.contains('hidden'));
  // The browser can't point at an invalid field while Options is collapsed.
  form.elements.limit.oninvalid = () => showOptions(true);
  form.oninput = updateActivityControls;
  form.onsubmit = onSync;
}

function renderSignedInUser(athlete) {
  const initials = `${(athlete.firstname || '').slice(0, 1)}${(athlete.lastname || '').slice(0, 1)}`.toUpperCase();
  $('#userBox').innerHTML = `<span>Signed in as <strong>${escapeHtml(athlete.firstname)} ${escapeHtml(athlete.lastname)}</strong></span>
    <span class="user-avatar" role="img" aria-label="Strava profile photo">${escapeHtml(initials)}
      ${athlete.profile ? `<img src="${escapeHtml(athlete.profile)}" alt="" referrerpolicy="no-referrer" />` : ''}
    </span>
    <span aria-hidden="true"> · </span><button class="btn" id="logoutBtn">Sign out</button>`;
  const photo = $('#userBox img');
  if (photo) {
    photo.onerror = () => {
      console.warn('Unable to load the Strava profile photo; showing initials instead.');
      photo.remove();
    };
  }
  $('#logoutBtn').onclick = async () => {
    await api('/auth/logout', { method: 'POST' });
    location.reload();
  };
}

// Signed-out visitors can browse the tabs, but every action needs a Strava login.
function disableSignedOutControls() {
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.querySelectorAll('button, input, select, textarea').forEach(control => { control.disabled = true; });
  });
}

function switchTab(panelId) {
  document.querySelectorAll('[data-tab]').forEach(tab => {
    const active = tab.dataset.tab === panelId;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.toggle('hidden', panel.id !== panelId);
  });
  if (panelId === 'segmentCatalogPanel') loadLocalSegments();
  if (panelId === 'routesPanel' && signedIn) loadRoutes();
}

async function loadStarredSegments() {
  const tbody = $('#starredSegmentsTable tbody');
  tbody.innerHTML = '<tr><td colspan="6" class="muted">Loading…</td></tr>';
  $('#starredSegmentsStatus').textContent = '';
  try {
    const { segments } = await api('/api/segments/starred');
    renderSegmentRows(tbody, segments, false);
    $('#starredSegmentsStatus').textContent = `${segments.length} starred segment${segments.length === 1 ? '' : 's'}.`;
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" class="status-error">${escapeHtml(e.message)}</td></tr>`;
  }
}

function renderSegmentRows(tbody, segments, withCheckbox) {
  if (!segments.length) {
    tbody.innerHTML = `<tr><td colspan="${withCheckbox ? 6 : 6}" class="muted">No segments found.</td></tr>`;
    if (withCheckbox) updateSelectAllImportedSegments();
    return;
  }
  tbody.innerHTML = segments.map(segment => `
    <tr>
      ${withCheckbox ? `<td><input type="checkbox" data-import-segment="${segment.id}" aria-label="Select ${escapeHtml(segment.name)}"></td>` : ''}
      <td><a href="https://www.strava.com/segments/${segment.id}" target="_blank" rel="noreferrer">${escapeHtml(segment.name || segment.id)}</a><div class="muted">${escapeHtml([segment.city, segment.state, segment.country].filter(Boolean).join(', '))}</div></td>
      <td>${escapeHtml(segment.activity_type || '')}</td>
      <td>${formatDistance(segment.distance)}</td>
      <td>${segment.average_grade == null ? '' : `${escapeHtml(segment.average_grade)}%`}</td>
      <td><code>${escapeHtml(segment.id)}</code></td>
      ${withCheckbox ? '' : `<td><button class="btn" type="button" data-unstar-segment="${segment.id}">Unstar</button></td>`}
    </tr>`).join('');
  if (!withCheckbox) {
    tbody.querySelectorAll('[data-unstar-segment]').forEach(button => {
      button.onclick = () => onUnstarSegments([button.dataset.unstarSegment], button);
    });
  } else {
    updateSelectAllImportedSegments();
  }
}

function updateSelectAllImportedSegments() {
  const selectAll = $('#selectAllImportedSegments');
  const inputs = [...document.querySelectorAll('[data-import-segment]')];
  const selectedCount = inputs.filter(input => input.checked).length;
  selectAll.disabled = inputs.length === 0;
  selectAll.checked = inputs.length > 0 && selectedCount === inputs.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < inputs.length;
}

function formatDistance(meters) {
  if (meters == null || Number.isNaN(Number(meters))) return '';
  return `<span data-distance-meters="${Number(meters)}"></span>`;
}

async function onImportSegments(ev) {
  const file = ev.target.files[0];
  if (!file) return;
  const status = $('#segmentImportStatus');
  const tbody = $('#importedSegmentsTable tbody');
  const button = $('#starSelectedSegments');
  const saveButton = $('#saveSelectedSegments');
  button.disabled = true;
  saveButton.disabled = true;
  tbody.innerHTML = '<tr><td colspan="6" class="muted">Reading file…</td></tr>';
  updateSelectAllImportedSegments();
  try {
    const raw = JSON.parse(await file.text());
    const requested = Array.isArray(raw) ? raw : raw && raw.segmentIds;
    if (!Array.isArray(requested)) throw new Error('JSON must be an array of segment IDs or an object with a segmentIds array.');
    const ids = [...new Set(requested.map(id => String(id).trim()).filter(id => /^\d+$/.test(id) && Number(id) > 0))];
    if (!ids.length) throw new Error('The JSON file does not contain any valid segment IDs.');
    const result = await api('/api/segments/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segmentIds: ids }),
    });
    importedSegments = result.segments || [];
    renderSegmentRows(tbody, importedSegments, true);
    button.disabled = !importedSegments.length;
    saveButton.disabled = !importedSegments.length;
    const errorCount = (result.errors || []).length;
    status.textContent = `${importedSegments.length} segment${importedSegments.length === 1 ? '' : 's'} ready${errorCount ? `; ${errorCount} ID${errorCount === 1 ? '' : 's'} unavailable` : ''}.`;
  } catch (e) {
    importedSegments = [];
    tbody.innerHTML = `<tr><td colspan="6" class="status-error">${escapeHtml(e.message)}</td></tr>`;
    updateSelectAllImportedSegments();
    status.textContent = '';
  }
}

async function onSaveSelectedSegments() {
  const ids = [...document.querySelectorAll('[data-import-segment]:checked')].map(input => input.dataset.importSegment);
  if (!ids.length) return;
  const button = $('#saveSelectedSegments');
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    const result = await api('/api/segments/local', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segmentIds: ids }),
    });
    showMutationStatus('#segmentImportStatus', result);
    await loadLocalSegments();
  } catch (e) {
    $('#segmentImportStatus').textContent = e.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Add selected to local database';
  }
}

async function loadLocalSegments() {
  const tbody = $('#localSegmentsTable tbody');
  tbody.innerHTML = '<tr><td colspan="7" class="muted">Loading…</td></tr>';
  $('#localSegmentsStatus').textContent = '';
  try {
    const { segments } = await api('/api/segments/local');
    localSegments = segments;
    renderLocalSegments();
    $('#localSegmentsStatus').textContent = `${segments.length} local segment${segments.length === 1 ? '' : 's'}.`;
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="7" class="status-error">${escapeHtml(e.message)}</td></tr>`;
  }
}

async function onAddLocalSegment(ev) {
  ev.preventDefault();
  const form = ev.currentTarget;
  const input = $('#addLocalSegmentId');
  const id = input.value.trim();
  const button = form.querySelector('button[type="submit"]');
  const status = $('#addLocalSegmentStatus');
  if (!/^\d+$/.test(id) || Number(id) <= 0) {
    status.textContent = 'Enter a valid positive segment ID.';
    return;
  }

  button.disabled = true;
  status.textContent = 'Adding segment…';
  try {
    const result = await api('/api/segments/local', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segmentIds: [id] }),
    });
    const added = result.results[0];
    if (!added) throw new Error('The server did not return a result for this segment.');
    if (!added.ok) throw new Error(added.error);
    status.textContent = `Added ${added.segment.name || id} to the local database.`;
    input.value = '';
    await loadLocalSegments();
  } catch (e) {
    status.textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

function renderLocalSegments() {
  const tbody = $('#localSegmentsTable tbody');
  if (!localSegments.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">No local segments yet. Import a JSON file from the Segmentation tab to add them.</td></tr>';
    return;
  }

  const { key, direction } = localSegmentsSort;
  const segments = [...localSegments].sort((left, right) => {
    const leftValue = left[key];
    const rightValue = right[key];
    if (leftValue == null || leftValue === '') return rightValue == null || rightValue === '' ? 0 : 1;
    if (rightValue == null || rightValue === '') return -1;
    if (key === 'name') return String(leftValue).localeCompare(String(rightValue)) * direction;
    return (Number(leftValue) - Number(rightValue)) * direction;
  });

  tbody.innerHTML = segments.map(segment => `
    <tr>
      <td><a href="https://www.strava.com/segments/${segment.segment_id}" target="_blank" rel="noreferrer">${escapeHtml(segment.name)}</a><div class="muted">${escapeHtml([segment.city, segment.state, segment.country].filter(Boolean).join(', '))}</div></td>
      <td>${formatDistance(segment.distance)}</td>
      <td>${segment.average_grade == null ? '' : `${escapeHtml(segment.average_grade)}%`}</td>
      <td>${segment.total_elevation_gain == null ? '' : `${escapeHtml(segment.total_elevation_gain)} m`}</td>
      <td>${formatCoordinates(segment.start_lat, segment.start_lng)}</td>
      <td><code>${escapeHtml(segment.segment_id)}</code></td>
      <td><button class="btn danger btn-icon" type="button" data-delete-local-segment="${escapeHtml(segment.segment_id)}" aria-label="Delete ${escapeHtml(segment.name)}" title="Delete">${DELETE_ICON}</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('[data-delete-local-segment]').forEach(button => {
    button.onclick = () => onDeleteLocalSegment(button.dataset.deleteLocalSegment, button);
  });
}

function formatCoordinates(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

async function onDeleteLocalSegment(id, button) {
  button.disabled = true;
  try {
    await api(`/api/segments/local/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadLocalSegments();
  } catch (e) {
    $('#localSegmentsStatus').textContent = e.message;
    button.disabled = false;
  }
}

async function onStarSelectedSegments() {
  const ids = [...document.querySelectorAll('[data-import-segment]:checked')].map(input => input.dataset.importSegment);
  if (!ids.length) return;
  const button = $('#starSelectedSegments');
  button.disabled = true;
  button.textContent = 'Adding…';
  try {
    const result = await api('/api/segments/star', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segmentIds: ids }),
    });
    showMutationStatus('#segmentImportStatus', result);
    await loadStarredSegments();
  } catch (e) {
    $('#segmentImportStatus').textContent = e.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Add selected to Starred';
  }
}

async function onUnstarSegments(ids, button) {
  if (button) { button.disabled = true; button.textContent = '…'; }
  try {
    const result = await api('/api/segments/unstar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segmentIds: ids }),
    });
    showMutationStatus('#starredSegmentsStatus', result);
    await loadStarredSegments();
  } catch (e) {
    $('#starredSegmentsStatus').textContent = e.message;
    if (button) button.disabled = false;
  }
}

async function onUnstarAllSegments() {
  if (!confirm('Unstar every segment currently in your Strava starred list?')) return;
  const button = $('#unstarAllSegments');
  button.disabled = true;
  button.textContent = 'Deleting…';
  $('#starredSegmentsStatus').textContent = 'Unstarring segments one at a time…';
  try {
    const result = await api('/api/segments/unstar-all', { method: 'POST' });
    showMutationStatus('#starredSegmentsStatus', result);
    await loadStarredSegments();
  } catch (e) {
    $('#starredSegmentsStatus').textContent = e.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Delete all starred';
  }
}

function showMutationStatus(selector, result) {
  const failed = result.failed || 0;
  document.querySelector(selector).textContent = `${result.succeeded || 0} completed${failed ? `; ${failed} failed` : '.'}`;
}

async function loadGearWebhook() {
  const status = $('#gearWebhookStatus');
  try {
    const state = await api('/api/gear-webhook');
    $('#gearWebhookEnabled').checked = !!state.enabled;
    setAutomationStatus('Updates', state.enabled ? 'ok' : 'warn', state.enabled ? 'On' : 'Off');
    status.textContent = '';
  } catch (e) {
    setAutomationStatus('Updates', 'err', 'Could not check', e.message);
    status.textContent = e.message;
    status.className = 'status-error';
  }
}

async function onToggleGearWebhook() {
  const toggle = $('#gearWebhookEnabled');
  const enabled = toggle.checked;
  const status = $('#gearWebhookStatus');
  toggle.disabled = true;
  status.textContent = 'Saving…';
  status.className = 'muted';
  try {
    await api('/api/gear-webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    setAutomationStatus('Updates', enabled ? 'ok' : 'warn', enabled ? 'On' : 'Off');
    status.textContent = 'Saved.';
    status.className = 'status-ok';
  } catch (e) {
    toggle.checked = !enabled;
    status.textContent = e.message;
    status.className = 'status-error';
  } finally {
    toggle.disabled = false;
  }
}

function setAutomationStatus(name, state, text, detail = '') {
  $(`#automation${name}Light`).className = `status-light light-${state}`;
  const label = $(`#automation${name}Text`);
  label.textContent = text;
  label.title = detail;
}

function renderFileSourceStatus() {
  const configured = Object.entries(sourceStates).filter(([, source]) => source.configured);
  if (!configured.length) return setAutomationStatus('Source', 'warn', 'Not set up');
  const working = configured.filter(([, source]) => source.state === 'ok').length;
  const failing = configured.filter(([, source]) => source.state === 'err').length;
  const state = working && !failing ? 'ok' : failing === configured.length ? 'err' : 'warn';
  const text = configured.map(([provider, source]) => (source.state === 'ok'
    ? SOURCE_NAMES[provider]
    : `${SOURCE_NAMES[provider]} (${source.label.toLowerCase()})`)).join(', ');
  setAutomationStatus('Source', state, text);
}

function onSubscriptionChange({ detail }) {
  if (detail.error) setAutomationStatus('Webhook', 'err', 'Could not check', detail.error);
  else if (detail.active) setAutomationStatus('Webhook', 'ok', 'Subscribed');
  else setAutomationStatus('Webhook', 'warn', 'Not subscribed');
}

function initIntro() {
  const intro = $('#bikeFitIntro');
  try {
    intro.open = localStorage.getItem(INTRO_COLLAPSED_KEY) !== '1';
  } catch (e) {
    console.warn('Unable to read the saved intro state:', e);
  }
  intro.ontoggle = () => {
    try {
      localStorage.setItem(INTRO_COLLAPSED_KEY, intro.open ? '0' : '1');
    } catch (e) {
      console.warn('Unable to save the intro state:', e);
    }
  };
}

function timeAgo(epochSeconds) {
  const s = Math.floor(Date.now() / 1000) - epochSeconds;
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

async function loadSettings() {
  const s = await api('/api/settings');
  updateGarminPauseWarning(s.garmin.loginDisabledUntil);
  renderWahoo(s.wahoo);
  for (const provider of ['garmin', 'hammerhead', 'coros']) {
    $(`#${provider}Status`).textContent = describeCredentials(s[provider]);
    setSourceLight(provider, s[provider]);
  }
  const web = s.strava_web;
  sourceStates.strava_web = { configured: web.hasCookie || (web.hasUsername && web.hasPassword), state: 'ok' };
  renderFileSourceStatus();
  showWahooRedirectResult();
}

const PROVIDER_NAMES = { hammerhead: 'Hammerhead', coros: 'COROS' };

// Status light beside each source name: green = set up and connected,
// yellow = not set up (or saved but never verified), red = last connection test failed.
function setSourceLight(provider, s) {
  const configured = 'connected' in s ? s.appConfigured && s.connected : s.hasUsername && s.hasPassword;
  const verified = 'connected' in s ? configured : s.hasToken;
  const [state, label] = !configured ? ['warn', 'Not set up']
    : s.testFailed ? ['err', 'Cannot connect']
      : verified ? ['ok', 'Connected'] : ['warn', 'Not verified yet'];
  sourceStates[provider] = { configured, state, label };
  renderFileSourceStatus();
  const light = $(`#${provider}Light`);
  light.className = `status-light light-${state}`;
  light.title = label;
  light.setAttribute('aria-label', label);
}

// A connection test changes what the server knows about each source.
async function refreshSourceLights() {
  try {
    const s = await api('/api/settings');
    for (const provider of ['garmin', 'wahoo', 'hammerhead', 'coros']) setSourceLight(provider, s[provider]);
  } catch (e) {
    console.error('Failed to refresh source status:', e);
  }
}

function renderWahoo(w, message) {
  const status = $('#wahooStatus');
  $('#wahooConnect').disabled = !w.appConfigured;
  $('#wahooConnect').textContent = w.connected ? 'Reconnect Wahoo' : 'Connect Wahoo';
  $('#wahooTest').disabled = !w.connected;
  $('#wahooDisconnect').disabled = !w.connected;
  setSourceLight('wahoo', w);
  status.className = 'muted';
  status.textContent = message || (!w.appConfigured
    ? 'Not available: the server has no Wahoo API credentials (WAHOO_CLIENT_ID / WAHOO_CLIENT_SECRET).'
    : !w.connected ? 'Not connected.'
      : w.testFailed ? 'Connected, but the last connection test failed.' : 'Connected.');
}

// The Wahoo OAuth callback redirects back with ?wahoo=connected|denied.
function showWahooRedirectResult() {
  const params = new URLSearchParams(window.location.search);
  const result = params.get('wahoo');
  if (!result) return;
  const status = $('#wahooStatus');
  if (result === 'connected') {
    status.textContent = 'Wahoo connected.';
    status.className = 'status-ok';
  } else {
    status.textContent = 'Wahoo authorization was cancelled.';
    status.className = 'status-error';
  }
  params.delete('wahoo');
  const query = params.toString();
  history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
}

async function onTestWahoo() {
  const button = $('#wahooTest');
  const status = $('#wahooStatus');
  button.disabled = true;
  status.textContent = 'Checking…';
  status.className = 'muted';
  try {
    const r = await api('/api/settings/wahoo/test', { method: 'POST' });
    status.textContent = `OK: ${r.displayName || 'connected'}`;
    status.className = 'status-ok';
  } catch (e) {
    status.textContent = `Error: ${e.message}`;
    status.className = 'status-error';
  } finally {
    button.disabled = false;
    await refreshSourceLights();
  }
}

async function onDisconnectWahoo() {
  if (!confirm('Disconnect Wahoo? A Bloc will stop fetching FIT files from Wahoo.')) return;
  try {
    const result = await api('/api/settings/wahoo/disconnect', { method: 'POST' });
    renderWahoo(result, 'Disconnected.');
  } catch (e) {
    $('#wahooStatus').textContent = `Error: ${e.message}`;
    $('#wahooStatus').className = 'status-error';
  }
}

async function onSaveProviderCredentials(ev) {
  ev.preventDefault();
  const provider = ev.target.dataset.provider;
  const fd = new FormData(ev.target);
  const status = $(`#${provider}Status`);
  status.textContent = 'Saving…';
  status.className = 'muted';
  try {
    const result = await api(`/api/settings/${provider}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: fd.get('username') || '',
        password: fd.get('password') || '',
      }),
    });
    ev.target.reset();
    status.textContent = `Saved. ${describeCredentials(result)}`;
    setSourceLight(provider, result);
  } catch (error) {
    status.textContent = `Error: ${error.message}`;
    status.className = 'status-error';
  }
}

async function onTestProvider(provider, button) {
  const status = $(`#${provider}Status`);
  button.disabled = true;
  status.textContent = 'Logging in…';
  status.className = 'muted';
  try {
    await api(`/api/settings/${provider}/test`, { method: 'POST' });
    status.textContent = `OK: logged in to ${PROVIDER_NAMES[provider]}.`;
    status.className = 'status-ok';
  } catch (e) {
    status.textContent = `Error: ${e.message}`;
    status.className = 'status-error';
  } finally {
    button.disabled = false;
    await refreshSourceLights();
  }
}
async function loadGarminLoginStatus() {
  clearTimeout(garminStatusTimer);
  const status = $('#garminRelayStatus');
  try {
    const { relayConfigured, relayAvailable, loginDisabledUntil } = await api('/api/garmin/status');
    garminRelayAvailable = relayAvailable !== false;
    garminRelayPausedUntil = loginDisabledUntil;
    status.textContent = !garminRelayAvailable
      ? 'Garmin login configuration is temporarily offline. The Garmin relay is unavailable. Existing connections may still work.'
      : relayConfigured
        ? 'Garmin relay is online.'
        : 'Garmin login uses a direct connection (no relay configured).';
    status.className = garminRelayAvailable ? 'muted' : 'status-error';
    updateGarminPauseWarning(loginDisabledUntil);
  } catch (e) {
    console.error('Failed to load Garmin login status:', e);
    garminRelayAvailable = false;
    status.textContent = 'Unable to check Garmin login availability. Configuration is temporarily offline; retrying automatically.';
    status.className = 'status-error';
    updateGarminPauseWarning(garminLoginDisabledUntil);
  } finally {
    garminStatusTimer = setTimeout(loadGarminLoginStatus, 30_000);
  }
}
function isGarminLoginPaused() {
  return Number.isFinite(garminLoginDisabledUntil) && garminLoginDisabledUntil > Date.now();
}
function updateGarminPauseWarning(disabledUntil) {
  garminLoginDisabledUntil = Math.max(disabledUntil || 0, garminRelayPausedUntil || 0) || null;
  const warning = $('#garminPauseWarning');
  const disabled = isGarminLoginPaused();
  warning.classList.toggle('hidden', !disabled);
  warning.textContent = disabled
    ? `Garmin access is temporarily disabled until ${new Date(garminLoginDisabledUntil).toLocaleString()}.`
    : '';
  $('#garminForm').querySelectorAll('input, button[type="submit"]').forEach(control => {
    control.disabled = !signedIn || !garminRelayAvailable;
  });
  $('#garminTest').disabled = disabled || !signedIn || !garminRelayAvailable || garminTestInProgress;
  clearTimeout(garminPauseTimer);
  // setTimeout overflows above ~24.8 days; re-check on the next page load instead.
  const remainingMs = disabled ? garminLoginDisabledUntil - Date.now() : 0;
  if (disabled && remainingMs < 2 ** 31 - 1) {
    garminPauseTimer = setTimeout(() => updateGarminPauseWarning(null), remainingMs);
  }
}
function describeCredentials(g) {
  if (!g.hasUsername || !g.hasPassword) return 'Not configured.';
  if (g.testFailed) return 'Configured, but the last connection test failed.';
  return g.hasToken ? 'Configured (cached token).' : 'Configured, not verified yet. Use Test login.';
}

async function onSaveGarmin(ev) {
  ev.preventDefault();
  const fd = new FormData(ev.target);
  const status = $('#garminStatus');
  status.textContent = 'Saving…';
  status.className = 'muted';
  try {
    const result = await api('/api/settings/garmin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: fd.get('username') || '',
        password: fd.get('password') || '',
      }),
    });
    ev.target.reset();
    status.textContent = `Saved. ${describeCredentials(result)}`;
    setSourceLight('garmin', result);
  } catch (error) {
    status.textContent = `Error: ${error.message}`;
    status.className = 'status-error';
  }
}

async function onTestGarmin() {
  const button = $('#garminTest');
  const status = $('#garminStatus');
  garminTestInProgress = true;
  button.disabled = true;
  status.textContent = 'Logging in…';
  status.className = 'muted';
  try {
    const r = await api('/api/settings/garmin/test', { method: 'POST' });
    status.textContent = `OK: ${r.displayName || 'logged in'}`;
    status.className = 'status-ok';
  } catch (e) {
    status.textContent = `Error: ${e.message}`;
    status.className = 'status-error';
    if (e.status === 429) await loadGarminLoginStatus();
  } finally {
    garminTestInProgress = false;
    updateGarminPauseWarning(garminLoginDisabledUntil);
    await refreshSourceLights();
  }
}

function updateActivityControls() {
  const form = $('#syncForm');
  const preview = form.elements.dryRun.checked;
  const busy = syncing || activitiesLoading || processingActivities.size > 0;
  const syncButton = $('#syncButton');
  syncButton.disabled = busy;
  syncButton.textContent = syncing
    ? (preview ? 'Previewing…' : 'Syncing…')
    : `${preview ? 'Preview' : 'Sync'} latest ${form.elements.limit.value || '…'}`;
  form.elements.limit.disabled = syncing;
  form.elements.dryRun.disabled = syncing;
  $('#refreshActivities').disabled = busy;
  $('#loadMoreActivities').disabled = syncing || activitiesLoading;
  document.querySelectorAll('#activitiesTable [data-process]').forEach(button => {
    const working = processingActivities.has(button.dataset.process);
    button.disabled = syncing || working;
    button.textContent = working ? 'Working…' : preview ? 'Preview' : 'Set bike';
  });
}

function refreshActivities() {
  activityResults.clear();
  $('#syncStatus').textContent = '';
  return loadActivities(true);
}

async function loadActivities(reset = false) {
  if (activitiesLoading) return;
  const tbody = $('#activitiesTable tbody');
  const loadMoreButton = $('#loadMoreActivities');
  const page = reset ? 1 : activityPage + 1;
  activitiesLoading = true;
  updateActivityControls();
  if (reset) {
    activityPage = 0;
    loadMoreButton.classList.add('hidden');
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Loading…</td></tr>';
  } else {
    tbody.querySelector('[data-activity-load-error]')?.remove();
    loadMoreButton.textContent = 'Loading…';
  }
  try {
    const { activities } = await api(`/api/activities?page=${page}`);
    if (reset) tbody.replaceChildren();
    // A new upload shifts Strava's pages, so the next page can repeat a row.
    const added = activities.filter(a => !activityRow(a.id));
    const rows = added.map(a => {
      const start = new Date(a.start_date);
      const type = a.sport_type || a.type || '';
      return `
      <tr data-activity-id="${a.id}">
        <td class="nowrap"><div>${start.toLocaleDateString()}</div><div class="muted">${start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div></td>
        <td><a href="https://www.strava.com/activities/${a.id}" target="_blank" rel="noreferrer">${escapeHtml(a.name)}</a>${type ? `<div class="muted">${escapeHtml(type)}</div>` : ''}<div class="activity-result" aria-live="polite"></div></td>
        <td class="activity-gear">${a.gear_id ? escapeHtml(gearName(a.gear_id)) : '<span class="muted">none</span>'}</td>
        <td class="table-actions">${a.is_cycling === false ? '' : `<button class="btn btn-sm" type="button" data-process="${a.id}">Set bike</button>`}</td>
      </tr>
    `;
    }).join('');
    tbody.insertAdjacentHTML('beforeend', rows);
    if (!activities.length) {
      const cell = tbody.insertRow().insertCell();
      cell.colSpan = 4;
      cell.className = 'muted';
      cell.textContent = reset ? 'No recent activities.' : 'No more recent activities.';
    } else {
      activityPage = page;
    }
    loadMoreButton.classList.toggle('hidden', activities.length < 10);
    added.forEach(a => showActivityResult(a.id));
    tbody.querySelectorAll('button[data-process]').forEach(button => {
      button.onclick = () => onProcessActivity(button.dataset.process);
    });
  } catch (e) {
    if (reset) tbody.replaceChildren();
    const row = tbody.insertRow();
    row.dataset.activityLoadError = 'true';
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.className = 'status-error';
    cell.textContent = e.message;
    loadMoreButton.classList.toggle('hidden', reset);
  } finally {
    activitiesLoading = false;
    loadMoreButton.textContent = 'Load more';
    updateActivityControls();
  }
}

function gearName(id) {
  const g = gearCache.find(g => String(g.id) === String(id));
  return g ? g.name : id;
}

function activityRow(id) {
  return $(`#activitiesTable tr[data-activity-id="${id}"]`);
}

function describeResult({ status, matched, source, message }) {
  const bike = matched ? matched.gear_name || gearName(matched.gear_id) : '';
  const via = source ? ` via ${SOURCE_NAMES[source] || source}` : '';
  switch (status) {
    case 'ok': return { tone: 'ok', text: `✓ Set to ${bike}${via}` };
    case 'dry_run': return { tone: 'preview', text: `→ Would set to ${bike}${via}` };
    case 'no_mapping': return { tone: 'warn', text: '! No mapped sensor found, bike unchanged' };
    case 'not_cycling': return { tone: 'skip', text: 'Skipped, not a ride' };
    case 'no_fit': return { tone: 'warn', text: '! No FIT file found, bike unchanged', detail: message };
    case 'parse_error': return { tone: 'error', text: '! Could not read the FIT file, bike unchanged', detail: message };
    default: return { tone: 'error', text: '! Could not process this activity', detail: message };
  }
}

function showActivityResult(id) {
  const result = activityResults.get(String(id));
  const row = activityRow(id);
  if (!result || !row) return;
  const { tone, text, detail } = describeResult(result);
  row.querySelector('.activity-result').innerHTML = `<div class="result-${tone}">${escapeHtml(text)}</div>${
    detail ? `<div class="muted result-detail">${escapeHtml(detail)}</div>` : ''}`;
  // Remembered separately, as a later preview must not undo what an earlier sync set.
  if (result.setTo) row.querySelector('.activity-gear').textContent = result.setTo;
}

function recordActivityResult(id, result) {
  const setTo = result.status === 'ok'
    ? result.matched.gear_name || gearName(result.matched.gear_id)
    : activityResults.get(String(id))?.setTo;
  activityResults.set(String(id), { ...result, setTo });
  showActivityResult(id);
}

async function onProcessActivity(id) {
  const dryRun = $('#syncForm').elements.dryRun.checked;
  processingActivities.add(id);
  updateActivityControls();
  let result;
  try {
    result = await api(`/api/activities/${id}/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun }),
    });
  } catch (e) {
    result = { status: 'error', message: e.message };
  }
  processingActivities.delete(id);
  recordActivityResult(id, result);
  updateActivityControls();
}

async function onSync(ev) {
  ev.preventDefault();
  const { limit, dryRun } = ev.currentTarget.elements;
  const options = { limit: Number(limit.value), dryRun: dryRun.checked };
  const status = $('#syncStatus');
  syncing = true;
  updateActivityControls();
  status.className = 'card-status muted';
  status.textContent = `Checking the FIT files for your latest ${options.limit} activities. This can take a few minutes…`;
  try {
    const { results } = await api('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    });
    results.forEach(result => recordActivityResult(result.activityId, result));
    await showSyncedActivities(results);
    status.textContent = summarizeSync(results, options.dryRun);
  } catch (e) {
    status.textContent = `Sync failed: ${e.message}`;
    status.className = 'card-status status-error';
  } finally {
    syncing = false;
    updateActivityControls();
  }
}

// Sync handles up to 30 activities and the list pages by 10, so load until every result has a row.
async function showSyncedActivities(results) {
  const missing = () => results.some(result => !activityRow(result.activityId));
  if (!missing()) return;
  await loadActivities(true);
  while (missing() && activityPage) {
    const previousPage = activityPage;
    await loadActivities();
    if (activityPage === previousPage) break;
  }
}

function summarizeSync(results, dryRun) {
  if (!results.length) return 'No activities to sync.';
  const count = (...statuses) => results.filter(result => statuses.includes(result.status)).length;
  const parts = [
    [count('ok'), 'set'],
    [count('dry_run'), 'would be set'],
    [count('no_mapping'), 'without a mapped sensor'],
    [count('no_fit'), 'without a FIT file'],
    [count('parse_error', 'error'), 'failed'],
    [count('not_cycling'), 'skipped (not rides)'],
  ].filter(([total]) => total).map(([total, label]) => `${total} ${label}`);
  return `${dryRun ? 'Preview finished, nothing changed' : 'Sync finished'}: ${parts.join(', ')}.`;
}

async function loadGear() {
  const error = $('#gearLoadError');
  try {
    const { gear } = await api('/api/gear');
    gearCache = gear;
    $('#mappingForm [name="gear_id"]').innerHTML = '<option value="">Select bike…</option>' + gear.map(g =>
      `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name || g.id)} (${escapeHtml(g.type)})</option>`
    ).join('');
    error.classList.add('hidden');
  } catch (e) {
    error.textContent = `Could not load your bikes from Strava: ${e.message}`;
    error.classList.remove('hidden');
  }
}

function setMappingsStatus(message, className = 'muted') {
  const status = $('#mappingsStatus');
  status.textContent = message;
  status.className = `card-status ${className}`;
}

async function loadMappings() {
  const tbody = $('#mappingsTable tbody');
  try {
    mappingCache = (await api('/api/mappings')).mappings;
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="4" class="status-error">Could not load mappings: ${escapeHtml(e.message)}</td></tr>`;
    return;
  }
  tbody.innerHTML = mappingCache.map(m => `
    <tr>
      <td><div><code>${escapeHtml(m.sensor_key)}</code></div><div class="muted">${escapeHtml(m.sensor_label || '')}</div></td>
      <td>${escapeHtml(m.gear_name || m.gear_id)}</td>
      <td>${m.priority}</td>
      <td><button class="btn btn-icon" type="button" data-edit-id="${m.id}" aria-label="Edit mapping ${escapeHtml(m.sensor_key)}" title="Edit">${EDIT_ICON}</button> <button class="btn danger btn-icon" type="button" data-id="${m.id}" aria-label="Delete mapping ${escapeHtml(m.sensor_key)}" title="Delete">${DELETE_ICON}</button></td>
    </tr>
  `).join('') || '<tr><td colspan="4" class="muted">No mappings yet. Select Add mapping to link a sensor to a bike.</td></tr>';
  tbody.querySelectorAll('button[data-edit-id]').forEach(button => {
    button.onclick = () => editMapping(button.closest('tr'), mappingCache.find(m => String(m.id) === button.dataset.editId));
  });
  tbody.querySelectorAll('button[data-id]').forEach(button => {
    button.onclick = () => onDeleteMapping(mappingCache.find(m => String(m.id) === button.dataset.id), button);
  });
  renderSensors();
}

async function onDeleteMapping(mapping, button) {
  if (!confirm(`Delete this mapping?\n\n${mapping.sensor_key} → ${mapping.gear_name || mapping.gear_id}`)) return;
  button.disabled = true;
  try {
    await api(`/api/mappings/${mapping.id}`, { method: 'DELETE' });
    setMappingsStatus(`Deleted the mapping for ${mapping.sensor_key}.`);
    await loadMappings();
  } catch (e) {
    setMappingsStatus(`Could not delete the mapping: ${e.message}`, 'status-error');
    button.disabled = false;
  }
}

function editMapping(row, mapping) {
  const availableGear = gearCache.some(g => String(g.id) === String(mapping.gear_id))
    ? gearCache
    : [...gearCache, { id: mapping.gear_id, name: mapping.gear_name || mapping.gear_id }];
  row.innerHTML = `
    <td><div><code>${escapeHtml(mapping.sensor_key)}</code></div>
      <input name="edit_label" aria-label="Sensor label" value="${escapeHtml(mapping.sensor_label || '')}" /></td>
    <td><select name="edit_gear" aria-label="Gear">${availableGear.map(g =>
      `<option value="${escapeHtml(g.id)}"${String(g.id) === String(mapping.gear_id) ? ' selected' : ''}>${escapeHtml(g.name || g.id)}</option>`
    ).join('')}</select></td>
    <td><input name="edit_priority" type="number" step="1" required aria-label="Priority" value="${mapping.priority}" /></td>
    <td><button class="btn primary" type="button" data-save>Save</button>
      <button class="btn" type="button" data-cancel>Cancel</button>
      <span role="status" class="status-error"></span></td>`;
  row.querySelector('[data-cancel]').onclick = () => loadMappings();
  row.querySelector('[data-save]').onclick = async () => {
    const priorityInput = row.querySelector('[name="edit_priority"]');
    if (!priorityInput.reportValidity()) return;
    const button = row.querySelector('[data-save]');
    button.disabled = true;
    const gear = availableGear.find(g => String(g.id) === row.querySelector('[name="edit_gear"]').value);
    try {
      await api(`/api/mappings/${mapping.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sensor_label: row.querySelector('[name="edit_label"]').value,
          gear_id: String(gear.id),
          gear_name: gear.name || '',
          priority: Number(priorityInput.value),
        }),
      });
      await loadMappings();
    } catch (error) {
      row.querySelector('[role="status"]').textContent = error.message;
      button.disabled = false;
    }
  };
  row.querySelector('[name="edit_label"]').focus();
}

function openMappingPanel() {
  resetMappingPanel();
  setMappingsStatus('');
  $('#mappingPanel').classList.remove('hidden');
  $('#addMapping').classList.add('hidden');
  $('#addMapping').setAttribute('aria-expanded', 'true');
  $('#mappingPanel [data-mapping-source]').focus();
}

function closeMappingPanel() {
  resetMappingPanel();
  $('#mappingPanel').classList.add('hidden');
  $('#addMapping').classList.remove('hidden');
  $('#addMapping').setAttribute('aria-expanded', 'false');
  $('#addMapping').focus();
}

function resetMappingPanel() {
  document.querySelectorAll('[data-mapping-source]').forEach(button => button.setAttribute('aria-pressed', 'false'));
  for (const selector of ['#pickRecent', '#pickUpload', '#originalSelected']) $(selector).classList.add('hidden');
  $('#originalActivities').replaceChildren();
  $('#originalActivities').classList.remove('hidden');
  $('#inspectFile').value = '';
  clearInspection();
}

// Also invalidates any request still in flight, so its response is ignored.
function clearInspection() {
  pickerRequest += 1;
  inspection = null;
  selectedSensor = null;
  parkMappingForm();
  $('#inspectResult').replaceChildren();
  return pickerRequest;
}

// The one mapping form moves under the selected sensor, so park it before replacing that markup.
function parkMappingForm() {
  const form = $('#mappingForm');
  form.classList.add('hidden');
  $('#mappingFormHome').append(form);
}

function chooseMappingSource(source) {
  resetMappingPanel();
  $(`[data-mapping-source="${source}"]`).setAttribute('aria-pressed', 'true');
  if (source === 'recent') {
    $('#pickRecent').classList.remove('hidden');
    onFetchOriginalActivities();
  } else if (source === 'upload') {
    $('#pickUpload').classList.remove('hidden');
    $('#inspectFile').focus();
  } else {
    const form = $('#mappingForm');
    form.reset();
    form.classList.remove('hidden', 'picked');
    form.elements.sensor_key.focus();
  }
}

async function onInspect(ev) {
  const input = ev.target;
  const file = input.files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('fit', file);
  await inspectFit('Parsing…', () => api('/api/fit/inspect', { method: 'POST', body: fd }));
}

async function inspectFit(message, request) {
  const token = clearInspection();
  $('#inspectResult').innerHTML = `<p class="muted">${message}</p>`;
  try {
    const result = await request();
    if (token !== pickerRequest) return;
    inspection = result;
    renderSensors();
  } catch (e) {
    if (token !== pickerRequest) return;
    $('#inspectResult').innerHTML = `<p class="status-error">${escapeHtml(e.message)}</p>`;
    $('#inspectFile').value = '';
  }
}

async function onFetchOriginalActivities() {
  const token = pickerRequest;
  const out = $('#originalActivities');
  out.innerHTML = '<p class="muted">Fetching recent rides…</p>';
  try {
    const result = await api('/api/originals/recent');
    if (token === pickerRequest) renderOriginalActivities(result);
  } catch (e) {
    if (token === pickerRequest) out.innerHTML = `<p class="status-error">${escapeHtml(e.message)}</p>`;
  }
}

function renderOriginalActivities({ connected, activities, errors }) {
  const out = $('#originalActivities');
  if (!connected.length) {
    out.innerHTML = `<p class="status-error">An original activity file connection (Garmin, Wahoo, COROS or Hammerhead) is required.
      See the <a href="#configurationPanel" data-open-config>Configure</a> page to set one up.</p>`;
    return;
  }
  const errorText = (errors || []).map(e =>
    `<p class="status-error">${escapeHtml(e.sourceLabel)}: ${escapeHtml(e.message)}</p>`
  ).join('');
  const rows = activities.map((a, index) => `
    <tr>
      <td>${a.startTime ? escapeHtml(new Date(a.startTime).toLocaleString()) : '<span class="muted">unknown</span>'}</td>
      <td>${escapeHtml(a.name || '(unnamed)')}<div class="muted">${escapeHtml([a.sport, a.sourceLabel].filter(Boolean).join(' · '))}</div></td>
      <td class="table-actions"><button class="btn btn-sm" type="button" data-original-index="${index}">Choose</button></td>
    </tr>
  `).join('');
  const table = rows
    ? `<table class="compact-table"><thead><tr><th>When</th><th>Ride</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
    : (errorText ? '' : '<p class="muted">No recent activities found.</p>');
  out.innerHTML = errorText + table;
  out.querySelectorAll('[data-original-index]').forEach(button => {
    button.onclick = () => onInspectOriginalActivity(activities[button.dataset.originalIndex]);
  });
}

async function onInspectOriginalActivity(activity) {
  $('#originalActivities').classList.add('hidden');
  $('#originalSelected').classList.remove('hidden');
  $('#originalSelectedName').textContent = [
    activity.name || '(unnamed)',
    activity.startTime && new Date(activity.startTime).toLocaleDateString(),
    activity.sourceLabel,
  ].filter(Boolean).join(' · ');
  $('#changeOriginalActivity').focus();
  await inspectFit('Downloading and parsing…', () => api(
    `/api/originals/${encodeURIComponent(activity.source)}/${encodeURIComponent(activity.id)}/inspect`,
    { method: 'POST' }
  ));
}

function changeOriginalActivity() {
  clearInspection();
  $('#originalSelected').classList.add('hidden');
  $('#originalActivities').classList.remove('hidden');
  $('#originalActivities button')?.focus();
}

function renderSensors() {
  if (!inspection) return;
  parkMappingForm();
  const out = $('#inspectResult');
  const sensors = inspection.sensors || [];
  const options = sensors.map((sensor, index) => {
    const mapping = mappingCache.find(m => m.sensor_key === sensor.key);
    return `
      <div>
        <button class="sensor-row" type="button" data-sensor-index="${index}" aria-pressed="${sensor.key === selectedSensor}">
          <span class="sensor-name"><code>${escapeHtml(sensor.key)}</code><span class="muted">${escapeHtml(sensor.label || '')}</span></span>
          ${mapping ? `<span class="status-ok">✓ Mapped to ${escapeHtml(mapping.gear_name || mapping.gear_id)}</span>` : ''}
        </button>
      </div>`;
  }).join('');
  out.innerHTML = `
    <p class="muted mapping-step">
      Start: <strong>${inspection.startTime ? escapeHtml(new Date(inspection.startTime).toLocaleString()) : 'unknown'}</strong> ·
      Sport: <strong>${escapeHtml(inspection.sport || 'unknown')}</strong>${sensors.length ? ' · Select a sensor to map.' : ''}
    </p>${options || '<p class="muted">No sensor/device entries found in this file.</p>'}`;
  out.querySelectorAll('[data-sensor-index]').forEach(button => {
    const sensor = sensors[button.dataset.sensorIndex];
    button.onclick = () => selectSensor(sensor, button);
    if (sensor.key === selectedSensor) showMappingFormUnder(button);
  });
}

function showMappingFormUnder(button) {
  const form = $('#mappingForm');
  button.after(form);
  form.classList.add('picked');
  form.classList.remove('hidden');
}

function selectSensor(sensor, button) {
  if (sensor.key === selectedSensor) return;
  selectedSensor = sensor.key;
  document.querySelectorAll('[data-sensor-index]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
  const form = $('#mappingForm');
  form.reset();
  const { sensor_key: key, sensor_label: label, gear_id: gear, priority } = form.elements;
  key.value = sensor.key;
  const existing = mappingCache.find(m => m.sensor_key === sensor.key);
  label.value = (existing ? existing.sensor_label : sensor.label) || '';
  if (existing) {
    priority.value = existing.priority;
    if (gearCache.some(g => String(g.id) === String(existing.gear_id))) gear.value = existing.gear_id;
  }
  showMappingFormUnder(button);
  gear.focus();
}

async function onSaveMapping(ev) {
  ev.preventDefault();
  const form = ev.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const token = pickerRequest;
  const fd = new FormData(form);
  const gear = gearCache.find(g => String(g.id) === fd.get('gear_id'));
  const payload = {
    sensor_key: fd.get('sensor_key').toLowerCase().trim(),
    sensor_label: fd.get('sensor_label'),
    gear_id: fd.get('gear_id'),
    gear_name: gear ? gear.name : '',
    priority: Number(fd.get('priority')),
  };
  if (!payload.sensor_key || !payload.gear_id) return;
  const newBike = payload.gear_name || payload.gear_id;
  button.disabled = true;
  try {
    // Saving an existing key overwrites it, so check current data rather than the rendered table.
    const existing = (await api('/api/mappings')).mappings.find(m => m.sensor_key === payload.sensor_key);
    if (existing && !confirm(
      `${payload.sensor_key} is already mapped. Replace that mapping?\n\n${existing.gear_name || existing.gear_id} → ${newBike}`
    )) return;
    await api('/api/mappings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    setMappingsStatus(`Saved ${payload.sensor_key} → ${newBike}.`, 'status-ok');
    const formUnchanged = token === pickerRequest && (!inspection || selectedSensor === payload.sensor_key);
    if (formUnchanged) {
      form.reset();
      selectedSensor = null;
    }
    await loadMappings();
    if (!formUnchanged || token !== pickerRequest) return;
    if (inspection) {
      [...document.querySelectorAll('[data-sensor-index]')]
        .find(row => inspection.sensors[row.dataset.sensorIndex].key === payload.sensor_key)?.focus();
    } else {
      form.elements.sensor_key.focus();
    }
  } catch (e) {
    setMappingsStatus(`Could not save the mapping: ${e.message}`, 'status-error');
  } finally {
    button.disabled = false;
  }
}

init().catch(e => {
  document.body.innerHTML = `<pre style="color:#f87171;padding:24px">${escapeHtml(e.message)}</pre>`;
});
