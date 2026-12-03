/* OSD Division - Sylhet · safe browser-only Google Sheets client.
   Reads all six hubs, writes Active Q/AA for Barlekha and Ops Issues C:H. */
const SHEET_ID='1sDDQvHBdTW3wrG8QApf8bVXzXNxWr1wlEZpznskD_d4';
const OWN='Moulvibazar-Barlekha';
const HUBS=['Moulvibazar-Barlekha','Maulvibazar-Sadar','Moulvibazar-Rajnagar','Moulvibazar-Kulaura','Moulvibazar-Sreemangal','Moulvibazar-Kamalganj'];
const ACTIVE_ID=2010372462, OPS_ID=897493425;
const STATUSES=['Pending','In progress','Completed','Not possible','Critical issue'];
const SCOPE='https://www.googleapis.com/auth/spreadsheets';
const $=id=>document.getElementById(id);
const trim=v=>String(v??'').trim();
const lower=v=>trim(v).toLowerCase();
const key=v=>lower(v).replace(/[^a-z0-9]/g,'');
const cidKey=v=>trim(v).toUpperCase();
const hubKey=v=>lower(v).replace(/^maulvibazar/,'moulvibazar').replace(/\s+/g,'');
const hubIndex=v=>HUBS.findIndex(h=>hubKey(h)===hubKey(v));
const node=(tag,value='',cls='')=>{const n=document.createElement(tag);n.textContent=value;if(cls)n.className=cls;return n};
const notify=(id,value='',tone='')=>{const n=$(id);n.textContent=value;n.dataset.tone=tone};
const settings=(()=>{try{return JSON.parse(localStorage.getItem('osdPanelSettings:v1')||'{}')||{}}catch{return {}}})();
if(!settings.clientId){try{settings.clientId=JSON.parse(localStorage.getItem('ipCallVerificationSettings')||'{}')?.clientId||''}catch{}}
$('osd-client-id').value=settings.clientId||'';
let token=null,expires=0,connecting=false,busy=false,issues=[],lastCheck=0;
let csvRows=[],csvName='',csvColumns={cid:'',merchant:''},parcels=new Map(),conflicts=new Set(),csvDb=null,categoryMap=new Map(),opsRows=[],opsGridRows=5000;
const connected=()=>Boolean(token&&Date.now()+15000<expires);
function controls(){
  $('osd-connect').disabled=busy||connecting;
  $('osd-connect').textContent=connecting?'Connecting…':connected()?'✓ Google Connected':'Connect Google Sheet';
  $('osd-check').disabled=busy||connecting||!connected();
  $('osd-check').textContent=busy?'Working…':'↻ Check Now';
  $('osd-submit-complaint').disabled=busy||!connected()||!parcels.size||!categoryMap.size;
}
function message(text,tone=''){
  notify('osd-connection',text,tone);
}
function settingsSave(){
  const id=trim($('osd-client-id').value);
  if(!/^\d[\w-]*\.apps\.googleusercontent\.com$/.test(id)){
    notify('osd-settings-feedback','Enter a valid Web OAuth Client ID.','error');return;
  }
  settings.clientId=id;token=null;expires=0;
  try{localStorage.setItem('osdPanelSettings:v1',JSON.stringify({clientId:id}))}catch{}
  notify('osd-settings-feedback','Saved Google OAuth Client ID in this browser.','success');controls();
}
$('osd-save-settings').addEventListener('click',settingsSave);
async function api(path,body=null,method='GET'){
  if(!connected())throw new Error('Google session expired. Connect again.');
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+SHEET_ID+path,{
    method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  });
  const data=await res.json().catch(()=>({}));
  if(res.status===401){token=null;expires=0;controls();throw new Error('Google session expired. Connect again.')}
  if(!res.ok)throw new Error(data.error?.message||'Google Sheets request failed ('+res.status+').');
  return data;
}
async function getValues(sheet,range){
  const a1="'"+sheet.replaceAll("'","''")+"'!"+range;
  return (await api('/values/'+encodeURIComponent(a1)+'?valueRenderOption=FORMATTED_VALUE')).values||[];
}
async function verifyStructure(){
  const result=await api('?fields='+encodeURIComponent('sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))'));
  const tabs=new Map((result.sheets||[]).map(s=>[s.properties.title,s.properties]));
  for(const [name,id] of [['Active',ACTIVE_ID],['Ops Issues',OPS_ID]]){
    if(tabs.get(name)?.sheetId!==id)throw new Error(name+' tab is missing or its identity changed.');
  }
  opsGridRows=tabs.get('Ops Issues').gridProperties?.rowCount||5000;
  const [a,o]=await Promise.all([getValues('Active','A1:AA1'),getValues('Ops Issues','A1:H1')]);
  for(const [col,header] of [[0,'Issue ID'],[3,'Consignment ID'],[7,'Concern Hub'],[16,'Layer 1 Response (HUB Incharge)'],[26,'Ops Status']])
    if(trim(a[0]?.[col])!==header)throw new Error('Active header changed: '+header);
  for(const [col,header] of [[2,'Consignment ID'],[3,'Merchant Name'],[4,'Issue Category'],[5,'Issue Sub Category'],[6,'HUB Feedback'],[7,'HUB Name']])
    if(trim(o[0]?.[col])!==header)throw new Error('Ops Issues header changed: '+header);
  return tabs;
}
async function loadCategories(){
  const values=await getValues('Ops Lists','A1:B50');
  const result=new Map();
  for(const row of values.slice(1)){
    const category=trim(row[0]),sub=trim(row[1]);if(!category||!sub)continue;
    const canonical=[...result.keys()].find(x=>lower(x)===lower(category))||category;
    if(!result.has(canonical))result.set(canonical,[]);
    if(!result.get(canonical).some(x=>lower(x)===lower(sub)))result.get(canonical).push(sub);
  }
  if(!result.size)throw new Error('Ops Lists is empty. Cannot load approved complaint categories.');
  categoryMap=result;
  $('osd-category').replaceChildren(new Option('Select Category',''),...[...result.keys()].map(x=>new Option(x,x)));
  renderSubcategories();
}
function renderSubcategories(){
  const values=categoryMap.get($('osd-category').value)||[];
  $('osd-subcategory').replaceChildren(new Option('Select Sub Category',''),...values.map(x=>new Option(x,x)));
  $('osd-subcategory').disabled=!values.length;
}
$('osd-category').addEventListener('change',renderSubcategories);
function connect(){
  const clientId=trim($('osd-client-id').value||settings.clientId);
  if(!/^\d[\w-]*\.apps\.googleusercontent\.com$/.test(clientId)){
    $('osd-settings').open=true;notify('osd-settings-feedback','Use the OAuth Web Client ID from IP Call Verification.','error');return;
  }
  const oauth=window.google?.accounts?.oauth2;
  if(!oauth){message('Google Sign-In did not load. Refresh page.','error');return;}
  connecting=true;controls();message('Connecting to Google…');
  try{
    oauth.initTokenClient({
      client_id:clientId,scope:SCOPE,include_granted_scopes:false,
      async callback(result){
        connecting=false;
        if(!result.access_token){message('Google access was not granted.','error');controls();return;}
        token=result.access_token;expires=Date.now()+Number(result.expires_in||3600)*1000;
        try{
          await verifyStructure();await loadCategories();
          message('Connected. Ready to check issues and create complaints.','success');
          if(!lastCheck)await checkNow();
        }catch(err){token=null;expires=0;message(err.message,'error')}
        finally{controls()}
      },
      error_callback(){connecting=false;controls();message('Google connection failed.','error')}
    }).requestAccessToken({prompt:'select_account'});
  }catch(e){connecting=false;controls();message(e.message,'error')}
}
$('osd-connect').addEventListener('click',connect);
function closed(r){
  return [8,21,26].some(i=>['completed','solved','resolved','closed'].includes(lower(r[i])));
}
function unpicked(r){return !closed(r)&&!trim(r[16])}
function parseActive(rows){
  return rows.slice(1).map((r,i)=>({row:i+2,data:r,hub:hubIndex(r[7]),id:trim(r[0]),cid:cidKey(r[3]),newIssue:unpicked(r),closed:closed(r)}))
    .filter(x=>x.hub!==-1&&x.id&&x.cid);
}
function tabsSelect(name){
  const complaint=name==='complaint';
  $('osd-panel-monitor').hidden=complaint;$('osd-panel-complaint').hidden=!complaint;
  for(const [value,id] of [['monitor','osd-tab-monitor'],['complaint','osd-tab-complaint']]){
    const n=$(id),active=value===name;
    n.setAttribute('aria-selected',String(active));n.classList.toggle('is-active',active);n.tabIndex=active?0:-1;
  }
}
for(const [tab,id] of [['monitor','osd-tab-monitor'],['complaint','osd-tab-complaint']]){
  $(id).addEventListener('click',()=>tabsSelect(tab));
  $(id).addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();const newTab=tab==='monitor'?'complaint':'monitor';
    tabsSelect(newTab);$('osd-tab-'+newTab).focus();
  });
}
for(const hub of HUBS)$('osd-hub-filter').add(new Option(hub,hub));
for(const id of ['osd-hub-filter','osd-state-filter','osd-search'])
  $(id).addEventListener(id==='osd-search'?'input':'change',renderIssues);
