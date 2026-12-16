import type { Metadata } from 'next'
import './globals.css'
import './workspace.css'
import './membership.css'
import './team-mail.css'
import './workload.css'
import './projects.css'
import './project-actions.css'
import './subscription.css'
import './task-grid.css'
import './workspace-finder.css'
import { Toaster } from 'sonner'
import { StoreProvider } from '@/store/provider'

export const metadata: Metadata = {
  title: '跟踪甘特图',
  description: '项目进度甘特图管理工具',
  icons: {
    icon: '/brand-icon.svg',
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="zh-CN">
      <body>
        <StoreProvider>{children}</StoreProvider>
        <Toaster position="bottom-right" />
      </body>
    </html>
  )
}
