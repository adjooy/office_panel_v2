const hub = 'Moulvibazar-Barlekha';
const gid = 1487183218;
const inCharge = 'Joy Kanto Dey';
const validity = 'Valid';
const scope = 'https://www.googleapis.com/auth/spreadsheets';
const configKey = 'ipCallVerificationSettings';
const sheetFields = encodeURIComponent('sheets(properties(sheetId,title,gridProperties(rowCount)))');
const headers = ['Hub Name', 'Date', 'Consignment ID', 'Order Status', 'Customer Namber', 'In-Charge Name',
  'Remarks', 'IP Call Link', 'Validity'];
const reasons = [
  'Customer did not answer the call.',
  'Customer’s phone is switched off.',
  'Customer will accept the parcel tomorrow.',
  'Customer is away from the delivery location.',
  'Customer says they did not place the order.',
  'Customer refused the parcel.',
  'Call to the customer did not go through.'
];
const statuses = {
  assigned_for_delivery: 'Assigned for Delivery',
  delivered: 'Delivered',
  return: 'Return',
  delivery_on_hold: 'Delivery On Hold',
  paid_return: 'Paid Return',
  patial_delivery: 'Partial Delivery',
  exchange: 'Exchange',
  lost: 'Lost'
};
const statusAliases = {
  assigned: 'assigned_for_delivery', hold: 'delivery_on_hold',
  returned: 'return', rto: 'return', paidreturn: 'paid_return',
  partial: 'patial_delivery', partial_delivery: 'patial_delivery'
};
const columnAliases = {
  cid: ['consignmentid', 'cid', 'consignmentnumber', 'consignmentno'],
  mobile: ['customerphonenumber', 'customercontactnumber', 'customermobilenumber', 'customermobileno',
    'customerphone', 'customermobile', 'customernumber', 'customernamber', 'customercontact',
    'consigneephone', 'consigneemobile', 'recipientphone', 'recipientmobile'],
  status: ['orderstatus', 'deliveryorderstatus', 'consignmentstatus', 'parcelstatus', 'status']
};

const el = id => document.getElementById(id);
const columns = { cid: el('cid-column'), mobile: el('mobile-column'), status: el('status-column') };
const cidInput = el('cid');
const mobileInput = el('mobile');
const cidChoice = el('cid-choice');
const statusInput = el('order-status');
const reasonInput = el('reason');
const customReason = el('custom-reason');
const connectButton = el('connect');
const submitButton = el('submit');
const savedRowLink = el('saved-row');

let settings = {};
try {
  settings = JSON.parse(localStorage.getItem(configKey) || '{}') || {};
} catch {
  // The panel also works with settings held in the current page session.
}
let csvRows = [];
let csvName = '';
let csvDatabase;
let csvSaveVersion = 0;
let parcelIndex = new Map();
let mobileIndex = new Map();
let conflicts = new Set();
let verifiedSheet = false;
const googleSession = window.ADGoogleSheetsAuth.create({
  clientId: () => settings.clientId,
  scope,
  onChange: state => {
    renderButtons();
    if (!state.connected && state.error) feedback('save-feedback', state.error, 'error');
  }
});
let matchingParcel = null;
let searchBy = 'mobile';
let saving = false;
let importSequence = 0;

for (const [key, label] of Object.entries(statuses)) statusInput.add(new Option(label, key));
for (const reason of reasons) reasonInput.add(new Option(reason, reason));
reasonInput.add(new Option('Custom', 'custom'));

function feedback(id, message = '', tone = '') {
  const node = el(id);
  node.textContent = message;
  node.dataset.tone = tone;
}

