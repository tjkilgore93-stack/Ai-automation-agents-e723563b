export function renderMessageTemplate(
  template: { subject?: string | null; body?: string | null },
  lead: { first_name?: string | null; service_requested?: string | null },
  workspace: { name?: string | null },
): { subject: string; body: string }
