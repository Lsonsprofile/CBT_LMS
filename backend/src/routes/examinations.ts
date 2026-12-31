import { Router, type Response } from 'express'
import { z } from 'zod'
import { withSchoolMembershipTransaction } from '../config/database.js'
import { requireSchoolUser, requireSchoolRole, type SchoolUserIdentity } from '../middleware/school-auth.js'
import { userHasPermission } from '../middleware/user-permissions.js'

const router = Router()
const uuid = z.string().uuid()
const bankSchema = z.object({ subjectId: uuid, name: z.string().trim().min(1).max(160), description: z.string().max(5000).optional() }).strict()
const optionSchema = z.object({ optionKey: z.string().trim().min(1).max(12), optionText: z.string().trim().min(1).max(4000), isCorrect: z.boolean(), sortOrder: z.number().int().min(0).max(100).optional() }).strict()
const questionSchema = z.object({
  questionBankId: uuid, questionType: z.enum(['multiple_choice','multiple_select','true_false','short_answer']),
  prompt: z.string().trim().min(1).max(12000), explanation: z.string().max(5000).optional(),
  defaultMarks: z.number().positive().max(10000), difficulty: z.enum(['easy','medium','hard']).default('medium'),
  options: z.array(optionSchema).max(20).optional(),
}).strict()
const examSchema = z.object({
  classId: uuid, subjectId: uuid, academicYearId: uuid, term: z.string().trim().min(1).max(40), passMark: z.number().min(0).max(100).default(40), title: z.string().trim().min(1).max(200),
  instructions: z.string().max(10000).optional(), durationMinutes: z.number().int().positive().max(600),
  startsAt: z.string().datetime({ offset: true }).nullable().optional(),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
}).strict()
const attachSchema = z.object({ questionId: uuid, marks: z.number().positive().max(10000), sortOrder: z.number().int().min(0).max(1000) }).strict()
const answerSchema = z.object({ selectedOptionIds: z.array(uuid).max(20).default([]), answerText: z.string().max(20000).nullable().optional() }).strict()

const identity = (response: Response) =>
  response.locals.schoolUser as SchoolUserIdentity
const membership = (response: Response) =>
  (response.locals.schoolSession as { membershipId?: string } | undefined)?.membershipId

async function allowed(user: SchoolUserIdentity, response: Response, permission: string) {
  return userHasPermission(user.id, user.role, permission, membership(response))
}
function fail(response: Response, status: number, message: string) {
  response.status(status).json({ message })
}
async function inSchool<T>(user: SchoolUserIdentity, work: (client: import('pg').PoolClient) => Promise<T>) {
  return withSchoolMembershipTransaction(user.id, user.schoolId, work)
}
function canManage(role: SchoolUserIdentity['role']) { return role === 'teacher' }

router.use(requireSchoolUser, requireSchoolRole('school_admin','teacher','student'))

// Staff: list school-owned banks, examinations and classes/subjects available to this school.
router.get('/staff/overview', async (_request, response, next) => {
  const user = identity(response)
  if (!canManage(user.role) || !await allowed(user, response, 'exams.view')) return fail(response,403,'Examination access is not permitted.')
  try {
    const data = await inSchool(user, async client => {
      const banks = await client.query(`SELECT bank.id, bank.subject_id AS "subjectId", bank.name, bank.description,
          COUNT(question.id)::int AS "questionCount"
          FROM question_banks bank LEFT JOIN questions question
            ON question.question_bank_id=bank.id AND question.school_id=bank.school_id
          WHERE bank.school_id=$1 AND ($2 <> 'teacher' OR EXISTS (
            SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1
              AND assignment.teacher_id=$3 AND assignment.subject_id=bank.subject_id
              AND assignment.role_type='subject_teacher'
          )) GROUP BY bank.id ORDER BY bank.name`,[user.schoolId,user.role,user.id])
      const exams = await client.query(`SELECT exam.id, exam.title, exam.status, exam.duration_minutes AS "durationMinutes",
          exam.starts_at AS "startsAt", exam.ends_at AS "endsAt", class.name AS "className",
          subject.name AS "subjectName", COUNT(DISTINCT attempt.id)::int AS "attemptCount"
          FROM examinations exam JOIN classes class ON class.id=exam.class_id AND class.school_id=exam.school_id
          JOIN subjects subject ON subject.id=exam.subject_id AND subject.school_id=exam.school_id
          LEFT JOIN exam_attempts attempt ON attempt.examination_id=exam.id AND attempt.school_id=exam.school_id
          WHERE exam.school_id=$1 AND ($2 <> 'teacher' OR
            EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1
              AND assignment.teacher_id=$3 AND assignment.subject_id=exam.subject_id
              AND assignment.role_type='subject_teacher' AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
            OR EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1
              AND assignment.teacher_id=$3 AND assignment.class_id=exam.class_id AND assignment.role_type='class_teacher')
          ) GROUP BY exam.id,class.name,subject.name ORDER BY exam.created_at DESC`,[user.schoolId,user.role,user.id])
      const classes = await client.query(`SELECT id,name FROM classes WHERE school_id=$1 AND ($2 <> 'teacher' OR EXISTS (
          SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1 AND assignment.teacher_id=$3
            AND (
              assignment.class_id=classes.id
              OR (assignment.class_id IS NULL AND assignment.role_type='subject_teacher'
                AND EXISTS (SELECT 1 FROM subjects assigned_subject
                  JOIN class_courses class_course ON class_course.course_id=assigned_subject.course_id
                    AND class_course.class_id=classes.id AND class_course.school_id=$1 AND class_course.status='active'
                  WHERE assigned_subject.id=assignment.subject_id AND assigned_subject.school_id=$1))
            )
        )) ORDER BY name`,[user.schoolId,user.role,user.id])
      const subjects = await client.query(`SELECT id,name,course_id AS "courseId" FROM subjects WHERE school_id=$1 AND status=$2 AND ($3 <> 'teacher' OR EXISTS (
          SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1 AND assignment.teacher_id=$4
            AND assignment.subject_id=subjects.id AND assignment.role_type='subject_teacher'
        )) ORDER BY name`,[user.schoolId,'active',user.role,user.id])
      const questions = await client.query(`SELECT question.id,question.question_bank_id AS "questionBankId",question.prompt,question.question_type AS "questionType"
        FROM questions question JOIN question_banks bank ON bank.id=question.question_bank_id AND bank.school_id=question.school_id
        WHERE question.school_id=$1 AND question.is_active=true AND ($2 <> 'teacher' OR EXISTS (
          SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1 AND assignment.teacher_id=$3
            AND assignment.subject_id=bank.subject_id AND assignment.role_type='subject_teacher'
        )) ORDER BY question.created_at DESC`,[user.schoolId,user.role,user.id])
      const academicYears = await client.query('SELECT id,name,is_current AS "isCurrent" FROM academic_years WHERE school_id=$1 ORDER BY is_current DESC,start_date DESC',[user.schoolId])
      return { questionBanks:banks.rows, examinations:exams.rows, classes:classes.rows, subjects:subjects.rows, questions:questions.rows, academicYears:academicYears.rows }
    })
    response.setHeader('Cache-Control','no-store')
    response.json(data)
  } catch(error) { next(error) }
})

