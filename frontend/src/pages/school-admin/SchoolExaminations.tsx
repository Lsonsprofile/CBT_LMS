import ExaminationWorkspace from '../../components/dashboard/ExaminationWorkspace'

const SchoolExaminations=()=>{
 const token=sessionStorage.getItem('kidstech.school.session')??''
 return <ExaminationWorkspace token={token} role="school_admin" />
}
export default SchoolExaminations
