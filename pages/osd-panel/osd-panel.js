/* OSD Division - Sylhet · safe browser-only Google Sheets client.
   Picks issues for all 24 division hubs. Complaints remain available for the original six hubs and your configured hub; your configured hub has manual issue updates. */
const config=window.ADPanelSettings.get();
const SHEET_ID=window.ADPanelSettings.sheetId(config.osdSheet);
const DIRECTORY_ID=window.ADPanelSettings.sheetId(config.directorySheet);
const HUBS=['Moulvibazar-Barlekha','Maulvibazar-Sadar','Moulvibazar-Rajnagar','Moulvibazar-Kulaura','Moulvibazar-Sreemangal','Moulvibazar-Kamalganj'];
const MOULVIBAZAR_HUBS=HUBS.slice();
const clusters={
  Moulvibazar:MOULVIBAZAR_HUBS,
  Sylhet:['Beanibazar','Gowainghat','Jaintiapur','Kanaighat','Sadar'].map(h=>'Sylhet-'+h),
  Surma:['Bishwanath','Dakshin Surma','Fenchuganj','Golapganj','Osmaninagar'].map(h=>'Sylhet-'+h),
  Habiganj:['Chunarughat','Madhabpur','Nabiganj','Sadar'].map(h=>'Habiganj-'+h),
  Sunamganj:['Chhatak','Derai','Jagannathpur','Sadar'].map(h=>'Sunamganj-'+h)
};
HUBS.splice(0,HUBS.length,...Object.values(clusters).flat());
let scope='Division',owners=new Map(),people=new Map(),draft='',issueDraft='';
const inScope=i=>scope==='Division'||clusters[scope].includes(HUBS[i]);
const clusterOf=i=>Object.keys(clusters).find(c=>clusters[c].includes(HUBS[i]));
let ACTIVE_ID=null, OPS_ID=null,structureReady=false;
const STATUSES=['Pending','In progress','Completed','Not possible','Critical issue'];
const FINAL_RESPONSES=['Delivered','Return','Paid Return','Price Change','Partial','Exchange'];
const VALIDATIONS=['Valid','Invalid','Duplicate','No proper info'];
const SCOPE='https://www.googleapis.com/auth/spreadsheets';
const $=id=>document.getElementById(id);
const trim=v=>String(v??'').trim();
const lower=v=>trim(v).toLowerCase();
const key=v=>lower(v).replace(/[^a-z0-9]/g,'');
const cidKey=v=>trim(v).toUpperCase();
const hubKey=v=>lower(v).replace(/^maulvibazar/,'moulvibazar').replace(/\s+/g,'');
const hubIndex=v=>HUBS.findIndex(h=>hubKey(h)===hubKey(v));
const OWN=HUBS[hubIndex(config.hub)]||'';
const COMPLAINT_HUBS=[...new Set([...MOULVIBAZAR_HUBS,...(OWN?[OWN]:[])])];
const canPick=issue=>Number.isInteger(issue.hub)&&issue.hub>=0&&issue.hub<HUBS.length;
const node=(tag,value='',cls='')=>{const n=document.createElement(tag);n.textContent=value;if(cls)n.className=cls;return n};
const notify=(id,value='',tone='')=>{const n=$(id);n.textContent=value;n.dataset.tone=tone};
const settings={clientId:config.clientId};
const configured=()=>Boolean(SHEET_ID&&settings.clientId&&OWN);
$('osd-workspace-hub').textContent=OWN||'Configure your Sylhet Division hub';
const sourceLink=$('osd-source-link');
sourceLink.hidden=!SHEET_ID;
if(SHEET_ID)sourceLink.href='https://docs.google.com/spreadsheets/d/'+SHEET_ID+'/edit';
let busy=false,issues=[],lastCheck=0;
const auth=window.ADGoogleSheetsAuth.create({
  clientId:()=>settings.clientId,
  scope:SCOPE,
  onChange:state=>{
    controls();
    if(!state.connected&&state.error)message(state.error,'error');
  }
});
let csvRows=[],csvName='',csvColumns={cid:'',merchant:''},parcels=new Map(),conflicts=new Set(),csvDb=null,categoryMap=new Map(),opsRows=[],opsGridRows=5000;
let csvImportSequence=0;
const connected=()=>auth.valid();
function controls(){
  $('osd-copy-division').disabled=busy||!lastCheck;
  $('osd-copy-scope').disabled=busy||!lastCheck||!draft;
  $('osd-copy-all-issues').disabled=busy||!lastCheck||!issueDraft;
  $('cid-parts').inert=busy;
  $('osd-connect').disabled=busy||auth.pending||!configured();
  $('osd-connect').textContent=auth.pending?'Connecting…':connected()?'✓ Google Connected · Reconnect':'Connect Google Sheet';
  $('osd-check').disabled=busy||auth.pending||!connected()||!structureReady;
  $('osd-check').textContent=busy?'Working…':'↻ Check Now';
  $('osd-submit-complaint').disabled=busy||!connected()||!structureReady||!categoryMap.size;
  for(const button of $('osd-issues').querySelectorAll('.osd-pick-other'))
    button.disabled=busy||!connected();
}
function message(text,tone=''){
  notify('osd-connection',text,tone);
}
async function api(path,body=null,method='GET',sheetId=SHEET_ID){
  if(!configured()||!sheetId)throw new Error('Configure OSD Sheet, hub and Google OAuth Client ID in main Settings.');
  if(!connected())throw new Error('Google session expired. Connect again.');
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+sheetId+path,{
    method,headers:{Authorization:'Bearer '+auth.token(),...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  });
  const data=await res.json().catch(()=>({}));
  if(res.status===401){auth.invalidate();controls();throw new Error('Google session expired or was revoked. Click Reconnect.')}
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
  structureReady=false;
  for(const name of ['Active','Ops Issues','Ops Lists']){
    if(!tabs.has(name))throw new Error(name+' tab is missing from the configured OSD Sheet.');
  }
  opsGridRows=tabs.get('Ops Issues').gridProperties?.rowCount||5000;
  const [a,o]=await Promise.all([getValues('Active','A1:AB1'),getValues('Ops Issues','A1:H1')]);
  for(const [col,header] of [[0,'Issue ID'],[3,'Consignment ID'],[7,'Concern Hub'],[16,'Layer 1 Response (HUB Incharge)'],[19,'Final Response'],[26,'Ops Status'],[27,'Validation']])
    if(trim(a[0]?.[col])!==header)throw new Error('Active header changed: '+header);
  for(const [col,header] of [[2,'Consignment ID'],[3,'Merchant Name'],[4,'Issue Category'],[5,'Issue Sub Category'],[6,'HUB Feedback'],[7,'HUB Name']])
    if(trim(o[0]?.[col])!==header)throw new Error('Ops Issues header changed: '+header);
  ACTIVE_ID=tabs.get('Active').sheetId;
  OPS_ID=tabs.get('Ops Issues').sheetId;
  structureReady=true;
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
async function finishGoogleConnection(){
  await verifyStructure();
  await loadCategories();
  message('Connected to OSD Division - Sylhet.','success');
  // Preserve chosen Hub/Status filters while refreshing today's live sheet.
  await checkNow();
}
function connect(){
  if(!configured()){
    $('osd-settings').open=true;
    message('Configure your OSD Sheet, Sylhet Division hub and Google OAuth Client ID in main Settings.','error');
    return;
  }
  message('Connecting to Google…');
  // Start the OAuth request synchronously from this button click, not after an await.
  const request=auth.connect({interactive:true,force:true});
  void request.then(async ok=>{
    if(!ok){message(auth.error||'Reconnect required.','error');return;}
    try{await finishGoogleConnection();}
    catch(err){message(err.message,'error');}
  }).catch(err=>message(err.message,'error'));
}
function restoreGoogleSession(){
  if(!configured()){
    $('osd-settings').open=true;
    message('Configure your OSD Sheet, Sylhet Division hub and Google OAuth Client ID in main Settings.','error');
    return;
  }
  // Same-tab refresh and dashboard navigation reuse an unexpired session token.
  // Expiry, revoked access or blocked storage may require a user gesture.
  void auth.connect({interactive:false}).then(async ok=>{
    if(!ok){message('Google session needs your approval. Click Connect Google Sheet.','error');return;}
    try{await finishGoogleConnection();}
    catch(err){message(err.message,'error');}
  }).catch(err=>message(err.message,'error'));
}
window.addEventListener('load',restoreGoogleSession);
$('osd-connect').addEventListener('click',connect);
function closed(r){
  return [8,21,26].some(i=>['completed','solved','resolved','closed'].includes(lower(r[i])));
}
function unpicked(r){return !closed(r)&&!trim(r[16])}
function parseActive(rows){
  return rows.slice(1).map((r,i)=>({row:i+2,data:r,hub:hubIndex(r[7]),id:trim(r[0]),cid:cidKey(r[3]),newIssue:unpicked(r),closed:closed(r)}))
    .filter(x=>x.hub!==-1&&x.id&&x.cid);
}
function positionIssueList(){
  const monitor=$('osd-panel-monitor'),overview=$('osd-overview');
  const single=$('osd-hub-filter').value!=='all';
  if(single&&monitor.nextElementSibling!==overview)overview.before(monitor);
  if(!single&&overview.nextElementSibling!==monitor)overview.after(monitor);
}
function tabsSelect(name){
  const complaint=name==='complaint';
  $('osd-filter-tools').hidden=complaint;
  $('osd-overview').hidden=complaint;
  $('osd-panel-monitor').hidden=complaint;$('osd-panel-complaint').hidden=!complaint;
  if(!complaint)positionIssueList();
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
for(const hub of HUBS){
  $('osd-hub-filter').add(new Option(hub,hub));
  if(COMPLAINT_HUBS.includes(hub))$('osd-own-hub').add(new Option(hub,hub,hub===OWN,hub===OWN));
}
for(const id of ['osd-hub-filter','osd-search'])
  $(id).addEventListener(id==='osd-search'?'input':'change',renderIssues);
$('osd-state-filter').addEventListener('change',()=>{
  renderSummary();
  renderIssues();
});
/* Copying a reminder never writes to the tracker. */
function scopedText(list,hub){
  const lines=i=>list.filter(x=>x.hub===i).map(x=>x.cid).join('\n');
  if(hub!=='all')return lines(hubIndex(hub));
  const blocks=[];
  HUBS.forEach((name,i)=>{
    if(!inScope(i))return;
    const ids=lines(i);
    if(ids)blocks.push('*'+name+'*\n'+ids);
  });
  return blocks.join('\n\n');
}
function hubIssueText(items){
  return items.map(issue=>{
    const detail=trim(issue.data[11])||trim(issue.data[10])||trim(issue.data[9])||'\u2014';
    return 'Hub: '+HUBS[issue.hub]+'\nCID: '+issue.cid+'\nIssue: '+detail;
  }).join('\n\n');
}
// Keep issues grouped by hub while preserving each issue's hub, CID and details.
function scopedIssueText(list,hub){
  return HUBS.map((name,i)=>{
    if(!inScope(i)||(hub!=='all'&&i!==hubIndex(hub)))return '';
    return hubIssueText(list.filter(issue=>issue.hub===i));
  }).filter(Boolean).join('\n\n');
}
// These are conservative batch sizes, not WhatsApp limits.
function cidParts(text){
  const parts=[];
  let part=null,heading='';
  for(const line of text.split('\n')){
    if(!line)continue;
    if(line.startsWith('*')&&line.endsWith('*')){heading=line;continue}
    const prefix=part&&part.heading===heading?'':heading+'\n';
    if(!part||part.count>=50||part.text.length+2+prefix.length+line.length>1000){
      part={text:'',heading:'',count:0,last:''};parts.push(part);
    }
    if(part.heading!==heading){
      part.text+=(part.text?'\n\n':'')+heading;
      part.heading=heading;
    }
    part.text+=(part.text?'\n':'')+line;
    part.count++;part.last=line;
  }
  return parts;
}
function renderCidParts(text,area){
  const box=$('cid-parts'),root=$('cid-parts-list'),parts=cidParts(text);
  box.hidden=!parts.length;root.replaceChildren();
  notify('cid-parts-feedback','');
  if(!parts.length)return;
  const count=parts.reduce((n,p)=>n+p.count,0);
  $('cid-parts-title').textContent='WhatsApp · '+area+' · '+count+' CIDs · '+parts.length+' part'+(parts.length===1?'':'s');
  $('cid-txt').onclick=()=>{
    if(busy)return;
    const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;
    link.download='OSD-'+area.replace(/[^a-z0-9]+/gi,'-')+'-'+count+'-CIDs.txt';
    document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
  parts.forEach((part,i)=>{
    const button=node('button'),label='Copy '+(i+1)+'/'+parts.length+' · '+part.count+' CIDs';
    const title=node('strong',label);
    button.type='button';button.append(title,node('small','Last CID · '+part.last));
    button.onclick=async()=>{
      if(busy)return;
      button.disabled=true;
      try{
        const ok=await copyText(part.text,'Part '+(i+1)+'/'+parts.length,'cid-parts-feedback');
        if(ok){button.dataset.done='true';title.textContent='✓ '+label}
      }finally{button.disabled=false}
    };
    root.append(button);
  });
}
async function copyText(textValue,label,statusId='osd-copy-status'){
  if(!textValue){
    notify(statusId,'No new/unpicked issues to copy.');return;
  }
  let success=false;
  try{
    if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(textValue);
      success=true;
    }
  }catch{} // Browser iframes can deny Clipboard API; use legacy fallback.
  if(!success){
    const input=document.createElement('textarea');
    input.value=textValue;input.setAttribute('readonly','');
    input.style.position='fixed';input.style.opacity='0';
    document.body.append(input);input.focus();input.select();
    try{success=document.execCommand('copy');}catch{}
    input.remove();
  }
  if(success){
    notify(statusId,label+' copied. Paste into your group.','success');
  }else{
    // Browsers denying clipboard still let the user copy from a prompt manually.
    notify(statusId,'Browser blocked auto-copy; use Ctrl+C in the opened dialog.','error');
    prompt('Copy this OSD message and paste into your group:',textValue);
  }
  return success;
}
function readRoster(cols){
  const names=new Map();
  if(!['Hub Name','Name','Job Status','In-Charge Type'].every((h,i)=>lower(cols[i]?.[0]?.[0]).startsWith(lower(h))))throw Error('Directory columns changed');
  cols[0].forEach(([hub],i)=>{
    const k=hubIndex(hub),name=trim(cols[1][i]?.[0]);
    if(k<0||!name||lower(cols[2][i]?.[0])!=='active'||lower(cols[3][i]?.[0])!=='ob')return;
    if(!names.has(k))names.set(k,new Set());
    names.get(k).add(name);
  });
  return names;
}
async function loadRoster(){
  const query=new URLSearchParams();
  for(const col of ['C','E','L','N'])query.append('ranges',"'In-charge Data (All)'!"+col+'1:'+col);
  if(!DIRECTORY_ID)return new Map();
  const response=await api('/values:batchGet?'+query,null,'GET',DIRECTORY_ID);
  return readRoster(response.valueRanges.map(r=>r.values||[]));
}
function setRoster(names){
  people=names;owners.clear();
  for(const [i,options] of names){
    let saved='';
    try{saved=localStorage.getItem('osdOwner:'+HUBS[i])}catch{}
    if(options.has(saved))owners.set(i,saved);
    else if(options.size===1)owners.set(i,[...options][0]);
  }
  $('directory-state').textContent=names.size?names.size+' / 24 hubs with active outbound staff. Confirm the duty owner for shared hubs. Choices stay on this device.':'Directory unavailable. Copying issues is still available.';
}
function showOwners(){
  const root=$('owner-list');root.replaceChildren();
  HUBS.forEach((hub,i)=>{
    if(!inScope(i))return;
    const label=node('label',hub),choice=node('select');
    choice.add(new Option('Choose in-charge…',''));
    for(const name of people.get(i)||[])choice.add(new Option(name,name));
    choice.value=owners.get(i)||'';choice.disabled=!people.has(i);
    choice.onchange=()=>{
      owners.set(i,choice.value);
      try{localStorage.setItem('osdOwner:'+hub,choice.value)}catch{}
      renderSummary();renderIssues();
    };
    label.append(choice);root.append(label);
  });
}
function showScopes(){
  const root=$('division-scopes');root.replaceChildren();
  for(const [name,hubs] of Object.entries({Division:HUBS,...clusters})){
    const list=issues.filter(x=>hubs.includes(HUBS[x.hub])&&x.newIssue);
    const b=node('button');b.type='button';b.setAttribute('aria-pressed',String(name===scope));
    b.append(node('strong',name+' · '+hubs.length),node('small',lastCheck?list.length+' unpicked · '+new Set(list.map(x=>x.hub)).size+' hubs':'Awaiting check'));
    b.onclick=()=>{
      scope=name;
      const select=$('osd-hub-filter');select.replaceChildren(new Option('All hubs in scope','all'));
      for(const hub of hubs)select.add(new Option(hub,hub));
      $('osd-search').value='';tabsSelect('monitor');renderSummary();renderIssues();
    };
    root.append(b);
  }
  showOwners();
}
function refreshCopyButtons(list){
  const hub=$('osd-hub-filter').value,all=hub==='all';
  const area=all?(scope==='Division'?'Sylhet Division':scope+' Cluster'):hub;
  const filter=$('osd-state-filter');
  const label=filter.selectedOptions[0].textContent.trim()+(trim($('osd-search').value)?' · Search results':'');
  draft=lastCheck?scopedText(list,hub):'';
  issueDraft=lastCheck?scopedIssueText(list,hub):'';
  renderCidParts(draft,area);
  $('osd-export-scope').textContent='Copying · '+area+' · '+label+' · '+(lastCheck?list.length+' issues':'Check Now to load');
  $('osd-division-report').hidden=!lastCheck;
  if(lastCheck)drawDivision($('osd-division-image'),list,hub,label,$('osd-last-check').textContent);
  $('osd-copy-division').title=area+' · '+label;
  const universal=$('osd-copy-scope'),selected=$('osd-copy-selected-hub');
  universal.disabled=busy||!draft;
  universal.title=area+' · '+label;
  universal.onclick=()=>{if(!busy&&draft)void copyText(draft,area,'osd-division-feedback')};
  const allIssues=$('osd-copy-all-issues');
  allIssues.disabled=busy||!lastCheck||!issueDraft;
  allIssues.title=area+' · '+label;
  allIssues.onclick=()=>{if(!busy&&lastCheck&&issueDraft)void copyText(issueDraft,area+' issues','osd-division-feedback')};
  selected.hidden=all;selected.disabled=all||!draft;
  selected.textContent='Copy CID · '+hub;
  selected.onclick=()=>void copyText(draft,hub);
  const selectedIssue=$('osd-copy-selected-issue');
  const selectedIssueText=lastCheck&&!all?hubIssueText(list):'';
  selectedIssue.hidden=all;
  selectedIssue.disabled=!selectedIssueText;
  selectedIssue.textContent='Copy Issue \u00b7 '+hub;
  selectedIssue.onclick=()=>void copyText(selectedIssueText,hub+' issues');
  const root=$('hub-copy-list');root.replaceChildren();
  if(lastCheck&&all){
    HUBS.forEach((name,i)=>{
      if(!inScope(i))return;
      const content=scopedText(list,name);
      if(!content)return;
      const button=node('button','Copy CID · '+name,'btn btn-light');
      button.type='button';
      button.onclick=()=>void copyText(content,name);
      const issueButton=node('button','Copy Issue \u00b7 '+name,'btn btn-light');
      const issueContent=hubIssueText(list.filter(issue=>issue.hub===i));
      issueButton.type='button';
      issueButton.onclick=()=>void copyText(issueContent,name+' issues');
      const group=node('div','','osd-hub-copy-actions');
      group.append(button,issueButton);
      root.append(group);
    });
  }
  notify('osd-copy-status','');notify('osd-division-feedback','');
}
function drawDivision(canvas,rows,hub,label,stamp){
  const counts=HUBS.map(()=>0);
  for(const row of rows)counts[row.hub]++;
  const total=counts.reduce((a,b)=>a+b,0);
  const groups=Object.entries(clusters).map(([name,hubs])=>{
    const values=hubs.map(h=>counts[HUBS.indexOf(h)]);
    return {name,hubs,values,total:values.reduce((a,b)=>a+b,0)};
  });
  const single=hub!=='all',full=!single&&scope==='Division';
  const cluster=single?clusterOf(hubIndex(hub)):scope;
  const names=single?[hub]:clusters[cluster];
  const height=full?1256:286+names.length*70;
  canvas.width=2400;canvas.height=height*2;
  const ctx=canvas.getContext('2d');
  ctx.scale(2,2);
  const ink='#112e43',teal='#006d68',muted='#496476',white='#ffffff';
  function rect(x,y,w,h,bg,r=0){
    ctx.fillStyle=bg;ctx.beginPath();
    if(r&&ctx.roundRect)ctx.roundRect(x,y,w,h,r);
    else ctx.rect(x,y,w,h);
    ctx.fill();
  }
  function txt(v,x,y,size,color=ink,bold=false,right=false,width=510){
    ctx.fillStyle=color;ctx.font=(bold?'700 ':'500 ')+size+'px Arial, sans-serif';
    ctx.textAlign=right?'right':'left';ctx.textBaseline='middle';
    ctx.fillText(String(v),x,y,width);
  }
  rect(0,0,1200,height,'#eaf1f5');
  rect(0,0,1200,164,ink);
  rect(36,35,8,90,'#f9c348',4);
  txt('SYLHET DIVISION    /    OSD',66,49,24,'#91e3d9',true);
  txt(label,64,105,44,white,true,false,740);
  txt(total,1158,68,64,'#ffcf62',true,true,320);
  if(!full){
    txt(single?'issues at this hub':'issues across '+names.length+' hubs',1158,123,23,white,false,true,370);
    rect(32,188,1136,70*names.length,white,14);
    names.forEach((name,i)=>{
      const y=188+i*70;
      if(i%2)rect(40,y,1120,70,'#f1f6f9',8);
      txt(name,62,y+35,30,ink,true,false,920);
      txt(counts[hubIndex(name)],1136,y+35,32,teal,true,true,140);
    });
    txt(stamp+' (Dhaka)',34,height-45,22,muted,false,false,730);
    txt(cluster+' Cluster',1166,height-45,24,teal,true,true,390);
    canvas.setAttribute('aria-label',(single?hub:cluster)+' · '+label+' · '+total+' issues');
    return;
  }
  txt('issues across '+counts.filter(Boolean).length+' of '+HUBS.length+' hubs',1158,123,23,white,false,true,370);
  function card(x,y,title,value,items,summary=false){
    const head=summary?teal:ink,h=items.length===6||summary?368:items.length===5?320:272;
    rect(x,y,554,h,white,18);
    rect(x,y,554,66,head,18);rect(x,y+33,554,33,head);
    txt(title,x+22,y+34,27,white,true,false,390);
    txt(value,x+531,y+34,31,'#ffda7a',true,true,110);
    items.forEach(([name,num],i)=>{
      const sy=y+74+i*(summary?57:48);
      if(i%2)rect(x+8,sy,538,summary?57:48,'#f1f6f9',8);
      const cy=sy+(summary?28:24);
      txt(name,x+22,cy,summary?26:25,ink,summary,false,422);
      txt(num,x+531,cy,26,num?teal:muted,true,true,85);
    });
  }
  card(32,188,'Division overview',total,groups.map(g=>[g.name+' Cluster',g.total]),true);
  const places=[[614,188],[32,576],[614,576],[32,916],[614,916]];
  groups.forEach((g,i)=>card(...places[i],g.name+' Cluster',g.total,g.hubs.map((h,k)=>[h,g.values[k]])));
  txt(stamp+' (Dhaka)',34,1222,22,muted,false,false,790);
  txt('5 CLUSTERS   /   24 HUBS',1166,1222,20,muted,true,true,340);
  canvas.setAttribute('aria-label',label+' · '+total+' issues · '+stamp);
}
function divisionPNG(){
  return new Promise((resolve,reject)=>$('osd-division-image').toBlob(blob=>blob?resolve(blob):reject(Error('PNG unavailable')),'image/png'));
}
$('osd-copy-division').onclick=async()=>{
  if(busy||!lastCheck)return;
  try{
    if(!navigator.clipboard?.write||!window.ClipboardItem)throw Error('Image clipboard unavailable');
    await navigator.clipboard.write([new ClipboardItem({'image/png':divisionPNG()})]);
    notify('osd-division-feedback','Overview image copied. Paste it into your group.','success');
  }catch{
    $('osd-division-report').open=true;
    notify('osd-division-feedback','Image copy blocked. Use Download PNG below to share the image.','error');
  }
};
$('osd-download-division').onclick=async()=>{
  if(!lastCheck||busy)return;
  try{
    const url=URL.createObjectURL(await divisionPNG()),a=document.createElement('a');
    a.href=url;a.download='Sylhet-OSD-'+lastCheck+'.png';document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }catch{notify('osd-division-feedback','PNG export failed. Refresh and try again.','error')}
};
function renderSummary(){
  showScopes();
  const out=$('osd-summary');out.replaceChildren();
  const filter=$('osd-state-filter'),mode=filter.value;
  const label=filter.selectedOptions?.[0]?.textContent?.trim()||
    ({new:'New / Unpicked',all:'All Issues',pending:'Pending',in_progress:'In Progress',
      completed:'Completed',not_possible:'Not Possible',critical_issue:'Critical Issue',
      active:'Not Completed / Open'})[mode]||mode;
  notify('osd-division-feedback','');
  $('osd-overview-status').textContent='Showing '+label+' · '+scope+' · hub totals before search';
  for(const [i,hub] of HUBS.entries()){
    if(!inScope(i))continue;
    const group=issues.filter(row=>row.hub===i);
    const shown=group.filter(row=>matchesIssueStatus(row,mode)).length;
    const fresh=group.filter(row=>row.newIssue).length;
    const card=node('button','','osd-hub-card'+(HUBS[i]===OWN?' osd-own':''));
    card.type='button';
    card.append(node('strong',hub),node('small',clusterOf(i)+' · '+(owners.get(i)||'Choose in-charge')),
      node('span',String(shown),'osd-hub-new'),
      node('small',label+' · '+group.length+' total · '+fresh+' new'));
    card.title=hub+': '+shown+' '+label+' issue(s)';
    card.addEventListener('click',()=>{
      // Hub selection preserves the user's chosen Issue Status filter.
      $('osd-hub-filter').value=hub;
      tabsSelect('monitor');renderIssues();$('osd-issues').scrollIntoView({behavior:'smooth',block:'start'});
    });out.append(card);
  }
}
function issueDetail(label,value){
  const wrap=node('div');wrap.append(node('small',label),node('span',value));return wrap;
}
/* Status filtering uses the exact Ops Status (AA) value for named statuses;
   All Issues is never reduced to only unpicked issues. */
function matchesIssueStatus(issue,filter){
  if(filter==='all')return true;
  if(filter==='new')return issue.newIssue;
  if(filter==='active')return !issue.closed;
  const value=lower(issue.data[26]).replace(/\s+/g,'_');
  return ['pending','in_progress','completed','not_possible','critical_issue'].includes(filter)
    &&value===filter;
}
function renderIssues(){
  positionIssueList();
  const hub=$('osd-hub-filter').value,mode=$('osd-state-filter').value,query=lower($('osd-search').value);
  const matches=issues.filter(x=>{
    if(!inScope(x.hub))return false;
    if(hub!=='all'&&x.hub!==hubIndex(hub))return false;
    if(!matchesIssueStatus(x,mode))return false;
    return !query||[x.id,x.cid,...[4,7,9,10,11,16,19,26,27].map(i=>x.data[i]||'')].some(s=>lower(s).includes(query));
  });
  $('osd-results-count').textContent=matches.length+' issue'+(matches.length===1?'':'s');
  refreshCopyButtons(matches);
  const out=$('osd-issues');out.replaceChildren();
  if(!lastCheck||!matches.length){
    out.append(node('p',lastCheck?'No issues match this filter.':'Connect and click Check Now to load issues.','osd-empty'));return;
  }
  for(const x of matches){
    const r=x.data,ours=HUBS[x.hub]===OWN;
    const card=node('article','','osd-issue'+(x.newIssue?' is-new':'')+(ours?' is-own':''));
    const top=node('div','','osd-issue-top');
    top.append(node('strong',x.cid),node('small',clusterOf(x.hub)+' · '+(owners.get(x.hub)||'Hub in-charge')));
    const badge=node('div','','osd-issue-badges');
    badge.append(node('span',HUBS[x.hub],'osd-pill'+(ours?' own':'')));
    if(x.newIssue)badge.append(node('span','New / Unpicked','osd-pill new'));
    badge.append(node('span',trim(r[26])||'No Ops Status','osd-pill'));top.append(badge);card.append(top);
    const details=node('div','','osd-issue-grid');
    for(const [label,val] of [['Issue ID',x.id],['Raised',r[1]||'—'],['Category',r[9]||'—'],['Subcategory',r[10]||'—'],['Status',r[8]||r[21]||'—'],['Merchant',r[4]||'—'],['Final Response',r[19]||'Not set'],['Validation',r[27]||'Invalid (default)']])
      details.append(issueDetail(label,val));
    card.append(details,node('div',r[11]||'No issue details provided.','osd-issue-description'),
      node('p','Layer 1 Response: '+(r[16]||'Not answered yet'),'osd-issue-feedback'));
    if(ours)card.append(issueEditor(x));
    {
      const actions=node('div','','osd-issue-actions');
      const copy=node('button','Copy CID','btn btn-light');
      copy.type='button';
      copy.addEventListener('click',()=>void copyText(x.cid,'CID'));
      const buttons=node('div','','osd-row-buttons');
      if(!ours&&x.newIssue&&canPick(x)){
        const pick=node('button','Pick / In Progress','btn btn-primary osd-pick-other');
        pick.type='button';pick.disabled=busy||!connected();
        pick.addEventListener('click',()=>void pickOtherIssue(x));
        buttons.append(pick);
      }
      buttons.append(copy);
      actions.append(buttons);
      card.append(actions);
    }
    out.append(card);
  }
}
async function readActiveIssue(issue){
  const latest=(await getValues('Active','A'+issue.row+':AB'+issue.row))[0]||[];
  if(trim(latest[0])!==issue.id||cidKey(latest[3])!==issue.cid||hubIndex(latest[7])!==issue.hub)
    throw new Error('This issue changed in Sheet. Click Check Now before updating.');
  return latest;
}
async function writeActiveIssue(issue,changes){
  if(!structureReady||ACTIVE_ID===null)throw Error('Verify the configured OSD Sheet first.');
  if(!canPick(issue))throw Error("Unknown hub");
  // Other hubs may only use the existing Pick action, not manual response edits.
  if(HUBS[issue.hub]!==OWN&&(Object.keys(changes).length!==2||changes[16]!=='Hub Informed'||changes[26]!=='In progress'))
    throw Error("Only Pick is available for this hub");
  await api(':batchUpdate',{requests:Object.entries(changes).map(([column,value])=>({
    updateCells:{
      start:{sheetId:ACTIVE_ID,rowIndex:issue.row-1,columnIndex:Number(column)},
      rows:[{values:[{userEnteredValue:{stringValue:value}}]}],
      fields:'userEnteredValue'
    }
  }))},'POST');
  Object.assign(issue.data,changes);
  issue.newIssue=unpicked(issue.data);issue.closed=closed(issue.data);
  renderSummary();renderIssues();
}
async function pickOtherIssue(issue){
  if(!canPick(issue)||busy||!connected()||!issue.newIssue)return;
  busy=true;controls();
  try{
    const latest=await readActiveIssue(issue);
    if(!unpicked(latest)||trim(latest[26])!==trim(issue.data[26]))
      throw new Error('This issue changed in Sheet. Click Check Now before picking.');
    await writeActiveIssue(issue,{16:'Hub Informed',26:'In progress'});
    message('Picked '+issue.cid+' for '+HUBS[issue.hub]+' · Hub Informed.','success');
  }catch(err){message('Pick failed for '+issue.cid+': '+err.message,'error')}
  finally{busy=false;controls()}
}
/* Selection defaults are used only for blank cells; preexisting values are preserved. */
function issueEditor(issue){
  const r=issue.data,section=node('div','','osd-issue-actions');
  const fields=node('div','','osd-inline-fields');
  const qLabel=node('label','Layer 1 Response (Q)'),q=document.createElement('textarea');
  q.value=r[16]||'';q.rows=2;q.maxLength=2000;qLabel.append(q);
  const statusLabel=node('label','Ops Status (AA)'),status=document.createElement('select');
  for(const v of STATUSES)status.add(new Option(v,v));
  if(trim(r[26])&&!STATUSES.includes(r[26]))status.add(new Option('Existing: '+r[26],r[26]));
  status.value=trim(r[26])||'Pending';statusLabel.append(status);

  const finalLabel=node('label','Final Response (T)'),finalSelect=document.createElement('select');
  finalSelect.add(new Option('Select Final Response',''));
  for(const response of FINAL_RESPONSES)finalSelect.add(new Option(response,response));
  if(trim(r[19])&&!FINAL_RESPONSES.includes(r[19]))
    finalSelect.add(new Option('Existing: '+r[19]+' (unchanged)',r[19]));
  finalSelect.value=trim(r[19])||'';finalLabel.append(finalSelect);

  const validationLabel=node('label','Validation (AB)'),validation=document.createElement('select');
  for(const value of VALIDATIONS)validation.add(new Option(value,value));
  if(trim(r[27])&&!VALIDATIONS.includes(r[27]))
    validation.add(new Option('Existing: '+r[27]+' (unchanged)',r[27]));
  validation.value=trim(r[27])||'Invalid';validationLabel.append(validation);
  fields.append(qLabel,statusLabel,finalLabel,validationLabel);section.append(fields);

  const actions=node('div','','osd-row-buttons');
  const pick=node('button','Pick / In Progress','btn btn-light'),save=node('button','Save Update','btn btn-primary');
  pick.type=save.type='button';pick.hidden=!issue.newIssue;
  const info=node('p','','osd-row-note');info.setAttribute('role','status');

  async function commit(next){
    if(busy)return;
    if(!connected()){info.textContent='Reconnect Google first.';info.dataset.tone='error';return;}
    const selected={
      16:trim(next.response),19:trim(next.final),26:trim(next.ops),27:trim(next.validation)
    };
    const old={16:trim(r[16]),19:trim(r[19]),26:trim(r[26]),27:trim(r[27])};
    // A previously saved nonstandard Final Response remains unchanged until changed explicitly.
    if(selected[19]!==old[19]&&!FINAL_RESPONSES.includes(selected[19])){
      info.textContent='Select a valid Final Response.';info.dataset.tone='error';return;
    }
    if(selected[26]!==old[26]&&!STATUSES.includes(selected[26])){
      info.textContent='Select an allowed Ops Status.';info.dataset.tone='error';return;
    }
    if(selected[27]!==old[27]&&!VALIDATIONS.includes(selected[27])){
      info.textContent='Select a valid Validation value.';info.dataset.tone='error';return;
    }
    const updates=[16,19,26,27].filter(index=>selected[index]!==old[index]);
    if(!updates.length){
      info.textContent='No changes to save.';info.dataset.tone='';return;
    }
    if(!confirm('Save '+issue.cid+' in Active row '+issue.row+'?\n'+
      updates.map(i=>({16:'Layer 1 Response (Q)',19:'Final Response (T)',26:'Ops Status (AA)',27:'Validation (AB)'})[i]+': '+(selected[i]||'(blank)')).join('\n')))
      return;
    busy=true;controls();pick.disabled=save.disabled=true;
    try{
      const latest=await readActiveIssue(issue);
      if([16,19,26,27].some(index=>trim(latest[index])!==old[index]))
        throw new Error('This issue changed in Sheet. Click Check Now before updating.');
      await writeActiveIssue(issue,Object.fromEntries(updates.map(index=>[index,selected[index]])));
      message('Saved '+issue.cid+' — '+updates.map(i=>({16:'Q',19:'T',26:'AA',27:'AB'})[i]).join(', ')+'.','success');
    }catch(err){
      info.textContent=err.message;info.dataset.tone='error';
    }finally{busy=false;controls();pick.disabled=save.disabled=false;}
  }

  pick.addEventListener('click',()=>commit({
    response:'Checking Bhai',final:finalSelect.value,ops:'In progress',validation:validation.value
  }));
  save.addEventListener('click',()=>commit({
    response:q.value,final:finalSelect.value,ops:status.value,validation:validation.value
  }));
  actions.append(pick,save);section.append(actions,info);
  return section;
}
async function checkNow(){
  if(busy||!connected()||!structureReady){message('Connect and verify the configured OSD Sheet first.','error');return;}
  busy=true;controls();
  try{
    const meta=await api('?fields='+encodeURIComponent('sheets(properties(sheetId,title,gridProperties(rowCount)))'));
    const active=meta.sheets?.find(x=>x.properties?.title==='Active')?.properties;
    if(active?.sheetId!==ACTIVE_ID)throw new Error('Active tab was changed.');
    const rows=await getValues('Active','A1:AB'+(active.gridProperties?.rowCount||1888));
    if(rows[0]?.[3]!=='Consignment ID'||rows[0]?.[7]!=='Concern Hub')throw new Error('Active sheet header changed.');
    if(![0,16,21,26].every((i,k)=>rows[0][i]===['Issue ID','Layer 1 Response (HUB Incharge)','ISSUE STATUS','Ops Status'][k]))throw Error('Response columns changed.');
    const directory=await loadRoster().catch(()=>new Map());
    setRoster(directory);
    issues=parseActive(rows);lastCheck=Date.now();
    $('osd-last-check').textContent='Last checked: '+new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dhaka',dateStyle:'medium',timeStyle:'short'}).format(new Date(lastCheck));
    renderSummary();renderIssues();
    message('Checked '+issues.length+' issues across Sylhet Division.','success');
  }catch(err){issues=[];lastCheck=0;renderSummary();renderIssues();$('osd-last-check').textContent='Refresh required';message('Check failed: '+err.message,'error')}
  finally{busy=false;controls()}
}
$('osd-check').addEventListener('click',checkNow);


/* CSV Merchant lookup: UTF-8, quoted CSV, commas/semicolons/tabs, persistent IndexedDB. */
const CSV_ALIASES={
  cid:['cid','consignmentid','consignmentno','consignmentnumber','trackingid','trackingnumber','parcelid','awb','consignment'],
  merchant:['merchant','merchantname','merchantshopname','merchantstorename','merchantbusinessname',
    'seller','sellername','shopname','storename','store','sendername','merchantdetails']
};
function parseCsv(raw){
  const source=String(raw).replace(/^\uFEFF/,'').replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/,'');
  const heading=source.split(/\r\n|\r|\n/,1)[0].replace(/"(?:[^"]|"")*"/g,'');
  const delim=[',',';','\t'].reduce((a,b)=>heading.split(b).length>heading.split(a).length?b:a);
  let all=[],row=[],value='',quoted=false,finished=false;
  function finishField(){row.push(value);value='';finished=false}
  function finishRow(){finishField();if(row.some(v=>trim(v)))all.push(row);row=[]}
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(quoted){
      if(ch==='"'){if(source[i+1]==='"'){value+='"';i++}else{quoted=false;finished=true}}
      else value+=ch;
    }else if(ch===delim)finishField();
    else if(ch==='\r'||ch==='\n'){
      finishRow();if(ch==='\r'&&source[i+1]==='\n')i++;
    }else if(finished){if(ch!==' ')throw new Error('Invalid text after a quoted CSV value.')}
    else if(ch==='"'&&!value)quoted=true;
    else value+=ch;
  }
  if(quoted)throw new Error('CSV contains an unclosed quote.');
  finishRow();
  if(all.length<2)throw new Error('CSV must have a header and at least one parcel.');
  if(all.slice(1).some(r=>r.length!==all[0].length))throw new Error('CSV columns do not line up. Check quotes.');
  return all;
}
function chooseColumns(header,previous={}){
  for(const field of ['cid','merchant']){
    const select=$('osd-column-'+field);
    const found=header.map((x,i)=>CSV_ALIASES[field].includes(key(x))?i:-1).filter(i=>i!==-1);
    select.replaceChildren(new Option('Select Column',''),...header.map((x,i)=>new Option(trim(x)||'Column '+(i+1),String(i))));
    select.value=previous[field]!==undefined&&Number(previous[field])<header.length?
      String(previous[field]):found.length===1?String(found[0]):'';
    csvColumns[field]=select.value;
  }
  $('osd-column-picker').hidden=csvColumns.cid!==''&&csvColumns.merchant!=='';
}
function indexParcels(){
  parcels=new Map();conflicts=new Set();
  if(!csvRows.length)return;
  const {cid,merchant}=csvColumns;
  if(cid===''||merchant===''||cid===merchant){
    $('osd-column-picker').hidden=false;
    notify('osd-csv-feedback','Select separate CID and Merchant Name columns.','error');
    lookupMerchant();controls();return;
  }
  for(const row of csvRows.slice(1)){
    const id=cidKey(row[Number(cid)]),name=trim(row[Number(merchant)]);
    if(!id||!name||conflicts.has(id))continue;
    const old=parcels.get(id);
    if(old&&lower(old)!==lower(name)){
      parcels.delete(id);conflicts.add(id);continue;
    }
    parcels.set(id,name);
  }
  notify('osd-csv-feedback',parcels.size+' CID(s) found'+
    (conflicts.size?' · '+conflicts.size+' conflicting merchant records excluded':''),parcels.size?'success':'error');
  lookupMerchant();controls();
}
function openCsvDatabase(){
  if(!csvDb)csvDb=new Promise((resolve,reject)=>{
    const req=indexedDB.open('osd-complaint-csv',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('csv');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  return csvDb;
}
async function storeCsv(){
  if(!parcels.size)return;
  try{
    const db=await openCsvDatabase();
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('csv','readwrite');
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
      tx.objectStore('csv').put({rows:csvRows,name:csvName,columns:csvColumns},'latest');
    });
    notify('osd-csv-stored',csvName+' saved in this browser until a new CSV is uploaded.','success');
  }catch{notify('osd-csv-stored','CSV could not be saved locally; it remains available in this session.','error')}
}
async function restoreCsv(){
  const sequence=csvImportSequence;
  // Prefer the latest Dashboard CSV over any older OSD-specific import.
  try{
    if(window.ADSharedParcelCSV){
      const shared=await window.ADSharedParcelCSV.get();
      if(sequence!==csvImportSequence||csvRows.length)return;
      if(shared?.raw){
        const rows=parseCsv(shared.raw);
        csvRows=rows;csvName=shared.name;
        chooseColumns(csvRows[0]);indexParcels();
        if(parcels.size){
          notify('osd-csv-stored','Loaded Dashboard CSV: '+csvName,'success');
        }else{
          csvRows=[];csvName='';
          notify('osd-csv-stored',
            'Dashboard CSV does not include usable CID + Merchant Name columns. Upload a compatible CSV here.','error');
        }
        return;
      }
    }
  }catch(error){
    notify('osd-csv-stored','Could not read Dashboard CSV: '+error.message,'error');
    return;
  }
  try{
    const db=await openCsvDatabase();
    const data=await new Promise((resolve,reject)=>{
      const req=db.transaction('csv').objectStore('csv').get('latest');
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    if(sequence!==csvImportSequence||!data?.rows?.length||csvRows.length)return;
    csvRows=data.rows;csvName=data.name;
    chooseColumns(csvRows[0],data.columns);
    indexParcels();notify('osd-csv-stored','Restored saved CSV: '+csvName,'success');
  }catch{}
}
async function loadCsv(file){
  if(!file)return;
  const sequence=++csvImportSequence;
  try{
    const rows=parseCsv(await file.text());
    if(sequence!==csvImportSequence)return;
    csvRows=rows;csvName=file.name;
    chooseColumns(csvRows[0]);indexParcels();
    if(parcels.size){
      await storeCsv();
      if(window.ADSharedParcelCSV){
        try{await window.ADSharedParcelCSV.put(file)}
        catch(error){notify('osd-csv-stored','CSV loaded here, but sharing failed: '+error.message,'error')}
      }
    }
  }catch(err){notify('osd-csv-feedback',err.message,'error')}
}
$('osd-csv').addEventListener('change',event=>{
  void loadCsv(event.target.files?.[0]);event.target.value='';
});
for(const field of ['cid','merchant'])$('osd-column-'+field).addEventListener('change',()=>{
  csvColumns[field]=$('osd-column-'+field).value;indexParcels();if(parcels.size)void storeCsv();
});
let merchantCid='', merchantEdited=false;
function lookupMerchant(){
  const cid=cidKey($('osd-cid').value);
  if(cid!==merchantCid){merchantCid=cid;merchantEdited=false;}
  if(merchantEdited)return;
  $('osd-merchant').value=parcels.get(cid)||'';
  if(!cid)notify('osd-merchant-feedback','Enter a CID to auto-fill merchant name.');
  else if(conflicts.has(cid))notify('osd-merchant-feedback','Conflicting merchant names for this CID in CSV. Enter the correct merchant name manually.','error');
  else if(!csvRows.length)notify('osd-merchant-feedback','Upload a parcel CSV or enter merchant name manually.','error');
  else if(!parcels.has(cid))notify('osd-merchant-feedback','CID not found in CSV. Enter merchant name manually.','error');
  else notify('osd-merchant-feedback','Merchant name found in CSV. You can edit it.','success');
}
$('osd-cid').addEventListener('input',lookupMerchant);
$('osd-merchant').addEventListener('input',()=>{merchantEdited=true;notify('osd-merchant-feedback','Manual merchant name.');});
/* Complaint submission intentionally touches C:H only, preserving A:B automation. */
async function readComplaints(){
  const rows=await getValues('Ops Issues','A1:H'+opsGridRows);
  const head=rows[0]||[];
  for(const [column,name] of [[2,'Consignment ID'],[3,'Merchant Name'],[4,'Issue Category'],
    [5,'Issue Sub Category'],[6,'HUB Feedback'],[7,'HUB Name']])
    if(trim(head[column])!==name)throw new Error('Ops Issues header changed: '+name+'. Submission cancelled.');
  return rows;
}
function nextComplaintRow(rows){
  let last=1;
  rows.forEach((values,index)=>{
    if(index>0&&values.some(x=>trim(x)))last=index+1;
  });
  if(last+1>opsGridRows)throw new Error('Ops Issues sheet has no remaining rows.');
  return last+1;
}
function sheetRowLink(row){
  return 'https://docs.google.com/spreadsheets/d/'+SHEET_ID+'/edit#gid='+OPS_ID+'&range=C'+row+':H'+row;
}
async function submitComplaint(event){
  event.preventDefault();
  if(busy||!connected()||!structureReady){notify('osd-complaint-feedback','Connect and verify the configured OSD Sheet first.','error');return;}
  const cid=cidKey($('osd-cid').value),merchant=trim($('osd-merchant').value);
  const category=$('osd-category').value,sub=$('osd-subcategory').value;
  const feedback=trim($('osd-feedback').value),hub=$('osd-own-hub').value;
  $('osd-saved-link').hidden=true;
  if(!/^[FRCE][A-Z0-9]{10}$/.test(cid)||!/[0-9]/.test(cid)){
    notify('osd-complaint-feedback','Use a valid 11-character Consignment ID.','error');return;
  }
  if(!merchant){
    notify('osd-complaint-feedback','Enter a merchant name.','error');return;
  }
  if(!(categoryMap.get(category)||[]).includes(sub)||!feedback){
    notify('osd-complaint-feedback','Select a valid Category, Sub Category and write HUB Feedback.','error');return;
  }
  if(!COMPLAINT_HUBS.includes(hub)){
    notify('osd-complaint-feedback','Select a valid hub.','error');return;
  }
  busy=true;controls();notify('osd-complaint-feedback','Finding the next available complaint row…');
  try{
    const rows=await readComplaints();
    const row=nextComplaintRow(rows);
    const values=[cid,merchant,category,sub,feedback,hub];
    if(!confirm('Submit complaint for '+cid+' / '+merchant+'?\n'+category+' > '+sub+
      '\nHub: '+hub+'\nA new complaint will be added to Ops Issues C'+row+':H'+row+'.'))return;
    const expected=(rows[row-1]||[]).slice(0,8).map(trim);
    const latest=((await getValues('Ops Issues','A'+row+':H'+row))[0]||[]).slice(0,8).map(trim);
    if(JSON.stringify(expected)!==JSON.stringify(latest))
      throw new Error('Target row was changed by someone else. Nothing written; please retry.');
    await api('/values:batchUpdate',{valueInputOption:'RAW',data:[{
      range:"'Ops Issues'!C"+row+':H'+row,majorDimension:'ROWS',values:[values]
    }]},'POST');
    const confirmed=((await getValues('Ops Issues','A'+row+':H'+row))[0]||[]);
    if(confirmed.slice(2,8).map(trim).join('\u0001')!==values.join('\u0001'))
      throw new Error('The saved row could not be verified. Open the Google Sheet before retrying.');
    $('osd-saved-link').href=sheetRowLink(row);
    $('osd-saved-link').hidden=false;
    const missingAutomation=!trim(confirmed[0])||!trim(confirmed[1]);
    notify('osd-complaint-feedback','Saved to Ops Issues C'+row+':H'+row+'.'+
      (missingAutomation?' Warning: Issue ID / Raise Time is blank. Google Sheets API writes do not fire normal onEdit triggers; verify the Sheet automation.':''),'success');
    $('osd-cid').value='';$('osd-feedback').value='';$('osd-own-hub').value=OWN;merchantEdited=false;lookupMerchant();
  }catch(err){notify('osd-complaint-feedback',err.message,'error')}
  finally{busy=false;controls()}
}
$('osd-complaint-form').addEventListener('submit',submitComplaint);
showScopes();tabsSelect('monitor');controls();lookupMerchant();void restoreCsv();
window.__osdPanelBooted = true;
