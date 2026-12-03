/* Shared Google Identity Services token handling for AD JOY PANEL.
 * Access tokens stay in same-origin page memory ONLY, never localStorage,
 * sessionStorage, cookies, URLs or GitHub. GIS can require a user gesture;
 * background renewal is best-effort and always falls back to Reconnect.
 */
(function(){
  'use strict';
  const KEY='__adJoySheetsAuthMemory_v1';
  const SAFETY_MS=15000;
  const RENEW_EARLY_MS=120000;
  function sharedStore(){
    let host=window;
    try {
      if(window.parent!==window&&window.parent.location.origin===window.location.origin)host=window.parent;
    }catch{}
    if(!host[KEY])Object.defineProperty(host,KEY,{value:new Map(),configurable:true});
    return host[KEY];
  }
  function create(options){
    if(!options||typeof options.clientId!=='function'||!options.scope)throw Error('Invalid Sheets auth options');
    let waiting=null,timer=null,autoFailed=false,lastError='',disposed=false;
    const clientId=()=>String(options.clientId()||'').trim();
    const storeKey=()=>clientId()+'|'+options.scope;
    const stored=()=>sharedStore().get(storeKey());
    const valid=()=>Boolean(stored()?.accessToken&&stored().expiresAt>Date.now()+SAFETY_MS);
    const token=()=>valid()?stored().accessToken:null;
    const notify=()=>{if(!disposed)options.onChange?.({connected:valid(),pending:Boolean(waiting),error:lastError});};
    function schedule(){
      if(timer!==null){window.clearTimeout(timer);timer=null;}
      if(disposed||!valid())return;
      const record=stored();
      const target=autoFailed?record.expiresAt-SAFETY_MS:record.expiresAt-RENEW_EARLY_MS;
      const ms=Math.max(1000,target-Date.now());
      timer=window.setTimeout(()=>{
        timer=null;
        if(disposed)return;
        // A hidden tab may not renew. On return, the visibility handler checks expiry.
        if(document.visibilityState==='hidden')return;
        if(autoFailed){notify();return;}
        void connect({interactive:false,force:true});
      },ms);
    }
    function invalidate(){
      sharedStore().delete(storeKey());
      if(timer!==null){window.clearTimeout(timer);timer=null;}
      lastError='Access expired or revoked. Reconnect with Google.';
      notify();
    }
    function connect({interactive=true,force=false}={}){
      if(disposed)return Promise.resolve(false);
      if(valid()&&!force){lastError='';schedule();notify();return Promise.resolve(true);}
      if(waiting)return waiting;
      const id=clientId();
      const oauth=window.google?.accounts?.oauth2;
      if(!/^\d[\w-]*\.apps\.googleusercontent\.com$/.test(id)){
        lastError='A valid Google OAuth Web Client ID is needed.';notify();return Promise.resolve(false);
      }
      if(!oauth){
        lastError='Google Sign-In library did not load. Check connectivity or browser blocking.';notify();return Promise.resolve(false);
      }
      let resolvePending;
      waiting=new Promise(resolve=>{resolvePending=resolve;});
      lastError='';
      notify();
      const isAuto=!interactive;
      let done=false,expiryTimeout=null;
      const finish=(ok,error='')=>{
        if(done)return;
        done=true;
        if(expiryTimeout!==null)window.clearTimeout(expiryTimeout);
        if(!ok){
          lastError=error||'Google needs you to reconnect.';
          if(isAuto)autoFailed=true;
          if(valid())schedule();
        }else{lastError='';autoFailed=false;schedule();}
        const resolve=resolvePending;
        waiting=null;
        notify();
        resolve(ok);
      };
      expiryTimeout=window.setTimeout(()=>finish(false,interactive?
        'Google sign-in did not complete. Try Reconnect.':
        'Automatic Google session restore was blocked. Click Reconnect.'),
        interactive?120000:12000);
      try{
        const client=oauth.initTokenClient({
          client_id:id,scope:options.scope,include_granted_scopes:false,
          callback:response=>{
            if(done)return;
            if(!response?.access_token||
               (response.scope&&!response.scope.split(/\s+/).includes(options.scope))){
              finish(false,response?.error||'Google did not grant Sheets access.');return;
            }
            const duration=Number(response.expires_in);
            if(!Number.isFinite(duration)||duration<=0){
              finish(false,'Google returned an invalid token duration.');return;
            }
            sharedStore().set(storeKey(),{
              accessToken:response.access_token,
              expiresAt:Date.now()+duration*1000
            });
            finish(true);
          },
          error_callback:error=>finish(false,isAuto?
            'Google needs manual reconnection ('+(error?.type||'popup blocked')+').':
            'Google sign-in was interrupted ('+(error?.type||'popup closed')+').')
        });
        // A blank prompt usually reuses prior approval when Google permits it.
        // It may still need interaction and is NOT guaranteed silent refresh.
        client.requestAccessToken({prompt:interactive?'select_account':''});
      }catch(error){finish(false,error?.message||'Google authorization failed.');}
      return waiting||Promise.resolve(valid());
    }
    function onVisibility(){
      if(disposed||document.visibilityState==='hidden')return;
      if(valid()&&stored().expiresAt-Date.now()<RENEW_EARLY_MS&&!autoFailed)
        void connect({interactive:false,force:true});
      else notify();
    }
    document.addEventListener('visibilitychange',onVisibility);
    window.addEventListener('focus',onVisibility);
    window.addEventListener('pagehide',dispose);
    function dispose(){
      if(disposed)return;
      disposed=true;
      if(timer!==null)window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',onVisibility);
      window.removeEventListener('focus',onVisibility);
      window.removeEventListener('pagehide',dispose);
    }
    schedule();
    return {valid,token,connect,invalidate,dispose,
      get error(){return lastError;},get pending(){return Boolean(waiting);}};
  }
  window.ADGoogleSheetsAuth=Object.freeze({create});
})();
