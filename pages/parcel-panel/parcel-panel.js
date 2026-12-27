
/* AD JOY PANEL — Parcel & Cash Management */

const SHEET_UPLOAD_URL = window.ADPanelSettings.get().assignScript;

function sheetTabName(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');

  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ];

  return `${months[d.getMonth()]} ${d.getDate()}`;
}

const CATS = [
  { key: 'assigned', label: 'Assigned Parcel', cls: 'c0' },
  { key: 'delivered', label: 'Delivered Parcel', cls: 'c1' },
  { key: 'hold', label: 'Hold Parcel', cls: 'c2' },
  { key: 'rto', label: 'RTO Parcel', cls: 'c3' },
  {
    key: 'exchange',
    label: 'Exchange / Partial / Paid Return',
    cls: 'c4'
  }
];

const CAT_COLOR = {
  assigned: '#0f766e',
  delivered: '#15803d',
  hold: '#b45309',
  rto: '#dc2626',
  exchange: '#7c3aed'
};

let rawRows = [];
let statusRules = {};

const fileInput = document.getElementById('fileInput');
const dropzone = document.getElementById('dropzone');
const fname = document.getElementById('fname');
const statusEl = document.getElementById('status');
const resetBtn = document.getElementById('resetBtn');
let parcelManualImportStarted=false;
let parcelImportVersion=0;

fileInput.addEventListener('change', e => {
  if (e.target.files[0]) {
    parcelManualImportStarted=true;
    handleFile(e.target.files[0],false);
  }
});

['dragover', 'dragenter'].forEach(ev => {
  dropzone.addEventListener(ev, e => {
    e.preventDefault();
    dropzone.classList.add('drag');
  });
});

['dragleave', 'drop'].forEach(ev => {
  dropzone.addEventListener(ev, e => {
    e.preventDefault();
    dropzone.classList.remove('drag');
  });
});

dropzone.addEventListener('drop', e => {
  const file = e.dataTransfer.files[0];

  if (file) {
    parcelManualImportStarted=true;
    handleFile(file,false);
  }
});

resetBtn.addEventListener('click', resetCSV);


/* RESET CSV */

function resetCSV() {
  rawRows = [];
  statusRules = {};

  fileInput.value = '';
  fname.textContent = 'No file selected';

  document.getElementById('cards').innerHTML = '';
  document.getElementById('summary').innerHTML = '';
  document.getElementById('summary').style.display = 'none';
  document.getElementById('toolbar').style.display = 'none';

  statusEl.style.display = 'none';

  setUploadMsg('');

  document.getElementById('emptyState').style.display = 'block';

  resetBtn.style.display = 'none';
}


/* CSV PROCESSING */

