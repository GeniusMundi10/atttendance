// PURPOSE: Build-time brand (NEXT_PUBLIC_BRAND) so one codebase ships the ELT and Growbro.ai apps.
const brands = {
  elt: { key: 'elt', company: 'ELT', name: 'ELT Corporate', logo: '/elt.png', barLogo: '/elt-bar.png', themeColor: '#ff6330' },
  growbro: { key: 'growbro', company: 'GROWBRO', name: 'Growbro.ai', logo: '/growbro.png', barLogo: '/growbro-bar.png', themeColor: '#10b981' },
}
export const brand = brands[process.env.NEXT_PUBLIC_BRAND as keyof typeof brands] ?? brands.elt
export const brandNames: Record<string, string> = { ELT: brands.elt.name, GROWBRO: brands.growbro.name }
