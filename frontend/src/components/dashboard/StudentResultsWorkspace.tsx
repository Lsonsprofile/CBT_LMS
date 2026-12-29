import { useEffect,useState } from 'react'
import './ExaminationWorkspace.css'
type Result={examinationId:string;title:string;subjectName:string;attemptId:string;attemptNumber:number;status:string;score:string|null;submittedAt:string|null;maximumScore:string}
export default function StudentResultsWorkspace({token}:{token:string}){
 const [results,setResults]=useState<Result[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('')
 useEffect(()=>{const controller=new AbortController();void fetch('/api/examinations/student/results',{headers:{Accept:'application/json',Authorization:`Bearer ${token}`},cache:'no-store',signal:controller.signal})
 .then(async response=>{const data:unknown=await response.json();if(!response.ok)throw new Error(typeof data==='object'&&data!==null&&'message'in data&&typeof data.message==='string'?data.message:'Results could not be loaded.')
 if(typeof data!=='object'||data===null||!('results'in data)||!Array.isArray(data.results))throw new Error('The results response is invalid.')
 setResults(data.results as Result[])})
 .catch(reason=>{if(!(reason instanceof Error&&reason.name==='AbortError'))setError(reason instanceof Error?reason.message:'Results could not be loaded.')})
 .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
 return()=>controller.abort()},[token])
 return <section className="ktg-exam-workspace ktg-student-results" style={{padding:20,maxWidth:1000}}><header><p>ACADEMIC PERFORMANCE</p><h1>Examination results</h1><p>Scores are shown when your examination has been submitted. Written answers may remain pending teacher grading.</p></header>
 {error&&<p role="alert">{error}</p>}{loading?<p>Loading results…</p>:results.length?<div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr>{['Examination','Subject','Attempt','Score','Status','Submitted'].map(x=><th key={x} style={{textAlign:'left',padding:10}}>{x}</th>)}</tr></thead><tbody>{results.map(item=><tr key={item.attemptId}><td>{item.title}</td><td>{item.subjectName}</td><td>{item.attemptNumber}</td><td>{item.status!=='graded'||item.score===null?'Pending':`${item.score} / ${item.maximumScore}`}</td><td>{item.status==='graded'?'Graded':'Awaiting grading'}</td><td>{item.submittedAt?new Date(item.submittedAt).toLocaleString():'—'}</td></tr>)}</tbody></table></div>:<p>No examination results are available yet.</p>}</section>
}