// Staff: create question banks.
router.post('/staff/question-banks', async (request,response,next) => {
  const user=identity(response), parsed=bankSchema.safeParse(request.body)
  if(!canManage(user.role) || !await allowed(user,response,'exams.manage')) return fail(response,403,'Question-bank management is not permitted.')
  if(!parsed.success) return fail(response,400,'Provide a valid subject, bank name and description.')
  try {
    const result=await inSchool(user,client=>client.query(
      `INSERT INTO question_banks(school_id,subject_id,name,description,created_by)
       SELECT $1,subject.id,$3,$4,$5 FROM subjects subject
       WHERE subject.id=$2 AND subject.school_id=$1 AND subject.status='active'
         AND ($6 <> 'teacher' OR EXISTS (
           SELECT 1 FROM teacher_assignments assignment
           WHERE assignment.school_id=$1 AND assignment.teacher_id=$5
             AND assignment.subject_id=subject.id AND assignment.role_type='subject_teacher'
         ))
       RETURNING id,subject_id AS "subjectId",name,description`,
      [user.schoolId,parsed.data.subjectId,parsed.data.name,parsed.data.description??'',user.id,user.role]))
    if(!result.rowCount) return fail(response,404,'The subject does not belong to this school.')
    response.status(201).json({questionBank:result.rows[0]})
  } catch(error){next(error)}
})

// Staff: add a question and its options atomically.
router.post('/staff/questions', async(request,response,next)=>{
  const user=identity(response),parsed=questionSchema.safeParse(request.body)
  if(!canManage(user.role)||!await allowed(user,response,'exams.manage')) return fail(response,403,'Question management is not permitted.')
  if(!parsed.success) return fail(response,400,'The question payload is invalid.')
  const q=parsed.data
  if(['multiple_choice','multiple_select','true_false'].includes(q.questionType)){
    if(!q.options||q.options.length<2||!q.options.some(o=>o.isCorrect)) return fail(response,400,'Objective questions require at least two options and a correct answer.')
    if(q.questionType==='multiple_choice'&&q.options.filter(o=>o.isCorrect).length!==1) return fail(response,400,'A multiple-choice question must have exactly one correct option.')
    if(q.questionType==='true_false'&&(q.options.length!==2||q.options.some(o=>!['true','false'].includes(o.optionText.toLowerCase())))) return fail(response,400,'True/false questions require True and False options.')
  } else if(q.options?.length) return fail(response,400,'Written questions cannot contain answer options.')
  try{
    const result=await inSchool(user,async client=>{
      const bank=await client.query('SELECT id FROM question_banks WHERE id=$1 AND school_id=$2',[q.questionBankId,user.schoolId])
      if(!bank.rowCount) return null
      const inserted=await client.query(
        `INSERT INTO questions(school_id,question_bank_id,question_type,prompt,explanation,default_marks,difficulty,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [user.schoolId,q.questionBankId,q.questionType,q.prompt,q.explanation??'',q.defaultMarks,q.difficulty,user.id])
      const questionId=inserted.rows[0].id
      for(const [index,option] of (q.options??[]).entries()) await client.query(
        `INSERT INTO question_options(school_id,question_id,option_key,option_text,is_correct,sort_order)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [user.schoolId,questionId,option.optionKey,option.optionText,option.isCorrect,option.sortOrder??index])
      return {id:questionId}
    })
    if(!result) return fail(response,404,'Question bank not found in this school.')
    response.status(201).json({question:result})
  }catch(error){next(error)}
})