function handleFile(file,fromShared=false,importedAt=null) {
  const version=++parcelImportVersion;
  resetCSV();

  fname.textContent = file.name;

  Papa.parse(file, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: header => header.trim(),
    encoding: 'UTF-8',

    complete: res => {
      if(version!==parcelImportVersion)return;
      const rows = (res.data || []).filter(r =>
        r['Consignment Id'] &&
        r['Consignment Id'].trim()
      );

      if (!rows.length) {
        statusEl.textContent = 'No valid parcel data found.';
        statusEl.style.display = 'block';
        return;
      }

      // One consignment is one parcel. Exact duplicates from a CSV
      // export are removed; conflicting copies must be resolved by
      // re-exporting, rather than arbitrarily choosing a status/amount.
      const seen = new Map();
      const cleaned = [];
      const conflicts = new Set();
      let duplicates = 0;
      for (const row of rows) {
        const id = String(row['Consignment Id']).trim().toUpperCase();
        const signature = JSON.stringify(row);
        if (seen.has(id)) {
          if (seen.get(id) === signature) duplicates++;
          else conflicts.add(id);
        } else {
          seen.set(id, signature);
          cleaned.push(row);
        }
      }
      if (conflicts.size) {
        statusEl.textContent =
          'CSV Conflict: ' + conflicts.size +
          ' Consignment ID(s) have different records: ' +
          [...conflicts].slice(0, 8).join(', ') +
          '. Re-export or correct the CSV before using the report.';
        statusEl.style.display = 'block';
        return;
      }

      rawRows = cleaned;
      if (duplicates) {
        statusEl.textContent = duplicates +
          ' exact duplicate CSV row(s) removed before counting or uploading.';
        statusEl.style.display = 'block';
      }

      resetBtn.style.display = 'inline-block';

      buildMapping();

      // Aggregate snapshot derived only from the locally imported CSV.
      // This is not realtime and stores no customer details.
      try {
        const counters = { total: rawRows.length, delivered: 0, hold: 0, return: 0, other: 0 };
        for (const item of rawRows) {
          const flags = guessRule(item['Order Status']);
          if (flags.exchange || flags.rto) counters.return++;
          else if (flags.hold) counters.hold++;
          else if (flags.delivered) counters.delivered++;
          else counters.other++;
        }
        localStorage.setItem('opsLatestParcelSnapshot', JSON.stringify({
          version: 1,
          importedAt: importedAt || new Date().toISOString(),
          fileName: String(file.name).slice(0, 120),
          ...counters
        }));
      } catch (err) {
        console.warn('Could not save dashboard CSV snapshot:', err);
      }

      render();
      if(!fromShared&&window.ADSharedParcelCSV){
        void window.ADSharedParcelCSV.put(file).catch(error=>{
          console.warn('Shared CSV was not saved:',error.message);
          statusEl.textContent='Parcel loaded, but shared CSV save failed: '+error.message;
          statusEl.style.display='block';
        });
      }
    },

    error: err => {
      if(version!==parcelImportVersion)return;
      statusEl.textContent = 'CSV error: ' + err.message;
      statusEl.style.display = 'block';
    }
  });
}


/* STATUS MAPPING */

function guessRule(status) {
  const s = (status || '').toLowerCase().trim();

  const r = {
    delivered: false,
    hold: false,
    rto: false,
    exchange: false
  };

  if (!s) return r;

  if (s === 'delivered') {
    r.delivered = true;
    return r;
  }

  if (s.includes('hold')) {
    r.hold = true;
    return r;
  }

  if (
    s === 'paid_return' ||
    s === 'paidreturn' ||
    s.includes('exchange') ||
    s.includes('partial')
  ) {
    r.delivered = true;
    r.exchange = true;
    return r;
  }

  if (
    s.includes('rto') ||
    s.includes('return_to') ||
    s.includes('undeliver') ||
    (
      s.includes('return') &&
      !s.includes('paid')
    )
  ) {
    r.rto = true;
    return r;
  }

  return r;
}

function buildMapping() {
  const statuses = [
    ...new Set(
      rawRows
        .map(r => (r['Order Status'] || '').trim())
        .filter(Boolean)
    )
  ];

  statusRules = {};

  statuses.forEach(s => {
    statusRules[s] = guessRule(s);
  });
}

