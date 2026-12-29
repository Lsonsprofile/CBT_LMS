import { Router } from 'express'
import { platformPool, withPlatformAdminTransaction } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router=Router()
router.use(requirePlatformAdmin)

router.get('/overview',async(_request,response,next)=>{
  if(!platformPool)return response.status(503).json({message:'Platform administration is not configured.'})
  try{
    const data=await withPlatformAdminTransaction(response.locals.platformAdmin.id,async client=>{
      const permission=await client.query("SELECT app.has_platform_permission('platform.school_oversight.view') AS allowed")
      if(permission.rows[0]?.allowed!==true){
        const error=new Error('Platform examination oversight permission required.') as Error&{code:string}
        error.code='42501';throw error
      }
      const summary=await client.query(`
        SELECT school.id AS "schoolId",school.name AS "schoolName",
          COUNT(DISTINCT exam.id)::int AS "examinationCount",
          COUNT(DISTINCT exam.id) FILTER(WHERE exam.status IN ('published','in_progress'))::int AS "activeExaminations",
          COUNT(DISTINCT attempt.id)::int AS "attemptCount",
          COUNT(DISTINCT attempt.id) FILTER(WHERE attempt.status IN ('submitted','auto_submitted','graded'))::int AS "submittedAttempts"
        FROM public.schools school
        LEFT JOIN public.examinations exam ON exam.school_id=school.id
        LEFT JOIN public.exam_attempts attempt ON attempt.examination_id=exam.id AND attempt.school_id=school.id
        WHERE school.status='active'
        GROUP BY school.id,school.name
        ORDER BY school.name
      `)
      return summary.rows
    })
    response.setHeader('Cache-Control','no-store')
    response.json({schools:data})
  }catch(error){
    if(typeof error==='object'&&error!==null&&'code'in error&&error.code==='42501')return response.status(403).json({message:'You are not authorized to view platform examination oversight.'})
    next(error)
  }
})
export default router
