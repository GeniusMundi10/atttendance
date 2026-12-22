// PURPOSE: Wrap every portal page in the shared sign-in gate and tab navigation.
import type { ReactNode } from 'react'
import { DM_Sans } from 'next/font/google'
import { AppShell } from './AppShell'
import { brand } from './brand'
import './styles.css'
// Fetched at build and served from this site, so the first paint does not wait for Google.
const font = DM_Sans({subsets:['latin'],display:'swap',variable:'--font'})
export const metadata = {title:`HR Flow · ${brand.name}`,icons:{icon:brand.key==='growbro'?'/growbro.svg':brand.logo}}
export const viewport = {width:'device-width',initialScale:1,viewportFit:'cover',themeColor:brand.themeColor}
export default function Layout({children}: {children:ReactNode}) {
  return <html lang="en" className={font.variable} data-brand={brand.key}><body><AppShell>{children}</AppShell></body></html>
}