function normName(s) {
  return (s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function rowPriority(row) {
  if (row.delivered) return 0;
  if (row.hold) return 1;
  if (row.rto) return 2;

  return 3;
}


/* DA ID NUMERIC SORTING */

function getDANumber(emp) {
  const ids = String(emp || '')
    .split(',')
    .map(id => id.trim())
    .map(id => {
      const match = id.match(
        /^(?:DA\s*-\s*)?(\d+)$/i
      );

      return match
        ? Number(match[1])
        : Infinity;
    });

  return Math.min(...ids);
}

function sortByDAId(a, b) {
  const idA = getDANumber(a.emp);
  const idB = getDANumber(b.emp);

  if (idA < idB) return -1;
  if (idA > idB) return 1;

  return a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}


/* GROUP PARCELS BY DA */

function groupByDA() {
  const groups = Object.create(null);

  rawRows.forEach(r => {
    const rawName =
      (r['DA Name'] || '').trim() ||
      'Unassigned';

    const emp =
      (r['DA Employee Id'] || '').trim();

    const phone =
      (r['DA Phone'] || '').trim();

    const key = normName(rawName);

    if (!groups[key]) {
      groups[key] = {
        name: rawName,
        emps: new Set(),
        phones: new Set(),
        rows: []
      };
    }

    if (emp) {
      groups[key].emps.add(emp);
    }

    if (phone) {
      groups[key].phones.add(phone);
    }

    const cid = r['Consignment Id'].trim();

    const status =
      (r['Order Status'] || '').trim();

    const rule = statusRules[status] || {
      delivered: false,
      hold: false,
      rto: false,
      exchange: false
    };

    groups[key].rows.push({
      cid,
      ...rule
    });
  });

  return Object.values(groups)
    .map(g => ({
      ...g,

      emp: [...g.emps].join(', '),

      phone: [...g.phones].join(', '),

      rows: [...g.rows].sort(
        (a, b) => rowPriority(a) - rowPriority(b)
      )
    }))
    .sort(sortByDAId);
}


/* PARCEL COLUMNS */

function daCols(da) {
  return {
    assigned: da.rows.map(r => r.cid),

    delivered: da.rows.map(r =>
      r.delivered ? r.cid : ''
    ),

    hold: da.rows.map(r =>
      r.hold ? r.cid : ''
    ),

    rto: da.rows.map(r =>
      r.rto ? r.cid : ''
    ),

    exchange: da.rows.map(r =>
      r.exchange ? r.cid : ''
    )
  };
}

function daCounts(da) {
  const cols = daCols(da);
  const c = {};

  CATS.forEach(cat => {
    c[cat.key] = cols[cat.key]
      .filter(Boolean)
      .length;
  });

  return c;
}

function daBlockToTSV(da) {
  const cols = daCols(da);
  const rowsN = da.rows.length;
  const lines = [];

  for (let i = 0; i < rowsN; i++) {
    lines.push(
      CATS
        .map(c => cols[c.key][i] || '')
        .join('\t')
    );
  }

  return lines.join('\n');
}


/* HTML ESCAPE */

function escapeHTML(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[c]
  );
}


/* RENDER ASSIGN SHEET */

function render() {
  const groups = groupByDA();

  const cardsEl = document.getElementById('cards');
  const emptyEl = document.getElementById('emptyState');
  const summaryEl = document.getElementById('summary');
  const toolbarEl = document.getElementById('toolbar');

  if (!groups.length) {
    cardsEl.innerHTML = '';
    emptyEl.style.display = 'block';
    summaryEl.style.display = 'none';
    toolbarEl.style.display = 'none';
    return;
  }

  emptyEl.style.display = 'none';
  summaryEl.style.display = 'grid';
  toolbarEl.style.display = 'flex';

  const totals = {
    assigned: 0,
    delivered: 0,
    hold: 0,
    rto: 0,
    exchange: 0
  };

  groups.forEach(g => {
    const c = daCounts(g);

    CATS.forEach(cat => {
      totals[cat.key] += c[cat.key];
    });
  });

  summaryEl.innerHTML = CATS.map(c => `
    <div
      class="card sum-card"
      style="--cat:${CAT_COLOR[c.key]}"
    >
      <div class="sum-number">
        ${totals[c.key]}
      </div>

      <div class="sum-label">
        ${c.label}
      </div>
    </div>
  `).join('');

  document.getElementById('daCount').textContent =
    `${groups.length} DA · ${rawRows.length} parcels`;

  cardsEl.innerHTML = '';

  groups.forEach(da => {
    const cols = daCols(da);
    const counts = daCounts(da);
    const rowsN = da.rows.length;

    const card = document.createElement('div');

    card.className = 'card da-card';

    let rowsHtml = '';

    for (let i = 0; i < rowsN; i++) {
      rowsHtml += `
        <tr>
          ${CATS.map(c => `
            <td>
              ${escapeHTML(cols[c.key][i] || '')}
            </td>
          `).join('')}
        </tr>
      `;
    }

    card.innerHTML = `
      <div class="da-head">

        <div>
          <div class="da-name">
            ${escapeHTML(da.name)}
          </div>

          <div class="da-meta">
            ${escapeHTML(da.emp || '')}
            ${da.phone ? ' · ' + escapeHTML(da.phone) : ''}
          </div>
        </div>

        <button class="copy-btn">
          Copy
        </button>

      </div>

      <div class="table-wrap">

        <table class="grid">

          <thead>

            <tr class="labels">
              ${CATS.map(c => `
                <th class="${c.cls}">
                  ${c.label}
                </th>
              `).join('')}
            </tr>

            <tr class="counts">
              ${CATS.map(c => `
                <td>
                  ${counts[c.key]}
                </td>
              `).join('')}
            </tr>

          </thead>

          <tbody>
            ${rowsHtml}
          </tbody>

        </table>

      </div>
    `;

    card
      .querySelector('.copy-btn')
      .addEventListener('click', function () {
        copyText(
          daBlockToTSV(da),
          this
        );
      });

    cardsEl.appendChild(card);
  });

  document.getElementById('copyAllBtn').onclick =
    function () {
      const text = groups
        .map(da =>
          `# ${da.name}\n` +
          daBlockToTSV(da)
        )
        .join('\n\n');

      copyText(text, this);
    };
}


/* NORMALIZE CASH DA ID */

function cashDAId(value) {
  const match = String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[\s\u200B-\u200D\uFEFF]/g, '')
    .replace(/[–—−]/g, '-')
    .match(/^(?:DA-?)?(\d+)$/);

  if (!match) {
    throw new Error(
      'Invalid or multiple DA IDs: ' + value
    );
  }

  return 'DA-' +
    match[1].replace(/^0+(?=\d)/, '');
}


