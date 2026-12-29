import { useEffect, useMemo, useState } from 'react'
import './SchoolExaminations.css'

type Examination={id:string;title:string;status:string;startsAt:string|null;endsAt:string|null;className:string;subjectName:string;attemptCount:number;submittedCount:number;averageScore:string|null}
const SchoolExaminations=()=>{
 const [items,setItems]=useState<Examination[]>([])
 const [loading,setLoading]=useState(true)
 const [error,setError]=useState('')
 const [query,setQuery]=useState('')
 const [status,setStatus]=useState('all')
 useEffect(()=>{const controller=new AbortController();const token=sessionStorage.getItem('kidstech.school.session');if(!token){window.location.assign('/login');return}
 void fetch('/api/school-admin/reports',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal})
 .then(async response=>{const result:unknown=await response.json();if(!response.ok)throw new Error(typeof result==='object'&&result!==null&&'message'in result&&typeof result.message==='string'?result.message:'Examinations could not be loaded.')
 if(typeof result!=='object'||result===null||!('examinations'in result)||!Array.isArray(result.examinations))throw new Error('The examination response is invalid.')
 setItems(result.examinations as Examination[])})
 .catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Examinations could not be loaded.')})
 .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
 return()=>controller.abort()},[])
 const filtered=useMemo(()=>items.filter(item=>(status==='all'||item.status===status)&&[item.title,item.className,item.subjectName].join(' ').toLowerCase().includes(query.toLowerCase())),[items,status,query])
 return <section className="school-examinations"><header><div><p>ASSESSMENT MANAGEMENT</p><h1>CBT &amp; examinations</h1><span>Examination schedule, publication state and candidate activity.</span></div><span className="school-examinations__count">{items.length} examinations</span></header>
 {error&&<p className="school-examinations__error" role="alert">{error}</p>}
 <section className="school-examinations__panel"><div className="school-examinations__toolbar"><input aria-label="Search examinations" placeholder="Search title, class or subject" value={query} onChange={event=>setQuery(event.target.value)}/><select aria-label="Filter examination status" value={status} onChange={event=>setStatus(event.target.value)}><option value="all">All statuses</option><option value="draft">Draft</option><option value="published">Published</option><option value="in_progress">In progress</option><option value="closed">Closed</option><option value="archived">Archived</option></select></div>
 {loading?<p role="status">Loading examinations…</p>:filtered.length===0?<p className="school-examinations__empty">{items.length===0?'No examinations have been created for this school yet.':'No examinations match these filters.'}</p>:<div className="school-examinations__table-wrap"><table><thead><tr><th>Examination</th><th>Class</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Submitted</th><th>Average</th></tr></thead><tbody>{filtered.map(item=><tr key={item.id}><td><strong>{item.title}</strong>{item.startsAt&&<small>{new Date(item.startsAt).toLocaleString()}</small>}</td><td>{item.className}</td><td>{item.subjectName}</td><td><span className={'school-examinations__status school-examinations__status--'+item.status}>{item.status.replaceAll('_',' ')}</span></td><td>{item.attemptCount}</td><td>{item.submittedCount}</td><td>{item.averageScore===null?'—':Number(item.averageScore).toFixed(2)}</td></tr>)}</tbody></table></div>}
 </section><p className="school-examinations__note">This workspace currently provides live examination monitoring. Creating exams, building question banks and publishing assessments require additional secured write operations; no placeholder actions are presented as functional.</p>
 </section>
}
export default SchoolExaminations
