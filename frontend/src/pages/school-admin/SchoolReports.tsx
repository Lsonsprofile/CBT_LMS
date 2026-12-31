import { useEffect, useState } from 'react'
import './SchoolReports.css'

type Statistics = { totalStudents:number; activeStudents:number; totalTeachers:number; pendingTeacherApplications:number; totalCourses:number }
type Examination = { id:string; title:string; status:string; startsAt:string|null; endsAt:string|null; className:string; subjectName:string; attemptCount:number; submittedCount:number; averageScore:string|null }
type ReportCard = { id:string; term:string; status:string; total_score:string; average_score:string; classPosition:number|null; createdAt:string; firstName:string; lastName:string; academicYear:string }
type ReportsData = { examinations:Examination[]; reportCards:ReportCard[] }

const SchoolReports = () => {
 const [data,setData]=useState<Statistics|null>(null)
 const [reports,setReports]=useState<ReportsData>({examinations:[],reportCards:[]})
 const [loading,setLoading]=useState(true)
 const [error,setError]=useState('')
 const [selectedCard,setSelectedCard]=useState<Record<string,unknown>|null>(null)
 const [cardError,setCardError]=useState('')
 const openReportCard=async(id:string)=>{setCardError('');setSelectedCard(null);const token=sessionStorage.getItem('kidstech.school.session');if(!token)return;try{const response=await fetch(`/api/school-admin/reports/report-cards/${id}`,{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store'});const result:unknown=await response.json();if(!response.ok)throw new Error(typeof result==='object'&&result!==null&&'message'in result&&typeof result.message==='string'?result.message:'Report card details could not be loaded.');if(typeof result!=='object'||result===null||!('reportCard'in result)||typeof result.reportCard!=='object'||result.reportCard===null)throw new Error('The report-card response is invalid.');setSelectedCard(result.reportCard as Record<string,unknown>)}catch(reason){setCardError(reason instanceof Error?reason.message:'Report card details could not be loaded.')}}
 useEffect(()=>{const controller=new AbortController();const token=sessionStorage.getItem('kidstech.school.session')
  if(!token){window.location.assign('/login');return}
  const headers={Accept:'application/json',Authorization:`Bearer ${token}`}
  void Promise.all([
   fetch('/api/school-admin/statistics',{headers,cache:'no-store',signal:controller.signal}),
   fetch('/api/school-admin/reports',{headers,cache:'no-store',signal:controller.signal}),
  ]).then(async([statsResponse,reportsResponse])=>{
   const [statsResult,reportsResult]:[unknown,unknown]=await Promise.all([statsResponse.json(),reportsResponse.json()])
   if(!statsResponse.ok)throw new Error('School statistics could not be loaded.')
   if(!reportsResponse.ok)throw new Error(typeof reportsResult==='object'&&reportsResult!==null&&'message'in reportsResult&&typeof reportsResult.message==='string'?reportsResult.message:'Examination and report-card records could not be loaded.')
   if(typeof statsResult!=='object'||statsResult===null||!('statistics'in statsResult)||typeof statsResult.statistics!=='object'||statsResult.statistics===null)throw new Error('The statistics response is invalid.')
   const values=statsResult.statistics as Record<string,unknown>;const keys=['totalStudents','activeStudents','totalTeachers','pendingTeacherApplications','totalCourses']
   if(keys.some(key=>typeof values[key]!=='number'))throw new Error('The statistics response contains invalid values.')
   if(typeof reportsResult!=='object'||reportsResult===null||!('examinations'in reportsResult)||!Array.isArray(reportsResult.examinations)||!('reportCards'in reportsResult)||!Array.isArray(reportsResult.reportCards))throw new Error('The reports response is invalid.')
   setData(values as Statistics);setReports(reportsResult as ReportsData)
  }).catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Unable to load reports.')})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
  return()=>controller.abort()
 },[])
 return <section className="school-reports"><header><p>SCHOOL MANAGEMENT</p><h1>School reports</h1><span>Live operational, examination and report-card records from your school database.</span></header>
 {error&&<p className="school-reports__error" role="alert">{error}</p>}
 {loading?<p role="status">Loading school reports…</p>:data&&<>
  <div className="school-reports__metrics">
   <article><span>Total students</span><strong>{data.totalStudents.toLocaleString()}</strong></article>
   <article><span>Active students</span><strong>{data.activeStudents.toLocaleString()}</strong></article>
   <article><span>Teachers</span><strong>{data.totalTeachers.toLocaleString()}</strong></article>
   <article><span>Courses assigned</span><strong>{data.totalCourses.toLocaleString()}</strong></article>
  </div>
  <section className="school-reports__panel"><h2>Examination activity</h2>
   {reports.examinations.length===0?<p>No examinations have been recorded for this school.</p>:<div className="school-reports__table-wrap"><table><thead><tr><th>Examination</th><th>Class / subject</th><th>Status</th><th>Attempts</th><th>Submitted</th><th>Average score</th></tr></thead><tbody>
    {reports.examinations.map(exam=><tr key={exam.id}><td><strong>{exam.title}</strong></td><td>{exam.className} · {exam.subjectName}</td><td>{exam.status.replaceAll('_',' ')}</td><td>{exam.attemptCount}</td><td>{exam.submittedCount}</td><td>{exam.averageScore===null?'—':Number(exam.averageScore).toFixed(2)}</td></tr>)}
   </tbody></table></div>}
  </section>
  <section className="school-reports__panel"><h2>Recent report cards</h2>
   {reports.reportCards.length===0?<p>No report cards have been created for this school.</p>:<div className="school-reports__table-wrap"><table><thead><tr><th>Student</th><th>Academic year</th><th>Term</th><th>Status</th><th>Average</th><th>Position</th><th>Details</th></tr></thead><tbody>
    {reports.reportCards.map(card=><tr key={card.id}><td>{card.firstName} {card.lastName}</td><td>{card.academicYear}</td><td>{card.term}</td><td>{card.status}</td><td>{Number(card.average_score).toFixed(2)}%</td><td>{card.classPosition??'—'}</td><td><button type='button' onClick={()=>void openReportCard(card.id)}>View</button></td></tr>)}
   </tbody></table></div>}
  </section>
  {cardError&&<p className="school-reports__error" role="alert">{cardError}</p>}
  {selectedCard&&<section className="school-reports__panel" aria-live="polite"><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}><h2>Report card details</h2><button type="button" onClick={()=>setSelectedCard(null)}>Close</button></div><p><strong>Student:</strong> {String(selectedCard.firstName??'')} {String(selectedCard.lastName??'')} · {String(selectedCard.academicYear??'')} · {String(selectedCard.term??'')}</p><p><strong>Status:</strong> {String(selectedCard.status??'')} · <strong>Average:</strong> {Number(selectedCard.averageScore??0).toFixed(2)}% · <strong>Grade:</strong> {String(selectedCard.overallGrade??'—')}</p><div className="school-reports__table-wrap"><table><thead><tr><th>Subject</th><th>Objective / CA</th><th>Theory</th><th>Total</th><th>Grade</th></tr></thead><tbody>{(Array.isArray(selectedCard.subjects)?selectedCard.subjects as Record<string,unknown>[]:[]).map(subject=><tr key={String(subject.subjectId)}><td>{String(subject.subjectName??'')}</td><td>{Number(subject.caScore??0).toFixed(2)}</td><td>{Number(subject.examScore??0).toFixed(2)}</td><td>{Number(subject.totalScore??0).toFixed(2)} / {Number(subject.maximumScore??0).toFixed(2)}</td><td>{String(subject.grade??'—')}</td></tr>)}</tbody></table></div><p>{String(selectedCard.teacherComment??'')}</p><p>{String(selectedCard.principalComment??'')}</p></section>}
  <p className="school-reports__note">Records are limited to the latest 50 examinations and 50 report cards. Detailed student-level answer review remains in the examination workspace.</p>
 </>}
 </section>
}
export default SchoolReports
