import {recoveryFromHash,showPasswordRecovery} from './password-recovery.js';

const recovery=recoveryFromHash(location.hash);
if(recovery){
 // Remove credentials from the address bar before making authentication requests.
 // Do not initialize normal sync or read/write any shift data in recovery mode.
 history.replaceState(null,'',location.pathname);
 showPasswordRecovery(recovery);
}else{
 addEventListener('hashchange',event=>{
  if(recoveryFromHash(location.hash)){event.stopImmediatePropagation();location.reload();}
 },{capture:true});
 import('./app.js');
}
