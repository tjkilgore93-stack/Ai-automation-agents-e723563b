export const AI_QUALIFICATION_PROMPT_VERSION: 'hvac-v1'
export function buildQualificationInput(lead: { first_name?: string | null; last_name?: string | null; service_requested?: string | null; message?: string | null } | null): {
  service_requested: string
  message: string
  input_hash: string
} | null
export function buildQualificationRequest(model: string, input: { service_requested: string; message: string }): Record<string, unknown>
export function parseQualificationOutput(response: unknown): {
  summary: string
  service_category: string
  urgency: 'emergency' | 'urgent' | 'routine' | 'unknown'
  confidence: number
  qualification_questions: string[]
  recommended_next_action: string
  response_draft: string
  safety_escalation: boolean
}
