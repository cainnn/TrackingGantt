import {NextRequest,NextResponse} from 'next/server'
import pool from '@/lib/db'
import {getAuthUser} from '@/lib/middleware'
export async function GET(req:NextRequest) {
  const auth=await getAuthUser(req)
  if(!auth.ok||auth.value.shareProjectId)return NextResponse.json({ok:false},{status:401})
  const user=auth.value
  const result=await pool.query(`SELECT u.id,u.username,coalesce(u.email,'') AS email,u.display_name AS "displayName",t.name AS "teamName" FROM users u
    JOIN teams t ON t.id=$2 WHERE u.id=$1`,[user.userId,user.teamId])
  if(!result.rowCount)return NextResponse.json({ok:false},{status:401})
  return NextResponse.json({ok:true,value:{user:{...result.rows[0],role:user.role,teamId:user.teamId,teamRole:user.teamRole,
    viewProjectId:user.viewProjectId,subscription:user.subscription},token:''}},{headers:{'Cache-Control':'no-store'}})
}
