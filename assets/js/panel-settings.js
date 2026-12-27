/* Account-scoped sheet connection settings. Never stores OAuth tokens or client secrets. */
(function(){
  'use strict';
  const PREFIX='adjoy:sheet-settings:v1:';
  const OWNER='__adJoyPanelSettingsOwner_v1';
  const FIELDS=[{"key":"hub","label":"Hub name","type":"text"},{"key":"inCharge","label":"In-charge name","type":"text"},{"key":"clientId","label":"Google OAuth Web Client ID","type":"oauth"},{"key":"assignSheet","label":"Assign Sheet","type":"sheet"},{"key":"payrollSheet","label":"OSD Attendance / payroll sheet","type":"sheet"},{"key":"osdSheet","label":"OSD Division Sheet","type":"sheet"},{"key":"directorySheet","label":"Hub in-charge directory","type":"sheet"},{"key":"ipSheet","label":"IP Call Verification sheet","type":"sheet"},{"key":"trackingSheet","label":"Tracking Sheet","type":"sheet"},{"key":"returnSheet","label":"Return Sheet","type":"sheet"},{"key":"assignScript","label":"Assign Sheet Apps Script URL","type":"script"},{"key":"trackingScript","label":"Tracking Sheet Apps Script URL","type":"script"},{"key":"returnScript","label":"Return Sheet Apps Script URL","type":"script"}];
  function host(){
    try{if(window.parent!==window&&window.parent.location.origin===window.location.origin)return window.parent;}catch{}
    return window;
  }
  function owner(){return host()[OWNER]||'';}
  function setOwner(uid){host()[OWNER]=typeof uid==='string'?uid:'';}
  function sheetId(value){
    try{const u=new URL(value);if(u.origin!=='https://docs.google.com'||u.username||u.password)return '';
      return /^\/spreadsheets\/d\/([\w-]+)(?:\/|$)/.exec(u.pathname)?.[1]||'';}catch{return '';}
  }
  function scriptUrl(value){
    try{const u=new URL(value);if(u.origin!=='https://script.google.com'||u.username||u.password||!/^\/macros\/s\/[\w-]+\/exec\/?$/.test(u.pathname)||u.search||u.hash)return '';return u.href;}catch{return '';}
  }
  function normalize(data){
    const out={};
    for(const {key,label,type} of FIELDS){
      const value=String(data?.[key]??'').trim();
      if(!value){out[key]='';continue;}
      if(type==='sheet'&&!sheetId(value))throw Error(label+': enter a valid Google Sheets link.');
      if(type==='script'&&!scriptUrl(value))throw Error(label+': enter a deployed Apps Script /exec URL.');
      if(type==='oauth'&&!/^\d[\w-]*\.apps\.googleusercontent\.com$/.test(value))throw Error(label+': enter a Web OAuth Client ID.');
      if(type==='text'&&(value.length>150||/[\r\n]/.test(value)))throw Error(label+': enter a single line under 150 characters.');
      out[key]=value;
    }
    return out;
  }
  function get(){
    const uid=owner();if(!uid)return normalize({});
    try{return normalize(JSON.parse(host().localStorage.getItem(PREFIX+uid)||'{}'));}catch{return normalize({});}
  }
  function save(data){
    const uid=owner();if(!uid)throw Error('Sign in through the main dashboard before saving settings.');
    const value=normalize(data);
    host().localStorage.setItem(PREFIX+uid,JSON.stringify(value));
    host().dispatchEvent(new Event('adjoy-sheet-settings-updated'));
    return value;
  }
  function patch(data){return save({...get(),...data});}
  window.ADPanelSettings=Object.freeze({get,save,patch,setOwner,owner,sheetId,scriptUrl,fields:FIELDS});
})();