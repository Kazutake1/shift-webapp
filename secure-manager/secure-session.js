// These references exist in the unlocked page only; auth is mock-only and ephemeral.
let session=null;
export function setSecureSession(value){if(session)throw Error('SESSION_ALREADY_OPEN');session=value;}
export function secureSession(){if(!session)throw Error('LOCKED');return session;}
