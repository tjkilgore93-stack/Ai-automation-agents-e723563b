export type IntakeRpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: {code?: string} | null }>;
export function createIntakeHandler(options: {secret: string | undefined; rpc: IntakeRpc}): (request: Request) => Promise<Response>;