// Staff: create a draft examination.
router.post('/staff/examinations',async(request,response,next)=>{
  const user=identity(response),parsed=examSchema.safeParse(request.body)
  if(!canManage(user.role)||!await allowed(user,response,'exams.manage')) return fail(response,403,'Examination management is not permitted.')
  if(!parsed.success) return fail(response,400,'The examination details are invalid.')
  const exam=parsed.data
  if(exam.startsAt&&exam.endsAt&&new Date(exam.endsAt)<=new Date(exam.startsAt)) return fail(response,400,'The examination end must be after its start.')
  try{
    const result=await inSchool(user,client=>client.query(
      `INSERT INTO examinations(school_id,class_id,subject_id,academic_year_id,term,pass_mark,title,instructions,duration_minutes,starts_at,ends_at,created_by)
       SELECT $1,class.id,subject.id,$4,$5,$6,$7,$8,$9,$10,$11,$12
       FROM classes class
       JOIN academic_years academic_year ON academic_year.id=$4 AND academic_year.school_id=$1
       JOIN subjects subject ON subject.id=$3 AND subject.school_id=$1 AND subject.status='active'
       JOIN class_courses class_course ON class_course.class_id=class.id AND class_course.school_id=$1
         AND class_course.course_id=subject.course_id AND class_course.status='active'
       WHERE class.id=$2 AND class.school_id=$1
         AND ($13 <> 'teacher' OR
           EXISTS (SELECT 1 FROM teacher_assignments assignment
             WHERE assignment.school_id=$1 AND assignment.teacher_id=$12
               AND assignment.role_type='subject_teacher' AND assignment.subject_id=subject.id
               AND (assignment.class_id IS NULL OR assignment.class_id=class.id))
           OR EXISTS (SELECT 1 FROM teacher_assignments assignment
             WHERE assignment.school_id=$1 AND assignment.teacher_id=$12
               AND assignment.role_type='class_teacher' AND assignment.class_id=class.id))
       RETURNING id,title,status`,
      [user.schoolId,exam.classId,exam.subjectId,exam.academicYearId,exam.term,exam.passMark,exam.title,exam.instructions??'',exam.durationMinutes,exam.startsAt??null,exam.endsAt??null,user.id,user.role]))
    if(!result.rowCount) return fail(response,404,'The selected class or subject does not belong to this school.')
    response.status(201).json({examination:result.rows[0]})
  }catch(error){next(error)}
})

