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
  'Customer Call Receive koren na.',
  'Customer er Phone bondo.',
  'Customer Agamikal Niben',
  'Customer Location e Nai',
  'Customer Order koren nai boltesen.',
  'Customer niben na parcel.',
  'Customer er phone e call jai na.'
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
let access = null;
let matchingParcel = null;
let searchBy = 'mobile';
let saving = false;
let connecting = false;
let connectionTimer;
let importSequence = 0;

for (const [key, label] of Object.entries(statuses)) statusInput.add(new Option(label, key));
for (const reason of reasons) reasonInput.add(new Option(reason, reason));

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
  const source = raw.replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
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
      throw new Error('CSV-তে একটি quoted field ঠিক নেই।');
    } else if (ch === '"' && !value) {
      quoted = true;
    } else if (!closedQuote) {
      value += ch;
    }
  }
  if (quoted) throw new Error('CSV-তে একটি quoted field অসম্পূর্ণ।');
  endRow();
  if (rows.length < 2 || rows[0].length < 2) throw new Error('CSV-তে হেডার ও পার্সেলের ডেটা থাকতে হবে।');
  if (rows.slice(1).some(fields => fields.length !== rows[0].length)) {
    throw new Error('CSV-এর কয়েকটি সারিতে হেডারের সঙ্গে কলামের সংখ্যা মিলছে না।');
  }
  return rows;
}

function pickColumns(headerRow, mapping = {}) {
  let needsMapping = false;
  for (const [field, select] of Object.entries(columns)) {
    const options = headerRow.map((name, index) => new Option(name.trim() || `Column ${index + 1}`, index));
    const matches = headerRow.map((name, index) => columnAliases[field].includes(keyOf(name)) ? index : -1)
      .filter(index => index !== -1);
    select.replaceChildren(new Option('কলাম বেছে নাও', ''), ...options);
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
    feedback('csv-feedback', 'আলাদা CID ও Customer Mobile কলাম বেছে নাও।');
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
  const conflictText = conflicts.size ? ` · ${conflicts.size}টি CID-তে একাধিক তথ্য আছে` : '';
  feedback('csv-feedback', `${parcelIndex.size.toLocaleString('bn-BD')}টি CID পাওয়া গেছে${conflictText}`,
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
    if (version === csvSaveVersion) feedback('csv-cache-feedback', `${record.name} এই ব্রাউজারে সেভ আছে।`);
  } catch {
    if (version === csvSaveVersion) {
      feedback('csv-cache-feedback', 'এই ব্রাউজারে CSV সেভ করা যায়নি। এই পেজে CSV ব্যবহার করতে পারবে।', 'error');
    }
  }
}

async function restoreCsv() {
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
    feedback('csv-cache-feedback', `সেভ করা CSV লোড হয়েছে · ${csvName}`);
  } catch {
    // CSV import remains available if browser storage is unavailable.
  }
}

