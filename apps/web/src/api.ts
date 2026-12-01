// Shared API client: cookie auth, CSRF double-submit and silent refresh.
export const API = (import.meta as any).env.VITE_API_URL ?? 'http://localhost:4100';
let csrfToken='';
export async function apiFetch(path:string,options:RequestInit={}){
  const method=(options.method||'GET').toUpperCase();
  if(['POST','PUT','PATCH','DELETE'].includes(method)&&!csrfToken){
    const csrfResponse=await fetch(`${API}/api/v1/auth/csrf`,{credentials:'include'});
    if(!csrfResponse.ok) throw new Error('Could not initialise secure session protection.');
    csrfToken=csrfResponse.headers.get('X-CSRF-Token')||'';
  }
  const headers:Record<string,string>={'Content-Type':'application/json',...(options.headers as Record<string,string>||{})};
  if(['POST','PUT','PATCH','DELETE'].includes(method)) headers['X-CSRF-Token']=csrfToken;
  const send=()=>fetch(`${API}${path}`,{...options,credentials:'include',headers});
  let response=await send();
  const rotated=response.headers.get('X-CSRF-Token'); if(rotated) csrfToken=rotated;
  if(response.status===401&&!path.includes('/auth/refresh')&&!path.includes('/auth/login')&&!path.includes('/auth/register')){
    const refreshResponse=await fetch(`${API}/api/v1/auth/refresh`,{method:'POST',credentials:'include',headers:{'X-CSRF-Token':csrfToken,'Content-Type':'application/json'}});
    if(refreshResponse.ok){const refreshToken=refreshResponse.headers.get('X-CSRF-Token');if(refreshToken)csrfToken=refreshToken;response=await send();}
  }
  const data=await response.json(); if(!response.ok) throw new Error(data.message||data.error||'Request failed'); return data;
}
export const resetCsrf = () => { csrfToken = ''; };
/** One-time message shown at the top of the workspace (e.g. after verifying an email link). */
export const setFlash = (m: string) => { try { sessionStorage.setItem('ucp_flash', m); } catch { /* storage unavailable */ } };
export const peekFlash = () => { try { return sessionStorage.getItem('ucp_flash') || ''; } catch { return ''; } };
export const clearFlash = () => { try { sessionStorage.removeItem('ucp_flash'); } catch { /* storage unavailable */ } };
