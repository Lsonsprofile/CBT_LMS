import { useEffect, useState } from 'react'
import './SchoolSettings.css'
type School={id:string;name:string;status:string;registrationEnabled:boolean;createdAt:string}
const SchoolSettings=()=>{const [school,setSchool]=useState<School|null>(null);const [loading,setLoading]=useState(true);const [error,setError]=useState('')
 useEffect(()=>{const controller=new AbortController();const token=sessionStorage.getItem('kidstech.school.session');if(!token){window.location.assign('/login');return}
 void fetch('/api/school-admin/school',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal})
 .then(async response=>{const result:unknown=await response.json();if(!response.ok)throw new Error('School settings could not be loaded.')
 if(typeof result!=='object'||result===null||!('school' in result)||typeof result.school!=='object'||result.school===null)throw new Error('The school profile response is invalid.')
 setSchool(result.school as School)})
 .catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Unable to load school settings.')})
 .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
 return()=>controller.abort()},[])
 return <section className="school-settings"><header><p>SCHOOL MANAGEMENT</p><h1>School settings</h1><span>School identity and account configuration.</span></header>
 {error&&<p className="school-settings__error" role="alert">{error}</p>}
 {loading?<p role="status">Loading school settings…</p>:school&&<div className="school-settings__panel"><div className="school-settings__identity"><span aria-hidden="true">K</span><div><h2>{school.name}</h2><p>School profile</p></div><b className={`school-settings__status school-settings__status--${school.status}`}>{school.status.replaceAll('_',' ')}</b></div>
 <dl><div><dt>School ID</dt><dd>{school.id}</dd></div><div><dt>Student registration</dt><dd>{school.registrationEnabled?'Enabled':'Disabled'}</dd></div><div><dt>Created</dt><dd>{new Date(school.createdAt).toLocaleDateString()}</dd></div></dl>
 <p className="school-settings__notice">School identity and registration controls are managed through the platform administration service. This account currently has read-only access to these settings.</p></div>}
 </section>}
export default SchoolSettings
