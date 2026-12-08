import {NextRequest,NextResponse} from 'next/server'
import pool from '@/lib/db'
import {getAuthUser} from '@/lib/middleware'
export async function GET(req:NextRequest) {
  const auth=await getAuthUser(req)
  if(!auth.ok||auth.value.shareProjectId)return NextResponse.json({ok:false},{status:401})
  const user=auth.value
  const result=await pool.query(`SELECT u.id,u.username,u.email,t.name AS "teamName" FROM users u
    JOIN team_members m ON m.user_id=u.id JOIN teams t ON t.id=m.team_id WHERE u.id=$1 AND t.id=$2`,[user.userId,user.teamId])
  if(!result.rowCount)return NextResponse.json({ok:false},{status:401})
  return NextResponse.json({ok:true,value:{user:{...result.rows[0],role:user.role,teamId:user.teamId,teamRole:user.teamRole},token:''}},{headers:{'Cache-Control':'no-store'}})
}