// Staff: attach an immutable content snapshot while the exam is still a draft.
router.post('/staff/examinations/:id/questions',async(request,response,next)=>{
  const user=identity(response),examId=uuid.safeParse(request.params.id),parsed=attachSchema.safeParse(request.body)
  if(!canManage(user.role)||!await allowed(user,response,'exams.manage')) return fail(response,403,'Examination management is not permitted.')
  if(!examId.success||!parsed.success) return fail(response,400,'Provide a valid examination and question selection.')
  try{
    const result=await inSchool(user,async client=>{
      const exam=await client.query(`SELECT exam.id FROM examinations exam WHERE exam.id=$1 AND exam.school_id=$2 AND exam.status='draft'
        AND ($3 <> 'teacher' OR
          EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2 AND assignment.teacher_id=$4
            AND assignment.subject_id=exam.subject_id AND assignment.role_type='subject_teacher'
            AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
          OR EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2 AND assignment.teacher_id=$4
            AND assignment.class_id=exam.class_id AND assignment.role_type='class_teacher'))
        FOR UPDATE OF exam`,[examId.data,user.schoolId,user.role,user.id])
      if(!exam.rowCount) return 'missing'
      const question=await client.query(
        `SELECT question.id,question.question_type AS "questionType",question.prompt,question.explanation,
          question.default_marks AS "defaultMarks",
          COALESCE(jsonb_agg(jsonb_build_object('id',q_option.id,'key',q_option.option_key,'text',q_option.option_text,'isCorrect',q_option.is_correct,'sortOrder',q_option.sort_order) ORDER BY q_option.sort_order)
            FILTER(WHERE q_option.id IS NOT NULL),'[]'::jsonb) AS options
         FROM questions question
         JOIN question_banks bank ON bank.id=question.question_bank_id AND bank.school_id=question.school_id
         JOIN examinations exam ON exam.id=$3 AND exam.school_id=question.school_id AND exam.subject_id=bank.subject_id
         LEFT JOIN question_options q_option
           ON q_option.question_id=question.id AND q_option.school_id=question.school_id
         WHERE question.id=$1 AND question.school_id=$2 AND question.is_active=true
         GROUP BY question.id`,
        [parsed.data.questionId,user.schoolId,examId.data])
      if(!question.rowCount) return 'question'
      const q=question.rows[0]
      const order=await client.query(
        'SELECT COALESCE(MAX(sort_order),-1)+1 AS next_order FROM exam_questions WHERE examination_id=$1 AND school_id=$2',
        [examId.data,user.schoolId])
      await client.query(
        `INSERT INTO exam_questions(school_id,examination_id,question_id,sort_order,marks,snapshot)
         VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [user.schoolId,examId.data,q.id,order.rows[0].next_order,parsed.data.marks,JSON.stringify({
          questionType:q.questionType,prompt:q.prompt,explanation:q.explanation,options:q.options
        })])
      return 'ok'
    })
    if(result==='missing') return fail(response,404,'Draft examination not found.')
    if(result==='question') return fail(response,404,'Question not found in this school.')
    response.status(201).json({message:'Question added to examination.'})
  }catch(error){next(error)}
})

// Staff: publish only when at least one question is attached.
router.post('/staff/examinations/:id/publish',async(request,response,next)=>{
  const user=identity(response),examId=uuid.safeParse(request.params.id)
  if(!canManage(user.role)||!await allowed(user,response,'exams.manage')) return fail(response,403,'Examination management is not permitted.')
  if(!examId.success) return fail(response,400,'Invalid examination identifier.')
  try{
    const result=await inSchool(user,async client=>{
      const exam=await client.query(`SELECT exam.id FROM examinations exam WHERE exam.id=$1 AND exam.school_id=$2 AND exam.status='draft'
        AND ($3 <> 'teacher' OR
          EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2 AND assignment.teacher_id=$4
            AND assignment.subject_id=exam.subject_id AND assignment.role_type='subject_teacher'
            AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
          OR EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2 AND assignment.teacher_id=$4
            AND assignment.class_id=exam.class_id AND assignment.role_type='class_teacher'))
        FOR UPDATE OF exam`,[examId.data,user.schoolId,user.role,user.id])
      if(!exam.rowCount) return 'missing'
      const count=await client.query('SELECT COUNT(*)::int AS count FROM exam_questions WHERE examination_id=$1 AND school_id=$2',[examId.data,user.schoolId])
      if(count.rows[0].count<1) return 'empty'
      await client.query("UPDATE examinations SET status='published',published_at=NOW(),updated_at=NOW() WHERE id=$1 AND school_id=$2",[examId.data,user.schoolId])
      return 'ok'
    })
    if(result==='missing') return fail(response,404,'Draft examination not found.')
    if(result==='empty') return fail(response,400,'Add at least one question before publishing.')
    response.json({message:'Examination published.'})
  }catch(error){next(error)}
})

// Student: list exams for the student's active class. Never return answer keys.
router.get('/student/available',async(_request,response,next)=>{
  const user=identity(response)
  if(user.role!=='student'||!await allowed(user,response,'student.exams.view')) return fail(response,403,'Examination access is not permitted.')
  try{
    const result=await inSchool(user,client=>client.query(
      `SELECT exam.id,exam.title,exam.instructions,exam.duration_minutes AS "durationMinutes",
        exam.starts_at AS "startsAt",exam.ends_at AS "endsAt",class.name AS "className",subject.name AS "subjectName",
        COUNT(eq.id)::int AS "questionCount"
       FROM student_enrolments enrolment JOIN examinations exam
         ON exam.class_id=enrolment.class_id AND exam.school_id=enrolment.school_id
       JOIN classes class ON class.id=exam.class_id AND class.school_id=exam.school_id
       JOIN subjects subject ON subject.id=exam.subject_id AND subject.school_id=exam.school_id
       LEFT JOIN exam_questions eq ON eq.examination_id=exam.id AND eq.school_id=exam.school_id
       WHERE enrolment.school_id=$1 AND enrolment.student_id=$2 AND enrolment.status='active'
         AND exam.status IN ('published','in_progress')
         AND (exam.starts_at IS NULL OR exam.starts_at<=NOW())
         AND (exam.ends_at IS NULL OR exam.ends_at>NOW())
       GROUP BY exam.id,class.name,subject.name ORDER BY exam.starts_at NULLS LAST,exam.created_at DESC`,
      [user.schoolId,user.id]))
    response.setHeader('Cache-Control','no-store');response.json({examinations:result.rows})
  }catch(error){next(error)}
})

// Student: start or resume a timed attempt.
router.post('/student/examinations/:id/start',async(request,response,next)=>{
  const user=identity(response),examId=uuid.safeParse(request.params.id)
  if(user.role!=='student'||!await allowed(user,response,'student.exams.view')) return fail(response,403,'Examination access is not permitted.')
  if(!examId.success) return fail(response,400,'Invalid examination identifier.')
  try{
    const result=await inSchool(user,async client=>{
      const exam=await client.query(
        `SELECT exam.id,exam.duration_minutes FROM examinations exam
         JOIN student_enrolments enrolment ON enrolment.school_id=exam.school_id AND enrolment.class_id=exam.class_id
         WHERE exam.id=$1 AND exam.school_id=$2 AND enrolment.student_id=$3 AND enrolment.status='active'
           AND exam.status IN ('published','in_progress')
           AND (exam.starts_at IS NULL OR exam.starts_at<=NOW())
           AND (exam.ends_at IS NULL OR exam.ends_at>NOW()) FOR SHARE OF exam`,
        [examId.data,user.schoolId,user.id])
      if(!exam.rowCount) return null
      const prior=await client.query(
        `SELECT id,status,started_at AS "startedAt",submitted_at AS "submittedAt"
         FROM exam_attempts WHERE school_id=$1 AND examination_id=$2 AND student_id=$3
         ORDER BY attempt_number DESC LIMIT 1`,
        [user.schoolId,examId.data,user.id])
      if(prior.rowCount&&prior.rows[0].status==='in_progress') return prior.rows[0]
      const number=prior.rowCount?Number((await client.query(
        'SELECT COALESCE(MAX(attempt_number),0)+1 AS next FROM exam_attempts WHERE school_id=$1 AND examination_id=$2 AND student_id=$3',
        [user.schoolId,examId.data,user.id])).rows[0].next):1
      const inserted=await client.query(
        `INSERT INTO exam_attempts(school_id,examination_id,student_id,attempt_number,status)
         VALUES($1,$2,$3,$4,'in_progress') RETURNING id,status,started_at AS "startedAt",submitted_at AS "submittedAt"`,
        [user.schoolId,examId.data,user.id,number])
      return inserted.rows[0]
    })
    if(!result) return fail(response,404,'This examination is not available to your class.')
    response.status(201).json({attempt:result})
  }catch(error){next(error)}
})

// Student: fetch a live attempt using the frozen exam snapshot, with answer keys stripped.
router.get('/student/attempts/:id',async(request,response,next)=>{
  const user=identity(response),attemptId=uuid.safeParse(request.params.id)
  if(user.role!=='student'||!await allowed(user,response,'student.exams.view')) return fail(response,403,'Examination access is not permitted.')
  if(!attemptId.success) return fail(response,400,'Invalid attempt identifier.')
  try{
    const data=await inSchool(user,async client=>{
      const attempt=await client.query(
        `SELECT attempt.id,attempt.status,attempt.started_at AS "startedAt",exam.duration_minutes AS "durationMinutes",
          exam.title,exam.instructions
         FROM exam_attempts attempt JOIN examinations exam
          ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
         WHERE attempt.id=$1 AND attempt.school_id=$2 AND attempt.student_id=$3`,
        [attemptId.data,user.schoolId,user.id])
      if(!attempt.rowCount)return null
      const questions=await client.query(
        `SELECT eq.id,eq.marks,eq.sort_order AS "sortOrder",
          eq.snapshot->>'questionType' AS "questionType",eq.snapshot->>'prompt' AS prompt,
          eq.snapshot->>'explanation' AS explanation,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',opt->>'id','key',opt->>'key','text',opt->>'text','sortOrder',opt->>'sortOrder') ORDER BY (opt->>'sortOrder')::int)
            FROM jsonb_array_elements(eq.snapshot->'options') opt),'[]'::jsonb) AS options,
          answer.selected_option_ids AS "selectedOptionIds",answer.answer_text AS "answerText"
         FROM exam_questions eq LEFT JOIN student_answers answer
           ON answer.exam_question_id=eq.id AND answer.attempt_id=$1 AND answer.school_id=eq.school_id
         WHERE eq.examination_id=(SELECT examination_id FROM exam_attempts WHERE id=$1 AND school_id=$2)
           AND eq.school_id=$2 ORDER BY eq.sort_order`,
        [attemptId.data,user.schoolId])
      return {attempt:attempt.rows[0],questions:questions.rows}
    })
    if(!data)return fail(response,404,'Attempt not found.')
    response.setHeader('Cache-Control','no-store');response.json(data)
  }catch(error){next(error)}
})

// Student: save an answer only while the attempt is active and within its time limit.
router.put('/student/attempts/:attemptId/questions/:questionId/answer',async(request,response,next)=>{
  const user=identity(response),attemptId=uuid.safeParse(request.params.attemptId),questionId=uuid.safeParse(request.params.questionId),parsed=answerSchema.safeParse(request.body)
  if(user.role!=='student'||!await allowed(user,response,'student.exams.view'))return fail(response,403,'Examination access is not permitted.')
  if(!attemptId.success||!questionId.success||!parsed.success)return fail(response,400,'The answer payload is invalid.')
  try{
    const result=await inSchool(user,async client=>{
      const valid=await client.query(
        `SELECT attempt.id FROM exam_attempts attempt
         JOIN examinations exam ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
         JOIN exam_questions eq ON eq.examination_id=exam.id AND eq.school_id=exam.school_id
         WHERE attempt.id=$1 AND eq.id=$2 AND attempt.school_id=$3 AND attempt.student_id=$4
           AND attempt.status='in_progress'
           AND NOW()<=attempt.started_at+(exam.duration_minutes*INTERVAL '1 minute')
         FOR UPDATE OF attempt`,
        [attemptId.data,questionId.data,user.schoolId,user.id])
      if(!valid.rowCount)return false
      await client.query(
        `INSERT INTO student_answers(school_id,attempt_id,exam_question_id,selected_option_ids,answer_text)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(attempt_id,exam_question_id) DO UPDATE SET
          selected_option_ids=EXCLUDED.selected_option_ids,answer_text=EXCLUDED.answer_text,answered_at=NOW()`,
        [user.schoolId,attemptId.data,questionId.data,parsed.data.selectedOptionIds,parsed.data.answerText??null])
      return true
    })
    if(!result)return fail(response,409,'The attempt is no longer active or the time limit has expired.')
    response.json({message:'Answer saved.'})
  }catch(error){next(error)}
})

// Student: submit; objective questions are auto-marked from the immutable snapshot.
router.post('/student/attempts/:id/submit',async(request,response,next)=>{
  const user=identity(response),attemptId=uuid.safeParse(request.params.id)
  if(user.role!=='student'||!await allowed(user,response,'student.exams.view'))return fail(response,403,'Examination access is not permitted.')
  if(!attemptId.success)return fail(response,400,'Invalid attempt identifier.')
  try{
    const result=await inSchool(user,async client=>{
      const attempt=await client.query(
        `SELECT attempt.id,exam.duration_minutes FROM exam_attempts attempt
         JOIN examinations exam ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
         WHERE attempt.id=$1 AND attempt.school_id=$2 AND attempt.student_id=$3 AND attempt.status='in_progress'
         FOR UPDATE OF attempt`,
        [attemptId.data,user.schoolId,user.id])
      if(!attempt.rowCount)return null
      const questions=await client.query(
        `SELECT eq.id,eq.marks,eq.snapshot FROM exam_questions eq
         JOIN exam_attempts attempt ON attempt.examination_id=eq.examination_id AND attempt.school_id=eq.school_id
         WHERE attempt.id=$1 AND attempt.school_id=$2`,
        [attemptId.data,user.schoolId])
      let total=0,allObjective=true
      for(const q of questions.rows){
        const type=q.snapshot.questionType
        if(!['multiple_choice','multiple_select','true_false'].includes(type)){allObjective=false;continue}
        const answer=await client.query('SELECT selected_option_ids FROM student_answers WHERE attempt_id=$1 AND exam_question_id=$2 AND school_id=$3',[attemptId.data,q.id,user.schoolId])
        const chosen=(answer.rows[0]?.selected_option_ids??[]).map((id:string)=>String(id)).sort()
        const correct=(q.snapshot.options??[]).filter((o:{isCorrect:boolean})=>o.isCorrect).map((o:{id:string})=>String(o.id)).sort()
        const correctAnswer=chosen.length===correct.length&&chosen.every((id:string,index:number)=>id===correct[index])
        const marks=correctAnswer?Number(q.marks):0;total+=marks
        await client.query(
          'UPDATE student_answers SET awarded_marks=$1 WHERE attempt_id=$2 AND exam_question_id=$3 AND school_id=$4',
          [marks,attemptId.data,q.id,user.schoolId])
      }
      if(allObjective) await client.query(
        `UPDATE exam_attempts SET status='graded',submitted_at=NOW(),score=$1 WHERE id=$2 AND school_id=$3`,
        [total,attemptId.data,user.schoolId])
      else await client.query(
        `UPDATE exam_attempts SET status='submitted',submitted_at=NOW(),score=$1 WHERE id=$2 AND school_id=$3`,
        [total,attemptId.data,user.schoolId])
      return {status:allObjective?'graded':'submitted',objectiveScore:total,manualGradingRequired:!allObjective}
    })
    if(!result)return fail(response,404,'Active attempt not found.')
    response.json({message:'Examination submitted.',...result})
  }catch(error){next(error)}
})

// School staff: view school examination outcomes. Results permission is separate from authoring.
router.get('/staff/results',async(_request,response,next)=>{
  const user=identity(response)
  if(!canManage(user.role)||!await allowed(user,response,'results.view'))return fail(response,403,'Results access is not permitted.')
  try{
    const result=await inSchool(user,client=>client.query(
      `SELECT exam.id AS "examinationId",exam.title,attempt.id AS "attemptId",
        student.id AS "studentId",student.first_name AS "firstName",student.last_name AS "lastName",
        attempt.status,attempt.started_at AS "startedAt",attempt.submitted_at AS "submittedAt",attempt.score
       FROM examinations exam JOIN exam_attempts attempt
        ON attempt.examination_id=exam.id AND attempt.school_id=exam.school_id
       JOIN users student ON student.id=attempt.student_id
       WHERE exam.school_id=$1 AND ($2 <> 'teacher' OR
         EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1 AND assignment.teacher_id=$3
           AND assignment.subject_id=exam.subject_id AND assignment.role_type='subject_teacher'
           AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
         OR EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$1 AND assignment.teacher_id=$3
           AND assignment.class_id=exam.class_id AND assignment.role_type='class_teacher'))
       ORDER BY attempt.submitted_at DESC NULLS LAST,student.last_name,student.first_name
       LIMIT 500`,[user.schoolId,user.role,user.id]))
    response.setHeader('Cache-Control','no-store');response.json({results:result.rows})
  }catch(error){next(error)}
})



const reportCardGenerateSchema=z.object({academicYearId:uuid,classId:uuid,term:z.string().trim().min(1).max(40)}).strict()

// Generate draft report cards from the latest fully graded attempt per examination.
router.post('/staff/report-cards/generate',async(request,response,next)=>{
  const user=identity(response),parsed=reportCardGenerateSchema.safeParse(request.body)
  if(!canManage(user.role)||!await allowed(user,response,'results.manage'))return fail(response,403,'Report-card generation is not permitted.')
  if(!parsed.success)return fail(response,400,'Choose a valid academic year, class and term.')
  try{
    const generated=await inSchool(user,async client=>{
      const scope=await client.query(
        `SELECT id FROM classes WHERE id=$1 AND school_id=$2
         AND EXISTS(SELECT 1 FROM academic_years WHERE id=$3 AND school_id=$2)
         AND EXISTS(SELECT 1 FROM teacher_assignments assignment
           WHERE assignment.school_id=$2 AND assignment.teacher_id=$4
             AND (assignment.class_id=classes.id OR
               (assignment.role_type='subject_teacher' AND assignment.class_id IS NULL
                AND EXISTS(SELECT 1 FROM class_courses cc JOIN subjects s ON s.course_id=cc.course_id
                  WHERE cc.school_id=$2 AND cc.class_id=classes.id AND cc.status='active'
                    AND s.id=assignment.subject_id))))
         FOR SHARE`,
        [parsed.data.classId,user.schoolId,parsed.data.academicYearId,user.id])
      if(!scope.rowCount)return {error:'class'}
      const rows=await client.query(
        `WITH latest_attempts AS (
           SELECT DISTINCT ON (attempt.examination_id,attempt.student_id)
             attempt.id,attempt.student_id,attempt.examination_id,exam.subject_id,exam.pass_mark
           FROM exam_attempts attempt
           JOIN examinations exam ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
           WHERE attempt.school_id=$1 AND exam.academic_year_id=$2 AND exam.term=$3
             AND exam.class_id=$4 AND exam.status IN ('published','closed','archived')
             AND attempt.status='graded'
             AND (EXISTS(SELECT 1 FROM teacher_assignments assignment
               WHERE assignment.school_id=$1 AND assignment.teacher_id=$5
                 AND assignment.subject_id=exam.subject_id
                 AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
             OR EXISTS(SELECT 1 FROM teacher_assignments class_assignment
               WHERE class_assignment.school_id=$1 AND class_assignment.teacher_id=$5
                 AND class_assignment.role_type='class_teacher' AND class_assignment.class_id=exam.class_id))
           ORDER BY attempt.examination_id,attempt.student_id,attempt.attempt_number DESC
         )
         SELECT latest.student_id AS "studentId",latest.subject_id AS "subjectId",
           subject.name AS "subjectName",
           SUM(CASE WHEN eq.snapshot->>'questionType' IN ('multiple_choice','multiple_select','true_false')
                    THEN COALESCE(answer.awarded_marks,0) ELSE 0 END)::numeric AS "objectiveScore",
           SUM(CASE WHEN eq.snapshot->>'questionType'='short_answer'
                    THEN COALESCE(answer.awarded_marks,0) ELSE 0 END)::numeric AS "theoryScore",
           SUM(eq.marks)::numeric AS "maximumScore"
         FROM latest_attempts latest
         JOIN examinations exam ON exam.id=latest.examination_id AND exam.school_id=$1
         JOIN exam_questions eq ON eq.examination_id=exam.id AND eq.school_id=$1
         LEFT JOIN student_answers answer ON answer.attempt_id=latest.id
           AND answer.exam_question_id=eq.id AND answer.school_id=$1
         JOIN subjects subject ON subject.id=latest.subject_id
         GROUP BY latest.student_id,latest.subject_id,subject.name
         ORDER BY latest.student_id,subject.name`,
        [user.schoolId,parsed.data.academicYearId,parsed.data.term,parsed.data.classId,user.id])
      if(!rows.rowCount)return {error:'empty'}
      const gradeRows=await client.query('SELECT grade,minimum_percentage,maximum_percentage,remark,is_pass FROM grade_bands ORDER BY sort_order')
      const bands=gradeRows.rows as {grade:string;minimum_percentage:string;maximum_percentage:string;remark:string;is_pass:boolean}[]
      const gradeFor=(percentage:number)=>bands.find(b=>percentage>=Number(b.minimum_percentage)&&percentage<=Number(b.maximum_percentage))??bands[bands.length-1]
      const grouped=new Map<string,typeof rows.rows>()
      for(const row of rows.rows){const list=grouped.get(row.studentId)??[];list.push(row);grouped.set(row.studentId,list)}
      let created=0,skippedPublished=0
      const reportCardIds:string[]=[]
      for(const [studentId,subjects] of grouped){
        const enriched=subjects.map(row=>{
          const objective=Number(row.objectiveScore),theory=Number(row.theoryScore),maximum=Number(row.maximumScore)
          const total=objective+theory,percentage=maximum>0?Math.round(total/maximum*10000)/100:0
          return {...row,objective,theory,maximum,total,percentage,band:gradeFor(percentage)}
        })
        const total=enriched.reduce((sum,row)=>sum+row.total,0)
        const maximum=enriched.reduce((sum,row)=>sum+row.maximum,0)
        const average=enriched.length?enriched.reduce((sum,row)=>sum+row.percentage,0)/enriched.length:0
        const overall=gradeFor(average)
        const card=await client.query(
          `INSERT INTO report_cards(school_id,student_id,class_id,academic_year_id,term,total_score,average_score,
             prepared_by,maximum_score,overall_grade,overall_passed)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT(school_id,student_id,academic_year_id,term) DO UPDATE SET
             class_id=EXCLUDED.class_id,total_score=EXCLUDED.total_score,average_score=EXCLUDED.average_score,
             maximum_score=EXCLUDED.maximum_score,overall_grade=EXCLUDED.overall_grade,
             overall_passed=EXCLUDED.overall_passed,prepared_by=EXCLUDED.prepared_by,updated_at=NOW()
           WHERE report_cards.status='draft'
           RETURNING id`,
          [user.schoolId,studentId,parsed.data.classId,parsed.data.academicYearId,parsed.data.term,total,average,user.id,maximum,overall?.grade??'F9',overall?.is_pass??false])
        if(!card.rowCount){skippedPublished++;continue}
        const cardId=card.rows[0].id
        reportCardIds.push(cardId)
        await client.query('DELETE FROM report_card_subjects WHERE report_card_id=$1 AND school_id=$2',[cardId,user.schoolId])
        for(const row of enriched){
          await client.query(
            `INSERT INTO report_card_subjects(school_id,report_card_id,subject_id,ca_score,exam_score,
               maximum_score,total_score,grade,percentage,passed,remark)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [user.schoolId,cardId,row.subjectId,row.objective,row.theory,row.maximum,row.total,
             row.band?.grade??'F9',row.percentage,row.band?.is_pass??false,row.band?.remark??'Fail'])
        }
        created++
      }
      await client.query(
        `WITH ranked AS (
          SELECT id,RANK() OVER (ORDER BY average_score DESC) AS position
          FROM report_cards
          WHERE school_id=$1 AND class_id=$2 AND academic_year_id=$3 AND term=$4
        )
        UPDATE report_cards card SET class_position=ranked.position,updated_at=NOW()
        FROM ranked WHERE card.id=ranked.id AND card.status='draft'`,
        [user.schoolId,parsed.data.classId,parsed.data.academicYearId,parsed.data.term])
      return {created,skippedPublished,students:grouped.size,reportCardIds}
    })
    if('error'in generated&&generated.error==='class')return fail(response,403,'Class or academic year is outside your authorized teaching scope.')
    if('error'in generated&&generated.error==='empty')return fail(response,409,'No fully graded examinations exist for this class, academic year and term.')
    response.setHeader('Cache-Control','no-store')
    response.json({message:'Draft report cards generated from graded examination attempts.',...generated})
  }catch(error){next(error)}
})