function keyOf(text) {
  return String(text ?? '').trim().replace(/^\uFEFF/, '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

function normalizeCid(value) {
  return String(value ?? '').trim().toUpperCase();
}

function normalizePhone(value) {
  const phone = String(value ?? '').trim().replace(/[০-৯]/g, digit => '০১২৩৪৫৬৭৮৯'.indexOf(digit))
    .replace(/[\s().-]/g, '');
  if (/^1\d{9}$/.test(phone)) return '0' + phone;
  if (/^(?:\+?88)01\d{9}$/.test(phone)) return phone.slice(-11);
  return /^\+?\d{7,15}$/.test(phone) ? phone : '';
}

function normalizeStatus(value) {
  const status = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return Object.hasOwn(statuses, status) ? status : (statusAliases[status] ?? '');
}

function parseCsv(raw) {
  const source = raw.replace(/^\uFEFF/, '').replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/,'');
  const firstLine = source.split(/\r\n|\r|\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
  const delimiter = [',', ';', '\t'].reduce((best, value) =>
    firstLine.split(value).length > firstLine.split(best).length ? value : best);
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;

  function endField() {
    row.push(value);
    value = '';
    closedQuote = false;
  }

  function endRow() {
    endField();
    if (row.some(cell => cell.trim())) rows.push(row);
    row = [];
  }

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (source[i + 1] === '"') {
        value += '"';
        i++;
      } else {
        quoted = false;
        closedQuote = true;
      }
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      endRow();
      if (ch === '\r' && source[i + 1] === '\n') i++;
    } else if (closedQuote && ch !== ' ') {
      throw new Error('The CSV contains an invalid quoted field.');
    } else if (ch === '"' && !value) {
      quoted = true;
    } else if (!closedQuote) {
      value += ch;
    }
  }
  if (quoted) throw new Error('The CSV contains an unclosed quoted field.');
  endRow();
  if (rows.length < 2 || rows[0].length < 2) throw new Error('The CSV must contain a header and parcel data.');
  if (rows.slice(1).some(fields => fields.length !== rows[0].length)) {
    throw new Error('Some CSV rows have a different number of columns from the header.');
  }
  return rows;
}

function pickColumns(headerRow, mapping = {}) {
  let needsMapping = false;
  for (const [field, select] of Object.entries(columns)) {
    const options = headerRow.map((name, index) => new Option(name.trim() || `Column ${index + 1}`, index));
    const matches = headerRow.map((name, index) => columnAliases[field].includes(keyOf(name)) ? index : -1)
      .filter(index => index !== -1);
    select.replaceChildren(new Option('Select Column', ''), ...options);
    const savedColumn = mapping[field];
    select.value = /^\d+$/.test(savedColumn ?? '') && Number(savedColumn) < headerRow.length
      ? savedColumn : matches.length === 1 ? String(matches[0]) : '';
    if (!select.value) needsMapping = true;
  }
  el('column-picker').hidden = !needsMapping;
}

function indexParcels() {
  parcelIndex = new Map();
  mobileIndex = new Map();
  conflicts = new Set();
  if (!columns.cid.value || !columns.mobile.value || columns.cid.value === columns.mobile.value) {
    feedback('csv-feedback', 'Select separate Consignment ID and Customer Mobile columns.');
    return;
  }
  const statusColumn = columns.status.value;
  for (const row of csvRows.slice(1)) {
    const cid = normalizeCid(row[columns.cid.value]);
    const mobile = normalizePhone(row[columns.mobile.value]);
    if (!cid || !mobile || conflicts.has(cid)) continue;
    const status = statusColumn ? normalizeStatus(row[statusColumn]) : '';
    const previous = parcelIndex.get(cid);
    if (previous && (previous.mobile !== mobile || (previous.status && status && previous.status !== status))) {
      conflicts.add(cid);
      parcelIndex.delete(cid);
      continue;
    }
    parcelIndex.set(cid, { cid, mobile, status: status || previous?.status || '' });
  }
  for (const parcel of parcelIndex.values()) {
    if (!mobileIndex.has(parcel.mobile)) mobileIndex.set(parcel.mobile, []);
    mobileIndex.get(parcel.mobile).push(parcel);
  }
  const conflictText = conflicts.size ? ` · ${conflicts.size} conflicting CID records` : '';
  feedback('csv-feedback', `${parcelIndex.size.toLocaleString('en-US')} consignment IDs found${conflictText}`,
    parcelIndex.size ? 'success' : 'error');
}

