import { Router } from 'express'
import { platformPool, withPlatformAdminTransaction } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router=Router()
router.use(requirePlatformAdmin)

router.get('/overview',async(_request,response,next)=>{
  if(!platformPool)return response.status(503).json({message:'Platform administration is not configured.'})
  try{
    const data=await withPlatformAdminTransaction(response.locals.platformAdmin.id,async client=>{
      const summary=await client.query('SELECT * FROM app.get_platform_examination_overview()')
      return summary.rows.map(row=>({schoolId:row.school_id,schoolName:row.school_name,examinationCount:Number(row.examination_count),activeExaminations:Number(row.active_examinations),attemptCount:Number(row.attempt_count),submittedAttempts:Number(row.submitted_attempts)}))
    })
    response.setHeader('Cache-Control','no-store')
    response.json({schools:data})
  }catch(error){
    if(typeof error==='object'&&error!==null&&'code'in error&&error.code==='42501')return response.status(403).json({message:'You are not authorized to view platform examination oversight.'})
    next(error)
  }
})
export default router