/* RIDER-WISE CASH CALCULATION */

function calculateRiderCash(rows) {

  const totals = new Map();
  const seen = new Map();

  const eligibleStatuses = [
    'delivered',
    'paid_return',
    'paidreturn',
    'partial',
    'exchange'
  ];

  for (const row of rows) {

    const status = String(
      row['Order Status'] || ''
    ).trim().toLowerCase();

    if (!eligibleStatuses.includes(status)) {
      continue;
    }

    const id = cashDAId(
      row['DA Employee Id']
    );

    const cid = String(
      row['Consignment Id']
    ).trim();

    const raw = String(
      row['Collected Amount'] ?? ''
    ).trim();

    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {

      throw new Error(
        'Invalid Collected Amount: ' + cid
      );

    }

    const cents = Math.round(
      Number(raw) * 100
    );

    if (!Number.isSafeInteger(cents)) {

      throw new Error(
        'Invalid amount: ' + cid
      );

    }

    const signature = id + ':' + cents;

    // Prevent duplicate cash counting.

    if (seen.has(cid)) {

      if (seen.get(cid) !== signature) {

        throw new Error(
          'Conflicting duplicate CID: ' + cid
        );

      }

      continue;

    }

    seen.set(cid, signature);

    const total = (totals.get(id) || 0) + cents;

    if (!Number.isSafeInteger(total)) {
      throw new Error('Invalid cash total: ' + id);
    }

    totals.set(id, total);

  }

  return new Map(
    [...totals].map(
      ([id, cents]) => [id, cents / 100]
    )
  );

}


/* UPLOAD MESSAGE */

function setUploadMsg(text, type) {
  const el = document.getElementById('uploadMsg');

  if (!el) return;

  el.textContent = text;

  el.className =
    'upload-msg' +
    (type ? ' upload-' + type : '');

  el.style.display =
    text ? 'block' : 'none';
}


/* UPLOAD TO GOOGLE SHEET */

