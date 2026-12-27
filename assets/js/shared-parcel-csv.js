/* AD JOY PANEL — one browser-local CSV shared across dashboard and tools.
   Stores the original CSV in IndexedDB on this browser + origin only.
   No sheet upload, backend sync or remote sharing occurs here. */
(function(){
  'use strict';
  const DATABASE='adjoy-shared-parcel-csv';
  const STORE='files';
  const CURRENT='current';
  const MAX_BYTES=50*1024*1024;
  const CHANNEL='adjoy-shared-parcel-csv-updated';
  let dbPromise=null;
  let sequence=0;
  function openDB(){
    if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
      const req=indexedDB.open(DATABASE,1);
      req.onupgradeneeded=()=>{
        if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE);
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error||new Error('Browser storage unavailable'));
      req.onblocked=()=>reject(new Error('Another tab is blocking CSV storage. Close duplicate tabs and retry.'));
    }).catch(error=>{dbPromise=null;throw error;});
    return dbPromise;
  }
  async function get(){
    const db=await openDB();
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,'readonly');
      const req=tx.objectStore(STORE).get(CURRENT);
      req.onsuccess=()=>resolve(req.result||null);
      req.onerror=()=>reject(req.error);
    });
  }
  function filename(name){return String(name||'parcels.csv').split(/[\\/]/).pop().slice(0,180)||'parcels.csv'}
  function headers(text){
    // Skip leading empty physical lines before reading the first CSV record.
    // Leave the original stored file untouched, including quoted/multiline data.
    const s=String(text).replace(/^\uFEFF/,'').replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/,'');
    let fields=[],value='',quoted=false,sep=',',first='';
    for(let i=0;i<s.length;i++){
      const ch=s[i];
      if(ch==='\n'||ch==='\r'){if(!quoted)break;}
      first+=ch;
      if(ch==='"'){if(quoted&&s[i+1]==='"'){first+=s[++i];}else quoted=!quoted;}
    }
    const candidates=[',',';','\t'];
    const unquoted=first.replace(/"(?:[^"]|"")*"/g,'');
    sep=candidates.reduce((a,b)=>unquoted.split(b).length>unquoted.split(a).length?b:a);
    quoted=false;value='';
    for(let i=0;i<first.length;i++){
      const c=first[i];
      if(quoted){
        if(c==='"'&&first[i+1]==='"'){value+='"';i++;}
        else if(c==='"')quoted=false;
        else value+=c;
      }else if(c==='"')quoted=true;
      else if(c===sep){fields.push(value.trim());value='';}
      else value+=c;
    }
    fields.push(value.trim());
    return fields;
  }
  function isParcelCsv(raw){
    const first=headers(raw).map(s=>s.toLowerCase().replace(/[^a-z0-9]/g,''));
    return first.some(name=>['consignmentid','consignmentno','consignmentnumber','cid','awb','parcelid','trackingnumber'].includes(name));
  }
  async function put(file){
    if(!file||typeof file.text!=='function')throw new Error('Choose a CSV file.');
    if(file.size>MAX_BYTES)throw new Error('CSV exceeds the 50 MB browser-local limit.');
    const raw=await file.text();
    if(!raw.trim()||!isParcelCsv(raw))throw new Error('CSV must include a CID or Consignment ID column.');
    const version=++sequence;
    const record={
      name:filename(file.name),raw,importedAt:new Date().toISOString(),
      bytes:typeof file.size==='number'?file.size:new Blob([raw]).size,
      columns:headers(raw)
    };
    const db=await openDB();
    if(version!==sequence)throw new Error('A newer CSV upload was started. Retry if needed.');
    await new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,'readwrite');
      tx.objectStore(STORE).put(record,CURRENT);
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error||new Error('CSV save cancelled.'));
      tx.onerror=()=>reject(tx.error||new Error('Could not save CSV locally.'));
    });
    try{window.dispatchEvent(new CustomEvent(CHANNEL,{detail:{name:record.name,importedAt:record.importedAt}}));}catch{}
    try{
      const channel=new BroadcastChannel(CHANNEL);
      channel.postMessage({name:record.name,importedAt:record.importedAt});
      channel.close();
    }catch{}
    return record;
  }
  async function getFile(){
    const record=await get();
    if(!record?.raw)return null;
    return {record,file:new File([record.raw],record.name||'parcels.csv',{type:'text/csv'})};
  }
  window.ADSharedParcelCSV=Object.freeze({
    get,getFile,put,headers,isParcelCsv,
    database:DATABASE,channel:CHANNEL
  });
})();