function renderSummary(){
  const out=$('osd-summary');out.replaceChildren();
  for(const [i,hub] of HUBS.entries()){
    const group=issues.filter(row=>row.hub===i);
    const count=group.filter(row=>row.newIssue).length;
    const card=node('button','','osd-hub-card'+(i===0?' osd-own':''));
    card.type='button';card.append(node('strong',hub),node('span',String(count),'osd-hub-new'),node('small','New / Unpicked · '+group.length+' total'));
    card.addEventListener('click',()=>{
      $('osd-hub-filter').value=hub;$('osd-state-filter').value='new';
      tabsSelect('monitor');renderIssues();$('osd-issues').scrollIntoView({behavior:'smooth',block:'start'});
    });out.append(card);
  }
}
function issueDetail(label,value){
  const wrap=node('div');wrap.append(node('small',label),node('span',value));return wrap;
}
function renderIssues(){
  const hub=$('osd-hub-filter').value,mode=$('osd-state-filter').value,query=lower($('osd-search').value);
  const matches=issues.filter(x=>{
    if(hub!=='all'&&x.hub!==hubIndex(hub))return false;
    if(mode==='new'&&!x.newIssue)return false;
    if(mode==='active'&&x.closed)return false;
    return !query||[x.id,x.cid,...[4,7,9,10,11,16,26].map(i=>x.data[i]||'')].some(s=>lower(s).includes(query));
  });
  $('osd-results-count').textContent=matches.length+' issue'+(matches.length===1?'':'s');
  const out=$('osd-issues');out.replaceChildren();
  if(!lastCheck||!matches.length){
    out.append(node('p',lastCheck?'No issues match this filter.':'Connect and click Check Now to load issues.','osd-empty'));return;
  }
  for(const x of matches){
    const r=x.data,ours=x.hub===0;
    const card=node('article','','osd-issue'+(x.newIssue?' is-new':'')+(ours?' is-own':''));
    const top=node('div','','osd-issue-top');
    top.append(node('strong',x.cid));
    const badge=node('div','','osd-issue-badges');
    badge.append(node('span',HUBS[x.hub],'osd-pill'+(ours?' own':'')));
    if(x.newIssue)badge.append(node('span','New / Unpicked','osd-pill new'));
    badge.append(node('span',trim(r[26])||'No Ops Status','osd-pill'));top.append(badge);card.append(top);
    const details=node('div','','osd-issue-grid');
    for(const [label,val] of [['Issue ID',x.id],['Raised',r[1]||'—'],['Category',r[9]||'—'],['Subcategory',r[10]||'—'],['Status',r[8]||r[21]||'—'],['Merchant',r[4]||'—']])
      details.append(issueDetail(label,val));
    card.append(details,node('div',r[11]||'No issue details provided.','osd-issue-description'),
      node('p','Layer 1 Response: '+(r[16]||'Not answered yet'),'osd-issue-feedback'));
    if(ours)card.append(issueEditor(x));
    else card.append(node('p','Read only: updates for this hub belong to its authorized team.','osd-row-note'));
    out.append(card);
  }
}
function issueEditor(issue){
  const r=issue.data,section=node('div','','osd-issue-actions');
  const fields=node('div','','osd-inline-fields');
  const qLabel=node('label','Layer 1 Response (Q)'),q=document.createElement('textarea');
  q.value=r[16]||'';q.rows=2;q.maxLength=2000;qLabel.append(q);
  const aLabel=node('label','Ops Status (AA)'),status=document.createElement('select');
  for(const v of STATUSES)status.add(new Option(v,v));
  status.value=STATUSES.includes(r[26])?r[26]:'Pending';aLabel.append(status);
  fields.append(qLabel,aLabel);section.append(fields);
  const actions=node('div','','osd-row-buttons');
  const pick=node('button','Pick / In Progress','btn btn-light'),save=node('button','Save Update','btn btn-primary');
  pick.type=save.type='button';pick.hidden=!issue.newIssue;
  const info=node('p','','osd-row-note');info.setAttribute('role','status');
  async function commit(response,ops){
    if(!connected()){info.textContent='Reconnect Google first.';return;}
    if(!trim(response)){info.textContent='Layer 1 Response cannot be empty.';info.dataset.tone='error';return;}
    if(!STATUSES.includes(ops)){info.textContent='Status not allowed by Sheet validation.';info.dataset.tone='error';return;}
    if(!confirm('Save '+issue.cid+' in Active row '+issue.row+'?'))return;
    busy=true;controls();pick.disabled=save.disabled=true;
    try{
      const latest=(await getValues('Active','A'+issue.row+':AA'+issue.row))[0]||[];
      if(trim(latest[0])!==issue.id||cidKey(latest[3])!==issue.cid||hubIndex(latest[7])!==0||
        trim(latest[16])!==trim(r[16])||trim(latest[26])!==trim(r[26]))
        throw new Error('Issue changed in Sheet. Click Check Now before updating.');
      const pos=issue.row-1;
      await api(':batchUpdate',{requests:[
        {updateCells:{start:{sheetId:ACTIVE_ID,rowIndex:pos,columnIndex:16},rows:[{values:[{userEnteredValue:{stringValue:trim(response)}}]}],fields:'userEnteredValue'}},
        {updateCells:{start:{sheetId:ACTIVE_ID,rowIndex:pos,columnIndex:26},rows:[{values:[{userEnteredValue:{stringValue:ops}}]}],fields:'userEnteredValue'}}
      ]},'POST');
      r[16]=trim(response);r[26]=ops;issue.newIssue=false;issue.closed=closed(r);
      q.value=r[16];status.value=ops;pick.hidden=true;
      info.textContent='Saved to Active Q / AA.';info.dataset.tone='success';renderSummary();
    }catch(err){info.textContent=err.message;info.dataset.tone='error'}
    finally{busy=false;controls();pick.disabled=save.disabled=false}
  }
  pick.addEventListener('click',()=>commit('Checking Bhai','In progress'));
  save.addEventListener('click',()=>commit(q.value,status.value));
  actions.append(pick,save);section.append(actions,info);return section;
}
async function checkNow(){
  if(busy||!connected()){message('Connect Google Sheet first.','error');return;}
  busy=true;controls();
  try{
    const meta=await api('?fields='+encodeURIComponent('sheets(properties(sheetId,title,gridProperties(rowCount)))'));
    const active=meta.sheets?.find(x=>x.properties?.title==='Active')?.properties;
    if(active?.sheetId!==ACTIVE_ID)throw new Error('Active tab was changed.');
    const rows=await getValues('Active','A1:AA'+(active.gridProperties?.rowCount||1888));
    if(rows[0]?.[3]!=='Consignment ID'||rows[0]?.[7]!=='Concern Hub')throw new Error('Active sheet header changed.');
    issues=parseActive(rows);lastCheck=Date.now();
    $('osd-last-check').textContent='Last checked: '+new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dhaka',dateStyle:'medium',timeStyle:'short'}).format(new Date(lastCheck));
    renderSummary();renderIssues();
    message('Checked '+issues.length+' issues from six Moulvibazar hubs.','success');
  }catch(err){message('Check failed: '+err.message,'error')}
  finally{busy=false;controls()}
}
$('osd-check').addEventListener('click',checkNow);