async function readFile(file) {
  const importId = ++importSequence;
  if (!file) return;
  feedback('csv-feedback', 'CSV পড়া হচ্ছে…');
  try {
    const raw = await file.text();
    if (importId !== importSequence) return;
    csvRows = parseCsv(raw);
    csvName = file.name;
    pickColumns(csvRows[0]);
    indexParcels();
    lookup();
    if (parcelIndex.size) void saveCsv();
    else feedback('csv-cache-feedback');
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
  const message = conflicts.has(cid) ? 'একই CID-তে ভিন্ন নম্বর বা স্ট্যাটাস পাওয়া গেছে। CSV যাচাই করো।'
    : cid && csvRows.length && !parcel ? 'এই CID বা এর Customer Mobile Number CSV-তে পাওয়া যায়নি।' : '';
  showMatch(parcel, message);
}

function lookupByMobile(selectedCid = '') {
  const mobile = normalizePhone(mobileInput.value);
  const parcels = mobileIndex.get(mobile) ?? [];
  const multiple = parcels.length > 1;
  el('cid-choices').hidden = !multiple;
  if (multiple) {
    cidChoice.replaceChildren(new Option('CID বেছে নাও', ''),
      ...parcels.map(({ cid }) => new Option(cid, cid)));
  }
  const parcel = (multiple ? parcels.find(({ cid }) => cid === selectedCid) : parcels[0]) ?? null;
  cidInput.value = parcel?.cid || '';
  if (multiple) cidChoice.value = cidInput.value;
  const message = multiple && !parcel ? 'এই নম্বরে একাধিক পার্সেল আছে। CID বেছে নাও।'
    : mobile && csvRows.length && !parcel ? 'এই মোবাইল নম্বরটি CSV-তে পাওয়া যায়নি।' : '';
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
  return Boolean(access && access.expiresAt > Date.now());
}

function renderButtons() {
  for (const node of [el('parcel-csv'), ...Object.values(columns), mobileInput, cidInput, cidChoice,
    statusInput, reasonInput, el('save-settings')]) {
    node.disabled = saving;
  }
  connectButton.disabled = saving || connecting || connected();
  connectButton.textContent = connected() ? '✓ Google Sheet কানেক্টেড' : connecting ? 'কানেক্ট হচ্ছে…' : 'Google Sheet কানেক্ট';
  submitButton.disabled = saving || connecting || !connected() || !matchingParcel || !statusInput.value || !reasonInput.value;
  submitButton.textContent = saving ? 'সেভ হচ্ছে…' : 'শিটে সেভ করো';
}

function connect() {
  if (!configured()) {
    el('sheet-settings').open = true;
    feedback('settings-feedback', 'Google Sheet লিংক ও OAuth Client ID সেভ করো।', 'error');
    return;
  }
  const oauth = window.google?.accounts?.oauth2;
  if (!oauth) {
    feedback('save-feedback', 'Google সাইন-ইন লোড হয়নি। পেজ রিফ্রেশ করে আবার চেষ্টা করো।', 'error');
    return;
  }
  function failed() {
    window.clearTimeout(connectionTimer);
    connecting = false;
    feedback('save-feedback', 'Google কানেক্ট হয়নি। শিটে Edit access আছে এমন অ্যাকাউন্ট দিয়ে আবার চেষ্টা করো।', 'error');
    renderButtons();
  }
  connecting = true;
  renderButtons();
  connectionTimer = window.setTimeout(failed, 120000);
  try {
    oauth.initTokenClient({
      client_id: settings.clientId,
      scope,
      include_granted_scopes: false,
      async callback(response) {
        if (!response.access_token || !oauth.hasGrantedAllScopes(response, scope)) {
          failed();
          return;
        }
        window.clearTimeout(connectionTimer);
        access = { token: response.access_token, expiresAt: Date.now() + Number(response.expires_in) * 1000 };
        try {
          const id = spreadsheetId(settings.link);
          const meta = await sheetsRequest(id, `?fields=${sheetFields}`);
          if (!barlekhaTab(meta)) throw new Error('এই শিটে Moulvibazar-Barlekha ট্যাব পাওয়া যায়নি।');
          feedback('save-feedback', 'Moulvibazar-Barlekha ট্যাব কানেক্ট হয়েছে।', 'success');
          const currentAccess = access;
          window.setTimeout(() => {
            if (access === currentAccess) renderButtons();
          }, Number(response.expires_in) * 1000 + 100);
        } catch (error) {
          access = null;
          feedback('save-feedback', error.message, 'error');
        } finally {
          connecting = false;
          renderButtons();
        }
      },
      error_callback: failed
    }).requestAccessToken({ prompt: 'select_account' });
  } catch {
    failed();
  }
}

async function sheetsRequest(id, path, body) {
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${access.token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 401) {
    access = null;
    throw new Error('Google সেশন শেষ হয়েছে। আবার কানেক্ট করো।');
  }
  if (response.status === 403) throw new Error('Google অ্যাকাউন্টের শিটে Edit access ও Sheets API সেটআপ যাচাই করো।');
  if (!response.ok) throw new Error('শিটের সঙ্গে যোগাযোগ করা যায়নি। সফলতার মেসেজ না এলে আবার চেষ্টা করো।');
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
    sheetsRequest(id, `/values:batchGet?${sheetRange('A1:I1')}&${sheetRange('B2:C')}&valueRenderOption=UNFORMATTED_VALUE`)
  ]);
  const sheet = barlekhaTab(meta);
  const header = values.valueRanges?.[0]?.values?.[0] ?? [];
  const rows = values.valueRanges?.[1]?.values ?? [];
  if (!sheet || !headers.every((name, index) => header[index] === name)) {
    throw new Error('এই শিটের Barlekha ট্যাব বা কলামগুলো মিলছে না। শিটের লিংক যাচাই করো।');
  }
  const day = dhakaDateSerial();
  const matches = rows.flatMap(([date, cid], index) =>
    normalizeCid(cid) === entry.cid && Math.floor(Number(date)) === day ? [index + 2] : []);
  if (matches.length) {
    const matchRanges = matches.map(row => sheetRange(`E${row}:G${row}`)).join('&');
    const entries = await sheetsRequest(id, `/values:batchGet?${matchRanges}&valueRenderOption=UNFORMATTED_VALUE`);
    const duplicate = entries.valueRanges.findIndex(({ values: match }) => {
      const [mobile, name, reason] = match?.[0] ?? [];
      return normalizePhone(mobile) === entry.mobile && name === inCharge && reason === entry.reason;
    });
    if (duplicate !== -1) return { row: matches[duplicate], duplicate: true };
  }
  const lastUsed = rows.findLastIndex(row => row[1]);
  const rowIndex = lastUsed + 2;
  if (rowIndex >= sheet.gridProperties.rowCount) {
    throw new Error('Barlekha ট্যাবের শেষে একটি ফাঁকা সারি প্রয়োজন।');
  }

  // Insert and fill together so a concurrently occupied row is shifted instead of overwritten.
  const rowRange = { sheetId: gid, startRowIndex: rowIndex, endRowIndex: rowIndex + 1 };
  const template = {
    sheetId: gid, startRowIndex: rowIndex + 1, endRowIndex: rowIndex + 2,
    startColumnIndex: 0, endColumnIndex: 10
  };
  const destination = { ...rowRange, startColumnIndex: 0, endColumnIndex: 10 };
  const rowValues = [hub, day, entry.cid, entry.status, entry.mobile, inCharge, entry.reason]
    .map(value => ({ userEnteredValue: typeof value === 'number' ? { numberValue: value } : { stringValue: value } }));
  await sheetsRequest(id, ':batchUpdate', {
    requests: [
      { insertDimension: { range: { sheetId: gid, dimension: 'ROWS', startIndex: rowIndex, endIndex: rowIndex + 1 },
        inheritFromBefore: false } },
      { copyPaste: { source: template, destination, pasteType: 'PASTE_FORMAT' } },
      { copyPaste: { source: template, destination, pasteType: 'PASTE_DATA_VALIDATION' } },
      { updateCells: { start: { sheetId: gid, rowIndex, columnIndex: 0 }, rows: [{ values: rowValues }],
        fields: 'userEnteredValue' } },
      { updateCells: { start: { sheetId: gid, rowIndex, columnIndex: 8 },
        rows: [{ values: [{ userEnteredValue: { stringValue: validity } }] }], fields: 'userEnteredValue' } },
      { repeatCell: { range: { ...rowRange, startColumnIndex: 1, endColumnIndex: 2 },
        cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd/MM/yyyy' } } },
        fields: 'userEnteredFormat.numberFormat' } }
    ]
  });
  return { row: rowIndex + 1, duplicate: false };
}