async function uploadToSheet() {

  if (
    !window.ADPanelSettings.sheetId(window.ADPanelSettings.get().assignSheet) || !SHEET_UPLOAD_URL ||
    SHEET_UPLOAD_URL.includes('PASTE_YOUR')
  ) {

    setUploadMsg(
      'Configure the Assign Sheet link and matching Apps Script Web App in main Settings.',
      'error'
    );

    return;

  }

  if (!rawRows.length) {

    setUploadMsg(
      'আগে একটা CSV আপলোড করো।',
      'error'
    );

    return;

  }

  const dateInput =
    document.getElementById('sheetDate');

  const dateStr =
    dateInput && dateInput.value
      ? dateInput.value
      : `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}-${pad(new Date().getDate())}`;

  const tabName = sheetTabName(dateStr);

  const groups = groupByDA()
    .filter(da =>
      da.name !== 'Unassigned' &&
      da.emp
    );

  if (!groups.length) {

    setUploadMsg(
      'কোনো DA-assigned parcel পাওয়া যায়নি।',
      'error'
    );

    return;

  }


  /* PREPARE PARCEL AND CASH DATA */

  let records;

  try {

    const cash = calculateRiderCash(rawRows);

    records = groups.map(da => {

      const cols = daCols(da);

      return {

        employeeId: da.emp,

        agentName: da.name,

        columns: cols,

        collectedAmount:
          cash.get(cashDAId(da.emp)) || 0

      };

    });

  } catch (err) {

    setUploadMsg(
      'Cash calculation failed: ' +
      err.message,
      'error'
    );

    return;

  }


  const btn =
    document.getElementById('uploadSheetBtn');

  const originalLabel =
    btn ? btn.textContent : '';

  if (btn) {

    btn.disabled = true;
    btn.textContent = 'Uploading…';

  }

  setUploadMsg(
    `"${tabName}" ট্যাবে পাঠানো হচ্ছে…`,
    'info'
  );


  try {

    const res = await fetch(SHEET_UPLOAD_URL, {

      method: 'POST',

      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },

      body: JSON.stringify({
        tabName,
        records
      })

    });

    const data = await res.json();

    if (!data.ok) {

      setUploadMsg(
        'Upload ব্যর্থ: ' +
        (data.error || 'Unknown error'),
        'error'
      );

      return;

    }

    let msg =
      `✓ "${tabName}" ট্যাবে ${data.updated.length} জন DA আপডেট হয়েছে।`;

    if (data.skipped && data.skipped.length) {

      msg +=
        ` স্কিপ হয়েছে: ${data.skipped.join(', ')}`;

    }

    if (data.failed && data.failed.length) {

      msg +=
        ` ব্যর্থ হয়েছে: ${data.failed.join('; ')}`;

    }

    if (data.executionTime) {

      msg +=
        ` | Time: ${data.executionTime}`;

    }

    setUploadMsg(

      msg,

      (data.failed && data.failed.length)
        ? 'error'
        : (data.skipped && data.skipped.length)
          ? 'warn'
          : 'success'

    );

  } catch (err) {

    setUploadMsg(
      'Upload ব্যর্থ: ' + err.message,
      'error'
    );

  } finally {

    if (btn) {

      btn.disabled = false;
      btn.textContent = originalLabel;

    }

  }

}


/* INITIALIZE */

document.addEventListener(
  'DOMContentLoaded',
  () => {

    const sheetDate =
      document.getElementById('sheetDate');

    if (sheetDate && !sheetDate.value) {

      const now = new Date();

      sheetDate.value =
        `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    }

    const uploadBtn =
      document.getElementById('uploadSheetBtn');

    if (uploadBtn) {

      uploadBtn.addEventListener(
        'click',
        uploadToSheet
      );

    }

  }
);

/* AUTO-RESTORE DASHBOARD SHARED CSV */
window.addEventListener('DOMContentLoaded',async()=>{
  if(!window.ADSharedParcelCSV||parcelManualImportStarted)return;
  try{
    const saved=await window.ADSharedParcelCSV.getFile();
    if(!saved||parcelManualImportStarted)return;
    handleFile(saved.file,true,saved.record.importedAt);
    fname.textContent=saved.record.name+' · Loaded from Dashboard';
  }catch(error){
    console.warn('Shared CSV unavailable in Assign Sheet:',error.message);
  }
});
