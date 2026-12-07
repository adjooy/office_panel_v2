(() => {
  'use strict';

  const HUB = 'Moulvibazar-Barlekha';
  const TAB = 'Attendance';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const SETTINGS = 'daAttendanceSettings';
  const STATUS = ['Present', 'Absent', 'Off Day', 'Off Day Duty', 'Holiday', 'Holiday Duty', 'Leave', 'Unpaid Days'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAY_MS = 86400000;
  const SHEETS_EPOCH = Date.UTC(1899, 11, 30);
  const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
  const dhakaDate = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Dhaka'
  });
  const el = id => document.getElementById(id);
  const clean = value => String(value ?? '').trim();

  function savedSettings(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; }
    catch { return {}; }
  }

  let settings = savedSettings(SETTINGS);
  settings.clientId ||= savedSettings('osdPanelSettings:v1').clientId
    || savedSettings('ipCallVerificationSettings').clientId || '';
  let sheet;
  let busy = false;
  const choices = new Map();

  function currentDay() {
    const parts = Object.fromEntries(dhakaDate.formatToParts().map(({ type, value }) => [type, value]));
    return (Date.UTC(+parts.year, +parts.month - 1, +parts.day) - SHEETS_EPOCH) / DAY_MS;
  }

  function dateAt(serial) {
    return new Date(SHEETS_EPOCH + serial * DAY_MS);
  }

  function columnName(column) {
    let name = '';
    for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + (n - 1) % 26) + name;
    }
    return name;
  }

  function spreadsheetId(link) {
    return /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:[/?#]|$)/.exec(link)?.[1];
  }

  function feedback(message, error = false) {
    el('feedback').textContent = message;
    el('feedback').dataset.error = String(error);
  }

  function renderControls() {
    const ready = auth.valid() && Boolean(settings.sheetId);
    const serial = Number(el('date').value);
    const entries = el('entries');
    const edits = [...choices.values()].some(change => change.status && change.status !== change.original);
    el('connect').disabled = busy || auth.pending || !settings.sheetId;
    el('connect').textContent = auth.valid() ? 'Reconnect Google' : 'Connect Google Sheets';
    el('refresh').disabled = busy || !ready;
    el('date').disabled = busy || !sheet;
    el('rider').disabled = busy || !sheet?.riders.length;
    el('save').disabled = busy || !ready || !edits || serial > currentDay();
    el('save').textContent = serial && serial !== currentDay() ? 'Save Attendance' : 'Mark Today’s Attendance';
    for (const input of entries.querySelectorAll('select')) input.disabled = busy || !ready;
    for (const input of el('settings-form').querySelectorAll('input,button')) input.disabled = busy;
  }

  const auth = window.ADGoogleSheetsAuth.create({
    clientId: () => settings.clientId,
    scope: SCOPE,
    onChange: ({ error }) => {
      renderControls();
      if (error && !busy) feedback(error, true);
    }
  });

  async function request(path, body) {
    const token = auth.token();
    if (!token) throw Error('Google session expired. Reconnect Google.');
    const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${settings.sheetId}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });
    if (response.status === 401) {
      auth.invalidate();
      throw Error('Google access expired. Reconnect Google.');
    }
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 403) throw Error('Check that your Google account can access and edit this Assign Sheet.');
      if (response.status === 404) throw Error('Assign Sheet could not be found. Check the link and Google account.');
      throw Error(result.error?.message || 'Google Sheets request failed.');
    }
    return result;
  }

  async function readAttendance() {
    const { values = [] } = await request(`/values/${TAB}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
    const header = values[2] || [];
    if (!clean(header[1]).startsWith('ID') || !clean(header[2]).startsWith('Name')
      || !clean(header[5]).startsWith('Hub Name') || clean(header[6]) !== 'Active Status'
      || !['weekned', 'weekend', 'weekly off'].includes(clean(header[12]).toLowerCase())) {
      throw Error('The Attendance tab layout does not match the Assign Sheet template.');
    }

    const dates = new Map();
    const today = currentDay();
    header.forEach((value, column) => {
      if (column < 13 || !Number.isInteger(value) || value < 40000 || value > today) return;
      if (dates.has(value)) throw Error('There is more than one attendance column for the same date.');
      dates.set(value, { column, label: dateFormat.format(dateAt(value)) });
    });

    const riders = values.slice(3).map((row, index) => ({
      id: clean(row[1]), name: clean(row[2]), hub: clean(row[5]),
      active: clean(row[6]).toLowerCase() === 'active', off: clean(row[12]),
      row, number: index + 4
    })).filter(rider => /^DA-\d+$/i.test(rider.id) && rider.name && rider.hub === HUB);
    if (new Set(riders.map(rider => rider.id.toUpperCase())).size !== riders.length) {
      throw Error('The Attendance tab has duplicate rider IDs.');
    }
    return { dates, riders };
  }

  function renderRoster() {
    choices.clear();
    const serial = Number(el('date').value);
    const date = sheet?.dates.get(serial);
    const entries = el('entries');
    entries.replaceChildren();
    const active = sheet?.riders.filter(rider => rider.active) || [];
    el('roster').hidden = !date || !active.length;
    if (!el('roster').hidden) {
      const weekday = WEEKDAYS[dateAt(serial).getUTCDay()];
      for (const rider of active) {
        const original = clean(rider.row[date.column]);
        const suggested = !WEEKDAYS.includes(rider.off) ? '' : rider.off === weekday ? 'Off Day' : 'Present';
        const change = { id: rider.id, original, status: original || suggested };
        choices.set(rider.id, change);
        const tr = entries.insertRow();
        const title = document.createElement('th');
        title.scope = 'row';
        title.textContent = rider.name;
        const id = document.createElement('small');
        id.textContent = rider.id;
        title.append(id);
        tr.append(title);
        tr.insertCell().textContent = rider.off || '—';
        const select = document.createElement('select');
        select.setAttribute('aria-label', `${rider.name} attendance`);
        select.add(new Option('Select status', ''));
        for (const status of STATUS) select.add(new Option(status, status));
        if (original && !STATUS.includes(original)) select.add(new Option(original, original));
        select.value = change.status;
        select.addEventListener('change', () => {
          change.status = select.value;
          renderControls();
        });
        tr.insertCell().append(select);
      }
    }
    renderControls();
  }

  function renderHistory() {
    const rider = sheet?.riders.find(person => person.id === el('rider').value);
    const history = el('history');
    history.replaceChildren();
    if (rider) {
      for (const [, date] of [...sheet.dates].sort(([a], [b]) => b - a)) {
        const status = clean(rider.row[date.column]);
        if (!status) continue;
        const row = history.insertRow();
        row.insertCell().textContent = date.label;
        row.insertCell().textContent = status;
      }
    }
    el('history-table').hidden = !history.rows.length;
    el('history-empty').hidden = Boolean(history.rows.length);
    el('history-empty').textContent = sheet ? 'No saved attendance for this rider.' : 'Connect the Assign Sheet to see saved attendance.';
  }

  function showSheet(next) {
    const selected = Number(el('date').value) || currentDay();
    const riderId = el('rider').value;
    sheet = next;
    el('date').replaceChildren(new Option('Select date', ''));
    for (const [serial, date] of [...(sheet?.dates || [])].sort(([a], [b]) => b - a)) {
      el('date').add(new Option(date.label + (serial === currentDay() ? ' · Today' : ''), String(serial)));
    }
    el('date').value = sheet?.dates.has(selected) ? String(selected) : '';
    el('rider').replaceChildren();
    for (const rider of sheet?.riders || []) {
      el('rider').add(new Option(`${rider.name} · ${rider.id}`, rider.id));
    }
    if (sheet?.riders.some(rider => rider.id === riderId)) el('rider').value = riderId;
    renderRoster();
    renderHistory();
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    renderControls();
    try { await action(); }
    catch (error) { feedback(error.message || 'Attendance request failed.', true); }
    finally { busy = false; renderControls(); }
  }

  async function loadSheet() {
    feedback('Loading attendance…');
    const next = await readAttendance();
    showSheet(next);
    feedback(next.dates.has(currentDay()) ? '' : 'Today’s date is missing from this Attendance tab. Check the Assign Sheet link.');
  }

  async function saveAttendance() {
    const serial = Number(el('date').value);
    const edits = [...choices.values()].filter(change => change.status && change.status !== change.original);
    if (!sheet?.dates.has(serial) || serial > currentDay() || !edits.length) return;
    feedback('Saving attendance…');
    const fresh = await readAttendance();
    const date = fresh.dates.get(serial);
    if (!date) throw Error('This attendance date is no longer on the sheet. Refresh and try again.');
    const data = [];
    for (const edit of edits) {
      const rider = fresh.riders.find(person => person.id === edit.id && person.active);
      if (!rider) throw Error('The active rider list changed. Refresh and try again.');
      const current = clean(rider.row[date.column]);
      if (current === edit.status) continue;
      if (current !== edit.original) throw Error(`${rider.name} was updated in the sheet. Refresh to review the latest status.`);
      data.push({ range: `${TAB}!${columnName(date.column)}${rider.number}`, values: [[edit.status]] });
    }
    if (data.length) await request('/values:batchUpdate', { valueInputOption: 'RAW', data });
    const verified = await readAttendance();
    const savedDate = verified.dates.get(serial);
    if (!savedDate || edits.some(edit => !verified.riders.some(rider =>
      rider.id === edit.id && clean(rider.row[savedDate.column]) === edit.status))) {
      throw Error('Could not verify all saved statuses. Refresh before retrying.');
    }
    showSheet(verified);
    feedback(data.length ? `Saved and verified ${data.length} attendance entries.` : 'Attendance was already up to date.');
  }

  el('settings-form').addEventListener('submit', event => {
    event.preventDefault();
    const link = el('sheet-link').value.trim();
    const clientId = el('client-id').value.trim();
    const sheetId = spreadsheetId(link);
    if (!sheetId || !/^\d[\w-]*\.apps\.googleusercontent\.com$/.test(clientId)) {
      feedback('Enter a Google Sheet URL and a valid Web OAuth Client ID.', true);
      return;
    }
    settings = { sheetId, link, clientId };
    try { localStorage.setItem(SETTINGS, JSON.stringify(settings)); } catch {}
    showSheet(null);
    el('settings').open = false;
    if (auth.valid()) void run(loadSheet);
    else feedback('Settings saved. Connect Google Sheets to continue.');
  });

  el('connect').addEventListener('click', () => void run(async () => {
    feedback('Connecting to Google…');
    if (!await auth.connect({ force: true })) throw Error(auth.error || 'Google authorization did not finish.');
    await loadSheet();
  }));
  el('refresh').addEventListener('click', () => void run(loadSheet));
  el('save').addEventListener('click', () => void run(saveAttendance));
  el('date').addEventListener('change', renderRoster);
  el('rider').addEventListener('change', renderHistory);

  el('settings').open = !settings.sheetId || !settings.clientId;
  el('sheet-link').value = settings.link || '';
  el('client-id').value = settings.clientId;
  renderControls();
  if (settings.sheetId && auth.valid()) void run(loadSheet);
})();