router.post('/staff/report-cards/:id/publish',async(request,response,next)=>{
  const user=identity(response),cardId=uuid.safeParse(request.params.id)
  if(!canManage(user.role)||!await allowed(user,response,'results.manage'))return fail(response,403,'Report-card publication is not permitted.')
  if(!cardId.success)return fail(response,400,'Invalid report-card identifier.')
  try{
    const result=await inSchool(user,client=>client.query(
      `UPDATE report_cards card SET status='published',published_at=NOW(),updated_at=NOW()
       WHERE card.id=$1 AND card.school_id=$2 AND card.status='draft'
         AND EXISTS(SELECT 1 FROM report_card_subjects item WHERE item.report_card_id=card.id)
         AND (
           EXISTS(SELECT 1 FROM teacher_assignments assignment
             WHERE assignment.school_id=$2 AND assignment.teacher_id=$3
               AND assignment.role_type='class_teacher' AND assignment.class_id=card.class_id)
           OR NOT EXISTS(SELECT 1 FROM report_card_subjects item
             WHERE item.report_card_id=card.id AND NOT EXISTS(
               SELECT 1 FROM teacher_assignments assignment
               WHERE assignment.school_id=$2 AND assignment.teacher_id=$3
                 AND assignment.role_type='subject_teacher' AND assignment.subject_id=item.subject_id
                 AND (assignment.class_id IS NULL OR assignment.class_id=card.class_id)))
         )
       RETURNING card.id,card.status,card.published_at AS "publishedAt"`,
      [cardId.data,user.schoolId,user.id]))
    if(!result.rowCount)return fail(response,404,'Draft report card not found or outside your authorized teaching scope.')
    response.setHeader('Cache-Control','no-store')
    response.json({message:'Report card published and locked against further edits.',reportCard:result.rows[0]})
  }catch(error){next(error)}
})

