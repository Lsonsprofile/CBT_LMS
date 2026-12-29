import { useEffect, useState } from 'react'
import './SchoolReports.css'

type Statistics = { totalStudents:number; activeStudents:number; totalTeachers:number; pendingTeacherApplications:number; totalCourses:number }
const SchoolReports = () => {
 const [data,setData]=useState<Statistics|null>(null)
 const [loading,setLoading]=useState(true)
 const [error,setError]=useState('')
 useEffect(()=>{const controller=new AbortController(); const token=sessionStorage.getItem('kidstech.school.session')
  if(!token){window.location.assign('/login');return}
  void fetch('/api/school-admin/statistics',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal})
   .then(async response=>{const result:unknown=await response.json();if(!response.ok)throw new Error('School performance statistics could not be loaded.')
    if(typeof result!=='object'||result===null||!('statistics' in result)||typeof result.statistics!=='object'||result.statistics===null)throw new Error('The statistics response is invalid.')
    const values=result.statistics as Record<string,unknown>;const keys=['totalStudents','activeStudents','totalTeachers','pendingTeacherApplications','totalCourses']
    if(keys.some(key=>typeof values[key]!=='number'))throw new Error('The statistics response contains invalid values.')
    setData(values as Statistics)
   }).catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Unable to load reports.')})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
  return()=>controller.abort()
 },[])
 const rows=data?[{label:'Active students',value:data.activeStudents,total:data.totalStudents},{label:'Pending teacher applications',value:data.pendingTeacherApplications,total:data.totalTeachers},{label:'Active courses',value:data.totalCourses,total:Math.max(data.totalCourses,1)}]:[]
 return <section className="school-reports"><header><p>SCHOOL MANAGEMENT</p><h1>School reports</h1><span>Live summary from your school records.</span></header>
 {error&&<p className="school-reports__error" role="alert">{error}</p>}
 {loading?<p role="status">Loading school reports…</p>:data&&<><div className="school-reports__metrics">
  <article><span>Total students</span><strong>{data.totalStudents.toLocaleString()}</strong></article>
  <article><span>Active students</span><strong>{data.activeStudents.toLocaleString()}</strong></article>
  <article><span>Teachers</span><strong>{data.totalTeachers.toLocaleString()}</strong></article>
  <article><span>Courses assigned</span><strong>{data.totalCourses.toLocaleString()}</strong></article>
 </div><section className="school-reports__panel"><h2>Operational indicators</h2>{rows.map(row=><div className="school-reports__bar" key={row.label}><div><strong>{row.label}</strong><span>{row.value.toLocaleString()}{row.total>0? ` / ${row.total.toLocaleString()}`:''}</span></div><div className="school-reports__track"><i style={{width:`${Math.min(100,row.total?row.value/row.total*100:0)}%`}}/></div></div>)}</section>
 <p className="school-reports__note">These are current operational counts. Detailed examination performance and report-card analytics require the corresponding secured reporting endpoints.</p></>}
 </section>
}
export default SchoolReports
