(() => {
  'use strict';

  const HUB = 'Moulvibazar-Barlekha';
  const TAB = 'Attendance';
  const PAYROLL_SHEET_ID = '1M1FqMZdVZ8op-ai0ncn09iM0crWUWp7k3Hxs0sPhE9o';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const SETTINGS = 'daAttendanceSettings';
  const STATUS = ['Present', 'Absent', 'Off Day', 'Off Day Duty', 'Holiday', 'Holiday Duty', 'Leave', 'Unpaid Days'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAY_MS = 86400000;
  const SHEETS_EPOCH = Date.UTC(1899, 11, 30);
  const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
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
    const edits = pendingEdits().length;
    const today = currentDay();
    el('connect').disabled = busy || auth.pending || !settings.sheetId;
    el('connect').textContent = auth.valid() ? 'Reconnect Google' : 'Connect Google Sheets';
    el('refresh').disabled = busy || !ready;
    el('date').disabled = busy || !sheet?.dates.size;
    el('today').disabled = busy || serial === today || !sheet?.dates.has(today);
    el('rider').disabled = busy || !sheet?.riders.length;
    el('history-filter').disabled = busy || !sheet?.riders.length;
    el('save').disabled = busy || !ready || !edits || !sheet?.dates.has(serial);
    el('save').textContent = serial > today ? 'Save advance attendance' : 'Save attendance';
    el('pending-count').textContent = edits ? `${edits} ${edits === 1 ? 'entry' : 'entries'} to save` : '';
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

  async function request(path, body, sheetId = settings.sheetId) {
    const label = sheetId === PAYROLL_SHEET_ID ? 'OSD Attendance sheet' : 'Assign Sheet';
    const token = auth.token();
    if (!token) throw Error('Google session expired. Reconnect Google.');
    const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}${path}`, {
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
      if (response.status === 403) throw Error(`Check that your Google account can access and edit the ${label}.`);
      if (response.status === 404) throw Error(`The ${label} could not be found. Check the link and Google account.`);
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
    header.forEach((value, column) => {
      if (column < 13 || !Number.isInteger(value) || value < 40000) return;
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

  async function readPayrollRanges(ranges, valueRenderOption) {
    const query = new URLSearchParams({ valueRenderOption, dateTimeRenderOption: 'SERIAL_NUMBER' });
    for (const range of ranges) query.append('ranges', range);
    const result = await request('/values:batchGet?' + query, undefined, PAYROLL_SHEET_ID);
    return result.valueRanges.map(range => range.values || []);
  }

  async function payrollEdits(serial, edits) {
    const result = await request('?fields=sheets(properties(title))', undefined, PAYROLL_SHEET_ID);
    const tabs = result.sheets.map(sheet => sheet.properties.title)
      .filter(title => title.startsWith('Attendance - ') && title.endsWith(' - ' + HUB))
      .map(title => "'" + title.replaceAll("'", "''") + "'");
    if (!tabs.length) throw Error('No Barlekha attendance tabs found in the OSD Attendance sheet.');
    const headers = await readPayrollRanges(tabs.map(tab => tab + "!1:1"), "UNFORMATTED_VALUE");
    const targets = tabs.flatMap((tab, index) => {
      const header = headers[index][0] || [];
      if (clean(header[1]) !== 'ID' || clean(header[2]) !== 'Name' || clean(header[5]) !== 'Location') {
        throw Error('The OSD Attendance tab layout has changed.');
      }
      return header.flatMap((value, column) => column >= 15 && value === serial ? [{ tab, column: columnName(column) }] : []);
    });
    if (targets.length !== 1) {
      throw Error(targets.length ? 'The OSD Attendance sheet has duplicate date columns.'
        : 'The selected date is missing from the OSD Attendance sheet.');
    }
    const { tab, column } = targets[0];
    const [[riders, codes], [statuses]] = await Promise.all([
      readPayrollRanges([tab + "!B2:F", "'Salary Rules'!H2:H30"], "UNFORMATTED_VALUE"),
      readPayrollRanges([tab + "!" + column + "2:" + column], "FORMULA")
    ]);
    const allowed = new Set(codes.map(row => clean(row[0])));
    return edits.map(edit => {
      const matches = riders.flatMap((row, index) => clean(row[0]).toUpperCase() === edit.id.toUpperCase()
        && clean(row[4]) === HUB ? [index] : []);
      if (matches.length !== 1) throw Error(edit.id + " needs a unique Barlekha row in the OSD Attendance sheet.");
      if (!allowed.has(edit.status)) throw Error(edit.status + " is not an allowed OSD Attendance status.");
      const index = matches[0];
      const current = clean(statuses[index]?.[0]);
      if (current.startsWith("=")) throw Error(edit.id + " has a formula in OSD Attendance. Review that cell before saving.");
      if (current && current !== edit.original && current !== edit.status) {
        throw Error(edit.id + " already has " + current + " in OSD Attendance. Review that entry before saving.");
      }
      return { range: tab + "!" + column + (index + 2), current, status: edit.status };
    });
  }

  function pendingEdits() {
    return [...choices.values()].filter(change => change.status && change.status !== change.original);
  }

  function statusTone(status) {
    if (['Present', 'Off Day Duty', 'Holiday Duty'].includes(status)) return 'present';
    if (['Off Day', 'Holiday'].includes(status)) return 'off';
    if (status === 'Leave') return 'leave';
    if (['Absent', 'Unpaid Days'].includes(status)) return 'absent';
    return '';
  }

  function renderRoster() {
    choices.clear();
    const serial = Number(el('date').value);
    const date = sheet?.dates.get(serial);
    const future = serial > currentDay();
    const entries = el('entries');
    const active = sheet?.riders.filter(rider => rider.active) || [];
    entries.replaceChildren();
    entries.hidden = !date || !active.length;
    el('roster-count').textContent = date && active.length
      ? `${active.length} active ${active.length === 1 ? 'rider' : 'riders'}` : '';
    if (!sheet || !date || !active.length) {
      el('date-hint').textContent = !sheet ? 'Connect the Assign Sheet to load attendance dates.'
        : !date ? 'Choose an attendance date from the Assign Sheet.' : 'No active riders on this sheet.';
      renderControls();
      return;
    }

    el('date-hint').textContent = future
      ? 'Advance entry. Choose a status for each rider you want to mark.'
      : 'Blank entries use each rider’s weekly off schedule. You can change a status before saving.';
    const weekday = WEEKDAYS[dateAt(serial).getUTCDay()];
    for (const rider of active) {
      const original = clean(rider.row[date.column]);
      const suggested = future || !WEEKDAYS.includes(rider.off) ? '' : rider.off === weekday ? 'Off Day' : 'Present';
      const change = { id: rider.id, original, status: original || suggested };
      choices.set(rider.id, change);

      const item = document.createElement('li');
      item.className = 'rider-row';
      const info = document.createElement('div');
      const name = document.createElement('span');
      name.className = 'rider-name';
      name.textContent = rider.name;
      const meta = document.createElement('span');
      meta.className = 'rider-meta';
      meta.textContent = rider.off ? `${rider.id} · Off ${rider.off}` : rider.id;
      info.append(name, meta);

      const select = document.createElement('select');
      select.setAttribute('aria-label', `${rider.name} attendance`);
      select.add(new Option('Select status', ''));
      for (const status of STATUS) select.add(new Option(status, status));
      if (original && !STATUS.includes(original)) select.add(new Option(original, original));
      select.value = change.status;
      select.dataset.tone = statusTone(change.status);
      select.addEventListener('change', () => {
        change.status = select.value;
        select.dataset.tone = statusTone(change.status);
        renderControls();
      });
      item.append(info, select);
      entries.append(item);
    }
    renderControls();
  }

  function renderStatusTotals(id, statuses) {
    const counts = new Map();
    for (const status of statuses) counts.set(status, (counts.get(status) || 0) + 1);
    for (const card of el(id).querySelectorAll('[data-status]')) {
      const status = card.dataset.status;
      card.querySelector('dd').textContent = String(counts.get(status) || 0);
      counts.delete(status);
    }
    return counts;
  }

  function renderTodayOverview() {
    const today = currentDay();
    const column = sheet?.dates.get(today)?.column;
    const active = sheet?.riders.filter(rider => rider.active) || [];
    const overview = el('today-overview');
    overview.hidden = !sheet;
    if (!sheet) return;

    const date = dateAt(today);
    el('overview-date').dateTime = date.toISOString().slice(0, 10);
    el('overview-date').textContent = dateFormat.format(date);
    el('today-totals').hidden = column === undefined;
    if (column === undefined) {
      el('overview-summary').textContent = 'Today’s date is missing from the Assign Sheet.';
      return;
    }

    const statuses = active.map(rider => clean(rider.row[column])).filter(Boolean);
    const other = renderStatusTotals('today-totals', statuses);
    const breakdown = [...other].map(([status, count]) => `${count} ${status}`);
    el('overview-summary').textContent = [`${statuses.length} of ${active.length} active riders marked`, ...breakdown].join(' · ');
  }

  function renderHistory() {
    const rider = sheet?.riders.find(person => person.id === el('rider').value);
    const history = el('history');
    const today = currentDay();
    const records = rider ? [...sheet.dates].map(([serial, date]) => ({
      serial, status: clean(rider.row[date.column])
    })).filter(record => record.status).sort((a, b) => b.serial - a.serial) : [];
    const upcoming = records.filter(record => record.serial > today);
    const showingUpcoming = el('history-filter').value === 'upcoming';
    const visible = showingUpcoming ? upcoming : records;
    el('history-stats').hidden = !rider;
    renderStatusTotals('history-stats', records.filter(record => record.serial <= today).map(record => record.status));
    el('history-empty').hidden = visible.length > 0;
    el('history-empty').textContent = !sheet ? 'Connect the Assign Sheet to see saved attendance.'
      : showingUpcoming ? 'No advance attendance saved for this rider.' : 'No saved attendance for this rider.';
    history.replaceChildren();
    let month = '';
    let list;
    for (const { serial, status } of visible) {
      const date = dateAt(serial);
      const group = monthFormat.format(date);
      if (month !== group) {
        month = group;
        const heading = document.createElement('h3');
        heading.className = 'history-month';
        heading.textContent = month;
        list = document.createElement('ul');
        list.className = 'history-list';
        history.append(heading, list);
      }
      const item = document.createElement('li');
      item.className = 'history-entry';
      const when = document.createElement('div');
      const time = document.createElement('time');
      time.dateTime = date.toISOString().slice(0, 10);
      time.textContent = dateFormat.format(date);
      const day = document.createElement('small');
      const weekday = WEEKDAYS[date.getUTCDay()];
      day.textContent = serial > today ? `${weekday} · Upcoming` : weekday;
      when.append(time, day);
      const badge = document.createElement('span');
      badge.className = 'attendance-status';
      badge.dataset.tone = statusTone(status);
      badge.textContent = status;
      item.append(when, badge);
      list.append(item);
    }
  }

  function showSheet(next) {
    const today = currentDay();
    const selected = Number(el('date').value) || today;
    const riderId = el('rider').value;
    sheet = next;
    const dateSelect = el('date');
    dateSelect.replaceChildren(new Option('Select date', ''));
    const dates = [...(sheet?.dates || [])].sort(([a], [b]) => a - b);
    if (sheet?.dates.has(today)) dateSelect.add(new Option(`${sheet.dates.get(today).label} · Today`, String(today)));
    for (const [label, options] of [
      ['Upcoming dates', dates.filter(([serial]) => serial > today)],
      ['Past dates', dates.filter(([serial]) => serial < today).reverse()]
    ]) {
      if (!options.length) continue;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const [serial, date] of options) group.append(new Option(date.label, String(serial)));
      dateSelect.add(group);
    }
    dateSelect.value = sheet?.dates.has(selected) ? String(selected) : sheet?.dates.has(today) ? String(today) : '';
    const riderSelect = el('rider');
    riderSelect.replaceChildren();
    for (const rider of sheet?.riders || []) riderSelect.add(new Option(`${rider.name} · ${rider.id}`, rider.id));
    if (!riderSelect.options.length) riderSelect.add(new Option('Select rider', ''));
    if (sheet?.riders.some(rider => rider.id === riderId)) riderSelect.value = riderId;
    renderTodayOverview();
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
    feedback(next.dates.size ? '' : 'This Attendance tab has no date columns. Check the Assign Sheet link.');
  }

  async function saveAttendance() {
    const serial = Number(el('date').value);
    const edits = pendingEdits();
    if (!sheet?.dates.has(serial) || !edits.length) return;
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
    const payroll = await payrollEdits(serial, edits);
    const payrollData = payroll.filter(entry => entry.current !== entry.status)
      .map(({ range, status }) => ({ range, values: [[status]] }));
    if (payrollData.length) {
      await request('/values:batchUpdate', { valueInputOption: 'RAW', data: payrollData }, PAYROLL_SHEET_ID);
      const results = await readPayrollRanges(payroll.map(entry => entry.range), 'UNFORMATTED_VALUE');
      if (payroll.some((entry, index) => clean(results[index]?.[0]?.[0]) !== entry.status)) {
        throw Error("OSD Attendance verification failed. Check that sheet and retry this save.");
      }
    }
    let verified;
    try {
      if (data.length) await request('/values:batchUpdate', { valueInputOption: 'RAW', data });
      verified = await readAttendance();
    } catch (error) {
      throw Error("OSD Attendance verified. Assign Sheet could not be confirmed. Retry this save. " + error.message);
    }
    const savedDate = verified.dates.get(serial);
    if (!savedDate || edits.some(edit => !verified.riders.some(rider =>
      rider.id === edit.id && clean(rider.row[savedDate.column]) === edit.status))) {
      throw Error('OSD Attendance verified. Assign Sheet statuses could not be confirmed. Retry this save.');
    }
    showSheet(verified);
    feedback(`Verified ${edits.length} attendance entries in both sheets.`);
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
  el('today').addEventListener('click', () => {
    el('date').value = String(currentDay());
    renderRoster();
  });
  el('rider').addEventListener('change', renderHistory);
  el('history-filter').addEventListener('change', renderHistory);

  el('settings').open = !settings.sheetId || !settings.clientId;
  el('sheet-link').value = settings.link || '';
  el('client-id').value = settings.clientId;
  renderControls();
  if (settings.sheetId && auth.valid()) void run(loadSheet);
})();
