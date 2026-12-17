// PURPOSE: Wrap every portal page in the shared sign-in gate and tab navigation.
import type { ReactNode } from 'react'
import { AppShell } from './AppShell'
import { brand } from './brand'
import './styles.css'
export const metadata = {title:`HR Flow · ${brand.name}`,icons:{icon:brand.key==='growbro'?'/growbro.svg':brand.logo}}
export const viewport = {width:'device-width',initialScale:1,viewportFit:'cover',themeColor:brand.themeColor}
export default function Layout({children}: {children:ReactNode}) {
  return <html lang="en" data-brand={brand.key}><body><AppShell>{children}</AppShell></body></html>
}