const gradingSchema=z.object({answers:z.array(z.object({answerId:uuid,awardedMarks:z.number().min(0).max(10000),feedback:z.string().max(5000).optional()}).strict()).min(1).max(300)}).strict().refine(value=>new Set(value.answers.map(answer=>answer.answerId)).size===value.answers.length,'Answer IDs must be unique.')

// Staff: manually grade written responses and finalize the attempt score.
router.post('/staff/attempts/:id/grade',async(request,response,next)=>{
  const user=identity(response),attemptId=uuid.safeParse(request.params.id),parsed=gradingSchema.safeParse(request.body)
  if(!canManage(user.role)||!await allowed(user,response,'results.manage'))return fail(response,403,'Manual grading is not permitted.')
  if(!attemptId.success||!parsed.success)return fail(response,400,'Provide valid answer grades.')
  try{
    const result=await inSchool(user,async client=>{
      const attempt=await client.query(
        `SELECT attempt.id,exam.id AS "examId" FROM exam_attempts attempt
         JOIN examinations exam ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
         WHERE attempt.id=$1 AND attempt.school_id=$2 AND attempt.status IN ('submitted','auto_submitted')
           AND ($3 <> 'teacher' OR
             EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2
               AND assignment.teacher_id=$4 AND assignment.subject_id=exam.subject_id
               AND assignment.role_type='subject_teacher' AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
             OR EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2
               AND assignment.teacher_id=$4 AND assignment.class_id=exam.class_id AND assignment.role_type='class_teacher'))
         FOR UPDATE OF attempt`,
        [attemptId.data,user.schoolId,user.role,user.id])
      if(!attempt.rowCount)return 'missing'
      const validAnswers=await client.query(
        'SELECT COUNT(DISTINCT id)::int AS count FROM student_answers WHERE attempt_id=$1 AND school_id=$2 AND id=ANY($3::uuid[])',
        [attemptId.data,user.schoolId,parsed.data.answers.map(answer=>answer.answerId)])
      if(validAnswers.rows[0].count!==parsed.data.answers.length)return 'answer'
      for(const answer of parsed.data.answers){
        const updated=await client.query(
          `UPDATE student_answers answer SET awarded_marks=$1,feedback=$2
           FROM exam_questions eq
           WHERE answer.id=$3 AND answer.attempt_id=$4 AND answer.school_id=$5
             AND eq.id=answer.exam_question_id AND eq.school_id=answer.school_id
           RETURNING answer.id`,
          [answer.awardedMarks,answer.feedback??'',answer.answerId,attemptId.data,user.schoolId])
        if(!updated.rowCount)return 'answer'
      }
      const score=await client.query(
        'SELECT COALESCE(SUM(awarded_marks),0)::numeric AS score FROM student_answers WHERE attempt_id=$1 AND school_id=$2',
        [attemptId.data,user.schoolId])
      await client.query(
        "UPDATE exam_attempts SET status='graded',score=$1,submitted_at=COALESCE(submitted_at,NOW()) WHERE id=$2 AND school_id=$3",
        [score.rows[0].score,attemptId.data,user.schoolId])
      return {score:score.rows[0].score}
    })
    if(result==='missing')return fail(response,404,'Submitted attempt not found or outside your teaching scope.')
    if(result==='answer')return fail(response,404,'One of the answers does not belong to this attempt.')
    response.json({message:'Attempt graded.',score:result.score})
  }catch(error){next(error)}
})

