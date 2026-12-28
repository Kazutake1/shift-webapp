import {recoveryFromLocation,showPasswordRecovery} from './password-recovery.js';

// A new Auth fragment can arrive in an already-open tab, including the recovery screen.
addEventListener('hashchange',event=>{
 if(recoveryFromLocation(location.hash,location.search)){event.stopImmediatePropagation();location.reload();}
},{capture:true});
const recovery=recoveryFromLocation(location.hash,location.search);
if(recovery){
 // Remove credentials from the address bar before making authentication requests.
 // Do not initialize normal sync or read/write any shift data in recovery mode.
 history.replaceState(null,'',location.pathname);
 showPasswordRecovery(recovery);
}else{
 import('./app.js');
}
