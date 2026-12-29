// PURPOSE: The AdminFlow switch, on only when both addresses are set, and which AdminFlow this app listens to. Nothing here is secret.
export const ADMINFLOW = {
  apiUrl: process.env.NEXT_PUBLIC_ADMINFLOW_API_URL ?? '',
  websiteUrl: process.env.NEXT_PUBLIC_ADMINFLOW_URL ?? '',
}
/** AdminFlow decides who may sign in, their role, email and password. A function, so tests can switch it. */
export const managedInAdminFlow = () => Boolean(process.env.NEXT_PUBLIC_ADMINFLOW_API_URL && process.env.NEXT_PUBLIC_ADMINFLOW_URL)

export const ADMINFLOW_PUBLIC_KEY = 'qPeG/pniP9O+6DMUJVGZ5W1FsYU7UAdNszJxiFTGk/o='
export const APPLICATION_KEY = 'hrflow'
/** AdminFlow holds ELT's people only; Growbro.ai shares this database and keeps its own sign-in. */
export const COMPANY = 'ELT'
