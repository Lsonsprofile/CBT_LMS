import { useEffect,useState } from 'react'
import './ExaminationWorkspace.css'
type Result={examinationId:string;title:string;subjectName:string;attemptId:string;attemptNumber:number;status:string;score:string|null;submittedAt:string|null;maximumScore:string}
type ReportSubject={subjectId:string;subjectName:string;caScore:string;examScore:string;maximumScore:string;totalScore:string;grade:string|null;teacherComment:string}
type ReportCard={id:string;term:string;status:string;totalScore:string;averageScore:string;classPosition:number|null;teacherComment:string;principalComment:string;publishedAt:string|null;academicYear:string;overallGrade?:string|null;overallPassed?:boolean|null;subjects:ReportSubject[]}
export default function StudentResultsWorkspace({token}:{token:string}){
 const [results,setResults]=useState<Result[]>([]),[cards,setCards]=useState<ReportCard[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('')
 useEffect(()=>{const controller=new AbortController();void Promise.all([
  fetch('/api/examinations/student/results',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal}),
  fetch('/api/student/report-cards',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal}),
 ]).then(async([resultResponse,cardResponse])=>{
  const [resultData,cardData]:[unknown,unknown]=await Promise.all([resultResponse.json(),cardResponse.json()])
  if(!resultResponse.ok)throw new Error(typeof resultData==='object'&&resultData!==null&&'message'in resultData&&typeof resultData.message==='string'?resultData.message:'Results could not be loaded.')
  if(!cardResponse.ok)throw new Error(typeof cardData==='object'&&cardData!==null&&'message'in cardData&&typeof cardData.message==='string'?cardData.message:'Report cards could not be loaded.')
  if(typeof resultData!=='object'||resultData===null||!('results'in resultData)||!Array.isArray(resultData.results))throw new Error('The results response is invalid.')
  if(typeof cardData!=='object'||cardData===null||!('reportCards'in cardData)||!Array.isArray(cardData.reportCards))throw new Error('The report-card response is invalid.')
  setResults(resultData.results as Result[]);setCards(cardData.reportCards as ReportCard[])
 }).catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Academic records could not be loaded.')})
 .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
 return()=>controller.abort()},[token])
 return <section className="ktg-exam-workspace ktg-student-results" style={{padding:20,maxWidth:1000}}>
 <header><p>ACADEMIC PERFORMANCE</p><h1>Results &amp; report cards</h1><p>Published report cards and finalized examination results from your school.</p></header>
 {error&&<p role="alert">{error}</p>}{loading?<p>Loading academic records…</p>:<>
 <section className="ktg-report-cards"><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}><div><h2>Published report cards</h2><p>Use Print / Save PDF to keep a copy of your report.</p></div>{cards.length>0&&<button type="button" onClick={()=>window.print()}>Print / Save PDF</button>}</div>
 {cards.length===0?<p>No published report cards are available yet.</p>:cards.map(card=><article key={card.id} className="ktg-report-card" style={{border:'1px solid #d8dee8',borderRadius:12,padding:18,marginTop:16,background:'#fff',color:'#172033'}}>
 <div style={{display:'flex',justifyContent:'space-between',gap:12,flexWrap:'wrap'}}><div><p style={{margin:0,fontWeight:700}}>KIDSTECH GLOBAL · ACADEMIC REPORT</p><h3 style={{margin:'6px 0'}}>{card.academicYear} · {card.term}</h3></div><strong>{card.overallGrade??'—'} · {card.overallPassed===false?'Needs improvement':card.overallPassed===true?'Pass':'Published'}</strong></div>
 <div style={{display:'flex',gap:24,flexWrap:'wrap',margin:'12px 0'}}><span><strong>Average:</strong> {Number(card.averageScore).toFixed(2)}%</span><span><strong>Total:</strong> {Number(card.totalScore).toFixed(2)}</span><span><strong>Position:</strong> {card.classPosition??'—'}</span></div>
 <div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr>{['Subject','Objective / CA','Theory','Total','Grade','Remark'].map(x=><th key={x} style={{textAlign:'left',padding:8,borderBottom:'1px solid #d8dee8'}}>{x}</th>)}</tr></thead><tbody>{card.subjects.map(subject=><tr key={subject.subjectId}><td style={{padding:8}}>{subject.subjectName}</td><td style={{padding:8}}>{Number(subject.caScore).toFixed(2)}</td><td style={{padding:8}}>{Number(subject.examScore).toFixed(2)}</td><td style={{padding:8}}>{Number(subject.totalScore).toFixed(2)} / {Number(subject.maximumScore).toFixed(2)}</td><td style={{padding:8,fontWeight:700}}>{subject.grade??'—'}</td><td style={{padding:8}}>{subject.teacherComment||'—'}</td></tr>)}</tbody></table></div>
 {card.teacherComment&&<p><strong>Teacher comment:</strong> {card.teacherComment}</p>}{card.principalComment&&<p><strong>Principal comment:</strong> {card.principalComment}</p>}
 <p style={{fontSize:12,color:'#526078'}}>Published {card.publishedAt?new Date(card.publishedAt).toLocaleDateString():'date unavailable'}</p>
 </article>)}</section>
 <section><h2>Examination results</h2>{results.length?<div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr>{['Examination','Subject','Attempt','Score','Status','Submitted'].map(x=><th key={x} style={{textAlign:'left',padding:10}}>{x}</th>)}</tr></thead><tbody>{results.map(item=><tr key={item.attemptId}><td>{item.title}</td><td>{item.subjectName}</td><td>{item.attemptNumber}</td><td>{item.status!=='graded'||item.score===null?'Pending':`${item.score} / ${item.maximumScore}`}</td><td>{item.status==='graded'?'Graded':'Awaiting grading'}</td><td>{item.submittedAt?new Date(item.submittedAt).toLocaleString():'—'}</td></tr>)}</tbody></table></div>:<p>No examination results are available yet.</p>}</section>
 </>}
 </section>
}
