import type { Metadata, Viewport } from 'next'
import './globals.css'
import { Providers } from './providers'
import PwaInstallPrompt from '@/components/PwaInstallPrompt'
import RepairPhotoUploadQueue from '@/components/RepairPhotoUploadQueue'
import LiveCheckinMonitor from '@/components/LiveCheckinMonitor'
import AppUpdateBanner from '@/components/AppUpdateBanner'

export const metadata: Metadata = {
  title: 'NFD Repairs - Repair Tracking',
  description: 'Track your device repair with New Forest Device Repairs',
  manifest: '/manifest.json',
  icons: {
    icon: '/icon.svg',
    apple: '/apple-touch-icon.svg',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'NFD Repairs',
  },
}

export const viewport: Viewport = {
  themeColor: '#009B4D',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
        <PwaInstallPrompt />
        <AppUpdateBanner />
        <RepairPhotoUploadQueue />
        <LiveCheckinMonitor />
      </body>
    </html>
  )
}
