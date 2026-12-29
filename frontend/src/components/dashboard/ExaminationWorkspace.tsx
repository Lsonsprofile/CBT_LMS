import { useCallback,useEffect,useState } from 'react'
type Props={token:string;role:'school_admin'|'teacher'}
type Subject={id:string;name:string}
type ClassItem={id:string;name:string}
type Bank={id:string;name:string;subjectId:string;questionCount:number}
type Exam={id:string;title:string;status:string;className:string;subjectName:string;attemptCount:number}
type Question={id:string;questionBankId:string;prompt:string;questionType:string}
type Overview={questionBanks:Bank[];examinations:Exam[];classes:ClassItem[];subjects:Subject[];questions:Question[]}
const request=async(token:string,path:string,method='GET',body?:unknown)=>{
 const response=await fetch(path,{method,headers:{Accept:'application/json',Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'})
 const data:unknown=await response.json()
 if(!response.ok)throw new Error(typeof data==='object'&&data!==null&&'message'in data&&typeof data.message==='string'?data.message:'The examination operation failed.')
 return data as Record<string,unknown>
}
export default function ExaminationWorkspace({token,role}:Props){
 const [data,setData]=useState<Overview>({questionBanks:[],examinations:[],classes:[],subjects:[],questions:[]})
 const [loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const [bankName,setBankName]=useState(''),[bankSubject,setBankSubject]=useState('')
 const [questionBank,setQuestionBank]=useState(''),[prompt,setPrompt]=useState(''),[questionType,setQuestionType]=useState('multiple_choice'),[optionA,setOptionA]=useState(''),[optionB,setOptionB]=useState(''),[optionC,setOptionC]=useState(''),[optionD,setOptionD]=useState(''),[correct,setCorrect]=useState('A')
 const [examTitle,setExamTitle]=useState(''),[examClass,setExamClass]=useState(''),[examSubject,setExamSubject]=useState(''),[duration,setDuration]=useState('60')
 const [selectedExam,setSelectedExam]=useState(''),[selectedQuestion,setSelectedQuestion]=useState(''),[marks,setMarks]=useState('1')
 const reload=useCallback(async()=>{setLoading(true);setError('');try{const result=await request(token,'/api/examinations/staff/overview');setData({questionBanks:result.questionBanks as Bank[],examinations:result.examinations as Exam[],classes:result.classes as ClassItem[],subjects:result.subjects as Subject[],questions:result.questions as Question[]})}catch(e){setError(e instanceof Error?e.message:'Examination workspace could not be loaded.')}finally{setLoading(false)}},[token])
 useEffect(()=>{void reload()},[reload])
 const run=async(path:string,body:unknown,success:string)=>{setError('');setNotice('');try{await request(token,path,'POST',body);setNotice(success);await reload()}catch(e){setError(e instanceof Error?e.message:'The operation failed.')}}
 const createBank=()=>void run('/api/examinations/staff/question-banks',{subjectId:bankSubject,name:bankName},'Question bank created.')
 const createQuestion=async()=>{
  const options=questionType==='essay'||questionType==='short_answer'?[]:questionType==='true_false'?[
   {optionKey:'A',optionText:'True',isCorrect:correct==='A',sortOrder:0},
   {optionKey:'B',optionText:'False',isCorrect:correct==='B',sortOrder:1}
  ]:[
   {optionKey:'A',optionText:optionA,isCorrect:correct==='A',sortOrder:0},
   {optionKey:'B',optionText:optionB,isCorrect:correct==='B',sortOrder:1},
   {optionKey:'C',optionText:optionC,isCorrect:correct==='C',sortOrder:2},
   {optionKey:'D',optionText:optionD,isCorrect:correct==='D',sortOrder:3}
  ]
  await run('/api/examinations/staff/questions',{questionBankId:questionBank,questionType,prompt,defaultMarks:1,difficulty:'medium',options},'Question saved.')
 }
 const createExam=()=>void run('/api/examinations/staff/examinations',{classId:examClass,subjectId:examSubject,title:examTitle,durationMinutes:Number(duration)},'Draft examination created.')
 const attach=()=>void run(`/api/examinations/staff/examinations/${selectedExam}/questions`,{questionId:selectedQuestion,marks:Number(marks),sortOrder:0},'Question attached to examination.')
 const publish=async(id:string)=>{await run(`/api/examinations/staff/examinations/${id}/publish`,{},'Examination published.')}
 return <section style={{padding:24,maxWidth:1200}}><header><p>ASSESSMENT MANAGEMENT · {role==='teacher'?'TEACHER':'SCHOOL ADMIN'}</p><h1>CBT &amp; examinations</h1><p>Build question banks, prepare draft examinations and publish assessments within your school.</p></header>
 {error&&<p role="alert" style={{color:'#b42318'}}>{error}</p>}{notice&&<p role="status">{notice}</p>}
 {loading?<p>Loading examination workspace…</p>:<>
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))',gap:16}}>
 <form onSubmit={e=>{e.preventDefault();createBank()}} style={{padding:16,border:'1px solid #ddd',borderRadius:12}}><h2>1. Create question bank</h2><label>Subject<select required value={bankSubject} onChange={e=>setBankSubject(e.target.value)}><option value="">Choose subject</option>{data.subjects.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label>Bank name<input required value={bankName} onChange={e=>setBankName(e.target.value)} /></label><button disabled={!bankSubject||!bankName.trim()}>Create bank</button></form>
 <form onSubmit={e=>{e.preventDefault();void createQuestion()}} style={{padding:16,border:'1px solid #ddd',borderRadius:12}}><h2>2. Add question</h2><label>Question bank<select required value={questionBank} onChange={e=>setQuestionBank(e.target.value)}><option value="">Choose bank</option>{data.questionBanks.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>Question type<select value={questionType} onChange={e=>setQuestionType(e.target.value)}><option value="multiple_choice">Multiple choice</option><option value="multiple_select">Multiple select</option><option value="true_false">True / False</option><option value="short_answer">Short answer</option><option value="essay">Essay</option></select></label><label>Question prompt<textarea required value={prompt} onChange={e=>setPrompt(e.target.value)} /></label>{!['essay','short_answer'].includes(questionType)&&<><label>Option A<input required value={optionA} onChange={e=>setOptionA(e.target.value)}/></label><label>Option B<input required value={optionB} onChange={e=>setOptionB(e.target.value)}/></label>{questionType!=='true_false'&&<><label>Option C<input required value={optionC} onChange={e=>setOptionC(e.target.value)}/></label><label>Option D<input required value={optionD} onChange={e=>setOptionD(e.target.value)}/></label></>}<label>Correct option<select value={correct} onChange={e=>setCorrect(e.target.value)}>{['A','B',...(questionType==='true_false'?[]:['C','D'])].map(x=><option key={x}>{x}</option>)}</select></label></>}<button disabled={!questionBank||!prompt.trim()}>Save question</button></form>
 <form onSubmit={e=>{e.preventDefault();createExam()}} style={{padding:16,border:'1px solid #ddd',borderRadius:12}}><h2>3. Create examination</h2><label>Examination title<input required value={examTitle} onChange={e=>setExamTitle(e.target.value)}/></label><label>Class<select required value={examClass} onChange={e=>setExamClass(e.target.value)}><option value="">Choose class</option>{data.classes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Subject<select required value={examSubject} onChange={e=>setExamSubject(e.target.value)}><option value="">Choose subject</option>{data.subjects.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Duration (minutes)<input type="number" min="1" max="600" required value={duration} onChange={e=>setDuration(e.target.value)}/></label><button disabled={!examTitle.trim()||!examClass||!examSubject}>Create draft</button></form>
 <form onSubmit={e=>{e.preventDefault();attach()}} style={{padding:16,border:'1px solid #ddd',borderRadius:12}}><h2>4. Add question to draft</h2><label>Draft examination<select required value={selectedExam} onChange={e=>setSelectedExam(e.target.value)}><option value="">Choose draft</option>{data.examinations.filter(x=>x.status==='draft').map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label><label>Question bank item<select required value={selectedQuestion} onChange={e=>setSelectedQuestion(e.target.value)}><option value="">Choose question</option>{data.questions.filter(q=>!questionBank||q.questionBankId===questionBank).map(q=><option key={q.id} value={q.id}>{q.prompt.slice(0,90)}</option>)}</select></label><label>Marks<input type="number" min="0.01" step="0.01" value={marks} onChange={e=>setMarks(e.target.value)}/></label><button disabled={!selectedExam||!selectedQuestion}>Attach question</button></form>
 </div>
 <h2>School examinations</h2><div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr>{['Title','Class','Subject','Status','Attempts','Action'].map(x=><th key={x} style={{textAlign:'left',padding:10}}>{x}</th>)}</tr></thead><tbody>{data.examinations.map(exam=><tr key={exam.id}><td>{exam.title}</td><td>{exam.className}</td><td>{exam.subjectName}</td><td>{exam.status}</td><td>{exam.attemptCount}</td><td>{exam.status==='draft'&&<button type="button" onClick={()=>void publish(exam.id)}>Publish</button>}</td></tr>)}</tbody></table></div>
 </>}
 </section>
}
