import { useEffect,useState } from 'react'
import '../../components/dashboard/ExaminationWorkspace.css'
type SchoolRow={schoolId:string;schoolName:string;examinationCount:number;activeExaminations:number;attemptCount:number;submittedAttempts:number}
export default function PlatformExaminationMonitoring(){
 const [rows,setRows]=useState<SchoolRow[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('')
 useEffect(()=>{const controller=new AbortController(),token=sessionStorage.getItem('kidstech.platform.session')
 if(!token){setError('Your platform session has expired.');setLoading(false);return}
 void fetch('/api/platform/examinations/overview',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal})
 .then(async response=>{const data:unknown=await response.json();if(!response.ok)throw new Error(typeof data==='object'&&data!==null&&'message'in data&&typeof data.message==='string'?data.message:'Examination monitoring could not be loaded.')
 if(typeof data!=='object'||data===null||!('schools'in data)||!Array.isArray(data.schools))throw new Error('The monitoring response is invalid.')
 setRows(data.schools as SchoolRow[])})
 .catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Examination monitoring could not be loaded.')})
 .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
 return()=>controller.abort()},[])
 return <section className="ktg-exam-workspace ktg-platform-exam-monitoring" style={{padding:'24px',maxWidth:1200}}><header><p>PLATFORM OVERSIGHT</p><h1>Examinations &amp; CBT monitoring</h1><p>Read-only activity summaries across active schools. School examination content remains private to each school.</p></header>
 {error&&<p role="alert">{error}</p>}{loading?<p role="status">Loading school examination activity…</p>:!rows.length?<p>No examination activity is available.</p>:<div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr>{['School','Examinations','Active','Attempts','Submitted'].map(label=><th key={label} style={{textAlign:'left',padding:12,borderBottom:'1px solid #ddd'}}>{label}</th>)}</tr></thead><tbody>{rows.map(row=><tr key={row.schoolId}>{[row.schoolName,row.examinationCount,row.activeExaminations,row.attemptCount,row.submittedAttempts].map((value,index)=><td key={index} style={{padding:12,borderBottom:'1px solid #eee'}}>{value}</td>)}</tr>)}</tbody></table></div>}</section>
}
