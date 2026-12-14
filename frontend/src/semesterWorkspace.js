// A loaded document is permanently bound to one workspace. Navigation to the
// other semester always reloads, so in-flight autosaves cannot change key.
const isAdminPath = () => typeof window !== "undefined" && (window.location.pathname === "/admin" || window.location.pathname.startsWith("/admin/") || window.location.hash === "#admin");
const semesterInUrl = () => typeof window === 'undefined' ? 1 : Number(new URLSearchParams(window.location.search).get('semester')) === 2 ? 2 : 1;
export const WORKSPACE_SEMESTER = isAdminPath() ? semesterInUrl() : 1;
export const WORKSPACE_KEY = WORKSPACE_SEMESTER === 2 ? 'schedule-data-v2-semester-2' : 'schedule-data-v2';
export function workspaceUrl(value, semester = WORKSPACE_SEMESTER) {
  const url = new URL(value || window.location.href, window.location.origin);
  if (url.origin !== window.location.origin) return value;
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) url.searchParams.set("semester", String(semester));
  else url.searchParams.delete("semester");
  url.searchParams.delete('chooseSemester');
  return url.pathname + url.search + url.hash;
}
export function workspacePush(state,title,url) { window.history.pushState(state,title,workspaceUrl(url)); }
export function workspaceReplace(state,title,url) { window.history.replaceState(state,title,workspaceUrl(url)); }
export function goToSemester(semester, path=window.location.pathname) { window.location.assign(workspaceUrl(path, semester)); }
export function publicWorkspaceUrl(path) { if (!isAdminPath()) return path; const url=new URL(path,window.location.origin); url.searchParams.set("semester",String(WORKSPACE_SEMESTER)); return url.pathname+url.search; }
export async function semesterStatus() {
  const response = await fetch('/api/semesters', {cache:'no-store',credentials:'same-origin'});
  if(!response.ok) throw new Error('Не удалось получить список семестров');
  return response.json();
}
export async function createSecondSemester(advanceGroups=true) {
  const response=await fetch('/api/semesters/second',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({advanceGroups:!!advanceGroups})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Не удалось создать второй семестр');
  return data;
}
if(typeof window!=='undefined')window.addEventListener('popstate',()=>{if(isAdminPath()&&(semesterInUrl()!==WORKSPACE_SEMESTER||!new URLSearchParams(window.location.search).has("semester")))window.location.reload();});
