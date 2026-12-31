import { useEffect,useState } from 'react'
import './ExaminationWorkspace.css'
type Exam={id:string;title:string;instructions:string;durationMinutes:number;startsAt:string|null;endsAt:string|null;className:string;subjectName:string;questionCount:number}
type Option={id:string;key:string;text:string}
type Question={id:string;marks:number;sortOrder:number;questionType:string;prompt:string;options:Option[];selectedOptionIds:string[];answerText:string|null}
type Attempt={id:string;status:string;startedAt:string;durationMinutes:number;title:string;instructions:string}
const call=async(token:string,path:string,method='GET',body?:unknown)=>{
 const response=await fetch(path,{method,headers:{Accept:'application/json',Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'})
 const data:unknown=await response.json()
 if(!response.ok)throw new Error(typeof data==='object'&&data!==null&&'message'in data&&typeof data.message==='string'?data.message:'CBT request failed.')
 return data as Record<string,unknown>
}
export default function StudentCBTWorkspace({token}:{token:string}){
 const [exams,setExams]=useState<Exam[]>([]),[attempt,setAttempt]=useState<Attempt|null>(null),[questions,setQuestions]=useState<Question[]>([])
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[remaining,setRemaining]=useState<number|null>(null),[expiryHandled,setExpiryHandled]=useState(false)
 useEffect(()=>{let active=true
  const initialLoad=async()=>{setLoading(true);try{const data=await call(token,'/api/examinations/student/available');if(active)setExams(data.examinations as Exam[])}catch(e){if(active)setError(e instanceof Error?e.message:'Examinations could not be loaded.')}finally{if(active)setLoading(false)}}
  void initialLoad();return()=>{active=false}
 },[token])
 const start=async(id:string)=>{setBusy(true);setError('');try{const data=await call(token,`/api/examinations/student/examinations/${id}/start`,'POST',{});const a=data.attempt as {id:string};const detail=await call(token,`/api/examinations/student/attempts/${a.id}`);setExpiryHandled(false);setAttempt(detail.attempt as Attempt);setQuestions(detail.questions as Question[])}catch(e){setError(e instanceof Error?e.message:'The examination could not be started.')}finally{setBusy(false)}}
 const save=async(q:Question,selectedOptionIds:string[],answerText:string|null)=>{if(!attempt)return;setBusy(true);try{await call(token,`/api/examinations/student/attempts/${attempt.id}/questions/${q.id}/answer`,'PUT',{selectedOptionIds,answerText});setQuestions(old=>old.map(item=>item.id===q.id?{...item,selectedOptionIds,answerText}:item));setNotice('Answer saved.')}catch(e){setError(e instanceof Error?e.message:'Answer could not be saved.')}finally{setBusy(false)}}
 const submit=async()=>{if(!attempt)return;if(!window.confirm('Submit this examination now? You cannot change answers after submission.'))return;setBusy(true);setError('');try{for(const question of questions){if(!question.options.length&&question.answerText!==null){await call(token,`/api/examinations/student/attempts/${attempt.id}/questions/${question.id}/answer`,'PUT',{selectedOptionIds:[],answerText:question.answerText})}}const data=await call(token,`/api/examinations/student/attempts/${attempt.id}/submit`,'POST',{});setNotice(data.manualGradingRequired?'Submitted. Written answers await teacher grading.':'Submitted and automatically graded.');setAttempt({...attempt,status:String(data.status)})}catch(e){setError(e instanceof Error?e.message:'Submission failed. Your examination remains available so you can retry.')}finally{setBusy(false)}}
 useEffect(()=>{if(!attempt||attempt.status!=='in_progress')return
  const deadline=new Date(attempt.startedAt).getTime()+attempt.durationMinutes*60000
  let handled=expiryHandled
  const tick=()=>{const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));setRemaining(seconds)
   if(seconds===0&&!handled){handled=true;setExpiryHandled(true);void call(token,`/api/examinations/student/attempts/${attempt.id}/submit`,'POST',{}).then(data=>{setAttempt({...attempt,status:String(data.status)});setNotice('Time expired. Your examination was submitted automatically.')}).catch(error=>setError(error instanceof Error?error.message:'Automatic submission failed.'))}
  }
  const initialTimer=setTimeout(tick,0);const timer=setInterval(tick,1000);return()=>{clearTimeout(initialTimer);clearInterval(timer)}
 },[attempt,token,expiryHandled])
 if(loading)return <section><p>Loading available examinations…</p></section>
 return <section className="ktg-exam-workspace ktg-student-cbt" style={{padding:20,maxWidth:1000}}><header><p>STUDENT ASSESSMENT</p><h1>CBT &amp; examinations</h1><p>Only examinations published for your enrolled class appear here.</p></header>
 {error&&<p role="alert" style={{color:'#b42318'}}>{error}</p>}{notice&&<p role="status">{notice}</p>}
 {!attempt?<div style={{display:'grid',gap:12}}>{exams.length?exams.map(exam=><article key={exam.id} style={{padding:16,border:'1px solid #ddd',borderRadius:12}}><h2>{exam.title}</h2><p>{exam.className} · {exam.subjectName}</p><p>{exam.durationMinutes} minutes · {exam.questionCount} questions</p>{exam.instructions&&<p>{exam.instructions}</p>}<button type="button" disabled={busy} onClick={()=>void start(exam.id)}>Start / resume examination</button></article>):<p>No examinations are currently available for your class.</p>}</div>:<div><h2>{attempt.title}</h2><p>{attempt.durationMinutes} minutes · Status: {attempt.status}{attempt.status==='in_progress'&&remaining!==null? ` · Time remaining: ${Math.floor(remaining/60).toString().padStart(2,'0')}:${(remaining%60).toString().padStart(2,'0')}`:''}</p>{remaining===0&&attempt.status==='in_progress'&&<p role="alert">Time has expired. Submit your attempt now.</p>}{attempt.status==='in_progress'?<>{questions.map((q,index)=><article key={q.id} style={{padding:16,margin:'12px 0',border:'1px solid #ddd',borderRadius:12}}><h3>{index+1}. {q.prompt}</h3><p>{q.marks} marks</p>{q.options.map(option=><label key={option.id} style={{display:'block',padding:6}}><input type={q.questionType==='multiple_select'?'checkbox':'radio'} name={q.id} checked={q.selectedOptionIds.includes(option.id)} onChange={e=>{const next=q.questionType==='multiple_select'?(e.target.checked?[...q.selectedOptionIds,option.id]:q.selectedOptionIds.filter(id=>id!==option.id)):[option.id];void save(q,next,q.answerText)}} /> {option.key}. {option.text}</label>)}{!q.options.length&&<><textarea aria-label="Your written answer" value={q.answerText??''} onChange={e=>setQuestions(old=>old.map(item=>item.id===q.id?{...item,answerText:e.target.value}:item))} onBlur={()=>void save(q,[],q.answerText)}/><button type="button" disabled={busy} onClick={()=>void save(q,[],q.answerText)}>Save written answer</button></>}</article>)}<button type="button" disabled={busy} onClick={()=>void submit()}>Submit examination</button></>:<p>This attempt has been submitted. {attempt.status==='submitted'?'Written answers may still be awaiting grading.':''}</p>}</div>}
 </section>
}
