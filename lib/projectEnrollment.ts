/** A project manager can select an existing workspace member or enter a new identity. */
export type EnrollmentInput = { access:string } & (
  {memberId:string; name?:never; email?:never} | {name:string; email:string; memberId?:never}
)
export type AssignedEnrollment = EnrollmentInput & {hours:number}
export type CreatedInvitation = {email:string;path:string;origin?:string}
export type EnrollmentResult = {
  member: {id:string;username:string;pending:boolean}
  created:boolean
  joined:boolean
  links:CreatedInvitation[]
  mailReady:boolean
}
export type EnrollmentTask = {hours:number;automatic:boolean}

export function validMemberHours(hours:unknown):hours is number {
  return typeof hours==='number' && Number.isFinite(hours) && hours>=0 && hours<=100000 &&
    Math.abs(hours*100-Math.round(hours*100))<=0.00001
}