// Student: view only finalized examination attempts and scores.
router.get('/student/results',async(_request,response,next)=>{
  const user=identity(response)
  if(user.role!=='student'||!await allowed(user,response,'student.results.view'))return fail(response,403,'Results access is not permitted.')
  try{
    const result=await inSchool(user,client=>client.query(
      `SELECT exam.id AS "examinationId",exam.title,subject.name AS "subjectName",
        attempt.id AS "attemptId",attempt.attempt_number AS "attemptNumber",attempt.status,
        attempt.score,attempt.submitted_at AS "submittedAt",
        COALESCE((SELECT SUM(eq.marks) FROM exam_questions eq WHERE eq.examination_id=exam.id AND eq.school_id=exam.school_id),0) AS "maximumScore"
       FROM exam_attempts attempt JOIN examinations exam
        ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
       JOIN subjects subject ON subject.id=exam.subject_id AND subject.school_id=exam.school_id
       WHERE attempt.school_id=$1 AND attempt.student_id=$2
         AND attempt.status IN ('graded','submitted','auto_submitted')
       ORDER BY attempt.submitted_at DESC NULLS LAST`,
      [user.schoolId,user.id]))
    response.setHeader('Cache-Control','no-store');response.json({results:result.rows})
  }catch(error){next(error)}
})