function openCsvDatabase() {
  if (!csvDatabase) {
    csvDatabase = new Promise((resolve, reject) => {
      const request = indexedDB.open('ip-call-verification', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('csv');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return csvDatabase;
}

async function saveCsv() {
  if (!parcelIndex.size) return;
  const version = ++csvSaveVersion;
  const mapping = Object.fromEntries(Object.entries(columns).map(([key, select]) => [key, select.value]));
  const record = { name: csvName, rows: csvRows, mapping };
  try {
    const database = await openCsvDatabase();
    if (version !== csvSaveVersion) return;
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('csv', 'readwrite');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore('csv').put(record, 'current');
    });
    if (version === csvSaveVersion) feedback('csv-cache-feedback', `${record.name} is saved in this browser.`);
  } catch {
    if (version === csvSaveVersion) {
      feedback('csv-cache-feedback', 'This browser could not save the CSV. You can still use it on this page.', 'error');
    }
  }
}

async function restoreCsv() {
  const version=importSequence;
  // Shared dashboard CSV takes priority over older panel-only IndexedDB data.
  try {
    if(window.ADSharedParcelCSV){
      const shared=await window.ADSharedParcelCSV.get();
      if(version!==importSequence||csvRows.length)return;
      if(shared?.raw){
        const rows=parseCsv(shared.raw);
        csvRows=rows;csvName=shared.name;
        pickColumns(csvRows[0]);
        indexParcels();
        if(parcelIndex.size){
          lookup();
          feedback('csv-cache-feedback','Loaded Dashboard CSV · '+csvName,'success');
        }else{
          csvRows=[];csvName='';
          feedback('csv-cache-feedback',
            'Dashboard CSV does not include usable CID and customer mobile columns. Upload a compatible CSV here.','error');
        }
        return;
      }
    }
  }catch(error){
    feedback('csv-cache-feedback','Cannot load Dashboard CSV: '+error.message,'error');
    return;
  }
  try {
    const database = await openCsvDatabase();
    const saved = await new Promise((resolve, reject) => {
      const request = database.transaction('csv').objectStore('csv').get('current');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!saved?.rows?.length || csvRows.length) return;
    csvRows = saved.rows;
    csvName = saved.name;
    pickColumns(csvRows[0], saved.mapping);
    indexParcels();
    lookup();
    feedback('csv-cache-feedback', `Loaded saved CSV · ${csvName}`);
  } catch {
    // CSV import remains available if browser storage is unavailable.
  }
}

async function readFile(file) {
  const importId = ++importSequence;
  if (!file) return;
  feedback('csv-feedback', 'Reading CSV…');
  try {
    const raw = await file.text();
    if (importId !== importSequence) return;
    csvRows = parseCsv(raw);
    csvName = file.name;
    pickColumns(csvRows[0]);
    indexParcels();
    lookup();
    if (parcelIndex.size) {
      void saveCsv();
      if(window.ADSharedParcelCSV){
        void window.ADSharedParcelCSV.put(file).catch(error=>
          feedback('csv-cache-feedback','Saved in IP Call but not shared: '+error.message,'error'));
      }
    } else feedback('csv-cache-feedback');
    if (parcelIndex.size && !mobileInput.value && !cidInput.value) mobileInput.focus();
  } catch (error) {
    if (importId !== importSequence) return;
    feedback('csv-feedback', error.message, 'error');
  }
}

function showMatch(parcel, message = '', tone = 'error') {
  if (matchingParcel !== parcel) statusInput.value = parcel?.status || '';
  matchingParcel = parcel;
  feedback('cid-feedback', message, tone);
  renderButtons();
}

function lookupByCid() {
  el('cid-choices').hidden = true;
  const cid = normalizeCid(cidInput.value);
  const parcel = parcelIndex.get(cid) ?? null;
  mobileInput.value = parcel?.mobile || '';
  const message = conflicts.has(cid) ? 'This CID has conflicting mobile numbers or statuses. Check the CSV.'
    : cid && csvRows.length && !parcel ? 'The CID or its customer mobile number was not found in the CSV.' : '';
  showMatch(parcel, message);
}

function lookupByMobile(selectedCid = '') {
  const mobile = normalizePhone(mobileInput.value);
  const parcels = mobileIndex.get(mobile) ?? [];
  const multiple = parcels.length > 1;
  el('cid-choices').hidden = !multiple;
  if (multiple) {
    cidChoice.replaceChildren(new Option('Select Consignment ID', ''),
      ...parcels.map(({ cid }) => new Option(cid, cid)));
  }
  const parcel = (multiple ? parcels.find(({ cid }) => cid === selectedCid) : parcels[0]) ?? null;
  cidInput.value = parcel?.cid || '';
  if (multiple) cidChoice.value = cidInput.value;
  const message = multiple && !parcel ? 'Multiple parcels match this number. Select a consignment ID.'
    : mobile && csvRows.length && !parcel ? 'This mobile number was not found in the CSV.' : '';
  showMatch(parcel, message, multiple ? '' : 'error');
}

function lookup() {
  if (searchBy === 'cid') lookupByCid();
  else lookupByMobile();
}

function spreadsheetId(link) {
  return /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:[/?#]|$)/.exec(link.trim())?.[1] || '';
}

function configured() {
  return /^\d[\w-]*\.apps\.googleusercontent\.com$/.test(settings.clientId ?? '') &&
    Boolean(spreadsheetId(settings.link ?? ''));
}

function connected() {
  return verifiedSheet && googleSession.valid();
}

function selectedReason() {
  return reasonInput.value === 'custom' ? customReason.value.trim() : reasonInput.value;
}

function renderButtons() {
  for (const node of [el('parcel-csv'), ...Object.values(columns), mobileInput, cidInput, cidChoice,
    statusInput, reasonInput, el('save-settings')]) {
    node.disabled = saving;
  }
  const isCustom = reasonInput.value === 'custom';
  el('custom-reason-field').hidden = !isCustom;
  customReason.required = isCustom;
  customReason.disabled = saving || !isCustom;
  connectButton.disabled = saving || googleSession.pending;
  connectButton.textContent = googleSession.pending ? 'Connecting…' :
    connected() ? '✓ Google Sheet Connected · Reconnect' : 'Connect Google Sheet';
  submitButton.disabled = saving || googleSession.pending || !connected() || !matchingParcel || !statusInput.value || !selectedReason();
  submitButton.textContent = saving ? 'Saving…' : 'Save to Sheet';
}

async function verifyConnectedSheet() {
  const id = spreadsheetId(settings.link);
  const meta = await sheetsRequest(id, `?fields=${sheetFields}`);
  if (!barlekhaTab(meta)) throw new Error('The Moulvibazar-Barlekha tab was not found in this spreadsheet.');
  verifiedSheet = true;
  feedback('save-feedback', 'Connected to the Moulvibazar-Barlekha tab.', 'success');
  renderButtons();
}
function connect() {
  if (!configured()) {
    el('sheet-settings').open = true;
    feedback('settings-feedback', 'Save the Google Sheet URL and OAuth Client ID.', 'error');
    return;
  }
  feedback('save-feedback', 'Connecting to Google Sheet…');
  // Start GIS directly in this button click; browsers may block popups after awaits.
  const request = googleSession.connect({ interactive: true, force: true });
  void request.then(async granted => {
    if (!granted) {
      verifiedSheet = false;
      feedback('save-feedback', googleSession.error || 'Google sign-in requires reconnect.', 'error');
      renderButtons();
      return;
    }
    try { await verifyConnectedSheet(); }
    catch (error) {
      verifiedSheet = false;
      feedback('save-feedback', error.message, 'error');
    } finally { renderButtons(); }
  }).catch(error => feedback('save-feedback', error.message, 'error'));
}
function restoreGoogleConnection() {
  if (!configured()) return;
  // Reuse an unexpired same-tab session token, even after refresh.
  // Only expiry, revoked access or blocked storage may require reconnect.
  void googleSession.connect({ interactive: false }).then(async granted => {
    if (!granted) {
      verifiedSheet = false;
      feedback('save-feedback', 'Google session needs your approval. Click Connect Google Sheet.', 'error');
      renderButtons();
      return;
    }
    try { await verifyConnectedSheet(); }
    catch (error) {
      verifiedSheet = false;
      feedback('save-feedback', error.message, 'error');
      renderButtons();
    }
  }).catch(error => feedback('save-feedback', error.message, 'error'));
}
window.addEventListener('load', restoreGoogleConnection);
async function sheetsRequest(id, path, body) {
  const token = googleSession.token();
  if (!token) throw new Error('Google session expired. Click Connect Google Sheet.');
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 401) {
    googleSession.invalidate();
    verifiedSheet = false;
    renderButtons();
    throw new Error('Google session expired or was revoked. Click Connect Google Sheet.');
  }
  if (response.status === 403) throw new Error('Check edit access for your Google account and confirm that the Sheets API is enabled.');
  if (!response.ok) throw new Error('Could not reach the sheet. Try again if the save is not confirmed.');
  return response.json();
}

function dhakaDateSerial() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', year: 'numeric', month: 'numeric', day: 'numeric'
  }).formatToParts();
  const part = type => Number(parts.find(entry => entry.type === type).value);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / 86400000 + 25569;
}

