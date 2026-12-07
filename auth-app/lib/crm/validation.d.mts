export function isUuid(value: unknown): value is string
export function normalizeLeadContact(input: unknown):
  | { ok: true; data: {
      firstName: string | null
      lastName: string | null
      email: string | null
      phone: string | null
      company: string | null
      serviceRequested: string | null
      message: string | null
    } }
  | { ok: false; error: string }
export function normalizeLeadInput(input: unknown):
  | { ok: true; data: {
      workspaceId: string
      sourceId: string | null
      firstName: string | null
      lastName: string | null
      email: string | null
      phone: string | null
      company: string | null
      serviceRequested: string | null
      message: string | null
    } }
  | { ok: false; error: string }
export function parseLeadListQuery(searchParams: URLSearchParams):
  | { ok: true; data: { status: string | null; limit: number; offset: number } }
  | { ok: false; error: string }