router.get('/staff/attempts/:id',async(request,response,next)=>{
  const user=identity(response),attemptId=uuid.safeParse(request.params.id)
  if(!canManage(user.role)||!await allowed(user,response,'results.view'))return fail(response,403,'Results access is not permitted.')
  if(!attemptId.success)return fail(response,400,'Invalid attempt identifier.')
  try{
    const data=await inSchool(user,async client=>{
      const attempt=await client.query(
        `SELECT attempt.id,attempt.status,attempt.score,exam.title,exam.subject_id AS "subjectId",exam.class_id AS "classId"
         FROM exam_attempts attempt JOIN examinations exam
          ON exam.id=attempt.examination_id AND exam.school_id=attempt.school_id
         WHERE attempt.id=$1 AND attempt.school_id=$2
           AND ($3 <> 'teacher' OR
             EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2
               AND assignment.teacher_id=$4 AND assignment.subject_id=exam.subject_id
               AND assignment.role_type='subject_teacher' AND (assignment.class_id IS NULL OR assignment.class_id=exam.class_id))
             OR EXISTS (SELECT 1 FROM teacher_assignments assignment WHERE assignment.school_id=$2
               AND assignment.teacher_id=$4 AND assignment.class_id=exam.class_id AND assignment.role_type='class_teacher'))`,
        [attemptId.data,user.schoolId,user.role,user.id])
      if(!attempt.rowCount)return null
      const answers=await client.query(
        `SELECT answer.id AS "answerId",answer.answer_text AS "answerText",
          answer.selected_option_ids AS "selectedOptionIds",answer.awarded_marks AS "awardedMarks",
          answer.feedback,eq.id AS "examQuestionId",eq.marks,eq.snapshot
         FROM student_answers answer JOIN exam_questions eq
          ON eq.id=answer.exam_question_id AND eq.school_id=answer.school_id
         WHERE answer.attempt_id=$1 AND answer.school_id=$2 ORDER BY eq.sort_order`,
        [attemptId.data,user.schoolId])
      return {attempt:attempt.rows[0],answers:answers.rows}
    })
    if(!data)return fail(response,404,'Attempt not found in your authorized teaching scope.')
    response.setHeader('Cache-Control','no-store');response.json(data)
  }catch(error){next(error)}
})

export default router