function barlekhaTab(meta) {
  return meta.sheets?.map(item => item.properties).find(sheet => sheet.sheetId === gid && sheet.title === hub);
}

async function saveEntry(id, entry) {
  const sheetRange = range => `ranges=${encodeURIComponent(`'${hub}'!${range}`)}`;
  const [meta, values] = await Promise.all([
    sheetsRequest(id, `?fields=${sheetFields}`),
    sheetsRequest(id, `/values:batchGet?${sheetRange('A1:I1')}&${sheetRange('B2:C')}&${sheetRange('D2:G')}&valueRenderOption=UNFORMATTED_VALUE`)
  ]);
  const sheet = barlekhaTab(meta);
  const header = values.valueRanges?.[0]?.values?.[0] ?? [];
  const automaticCells = values.valueRanges?.[1]?.values ?? [];
  const rows = values.valueRanges?.[2]?.values ?? [];
  if (!sheet || !headers.every((name, index) => header[index] === name)) {
    throw new Error('The Barlekha tab or its column headers do not match. Check the sheet URL.');
  }
  const day = dhakaDateSerial();
  const duplicate = rows.findIndex(([, mobile, name, reason], index) => {
    const [date, cid] = automaticCells[index] ?? [];
    return normalizeCid(cid) === entry.cid && Math.floor(Number(date)) === day &&
      normalizePhone(mobile) === entry.mobile && name === inCharge && reason === entry.reason;
  });
  if (duplicate !== -1) return { row: duplicate + 2, duplicate: true };

  // The sheet prepares B, C and H on its own. Find an existing unused row by its entry fields.
  const lastUsed = rows.findLastIndex(([status, mobile, , reason]) => status || mobile || reason);
  const row = lastUsed + 3;
  if (row > sheet.gridProperties.rowCount) {
    throw new Error('The Barlekha tab needs an empty row after the last entry.');
  }

  await sheetsRequest(id, '/values:batchUpdate', {
    valueInputOption: 'RAW',
    data: [
      { range: `'${hub}'!A${row}`, values: [[hub]] },
      { range: `'${hub}'!D${row}:G${row}`, values: [[entry.status, entry.mobile, inCharge, entry.reason]] },
      { range: `'${hub}'!I${row}`, values: [[validity]] }
    ]
  });
  return { row, duplicate: false };
}