async function submit(event) {
  event.preventDefault();
  if (submitButton.disabled || !connected()) return;
  const id = spreadsheetId(settings.link);
  const entry = { ...matchingParcel, status: statusInput.value, reason: reasonInput.value };
  saving = true;
  savedRowLink.hidden = true;
  feedback('save-feedback', 'শিটে সেভ হচ্ছে…');
  renderButtons();
  try {
    const write = () => saveEntry(id, entry);
    const result = navigator.locks ? await navigator.locks.request(`ip-call-verification:${id}`, write) : await write();
    savedRowLink.href = `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}&range=C${result.row}`;
    savedRowLink.hidden = false;
    feedback('save-feedback', result.duplicate ? 'এই এন্ট্রি আজ আগেই সেভ হয়েছে।' : 'এন্ট্রি শিটে সেভ হয়েছে।', 'success');
    mobileInput.value = '';
    searchBy = 'mobile';
    reasonInput.value = '';
    lookup();
  } catch (error) {
    feedback('save-feedback', error instanceof TypeError ? 'ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করো।' : error.message, 'error');
  } finally {
    saving = false;
    renderButtons();
    if (!mobileInput.value && !cidInput.value) mobileInput.focus();
  }
}

el('sheet-link').value = settings.link ?? '';
el('oauth-client').value = settings.clientId ?? '';
el('save-settings').addEventListener('click', () => {
  if (connecting) return;
  const previous = settings;
  settings = { link: el('sheet-link').value.trim(), clientId: el('oauth-client').value.trim() };
  if (!configured()) {
    settings = previous;
    feedback('settings-feedback', 'Google Sheet লিংক ও Web OAuth Client ID ঠিক করে দাও।', 'error');
    return;
  }
  try {
    localStorage.setItem(configKey, JSON.stringify(settings));
    feedback('settings-feedback', 'সেটিংস সেভ হয়েছে।', 'success');
    el('sheet-settings').open = false;
  } catch {
    feedback('settings-feedback', 'সেটিংস এই পেজটি খোলা থাকা পর্যন্ত থাকবে।');
  }
  access = null;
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
reasonInput.addEventListener('change', renderButtons);
statusInput.addEventListener('change', renderButtons);
connectButton.addEventListener('click', connect);
el('verification').addEventListener('submit', submit);
renderButtons();
void restoreCsv();
