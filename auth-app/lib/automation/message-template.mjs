function interpolate(template, values) {
  return String(template ?? '').replace(/\{\{([a-z_]+)\}\}/g, (_match, key) => {
    const value = values[key]
    return typeof value === 'string' ? value : ''
  })
}

export function renderMessageTemplate(template, lead, workspace) {
  const values = {
    first_name: lead?.first_name?.trim() || 'there',
    business_name: workspace?.name?.trim() || 'our team',
    service_requested: lead?.service_requested?.trim() || 'your inquiry',
  }
  return {
    subject: interpolate(template?.subject || 'We received your request', values),
    body: interpolate(template?.body, values),
  }
}