async function submit(event) {
  event.preventDefault();
  if (submitButton.disabled || !connected()) return;
  const id = spreadsheetId(settings.link);
  const entry = { ...matchingParcel, status: statusInput.value, reason: selectedReason() };
  saving = true;
  savedRowLink.hidden = true;
  feedback('save-feedback', 'Saving to the sheet…');
  renderButtons();
  try {
    const write = () => saveEntry(id, entry);
    const result = navigator.locks ? await navigator.locks.request(`ip-call-verification:${id}`, write) : await write();
    savedRowLink.href = `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}&range=G${result.row}`;
    savedRowLink.hidden = false;
    feedback('save-feedback', result.duplicate ? 'This entry was already saved today.' : 'Entry saved to Google Sheets.', 'success');
    mobileInput.value = '';
    searchBy = 'mobile';
    reasonInput.value = '';
    customReason.value = '';
    lookup();
  } catch (error) {
    feedback('save-feedback', error instanceof TypeError ? 'Check your internet connection and try again.' : error.message, 'error');
  } finally {
    saving = false;
    renderButtons();
    if (!mobileInput.value && !cidInput.value) mobileInput.focus();
  }
}

el('sheet-link').value = settings.link ?? '';
el('oauth-client').value = settings.clientId ?? '';
el('save-settings').addEventListener('click', () => {
  if (googleSession.pending) return;
  const previous = settings;
  settings = { link: el('sheet-link').value.trim(), clientId: el('oauth-client').value.trim() };
  if (!configured()) {
    settings = previous;
    feedback('settings-feedback', 'Enter a valid Google Sheet URL and Web OAuth Client ID.', 'error');
    return;
  }
  try {
    localStorage.setItem(configKey, JSON.stringify(settings));
    feedback('settings-feedback', 'Settings saved.', 'success');
    el('sheet-settings').open = false;
  } catch {
    feedback('settings-feedback', 'Settings are available until this page is closed.');
  }
  verifiedSheet = false;
  savedRowLink.hidden = true;
  feedback('save-feedback');
  renderButtons();
});
el('parcel-csv').addEventListener('change', event => readFile(event.target.files[0]));
for (const select of Object.values(columns)) select.addEventListener('change', () => {
  indexParcels();
  lookup();
  void saveCsv();
});
mobileInput.addEventListener('input', () => {
  searchBy = 'mobile';
  lookupByMobile();
});
cidInput.addEventListener('input', () => {
  searchBy = 'cid';
  lookupByCid();
});
cidChoice.addEventListener('change', () => lookupByMobile(cidChoice.value));
reasonInput.addEventListener('change', () => {
  renderButtons();
  if (reasonInput.value === 'custom') customReason.focus();
});
customReason.addEventListener('input', renderButtons);
statusInput.addEventListener('change', renderButtons);
connectButton.addEventListener('click', connect);
el('verification').addEventListener('submit', submit);
renderButtons();
void restoreCsv();
