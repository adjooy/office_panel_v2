(function(){
  'use strict';
  const api=window.ADPanelSettings,form=document.getElementById('settings-form'),status=document.getElementById('settings-status');
  const field=key=>document.getElementById(key);
  function tell(message,error=false){status.textContent=message;status.dataset.error=String(error);}
  function fill(data){for(const {key} of api.fields)field(key).value=data[key]||'';}
  function draft(){return Object.fromEntries(api.fields.map(({key})=>[key,field(key).value]));}
  function legacy(key){try{return JSON.parse(localStorage.getItem(key)||'{}')||{};}catch{return {};}}
  fill(api.get());
  document.getElementById('reload-settings').onclick=()=>{fill(api.get());tell('Saved settings restored.');};
  document.getElementById('import-settings').onclick=()=>{
    const a=legacy('daAttendanceSettings'),i=legacy('ipCallVerificationSettings'),o=legacy('osdPanelSettings:v1'),d=draft();
    for(const [key,value] of Object.entries({assignSheet:a.link,ipSheet:i.link,clientId:a.clientId||i.clientId||o.clientId})){
      if(!d[key]&&value)d[key]=value;
    }
    fill(d);tell('Review imported links and click Save Settings if they belong to your account.');
  };
  if(!api.owner()){tell('Open Settings from the signed-in Operations Panel.',true);for(const input of form.elements)input.disabled=true;}
  form.onsubmit=event=>{
    event.preventDefault();
    try{fill(api.save(draft()));tell('Settings saved. Open the relevant tool to use the new connections.');}
    catch(error){tell(error.message,true);}
  };
})();